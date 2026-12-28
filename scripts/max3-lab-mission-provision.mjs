// Explicit, independently signed initialization of ONE new isolated DB.
// No listener, execution, installation, production credentials or replay.
// Caller must first qualify the worker's fixed private NTFS path and identity.
import {createHash,createPublicKey,randomBytes,verify} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {readPrivateInput} from './max3-lab-command-worker.mjs';
import {provisionLabCommandDatabase,openLabCommandDatabase,assertLabMissionDatabasePath} from './max3-lab-command-database.mjs';
import {labLaunchApprovalTranscript,verifyLabLaunchApproval} from './max3-lab-owner-approval.mjs';
import {prepareRoadmapTask} from '../src/max3/roadmap-task.js';
import {auditContractForTask} from '../src/max3/audit-edit-contracts.js';
import {GIT_ACTION,validLabGitPayload} from '../src/max3/lab-git-contract.js';
import {labSignerPin} from './max3-lab-git-signer.mjs';
import {fitsCoderPrompt} from '../src/max3/context-budget.js';
import {nativeAdmissionScope} from './max3-native-supervisor-admission.mjs';

export const LAB_MISSION_PROVISION_SCHEMA='mel.max3.lab-mission-provision/v1';
const fields=['schema','draft_sha256','launch_transcript_sha256','launch_signature','database_path','engine_version','local_compute_profile','remote_access_enabled','local_compute_enabled','expires_at'];
const hash=b=>createHash('sha256').update(b).digest('hex');
const hex=(s,n)=>typeof s==='string'&&s.length===n&&!/[^a-f0-9]/.test(s)&&!/^0+$/.test(s);
const exact=(v,keys)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const id=(s,p)=>typeof s==='string'&&new RegExp('^'+p+'-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$').test(s);
const fail=()=>{throw new Error('MAX3_LAB_PROVISION_REFUSED');};
export const labMissionProvisionTranscript=p=>Buffer.from(JSON.stringify(fields.map(k=>p[k])),'utf8');

export async function provisionApprovedLabMission(input){
 const keys=['databasePath','draft','launchApproval','provisionApproval','ownerPublicKeyPem','ownerPin','supervisorPin','transportPin'];
 if(!exact(input,keys))fail();
 const {databasePath,draft:d,launchApproval:a,provisionApproval:p,ownerPublicKeyPem,ownerPin,supervisorPin,transportPin}=input;
 if(typeof databasePath!=='string'||databasePath.length>1024||
   !exact(d,['schema','status','binding','source','job','task','command_id','session_id','plan_json','unsigned_approval','approval_transcript_sha256'])||
   d.schema!=='mel.max3.lab-mission-draft.v1'||d.status!=='UNSIGNED_REVIEW_ONLY'||
   !id(d.command_id,'lab-command')||!id(d.session_id,'lab-session')||!id(d.job?.id,'lab-job')||
   !exact(d.job,['id','requested_by','status','goal','optional_context'])||d.job.status!=='QUEUED'||d.job.requested_by!=='mel-autonomy'||
   !exact(d.source,['base_sha','path','blob_sha','sha256'])||!hex(d.source.base_sha,40)||!hex(d.source.blob_sha,40)||!hex(d.source.sha256,64)||
   typeof d.plan_json!=='string'||d.plan_json.length>32768||
   !exact(p,[...fields,'signature'])||p.schema!==LAB_MISSION_PROVISION_SCHEMA||p.database_path!==databasePath||
   p.draft_sha256!==hash(JSON.stringify(d))||p.launch_transcript_sha256!==d.approval_transcript_sha256||
   p.launch_transcript_sha256!==hash(labLaunchApprovalTranscript(a))||p.launch_signature!==a.signature||
   p.expires_at!==a.expires_at||p.local_compute_profile!=='performance'||p.remote_access_enabled!==true||p.local_compute_enabled!==true||
   typeof p.engine_version!=='string'||!/^1\.5\.(?:5[0-9]|[6-9][0-9]|[1-9][0-9]{2,})$/.test(p.engine_version)||!hex(p.signature,128))fail();
 if(Object.hasOwn(d.unsigned_approval,'signature')||hash(labLaunchApprovalTranscript(d.unsigned_approval))!==p.launch_transcript_sha256||
    d.unsigned_approval.command_id!==d.command_id||a.plan_sha256!==hash(d.plan_json))fail();
 const configuration={MEL_PERMISSION_OWNER_ID:a.owner_id,MELITURGOS_USER:a.owner_id,
   MEL_GITHUB_REPOSITORY:a.repository,MEL_GITHUB_BRANCH:a.base_ref,MAX3_MIMO_MODEL_DIGEST:a.model_digest};
 if(typeof a.owner_id!=='string'||!/^max3-lab-[a-z0-9-]{1,60}$/.test(a.owner_id))fail();
 const proof=verifyLabLaunchApproval({approval:a,binding:d.binding,configuration,supervisorPin,ownerPublicKeyPem,ownerPublicKeySha256:ownerPin,transportKeySha256:transportPin});
 const owner=createPublicKey(ownerPublicKeyPem);
 if(!verify(null,labMissionProvisionTranscript(p),owner,Buffer.from(p.signature,'hex'))||!proof.isLive())fail();
 const task=await prepareRoadmapTask({get:async id=>id===d.job.id?d.job:null},d.job.id);
 const contract=auditContractForTask(task);
 if(!contract||JSON.stringify(task)!==JSON.stringify(d.task)||contract.path!==d.source.path)fail();
 const plan=JSON.parse(d.plan_json),step=plan?.steps?.[0],payload=step?.payload;
 if(JSON.stringify(plan)!==d.plan_json||!exact(plan,['schema','owner_authorized','internal_executor','origin_engine','steps'])||
   plan.schema!=='mel.sovereignty.local-command/v1'||plan.owner_authorized!==true||plan.internal_executor!==true||plan.origin_engine!=='MAX3'||
   !Array.isArray(plan.steps)||plan.steps.length!==1||!exact(step,['id','action','payload'])||step.id!=='sovereignty-1'||payload?.max3_job_id!==d.job.id||payload.max3_base_sha!==d.source.base_sha||
   payload.max3_worker_sha!==d.binding.source_sha||payload.max3_roadmap_id!==task.roadmapId||
   payload.owner_inference_deadline_ms!==a.expires_at||a.expires_at-a.issued_at>120000||
   proof.scopeSha256!==nativeAdmissionScope(d.binding).toString('hex')||!proof.isLive())fail();
 assertLabMissionDatabasePath(databasePath,d.command_id);
 const git=step.action===GIT_ACTION;
 if(git){
   if(!await validLabGitPayload(payload)||payload.repository!==a.repository||payload.branch!==a.base_ref||
      payload.max3_signer_fingerprint!==await labSignerPin(databasePath))fail();
 }else if(step.action!=='sovereignty.ai.invoke'||
   !exact(payload,['max3_job_id','max3_base_sha','max3_worker_sha','max3_roadmap_id','model','model_digest','local_only','required_compute_profile','messages','temperature','max_tokens','owner_inference_deadline_ms'])||
   payload.model!=='mimo-v2.6:9b-q4_K_M'||payload.model_digest!==a.model_digest||
   payload.local_only!==true||payload.required_compute_profile!=='performance'||payload.temperature!==0||payload.max_tokens!==256||
   !Array.isArray(payload.messages)||payload.messages.length!==1||!exact(payload.messages[0],['role','content'])||
   payload.messages[0].role!=='user'||!fitsCoderPrompt(payload.messages[0].content,{scoped:true}))fail();
 const dbOptions={databasePath,labId:d.binding.lab_id,sourceSha:d.binding.source_sha};
 // This path is create-once; any prior DB (even HALTED) is refused.
 // Native ACL/identity and exact path qualification are separate prerequisites.
 await provisionLabCommandDatabase(dbOptions);
 const handle=await openLabCommandDatabase(dbOptions);
 try{
  if(!proof.isLive())fail();
  const now=Date.now(),device=d.binding.device_id,ownerId=a.owner_id;
  // Random unissued binding digest, NOT a bearer/production credential.
  const unissuedHash=hash(randomBytes(32));
  const provisionHash=hash(labMissionProvisionTranscript(p));
  const authId='lab-provision-'+provisionHash;
  // Capabilities/version are owner-approved expected candidate contracts.
  // Never claim a measurement, heartbeat or physical model availability.
  const metadata={remote_access_enabled:true,local_compute_enabled:true,local_compute_profile:'performance',engine_version:p.engine_version,
    engine_heartbeat_at:0,local_only_ollama_contract:'v1',local_only_model_digest_contract:'v1',max2_observed_cpu_guard_contract:'v3'};
  const assignment={owner:ownerId,device_id:device,repository:a.repository,base_ref:a.base_ref,job_created_at:now,
    authorization_id:authId,owner_control_version:1,task};
  const receipt={command_id:d.command_id,device_id:device,session_id:d.session_id,plan_sha256:a.plan_sha256,deadline_at:a.expires_at};
  const db=handle.db;
  const stmt=(sql,...args)=>db.prepare(sql).bind(...args);
  const rows=[
   stmt("INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES('mel-autonomy-control',?,'MAX_AUTONOMY',?)",now,JSON.stringify({max_autonomy:true,paused:false,owner_control_version:1,launch_approved_sha:d.binding.source_sha})),
   stmt("INSERT INTO computer_devices(id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at,metadata) VALUES(?,?,'LAB','windows','[]','[]',0,?,0,?)",device,unissuedHash,now,JSON.stringify(metadata)),
   stmt("INSERT INTO permission_device_bindings(device_id,owner_id,token_hash,created_at,revoked_at) VALUES(?,?,?,?,NULL)",device,ownerId,unissuedHash,now),
   stmt("INSERT INTO max3_authorizations VALUES(?,?,?,?,?,?,'ACTIVE',?)",ownerId,authId,device,a.repository,a.base_ref,JSON.stringify({[task.roadmapId]:task.contractRevision}),now),
   stmt("INSERT INTO dev_jobs(id,created_at,updated_at,status,requested_by,goal,optional_context,files_json,tests_json,result_json,approval_status) VALUES(?,?,?,'MAX3_ASSIGNED','mel-autonomy',?,?,'[]','[]',?,'PENDING')",
     d.job.id,now,now,d.job.goal,JSON.stringify(d.job.optional_context),JSON.stringify({max3_assignment:assignment,
       ...(git?{max3_git:receipt,max3_coder_result:{proposal:payload.proposal,source:'owner-reviewed-draft',draft_sha256:p.draft_sha256}}:{max3_coder:receipt}),lab_provision_sha256:provisionHash})),
   stmt("INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES(?,?,?,?,'PENDING',?)",d.command_id,device,d.session_id,d.plan_json,now),
   stmt("INSERT INTO max3_lab_command_admission VALUES(1,?,?,?,?,?,?,1,?)",d.binding.lab_id,d.binding.pairing_id,device,d.binding.source_sha,d.binding.key_id,ownerId,a.expires_at)
  ];
  if(!proof.isLive())fail();
  const results=await db.batch(rows);
  if(!Array.isArray(results)||results.length!==rows.length||results.some(r=>r?.success!==true||r?.meta?.changes!==1)||!proof.isLive())fail();
  return Object.freeze({schema:'mel.max3.lab-mission-provision-receipt.v1',status:'PENDING_NATIVE_ADMISSION',command_id:d.command_id,
    plan_sha256:a.plan_sha256,provision_sha256:provisionHash,expires_at:a.expires_at});
 }finally{handle.close();}
}

// Separate pinned public manifest over the same private stdin transport as
// the worker. The caller must be the qualified Windows launcher, not a
// production API. No secret is forwarded to the database or output.
export function validatePinnedLabProvisionInput(input){
 if(!exact(input,['manifestBytes','manifestSha256','ownerPublicKeySha256','supervisorPublicKeySha256','secret'])||
   !Buffer.isBuffer(input.manifestBytes)||!input.manifestBytes.length||input.manifestBytes.length>32768||
   !hex(input.manifestSha256,64)||hash(input.manifestBytes)!==input.manifestSha256||
   !hex(input.ownerPublicKeySha256,64)||!hex(input.supervisorPublicKeySha256,64)||!hex(input.secret,64))fail();
 const m=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(input.manifestBytes));
 if(!exact(m,['schema','databasePath','draft','launchApproval','provisionApproval','ownerPublicKeyPem','supervisorPublicKeyPem'])||
   m.schema!=='mel.max3.lab-worker-provision.v1'||typeof m.databasePath!=='string')fail();
 const key=createPublicKey(m.supervisorPublicKeyPem);
 if(key.asymmetricKeyType!=='rsa'||key.asymmetricKeyDetails?.modulusLength!==3072||
   hash(key.export({type:'spki',format:'der'}))!==input.supervisorPublicKeySha256)fail();
 const secret=Buffer.from(input.secret,'hex');
 let transportPin;
 try{transportPin=hash(secret);}finally{secret.fill(0);}
 if(m.launchApproval?.transport_key_sha256!==transportPin||m.launchApproval?.owner_public_key_sha256!==input.ownerPublicKeySha256||
   m.launchApproval?.supervisor_public_key_sha256!==input.supervisorPublicKeySha256)fail();
 return {databasePath:m.databasePath,draft:m.draft,launchApproval:m.launchApproval,provisionApproval:m.provisionApproval,
   ownerPublicKeyPem:m.ownerPublicKeyPem,ownerPin:input.ownerPublicKeySha256,supervisorPin:input.supervisorPublicKeySha256,transportPin};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 (async()=>{
  if(process.platform!=='win32')fail();
  const a=process.argv.slice(2);
  if(a.length!==6||a[0]!=='--manifest-sha256'||a[2]!=='--owner-pin'||a[4]!=='--supervisor-pin'||![a[1],a[3],a[5]].every(x=>hex(x,64)))fail();
  const input=await readPrivateInput();
  try{
   const output=await provisionApprovedLabMission(validatePinnedLabProvisionInput({...input,manifestSha256:a[1],ownerPublicKeySha256:a[3],supervisorPublicKeySha256:a[5]}));
   process.stdout.write(JSON.stringify(output)+'\n');
  }finally{input.manifestBytes.fill(0);input.secret=null;}
 })().catch(()=>{process.exitCode=2;process.stderr.write('MAX3_LAB_PROVISION_REFUSED\n');});
}
