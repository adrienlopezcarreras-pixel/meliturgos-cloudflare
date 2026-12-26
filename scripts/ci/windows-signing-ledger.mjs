import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, writeSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { consumeApproval } from './windows-signing-approval.mjs';

// Durable anti-replay for per-operation signing approvals. Each nonce is one
// shared decision file created with O_EXCL ("wx"): the filesystem arbitrates
// consumption AND revocation. An interrupted decision is permanently blocked.
// The consumed/revoked records are retained for audit/legacy compatibility.
// The ledger requires separately protected storage and trusted writer identity.

const reject = code => { throw new Error(code); };
const NONCE = /^[0-9a-f]{32,64}$/;

// Resolve each existing ancestor without following junctions or symlinks.
// This is a supplementary path fence, not protection against a privileged
// writer that can replace an ancestor between two filesystem calls.
function assertDirectory(path){
  const chain=[];
  for(let current=resolve(path);;current=dirname(current)){
    chain.unshift(current);
    if(dirname(current)===current)break;
  }
  for(const entry of chain){
    let st;
    try{st=lstatSync(entry);}catch(error){if(error?.code==='ENOENT')return;throw error;}
    if(!st.isDirectory()||st.isSymbolicLink())reject('SIGNING_APPROVAL_LEDGER_PATH_INVALID');
  }
}
function existsRecord(path){
  assertDirectory(dirname(path));
  try{lstatSync(path);return true;}catch(error){if(error?.code==='ENOENT')return false;throw error;}
}
const regular=st=>st.isFile()&&st.nlink===1n&&st.size<=4096n;
const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
function readRecord(path){
  assertDirectory(dirname(path));
  let fd;
  try{
    const before=lstatSync(path,{bigint:true});
    if(!regular(before))return {status:'corrupt'};
    fd=openSync(path,constants.O_RDONLY|(process.platform==='win32'?0:(constants.O_NOFOLLOW||0)|(constants.O_NONBLOCK||0)));
    const opened=fstatSync(fd,{bigint:true});
    if(!regular(opened)||!same(before,opened))return {status:'corrupt'};
    const buffer=Buffer.alloc(4097);
    let offset=0;
    while(offset<buffer.length){
      const size=readSync(fd,buffer,offset,buffer.length-offset,null);
      if(!size)break;
      offset+=size;
    }
    const after=fstatSync(fd,{bigint:true});
    if(!regular(after)||!same(opened,after)||offset!==Number(opened.size))return {status:'corrupt'};
    try{return {status:'ok',record:JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,offset)))};}
    catch{return {status:'interrupted'};}
  }catch{return {status:'corrupt'};}
  finally{if(fd!==undefined)closeSync(fd);}
}
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const utc=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(Date.parse(value)).toISOString()===value;
const validRevocation=(record,nonce)=>object(record)&&record.nonce===nonce&&utc(record.revoked_at);
function recordedRevocation(path,nonce){
  if(!existsRecord(path))return false;
  const result=readRecord(path);
  if(result.status==='interrupted')reject('SIGNING_APPROVAL_DECISION_RESERVED');
  if(result.status!=='ok'||!validRevocation(result.record,nonce))reject('SIGNING_APPROVAL_REVOKED_INVALID');
  return true;
}

function paths(ledgerDir, nonce) {
  if (!NONCE.test(nonce || '')) reject('SIGNING_APPROVAL_NONCE_INVALID');
  const dirs={ consumed: join(ledgerDir, 'consumed'), revoked: join(ledgerDir, 'revoked'), decisions: join(ledgerDir, 'decisions') };
  for(const dir of Object.values(dirs))assertDirectory(dir);
  return dirs;
}

// The decision file is the linearization point. It is never removed or
// reclaimed after an interruption. Neither contender may turn an incomplete
// decision into a successful operation.
function claimDecision(decisions, nonce, kind) {
  assertDirectory(decisions);
  mkdirSync(decisions, { recursive: true });
  assertDirectory(decisions);
  let fd;
  try { fd = openSync(join(decisions, nonce), 'wx'); }
  catch (error) {
    if (error?.code === 'EEXIST') return false;
    throw error;
  }
  try {
    writeSync(fd, JSON.stringify({nonce, kind}));
    fsyncSync(fd);
  } finally { closeSync(fd); }
  return true;
}
function writeRecord(dir, nonce, value) {
  assertDirectory(dir);
  mkdirSync(dir, {recursive: true});
  assertDirectory(dir);
  const fd = openSync(join(dir, nonce), 'wx');
  try { writeSync(fd, JSON.stringify(value)); fsyncSync(fd); }
  finally { closeSync(fd); }
}

export function revokeApproval(nonce, { ledgerDir, now = Date.now() }) {
  const { revoked, consumed, decisions } = paths(ledgerDir, nonce);
  // Preserve old revocations; a consumed approval cannot be retroactively
  // revoked. In particular do not report success while a signer owns a claim.
  if (existsRecord(join(consumed, nonce))) reject('SIGNING_APPROVAL_REVOCATION_TOO_LATE');
  if (recordedRevocation(join(revoked, nonce),nonce)) return;
  if (!claimDecision(decisions, nonce, 'REVOKE')) {
    if (existsRecord(join(consumed, nonce))) reject('SIGNING_APPROVAL_REVOCATION_TOO_LATE');
    if (recordedRevocation(join(revoked, nonce),nonce)) return;
    reject('SIGNING_APPROVAL_DECISION_RESERVED');
  }
  // Old-format records are checked again after reservation. Mixed-version
  // writers must not be used; only this version arbitrates both operations.
  if (existsRecord(join(consumed, nonce))) reject('SIGNING_APPROVAL_REVOCATION_TOO_LATE');
  if (recordedRevocation(join(revoked, nonce),nonce)) return;
  writeRecord(revoked, nonce, {nonce, revoked_at: new Date(now).toISOString()});
}

export function consumeApprovalPersistent(approval, { ledgerDir, now = Date.now(), ...expected }) {
  const { consumed, revoked, decisions } = paths(ledgerDir, approval?.nonce);
  // Validate fully before reserving; the durable decision is the only burn.
  const digest = consumeApproval(approval, { ...expected, now, consumed: new Set() });
  const nonce = approval.nonce;
  if (existsRecord(join(revoked, nonce))) reject('SIGNING_APPROVAL_REVOKED');
  if (existsRecord(join(consumed, nonce))) reject('SIGNING_APPROVAL_REPLAYED');
  if (!claimDecision(decisions, nonce, 'CONSUME')) {
    if (existsRecord(join(revoked, nonce))) reject('SIGNING_APPROVAL_REVOKED');
    if (existsRecord(join(consumed, nonce))) reject('SIGNING_APPROVAL_REPLAYED');
    reject('SIGNING_APPROVAL_DECISION_RESERVED');
  }
  if (existsRecord(join(revoked, nonce))) reject('SIGNING_APPROVAL_REVOKED');
  if (existsRecord(join(consumed, nonce))) reject('SIGNING_APPROVAL_REPLAYED');
  writeRecord(consumed, nonce, {nonce, digest, artifact_sha256: approval.artifact_sha256,
    source_sha: approval.source_sha, consumed_at: new Date(now).toISOString()});
  return digest;
}

/** Read-only integrity report. Interrupted or corrupt claims stay consumed; they are only reported. */
export function verifyLedger(ledgerDir) {
  const report={consumed:0,interrupted:[],corrupt:[],revoked:0};
  const add=(status,name)=>{if(!report[status].includes(name))report[status].push(name);};
  const list=sub=>{
    const dir=join(ledgerDir,sub);assertDirectory(dir);
    try{return readdirSync(dir);}catch(error){if(error?.code==='ENOENT')return [];throw error;}
  };
  const consumed=list('consumed'),revoked=list('revoked'),decisions=list('decisions');
  report.consumed=consumed.length;report.revoked=revoked.length;
  const validConsumed=(record,name)=>object(record)&&record.nonce===name&&/^[0-9a-f]{64}$/.test(record.digest||'')&&
    (!Object.hasOwn(record,'artifact_sha256')||/^[0-9a-f]{64}$/.test(record.artifact_sha256||''))&&
    (!Object.hasOwn(record,'source_sha')||/^[0-9a-f]{40}$/.test(record.source_sha||''))&&
    (!Object.hasOwn(record,'consumed_at')||utc(record.consumed_at));
  const inspect=(sub,name,validate)=>{
    if(!NONCE.test(name)){add('corrupt',name);return null;}
    const r=readRecord(join(ledgerDir,sub,name));
    if(r.status!=='ok'){add(r.status,name);return null;}
    if(!validate(r.record,name)){add('corrupt',name);return null;}
    return r.record;
  };
  for(const name of consumed)inspect('consumed',name,validConsumed);
  for(const name of revoked){
    inspect('revoked',name,validRevocation);
    if(consumed.includes(name))add('corrupt',name);
  }
  for(const name of decisions){
    const decision=inspect('decisions',name,(row,id)=>object(row)&&row.nonce===id&&['CONSUME','REVOKE'].includes(row.kind));
    if(!decision)continue;
    const right=decision.kind==='CONSUME'?consumed:revoked;
    const wrong=decision.kind==='CONSUME'?revoked:consumed;
    if(wrong.includes(name))add('corrupt',name);
    else if(!right.includes(name))add('interrupted',name);
  }
  return report;
}
