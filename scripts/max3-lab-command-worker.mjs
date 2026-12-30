// One-shot worker entry. Public pinned manifest over a private stdin channel;
// the transport secret is never an argument, environment variable or log.
// No creation of a DB, owner key, approval, command, or production fallback.
import {createHash,randomBytes} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {createAuthenticatedNativeLabCommandListener} from './max3-lab-command-server.mjs';
import {openLabCommandDatabase} from './max3-lab-command-database.mjs';
import {verifyLabLaunchApproval} from './max3-lab-owner-approval.mjs';
import {GIT_ACTION} from '../src/max3/lab-git-contract.js';
import {labCommit} from './max3-lab-git-signer.mjs';
import {evaluateOptionalAiResultProof} from '../src/devices/companion-compute-admission.js';

const MAX_MANIFEST=32768,MAX_INPUT=65536;
const hex=(s,n)=>typeof s==='string'&&s.length===n&&!/[^a-f0-9]/.test(s)&&!/^0+$/.test(s);
const hash=b=>createHash('sha256').update(b).digest('hex');
const exact=(v,keys)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const fail=code=>{throw new Error('MAX3_LAB_WORKER_'+code);};

export function validatePinnedLabWorkerInput(input){
 if(!exact(input,['manifestBytes','manifestSha256','ownerPublicKeySha256','supervisorPublicKeySha256','secret'])||
   !Buffer.isBuffer(input.manifestBytes)||input.manifestBytes.length===0||input.manifestBytes.length>MAX_MANIFEST||
   !hex(input.manifestSha256,64)||hash(input.manifestBytes)!==input.manifestSha256||
   !hex(input.ownerPublicKeySha256,64)||!hex(input.supervisorPublicKeySha256,64)||!hex(input.secret,64))fail('INPUT_REFUSED');
 const m=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(input.manifestBytes));
 if(!exact(m,['schema','binding','databasePath','approval','ownerPublicKeyPem','supervisorPublicKeyPem'])||
   m.schema!=='mel.max3.lab-worker-launch.v1'||typeof m.databasePath!=='string'||
   !m.approval||!/^max3-lab-[a-z0-9-]{1,60}$/.test(m.approval.owner_id))fail('MANIFEST_REFUSED');
 // Derive only lab configuration from the owner-signed fields. Never read or
 // accept generic environment, OAuth, GitHub or production passwords/tokens.
 const configuration=Object.freeze({
   MEL_PERMISSION_OWNER_ID:m.approval.owner_id,MELITURGOS_USER:m.approval.owner_id,
   MELITURGOS_PASSWORD:randomBytes(32).toString('hex'),MEL_AUTONOMY_ENGINE:'MAX3_ONLY',
   MAX3_ASSIGNMENT_ENABLED:'true',MAX3_CODER_ENABLED:'true',MAX3_MIMO_MODEL_DIGEST:m.approval.model_digest,
   MEL_GITHUB_REPOSITORY:m.approval.repository,MEL_GITHUB_BRANCH:m.approval.base_ref
 });
 const transportKey=Buffer.from(input.secret,'hex');
 let transportKeySha256;
 try{transportKeySha256=hash(transportKey);}finally{transportKey.fill(0);}
 const proof=verifyLabLaunchApproval({approval:m.approval,binding:m.binding,configuration,
   supervisorPin:input.supervisorPublicKeySha256,ownerPublicKeyPem:m.ownerPublicKeyPem,
   ownerPublicKeySha256:input.ownerPublicKeySha256,transportKeySha256});
 return {binding:Object.freeze({...m.binding}),databasePath:m.databasePath,configuration,
   approval:Object.freeze({...m.approval}),proof,ownerPublicKeyPem:m.ownerPublicKeyPem,
   ownerPublicKeySha256:input.ownerPublicKeySha256,publicKeyPem:m.supervisorPublicKeyPem,
   publicKeySha256:input.supervisorPublicKeySha256,secret:input.secret};
}

export async function createPinnedLabCommandWorker(input){
 const {proof,...options}=validatePinnedLabWorkerInput(input);
 const listener=await createAuthenticatedNativeLabCommandListener(options);
 let startedSuccessfully=false;
 async function start(){await listener.start();startedSuccessfully=true;}
 // Read terminal evidence only after the actual listener has closed its
 // persistent DB. The receipt is about the database, not engine STOP or ACK.
 async function receipt(){
   if(await listener.whenStopped()!==true)fail('STOP_UNCONFIRMED');
   if(!startedSuccessfully)fail('TERMINAL_UNCONFIRMED');
   const {binding,databasePath}=options;
   const db=await openLabCommandDatabase({databasePath,labId:binding.lab_id,sourceSha:binding.source_sha});
   try{
     const row=await db.db.prepare(`SELECT c.id,c.device_id,c.plan_json,c.status,c.result_json,c.error_code,c.claimed_at,c.finished_at,
       a.approval_sha256,a.plan_sha256,a.expires_at FROM computer_commands c
       JOIN max3_lab_launch_approvals a ON a.command_id=c.id
       WHERE c.id=? AND c.device_id=? AND a.approval_sha256=? AND a.nonce=?`)
       .bind(proof.commandId,binding.device_id,proof.id,proof.nonce).first();
     if(!row||row.status!=='SUCCEEDED'||row.error_code!==null||row.plan_sha256!==proof.planSha256||
       typeof row.plan_json!=='string'||hash(row.plan_json)!==proof.planSha256||
       row.expires_at!==proof.expiresAt||!Number.isSafeInteger(row.claimed_at)||
       !Number.isSafeInteger(row.finished_at)||row.claimed_at<options.approval.issued_at||
       row.finished_at<row.claimed_at||row.finished_at>=proof.expiresAt||typeof row.result_json!=='string')fail('TERMINAL_UNCONFIRMED');
     const plan=JSON.parse(row.plan_json), result=JSON.parse(row.result_json);
     if(plan.schema!=='mel.sovereignty.local-command/v1'||plan.origin_engine!=='MAX3'||
       plan.internal_executor!==true||plan.owner_authorized!==true||!Array.isArray(plan.steps)||plan.steps.length!==1||
       plan.steps[0]?.payload?.max3_worker_sha!==binding.source_sha)fail('TERMINAL_UNCONFIRMED');
     const step=plan.steps[0];
     if(step.action===GIT_ACTION){
       if(step.payload.owner_inference_deadline_ms!==proof.expiresAt||step.payload.repository!==options.approval.repository||
          step.payload.branch!==options.approval.base_ref)fail('TERMINAL_UNCONFIRMED');
       await labCommit({databasePath,id:row.id,p:step.payload,result,verifyOnly:true});
     }else if(plan.steps[0]?.action!=='sovereignty.ai.invoke'||plan.steps[0]?.payload?.local_only!==true||
       plan.steps[0]?.payload?.model_digest!==options.approval.model_digest||
       plan.steps[0]?.payload?.max3_worker_sha!==binding.source_sha||
       !Number.isSafeInteger(plan.steps?.[0]?.payload?.owner_inference_deadline_ms)||
       row.finished_at>plan.steps[0].payload.owner_inference_deadline_ms||
       !evaluateOptionalAiResultProof({plan,result}).ok)fail('TERMINAL_UNCONFIRMED');
     return Object.freeze({schema:'mel.max3.lab-worker-database-receipt.v1',command_id:row.id,
       status:'SUCCEEDED',source_sha:binding.source_sha,approval_sha256:proof.id,
       plan_sha256:proof.planSha256,result_sha256:hash(row.result_json),finished_at:row.finished_at});
   }finally{db.close();}
 }
 return Object.freeze({start,stop:listener.stop,whenStopped:listener.whenStopped,receipt,expiresAt:proof.expiresAt});
}

export async function readPrivateInput(){
 if(process.stdin.isTTY)fail('PIPE_REQUIRED');
 const chunks=[];let total=0;
 const timer=setTimeout(()=>process.stdin.destroy(new Error('MAX3_LAB_WORKER_INPUT_TIMEOUT')),5000);
 try{
   for await(const source of process.stdin){
     const chunk=Buffer.from(source);
     chunks.push(chunk);total+=chunk.length;
     if(total>MAX_INPUT)fail('INPUT_REFUSED');
   }
   const input=Buffer.concat(chunks,total);
   try{
     const e=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(input));
     if(!exact(e,['manifest_base64','transport_secret'])||typeof e.manifest_base64!=='string'||
       e.manifest_base64.length>Math.ceil(MAX_MANIFEST/3)*4||!hex(e.transport_secret,64))fail('INPUT_REFUSED');
     const manifestBytes=Buffer.from(e.manifest_base64,'base64');
     if(manifestBytes.toString('base64')!==e.manifest_base64)fail('INPUT_REFUSED');
     return {manifestBytes,secret:e.transport_secret};
   }finally{input.fill(0);}
 }finally{clearTimeout(timer);for(const chunk of chunks)chunk.fill(0);}
}
async function main(){
 if(process.platform!=='win32')fail('WINDOWS_REQUIRED');
 const a=process.argv.slice(2);
 if(a.length!==6||a[0]!=='--manifest-sha256'||a[2]!=='--owner-pin'||a[4]!=='--supervisor-pin'||
    ![a[1],a[3],a[5]].every(x=>hex(x,64)))fail('ARGUMENT_REFUSED');
 const input=await readPrivateInput();
 let worker,timer,interrupted=false;
 const interrupt=()=>{interrupted=true;void worker?.stop().catch(()=>{});};
 try{
   worker=await createPinnedLabCommandWorker({...input,manifestSha256:a[1],ownerPublicKeySha256:a[3],supervisorPublicKeySha256:a[5]});
   process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);
   timer=setTimeout(()=>{void worker.stop().catch(()=>{});},Math.max(1,worker.expiresAt-Date.now()));
   await worker.start();
   if(await worker.whenStopped()!==true||interrupted)fail('STOP_UNCONFIRMED');
   const receipt=await worker.receipt();
   if(interrupted)fail('INTERRUPTED');
   process.stdout.write(JSON.stringify(receipt)+'\n');
 }finally{
   clearTimeout(timer);
   process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);
   input.manifestBytes.fill(0);input.secret=null;
   if(worker)await worker.stop();
 }
}

// Never echo an exception message (which could contain private input).
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 main().catch(()=>{process.exitCode=2;process.stderr.write('MAX3_LAB_WORKER_REFUSED\n');});
}
