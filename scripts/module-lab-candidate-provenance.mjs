// Independent Node qualification process. Read only; never signs a report,
// modifies a repository/ledger, executes candidate code, or permits release.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {devNull} from 'node:os';
import {isAbsolute} from 'node:path';

const exec=promisify(execFile), SHA=/^[a-f0-9]{40}$/, HEX=/^[a-f0-9]{64}$/, ID=/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const fail=code=>{throw Object.assign(new Error('MODULE_LAB_PROVENANCE_'+code),{code:'MODULE_LAB_PROVENANCE_'+code});};
const hash=(v,alg='sha256')=>createHash(alg).update(v).digest('hex');
const objectHash=(kind,bytes)=>hash(Buffer.concat([Buffer.from(kind+' '+bytes.length+'\0'),bytes]),'sha1');
const json=v=>Buffer.from(JSON.stringify(v));
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const pathOK=(p,test)=>typeof p==='string'&&p.length<=500&&!p.includes('..')&&!p.split('/').includes('.')&&
  /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/.test(p)&&
  (test?/^tests\/.+\.test\.[cm]?js$/.test(p):/^src\/modules\/.+\.(?:[cm]?js|tsx?|jsx|json)$/.test(p));
const byteKey=bytes=>bytes.toString('hex');
const pathKey=p=>byteKey(Buffer.from(p));
const MODES=new Map([['040000','tree'],['100644','blob'],['100755','blob'],['120000','blob'],['160000','commit']]);

// A binding may not expose native cancellation. Stop waiting on it immediately,
// consume late failures, and discard any late stream instead of adopting evidence.
function abortableRead(signal,start,discard){
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const onAbort=()=>reject(signal.reason);
    const cleanup=()=>signal.removeEventListener('abort',onAbort);
    signal.addEventListener('abort',onAbort,{once:true});
    Promise.resolve().then(()=>{signal.throwIfAborted();return start();}).then(value=>{
      cleanup();
      if(signal.aborted){
        if(discard)void Promise.resolve().then(()=>discard(value)).catch(()=>{});
        reject(signal.reason);
      }else resolve(value);
    },error=>{cleanup();reject(signal.aborted?signal.reason:error);});
  });
}

async function readRecord(store,key,signal){
  signal.throwIfAborted();
  const discard=late=>late?.body?.cancel?.();
  const o=await abortableRead(signal,()=>store.get(key),discard);
  if(signal.aborted){void Promise.resolve().then(()=>discard(o)).catch(()=>{});signal.throwIfAborted();}
  if(!o?.body?.getReader||!Number.isSafeInteger(o.size)||o.size<1||o.size>16384)fail('PLAN_INVALID');
  const chunks=[];let total=0;const reader=o.body.getReader();
  try{
    while(true){
      signal.throwIfAborted();
      const {done,value}=await abortableRead(signal,()=>reader.read());if(done)break;
      if(!(value instanceof Uint8Array)||!value.length||(total+=value.length)>o.size)fail('PLAN_INVALID');
      chunks.push(Buffer.from(value));
    }
  }finally{void reader.cancel().catch(()=>{});reader.releaseLock();}
  if(total!==o.size)fail('PLAN_INVALID');
  return Buffer.concat(chunks,total);
}

function parsePlan(bytes,row){
  if(hash(bytes)!==row.plan_sha256)fail('PLAN_INVALID');
  let p;try{p=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{fail('PLAN_INVALID');}
  if(!exact(p,['schema','module_id','source_sha','changes','tests'])||p.schema!=='mel.module-lab.reviewed-plan/v1'||
    p.module_id!==row.module_id||p.source_sha!==row.source_sha||!Array.isArray(p.changes)||!Array.isArray(p.tests)||
    !p.changes.length||!p.tests.length||p.changes.length+p.tests.length>8)fail('PLAN_INVALID');
  const seen=new Set();
  for(const [entries,isTest] of [[p.changes,false],[p.tests,true]])for(const e of entries){
    if(!exact(e,['path','blob_sha'])||!pathOK(e.path,isTest)||!SHA.test(e.blob_sha||'')||seen.has(e.path))fail('PLAN_INVALID');
    seen.add(e.path);
  }
  const normalized={schema:p.schema,module_id:p.module_id,source_sha:p.source_sha,
    changes:p.changes.map(({path,blob_sha})=>({path,blob_sha})),tests:p.tests.map(({path,blob_sha})=>({path,blob_sha}))};
  if(!bytes.equals(json(normalized)))fail('PLAN_INVALID');
  return normalized;
}

async function gitRead(dir,args,signal,maxBuffer=16*1024*1024){
  signal.throwIfAborted();
  try{
    const {stdout}=await exec('git',['--no-replace-objects','--literal-pathspecs','-C',dir,...args],{
      encoding:'buffer',maxBuffer,timeout:15_000,signal,windowsHide:true,
      env:{PATH:process.env.PATH||'',...(process.env.SystemRoot?{SystemRoot:process.env.SystemRoot}:{}),
        LANG:'C',LC_ALL:'C',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:devNull,GIT_OPTIONAL_LOCKS:'0',
        GIT_TERMINAL_PROMPT:'0',GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1',GIT_ALLOW_PROTOCOL:''}
    });
    signal.throwIfAborted();return stdout;
  }catch{signal.throwIfAborted();fail('GIT_READ_UNVERIFIED');}
}

async function commit(dir,sha,signal){
  const bytes=await gitRead(dir,['cat-file','commit',sha],signal,1024*1024);
  if(objectHash('commit',bytes)!==sha)fail('COMMIT_INVALID');
  const end=bytes.indexOf(Buffer.from('\n\n'));
  if(end<0)fail('COMMIT_INVALID');
  const lines=bytes.subarray(0,end).toString('utf8').split('\n');
  const trees=lines.filter(x=>x.startsWith('tree ')).map(x=>x.slice(5));
  const parents=lines.filter(x=>x.startsWith('parent ')).map(x=>x.slice(7));
  if(trees.length!==1||!SHA.test(trees[0])||parents.some(x=>!SHA.test(x)))fail('COMMIT_INVALID');
  return {tree:trees[0],parents};
}

// Reconstruct each raw Git tree from binary-safe ls-tree entries and verify
// its SHA-1 against its parent reference, bottom-up including the root. This
// also detects unusual empty trees, mode-only edits and omitted tree paths.
async function tree(dir,root,signal){
  const output=await gitRead(dir,['ls-tree','-r','-t','-z','--full-tree',root],signal);
  if(output.length&&output.at(-1)!==0)fail('TREE_INVALID');
  const entries=new Map(),groups=new Map([['',[]]]);
  let offset=0;
  while(offset<output.length){
    const end=output.indexOf(0,offset),record=output.subarray(offset,end);offset=end+1;
    const tab=record.indexOf(9);if(tab<0)fail('TREE_INVALID');
    const [mode,type,sha,...extra]=record.subarray(0,tab).toString('ascii').split(' ');
    const path=record.subarray(tab+1),key=byteKey(path),slash=path.lastIndexOf(47),
      parent=slash<0?'':byteKey(path.subarray(0,slash)),name=path.subarray(slash+1);
    if(extra.length||MODES.get(mode)!==type||!SHA.test(sha)||!path.length||!name.length||entries.has(key)||
       name.equals(Buffer.from('.'))||name.equals(Buffer.from('..'))||path[0]===47||path.includes(Buffer.from('//')))
      fail('TREE_INVALID');
    const e={mode,type,sha,path,name,parent};
    entries.set(key,e);
    if(!groups.has(parent))groups.set(parent,[]);
    groups.get(parent).push(e);
    if(type==='tree'&&!groups.has(key))groups.set(key,[]);
    if(entries.size>100_000)fail('TREE_BUDGET');
  }
  for(const [key,children] of groups){
    signal.throwIfAborted();
    if(key!==''&&entries.get(key)?.type!=='tree')fail('TREE_INVALID');
    const ordered=children.map(e=>({e,sort:e.type==='tree'?Buffer.concat([e.name,Buffer.from('/')]):e.name}))
      .sort((a,b)=>Buffer.compare(a.sort,b.sort));
    const data=Buffer.concat(ordered.map(({e})=>Buffer.concat([Buffer.from((e.mode==='040000'?'40000':e.mode)+' '),
      e.name,Buffer.from([0]),Buffer.from(e.sha,'hex')])));
    if(objectHash('tree',data)!==(key===''?root:entries.get(key).sha))fail('TREE_HASH_MISMATCH');
  }
  return entries;
}

async function blob(dir,sha,signal){
  const bytes=await gitRead(dir,['cat-file','blob',sha],signal,720001);
  if(bytes.length>720000||objectHash('blob',bytes)!==sha)fail('BLOB_INVALID');
  try{const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    if(!Buffer.from(text).equals(bytes))fail('BLOB_INVALID');}
  catch{fail('BLOB_INVALID');}
  return bytes;
}

export async function collectModuleLabCandidateProvenance({env={},actor,grantId,candidateSha,repositoryDir,runId,signal:callerSignal}={}){
  const db=env.MODULE_LAB_ADMISSION_DB,store=env.MODULE_LAB_AUTHORIZATION_STORE;
  if(!actor||actor!==env.MELITURGOS_USER||!ID.test(grantId||'')||!ID.test(runId||'')||!SHA.test(candidateSha||'')||
    typeof repositoryDir!=='string'||!isAbsolute(repositoryDir)||typeof db?.prepare!=='function'||
    !env.DB||db===env.DB||typeof store?.get!=='function')fail('TRUST_NOT_CONFIGURED');
  const timeout=AbortSignal.timeout(60_000),signal=callerSignal?AbortSignal.any([callerSignal,timeout]):timeout;
  const ownerDb=env.DB;
  const guard=()=>{
    signal.throwIfAborted();
    if(env.MODULE_LAB_ADMISSION_DB!==db||env.MODULE_LAB_AUTHORIZATION_STORE!==store||env.DB!==ownerDb||
       env.MELITURGOS_USER!==actor)fail('TRUST_CHANGED');
  };
  const rowRead=()=>abortableRead(signal,()=>db.prepare(`SELECT r.grant_id,r.owner,r.module_id,r.source_sha,r.plan_sha256,r.proof_sha256,
    r.key_sha256,r.owner_control_sha256,g.candidate_digest,g.state
    FROM module_lab_admission_reservations r JOIN module_lab_generation_claims g ON g.grant_id=r.grant_id
    AND g.proof_sha256=r.proof_sha256 AND g.plan_sha256=r.plan_sha256 AND g.owner_control_sha256=r.owner_control_sha256
    WHERE r.grant_id=? AND r.owner=? AND r.status='RESERVED_PENDING_EXECUTION_GATE'
    AND g.state='GENERATED_UNVERIFIED'
    AND NOT EXISTS(SELECT 1 FROM module_lab_generation_revocations v WHERE v.grant_id=g.grant_id)`)
    .bind(grantId,actor).first());
  guard();const row=await rowRead();guard();
  if(!row||row.grant_id!==grantId||row.owner!==actor||!ID.test(row.module_id)||!SHA.test(row.source_sha)||
    candidateSha===row.source_sha||![row.plan_sha256,row.proof_sha256,row.key_sha256,row.owner_control_sha256,row.candidate_digest].every(x=>typeof x==='string'&&HEX.test(x)))
    fail('GENERATION_RECEIPT_REQUIRED');
  const planPath='module-lab/review-plan/v1/'+row.plan_sha256+'.json';
  const planBytes=await readRecord(store,planPath,signal),plan=parsePlan(planBytes,row);guard();
  const source=await commit(repositoryDir,row.source_sha,signal),candidate=await commit(repositoryDir,candidateSha,signal);guard();
  if(candidate.parents.length!==1||candidate.parents[0]!==row.source_sha)fail('PARENT_MISMATCH');
  const base=await tree(repositoryDir,source.tree,signal),after=await tree(repositoryDir,candidate.tree,signal);guard();
  if(base.size!==after.size)fail('DIFF_SCOPE_MISMATCH');
  const allowed=new Set(plan.changes.map(e=>pathKey(e.path)));
  const ancestors=new Set(plan.changes.flatMap(({path})=>path.split('/').slice(0,-1).map((_,i)=>pathKey(path.split('/').slice(0,i+1).join('/')))));
  for(const [key,a] of base){
    const b=after.get(key);
    if(!b||a.mode!==b.mode||a.type!==b.type)fail('DIFF_SCOPE_MISMATCH');
    if(a.sha!==b.sha&&!(a.type==='tree'?ancestors.has(key):allowed.has(key)&&a.type==='blob'&&['100644','100755'].includes(a.mode)))
      fail('DIFF_SCOPE_MISMATCH');
  }
  const files=[],changedPaths=[];let total=0;
  for(const entry of [...plan.changes,...plan.tests]){
    guard();
    const a=base.get(pathKey(entry.path)),b=after.get(pathKey(entry.path));
    if(!a||!b||a.type!=='blob'||!['100644','100755'].includes(a.mode)||a.sha!==entry.blob_sha)fail('PLAN_BLOB_MISMATCH');
    const original=await blob(repositoryDir,a.sha,signal),bytes=a.sha===b.sha?original:await blob(repositoryDir,b.sha,signal);
    total+=original.length+bytes.length;if(total>2*720000)fail('BLOB_BUDGET');
    if(plan.tests.includes(entry)){if(a.sha!==b.sha)fail('TEST_BLOB_CHANGED');}
    else{
      if(a.sha!==b.sha)changedPaths.push(entry.path);
      files.push({path:entry.path,base_blob_sha:entry.blob_sha,sha256:hash(bytes)});
    }
  }
  if(!changedPaths.length||hash(json({schema:'mel.module-lab.unverified-candidate/v1',grant_id:grantId,
    source_sha:row.source_sha,plan_sha256:row.plan_sha256,files}))!==row.candidate_digest)
    fail('CANDIDATE_DIGEST_MISMATCH');
  const latestPlan=await readRecord(store,planPath,signal),latest=await rowRead();guard();
  if(!latest||Object.keys(row).some(k=>row[k]!==latest[k])||!latestPlan.equals(planBytes))fail('EVIDENCE_CHANGED');
  const report={schema:'mel.module-lab.qualification-report/v1',stage:'provenance',candidate_sha:candidateSha,
    plan_sha256:row.plan_sha256,run_id:runId,status:'PASS',
    details:{parent_sha:row.source_sha,complete_diff:true,changed_paths:changedPaths}};
  const bytes=json(report);
  return {report,bytes,sha256:hash(bytes)};
}
