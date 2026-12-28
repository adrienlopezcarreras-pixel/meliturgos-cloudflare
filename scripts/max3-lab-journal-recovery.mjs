// Offline evidence only. No listener, inference, consent, DB writes or journal
// cleanup. The expired launch approval is checked as historical evidence,
// never accepted by a live mission or used to re-authorize it.
import {createHash,createPublicKey,verify} from 'node:crypto';
import {createRequire} from 'node:module';
import {lstatSync,readFileSync,realpathSync} from 'node:fs';
import {resolve,dirname,basename,isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';

const fail=()=>{throw new Error('MAX3_LAB_RECOVERY_EVIDENCE_REFUSED');};
const hash=x=>createHash('sha256').update(x).digest('hex');
const hex=(x,n)=>typeof x==='string'&&x.length===n&&!/[^a-f0-9]/.test(x)&&!/^[0]+$/.test(x);
const exact=(x,fields)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===fields.length&&fields.every(k=>Object.hasOwn(x,k));
const id=x=>typeof x==='string'&&/^[A-Za-z0-9._~-]{1,128}$/.test(x);
const samePath=(x,y)=>process.platform==='win32'?x.toLowerCase()===y.toLowerCase():x===y;
const integer=x=>Number.isSafeInteger(x)&&x>0;
const ERROR='SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED';
const launchFields=['schema','scope_sha256','supervisor_public_key_sha256','owner_public_key_sha256','owner_id',
 'repository','base_ref','model_digest','transport_key_sha256','command_id','plan_sha256','nonce','issued_at','expires_at','signature'];
const evidenceFields=['schema','operation','status','database_sha256','scope_sha256','approval_sha256','owner_public_key_sha256',
 'command_id','device_id','source_sha','model_digest','plan_sha256','error_code','claimed_at','finished_at','launch_expires_at'];
const recoveryFields=[...evidenceFields,'lab_sid','worker_sid','production_sid','intent_sha256','result_sha256','nonce','issued_at','expires_at'];
const sid=x=>typeof x==='string'&&/^S-1-5-21-(?:[0-9]+-){3}[0-9]+$/.test(x);
const publicKey=(pem,pin)=>{
 if(typeof pem!=='string'||pem.length>1024||!pem.startsWith('-----BEGIN PUBLIC KEY-----')||!hex(pin,64))fail();
 const key=createPublicKey(pem);
 if(key.asymmetricKeyType!=='ed25519'||hash(key.export({format:'der',type:'spki'}))!==pin)fail();
 return key;
};
const signatureValid=(key,transcript,signature)=>hex(signature,128)&&verify(null,transcript,key,Buffer.from(signature,'hex'));

function snapshot(path){
 if(!isAbsolute(path)||resolve(path)!==path||basename(dirname(path))!=='worker'||
   basename(dirname(dirname(path)))!=='MEL-Max3-Lab')fail();
 for(let p=dirname(path);;p=dirname(p)){
  if(!lstatSync(p).isDirectory()||!samePath(realpathSync.native(p),p))fail();
  if(dirname(p)===p)break;
 }
 for(const s of ['-journal','-wal','-shm']){
  try{lstatSync(path+s);fail();}catch(e){if(e.code!=='ENOENT')throw e;}
 }
 const info=lstatSync(path,{bigint:true});
 if(!info.isFile()||info.nlink!==1n||info.size<100n||info.size>67108864n||!samePath(realpathSync.native(path),path))fail();
 const bytes=readFileSync(path);
 if(bytes.length!==Number(info.size)||!bytes.subarray(0,16).equals(Buffer.from('SQLite format 3\0'))||bytes[18]!==1||bytes[19]!==1)fail();
 return {sha:hash(bytes),dev:info.dev,ino:info.ino};
}

// Caller: the isolated, ACL-qualified worker after the native job and its
// listener have stopped. The exact DB and original signed launch are needed.
// Only this known CPU failure with an empty result is eligible.
export function readTerminalFailureEvidence({databasePath,binding,approval,ownerPublicKeyPem,ownerPin,now=Date.now()}={}){
 const a=approval;
 const keys=['lab_id','pairing_id','device_id','source_sha','key_id'];
 if(!exact(binding,keys)||!hex(binding.lab_id,64)||!hex(binding.pairing_id,32)||
   typeof binding.device_id!=='string'||!/^max3-lab-[a-z0-9-]{1,71}$/.test(binding.device_id)||
   !hex(binding.source_sha,40)||!hex(binding.key_id,32))fail();
 const scope=hash(JSON.stringify(['mel.max3.native-admission/v1',...keys.map(k=>binding[k])]));
 if(!exact(a,launchFields)||a.schema!=='mel.max3.lab-launch-approval/v1'||a.scope_sha256!==scope||
  a.owner_public_key_sha256!==ownerPin||!hex(a.supervisor_public_key_sha256,64)||!hex(a.transport_key_sha256,64)||
  !hex(a.model_digest,64)||!hex(a.plan_sha256,64)||!hex(a.nonce,64)||!id(a.command_id)||
  typeof a.owner_id!=='string'||!/^max3-lab-[a-z0-9-]{1,60}$/.test(a.owner_id)||
  typeof a.repository!=='string'||typeof a.base_ref!=='string'||!integer(a.issued_at)||!integer(a.expires_at)||
  a.expires_at<=a.issued_at||a.expires_at-a.issued_at>180000||!integer(now)||now<=a.expires_at)fail();
 const transcript=Buffer.from(JSON.stringify(launchFields.slice(0,-1).map(k=>a[k])),'utf8');
 if(!signatureValid(publicKey(ownerPublicKeyPem,ownerPin),transcript,a.signature))fail();
 if(basename(databasePath)!=='max3-lab-command-'+hash(a.command_id.toLowerCase())+'.sqlite')fail();
 const pre=snapshot(databasePath);
 // SQLite is only loaded by the worker evidence path. Verification of
 // the archive approval is crypto-only (no SQLite warning or DB access).
 const {DatabaseSync}=createRequire(import.meta.url)('node:sqlite');
 const db=new DatabaseSync(databasePath,{readOnly:true,enableForeignKeyConstraints:true,allowExtension:false});
 let result;
 try{
  db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;');
  if(db.prepare('PRAGMA journal_mode').get().journal_mode!=='delete'||db.prepare('PRAGMA quick_check').all().some(x=>x.quick_check!=='ok'))fail();
  const marker=db.prepare('SELECT * FROM max3_lab_database_identity').all();
  const admission=db.prepare('SELECT * FROM max3_lab_command_admission').all();
  const approved=db.prepare('SELECT * FROM max3_lab_launch_approvals').all();
  const commands=db.prepare('SELECT * FROM computer_commands').all();
  if(marker.length!==1||admission.length!==1||approved.length!==1||commands.length!==1)fail();
  const [m]=marker,[g]=admission,[l]=approved,[c]=commands;
  if(m.singleton!==1||m.scope!=='MAX3_LAB_COMMAND_ONLY'||m.lab_id!==binding.lab_id||m.source_sha!==binding.source_sha||
    g.singleton!==1||g.lab_id!==binding.lab_id||g.pairing_id!==binding.pairing_id||g.device_id!==binding.device_id||
    g.source_sha!==binding.source_sha||g.key_id!==binding.key_id||g.owner_id!==a.owner_id||
    !integer(g.expires_at)||g.expires_at>now||
    l.nonce!==a.nonce||l.approval_sha256!==hash(transcript)||l.command_id!==a.command_id||l.plan_sha256!==a.plan_sha256||l.expires_at!==a.expires_at||
    c.id!==a.command_id||c.device_id!==binding.device_id||c.status!=='FAILED'||c.error_code!==ERROR||
    !integer(c.claimed_at)||!integer(c.finished_at)||c.claimed_at<a.issued_at||c.finished_at<c.claimed_at||c.finished_at>a.expires_at||
    typeof c.plan_json!=='string'||hash(c.plan_json)!==a.plan_sha256||c.result_json!=='{"outputs":[]}')fail();
  const p=JSON.parse(c.plan_json),s=p.steps?.[0],v=s?.payload;
  if(p.schema!=='mel.sovereignty.local-command/v1'||p.origin_engine!=='MAX3'||p.internal_executor!==true||p.owner_authorized!==true||
    !Array.isArray(p.steps)||p.steps.length!==1||s.action!=='sovereignty.ai.invoke'||v?.max3_worker_sha!==binding.source_sha||
    v.model_digest!==a.model_digest||v.local_only!==true||v.owner_inference_deadline_ms!==a.expires_at)fail();
  result={schema:'mel.max3.lab-journal-recovery.v1',operation:'ARCHIVE_FAILED_JOURNAL_ONLY',status:'FAILED',
    database_sha256:pre.sha,scope_sha256:scope,approval_sha256:hash(transcript),owner_public_key_sha256:ownerPin,
    command_id:c.id,device_id:c.device_id,source_sha:binding.source_sha,model_digest:a.model_digest,plan_sha256:a.plan_sha256,
    error_code:ERROR,claimed_at:c.claimed_at,finished_at:c.finished_at,launch_expires_at:a.expires_at};
 }finally{db.close();}
 const post=snapshot(databasePath);
 if(post.sha!==pre.sha||post.dev!==pre.dev||post.ino!==pre.ino)fail();
 return Object.freeze(result);
}

export const recoveryTranscript=a=>Buffer.from(JSON.stringify(recoveryFields.map(k=>a[k])),'utf8');

// This checks the separate, short-lived owner authorization for archival
// only. The caller must independently verify its local identity, consent
// and exact encrypted records; this verifier performs no filesystem writes.
export function verifyJournalRecoveryApproval({approval:a,ownerPublicKeyPem,ownerPin,now=Date.now()}={}){
 if(!exact(a,[...recoveryFields,'signature'])||a.schema!=='mel.max3.lab-journal-recovery.v1'||
  a.operation!=='ARCHIVE_FAILED_JOURNAL_ONLY'||a.status!=='FAILED'||a.error_code!==ERROR||a.owner_public_key_sha256!==ownerPin||
  !['database_sha256','scope_sha256','approval_sha256','model_digest','plan_sha256','intent_sha256','result_sha256','nonce'].every(k=>hex(a[k],64))||
  !hex(a.source_sha,40)||!id(a.command_id)||typeof a.device_id!=='string'||!/^max3-lab-[a-z0-9-]{1,71}$/.test(a.device_id)||
  ![a.lab_sid,a.worker_sid,a.production_sid].every(sid)||new Set([a.lab_sid,a.worker_sid,a.production_sid]).size!==3||
  ![a.claimed_at,a.finished_at,a.launch_expires_at,a.issued_at,a.expires_at,now].every(integer)||
  a.claimed_at>a.finished_at||a.finished_at>a.launch_expires_at||a.launch_expires_at>=a.issued_at||
  a.issued_at>now||a.expires_at<=now||a.expires_at-a.issued_at>300000)fail();
 const t=recoveryTranscript(a);
 if(!signatureValid(publicKey(ownerPublicKeyPem,ownerPin),t,a.signature))fail();
 return Object.freeze({...a,transcript_sha256:hash(t)});
}

// Standalone entry: all dependencies are Node builtins, so the isolated
// caller can pin this exact single script and the Node image. No passphrase
// or transport secret is accepted. No sign operation exists.
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 try{
  const args=process.argv.slice(2);
  if(args.length!==2||!hex(args[1],64)||!['--verify-approval','--read-terminal'].includes(args[0]))fail();
  const raw=readFileSync(0);
  if(raw.length<1||raw.length>65536)fail();
  const input=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
  const ownerPin=args[1];
  let out;
  if(args[0]==='--verify-approval'){
   if(!exact(input,['approval','ownerPublicKeyPem']))fail();
   out=verifyJournalRecoveryApproval({...input,ownerPin});
  }else{
   if(!exact(input,['databasePath','binding','approval','ownerPublicKeyPem']))fail();
   out=readTerminalFailureEvidence({...input,ownerPin});
  }
  process.stdout.write(JSON.stringify(out)+'\n');
 }catch{process.stderr.write('MAX3_LAB_RECOVERY_EVIDENCE_REFUSED\n');process.exitCode=2;}
}
