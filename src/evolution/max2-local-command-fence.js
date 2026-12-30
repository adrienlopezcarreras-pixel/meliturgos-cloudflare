import {councilIndex,localCritique} from './max2-validation-council.js';
import {authorizedPackage} from './max2-candidate-qualification.js';
// Read-only admission and atomic claim fence for pinned MAX2 Ollama commands.
// Generic/unpinned Companion commands retain their existing admission policy.
// A candidate receipt is not a grant; a queued command cannot survive owner
// revocation, lease loss, candidate changes or a local opt-out.
import {normalizeMax2OwnerCutover,readMax2OwnerCutover,max2OwnerCutoverFromRow} from './max2-owner-cutover.js';
import {AUTONOMY_RUNTIME_LEASE_KEY} from './autonomy-runtime-lease.js';
import {verifyMax2AutonomyLeaseFence,validMax2LeaseRows} from './max2-runtime-lease-fence.js';
import {SINGLE_FLIGHT_AUTONOMY_JOB_SQL} from './provider-exhaustion-rotation.js';
import {MAINTENANCE_FENCE_ID} from '../maintenance/maintenance-gate.js';
import {planSha256} from '../portability/atomic-dispatch.mjs';
import {verifyWorkDag} from '../work/work-dag.js';
import {readMax2LocalTeacherCommandClaimFence} from './max2-local-teacher-command-fence.js';
import {createMax2LocalOperation} from './max2-local-step.js';
import {isMax2Profile, evaluateQueuedOptionalComputeClaim,isTransientPinnedLocalAiClaimDelay} from '../devices/companion-compute-admission.js';
import {max2LegacyExecutionRetired} from './max2-retirement.js';

import {MAX2_DEVICE_NOW_SQL as NOW_SQL,commandLeaseSql,pinnedDeviceQuery,readMax2PinnedDevice,runningHeartbeatValid,MAX2_RUNNING_BEAT_SQL} from './max2-running-heartbeat.js';
const reject=(code='MAX2_LOCAL_COMMAND_AUTHORITY_REQUIRED')=>({ok:false,code,sql:'',bindings:[]});
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_.:-]{1,180}$/.test(v);
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);

// The native control request times out after five seconds. Read all five
// dependencies in one D1 transaction, with the job selected by the same
// single-flight SQL as the final check. No positive snapshot is cached.
async function runningSnapshot(db,deviceId){
 const state='SELECT status,last_seen,metadata_json FROM dev_bridge_state WHERE bridge_id=?';
 const rows=await db.batch([
  db.prepare('SELECT id,status,requested_by,goal,updated_at,optional_context,plan_json,result_json FROM dev_jobs WHERE id=('+SINGLE_FLIGHT_AUTONOMY_JOB_SQL+')'),
  db.prepare(state).bind('mel-autonomy-control'),
  db.prepare(state).bind(AUTONOMY_RUNTIME_LEASE_KEY),
  db.prepare('SELECT status FROM dev_bridge_state WHERE bridge_id=?').bind(MAINTENANCE_FENCE_ID),
  pinnedDeviceQuery(db,deviceId),
 ]);
 if(rows.length!==5||rows.some((r,i)=>r.success===false||!Array.isArray(r.results)||
    r.results.length>1||(i!==3&&r.results.length!==1)))throw Error('MAX2_CONTROL_SNAPSHOT_INCOMPLETE');
 const [raw,control,lease,maintenance,device]=rows.map(r=>r.results[0]);
 return {raw,control,lease,maintenance,device};
}

export function isMax2PinnedCommand(plan){
 return plan?.origin_engine!=='MAX3'&&Array.isArray(plan?.steps)&&plan.steps.some(s=>s?.action==='sovereignty.ai.invoke'&&
  s.payload&&Object.hasOwn(s.payload,'model_digest'));
}

export async function readMax2LocalCommandClaimFence({env,row,plan,now=Date.now(),mode='claim'}={}){
 if(plan?.origin_engine==='MAX3')return reject('MAX2_COMMAND_ENGINE_MISMATCH');
 if(!isMax2PinnedCommand(plan))return {ok:true,required:false,sql:'',bindings:[]};
 try{
  if(!['claim','running'].includes(mode))return reject();
  if(mode==='claim'&&max2LegacyExecutionRetired(env))return reject('MAX2_RETIRED');
  const db=env?.DB;
  if(!db?.prepare||env.MEL_MAX2_RUNTIME_ENABLED!=='true'||env.MEL_MAX2_LOCAL_RUNTIME_ENABLED!=='true')
   return reject('MAX2_LOCAL_RUNTIME_DISABLED');
  const step=plan.steps[0],p=step?.payload;
  if(plan.schema!=='mel.sovereignty.local-command/v1'||plan.owner_authorized!==true||
     plan.internal_executor!==true||plan.steps.length!==1||step.action!=='sovereignty.ai.invoke'||
     p.local_only!==true||!isMax2Profile(p.required_compute_profile)||!digest(p.model_digest)||
     !id(row?.id)||!id(row?.device_id)||!id(row?.session_id)||typeof row.plan_json!=='string'||
     JSON.stringify(JSON.parse(row.plan_json))!==JSON.stringify(plan)||
     !Number.isSafeInteger(p.owner_inference_deadline_ms)||p.owner_inference_deadline_ms<=now)
   return reject('MAX2_LOCAL_COMMAND_INVALID');
  // A preliminary local Teacher verdict precedes, and cannot require, an implementation cutover.
  const live=mode==='running'&&typeof db.batch==='function'?await runningSnapshot(db,row.device_id):null;
  const teacher=await readMax2LocalTeacherCommandClaimFence({env,row,plan,now,mode,live});
  if(teacher.matched)return teacher;
  const control=live?live.control:await db.prepare('SELECT status,last_seen,metadata_json FROM dev_bridge_state WHERE bridge_id=?')
   .bind('mel-autonomy-control').first();
  const g=normalizeMax2OwnerCutover(JSON.parse(control?.metadata_json||'{}').max2_cutover);
  if(!g||g.executionPolicy!=='LOCAL_ONLY')return reject();
  if(g.repairRevisionDigest!==undefined&&env.MEL_MAX2_REPAIR_RUNTIME_ENABLED!=='true')return reject('MAX2_REPAIR_RUNTIME_DISABLED');
  const worker=String(env.MEL_DEPLOYED_GIT_SHA||(typeof MEL_DEPLOYED_GIT_SHA!=='undefined'?MEL_DEPLOYED_GIT_SHA:'')).toLowerCase();
  if(worker!==g.workerSha)return reject();
  const raw=live?live.raw:await db.prepare('SELECT id,status,requested_by,updated_at,result_json FROM dev_jobs WHERE id=?').bind(g.jobId).first();
  if(!raw||raw.id!==g.jobId||!['TEACHER_APPROVED','REPAIR_REQUIRED'].includes(raw.status)||typeof raw.result_json!=='string')return reject();
  const j=JSON.parse(raw.result_json),job={...raw,result_json:j};
  if(j.max2_owner_action_request!=null)return reject('MAX2_OWNER_ACTION_REQUESTED');
  const auth=live?await max2OwnerCutoverFromRow(control,job,{now,required:true}):
   await readMax2OwnerCutover(db,job,{now,required:true});
  if(!auth.allowed||JSON.stringify(auth.grant)!==JSON.stringify(g)||
     auth.controlRow.status!==control.status||auth.controlRow.last_seen!==control.last_seen||
     auth.controlRow.metadata_json!==control.metadata_json)return reject();
  if(g.localPublication===true&&!await authorizedPackage(env,auth,job,now))return reject('MAX2_LOCAL_PUBLICATION_DISABLED');
  const council=raw.status==='REPAIR_REQUIRED';
  const records=council?j.max2_council_journal:j.max2_local_journal;
  if(!Array.isArray(records)||records.length>32)return reject();
  const matches=records.filter(x=>x?.commandId===row.id);
  if(matches.length!==1)return reject();
  const record=matches[0];
  if(record.schema!=='mel.max2.local-receipt/v1'||record.deviceId!==row.device_id||
     record.sessionId!==row.session_id||record.planDigest!==await planSha256(row.plan_json)||
     record.deadlineAt!==p.owner_inference_deadline_ms||!id(record.leaseOwner)||
     records.filter(x=>x?.nodeId===record.nodeId).length!==1)return reject();
  const dag=j.work_dag,a=dag?.max2_authority;
  if(a?.schema!=='mel.max2.dag-authority/v1'||a.executionPolicy!=='LOCAL_ONLY'||
     a.jobId!==g.jobId||a.workerSha!==g.workerSha||a.candidateSha!==g.candidateSha||
     a.ownerControlVersion!==g.ownerControlVersion||a.teacherRequestId!==g.teacherRequestId||
     dag.job_id!==g.jobId||dag.candidate_branch!=='candidate/mel-clean-autonomy'||
     dag.candidate_sha!==g.candidateSha||!await verifyWorkDag(dag))return reject();
  let spec,phase,requestDigest;
  const ix=dag.nodes.findIndex(n=>n.id===record.nodeId);
  if(council){
   const index=councilIndex(record.nodeId);
   const messages=localCritique(job,JSON.parse(control.metadata_json),index);
   if(!messages||JSON.stringify(p.messages)!==JSON.stringify(messages)||p.schema_mode!==undefined||
      p.temperature!==0||dag.status!=='COMPLETED'||(index!==2&&records[index]!==record))return reject();
   spec=index===2?g.implementationSpec:g.modelSpecs[index];phase='PLAN';
   if(!spec)return reject();
   requestDigest=(await createMax2LocalOperation({jobId:g.jobId,nodeId:record.nodeId,candidateSha:g.candidateSha,
    ownerControlVersion:g.ownerControlVersion,phase,policy:'LOCAL_ONLY',jobRevision:raw.updated_at,
    workerSha:g.workerSha,teacherRequestId:g.teacherRequestId,deviceId:spec.deviceId,model:spec.model,
    modelDigest:spec.modelDigest,inputs:{messages,max_tokens:spec.outputLimit}})).requestDigest;
  }else if(record.nodeId==='max2-decomposition-review'){
   if(g.missionDecomposition!==true||dag.status!=='COMPLETED'||
      !dag.nodes.every(n=>n.status==='COMPLETED')||j.max2_decomposition_review||
      p.schema_mode!==undefined||p.temperature!==0)return reject();
   const decomposition=j.max2_mission_decomposition;
   if(decomposition?.job_id!==g.jobId||decomposition.candidate_sha!==g.candidateSha||
      decomposition.candidate_branch!==dag.candidate_branch||decomposition.status!=='RUNNING'||
      !decomposition.nodes?.every(n=>n.status==='PENDING'&&n.attempts===0))return reject();
   const {createMax2DecompositionTeacherMessages}=await import('./max2-mission-decomposition.js');
   const {messages}=await createMax2DecompositionTeacherMessages(decomposition);
   if(JSON.stringify(p.messages)!==JSON.stringify(messages))return reject();
   spec=g.modelSpecs[0];phase='PLAN';
   requestDigest=(await createMax2LocalOperation({jobId:g.jobId,nodeId:record.nodeId,candidateSha:g.candidateSha,
    ownerControlVersion:g.ownerControlVersion,phase,policy:'LOCAL_ONLY',jobRevision:raw.updated_at,
    workerSha:g.workerSha,teacherRequestId:g.teacherRequestId,deviceId:spec.deviceId,model:spec.model,
    modelDigest:spec.modelDigest,inputs:{messages,max_tokens:spec.outputLimit}})).requestDigest;
  }else if(ix>=0){
   const n=dag.nodes[ix],v=n.payload;
   const singlePlan=j.teacher_bridge?.request?.spec?.local_planning_prompt_version===8;
   spec=singlePlan?g.implementationSpec:g.modelSpecs[ix];phase='PLAN';requestDigest=v?.requestDigest;
   if(dag.nodes.length!==(singlePlan?1:2)||n.status!=='RUNNING'||v?.schema!=='mel.max2.receipt-step/v1'||
      v.policy!=='LOCAL_ONLY'||v.phase!=='PLAN'||v.deviceId!==spec?.deviceId||
      v.model!==spec?.model||v.modelDigest!==spec?.modelDigest||v.outputLimit!==spec?.outputLimit)return reject();
  }else{
   const intent=j.max2_implementation_intent;
   spec=g.implementationSpec;phase='IMPLEMENT';requestDigest=intent?.requestDigest;
   if(g.localPublication!==true||
      record.nodeId!=='max2-implement-1'||dag.status!=='COMPLETED'||
      !dag.nodes.every(n=>n.status==='COMPLETED')||intent?.schema!=='mel.max2.implementation-intent/v1'||
      intent.executionPolicy!=='LOCAL_ONLY'||intent.nodeId!==record.nodeId||
      intent.receiptId!==record.operationId||intent.deviceId!==spec?.deviceId||
      intent.model!==spec?.model||intent.modelDigest!==spec?.modelDigest||intent.outputLimit!==spec?.outputLimit||
      j.implementation_proposal?.max2_receipt_proof?.executionPolicy!=='LOCAL_ONLY'||
      intent.planDigest!==await planSha256(JSON.stringify(j.implementation_proposal)))return reject();
  }
  if(!spec||spec.deviceId!==row.device_id||spec.model!==p.model||
     spec.modelDigest!==p.model_digest||spec.outputLimit!==p.max_tokens||!digest(requestDigest))return reject();
  const op=await createMax2LocalOperation({jobId:g.jobId,nodeId:record.nodeId,candidateSha:g.candidateSha,
   ownerControlVersion:g.ownerControlVersion,phase,policy:'LOCAL_ONLY',jobRevision:raw.updated_at,
   workerSha:g.workerSha,teacherRequestId:g.teacherRequestId,deviceId:spec.deviceId,model:spec.model,
   modelDigest:spec.modelDigest,inputs:{messages:p.messages,max_tokens:p.max_tokens,...(p.schema_mode!==undefined?{schema_mode:p.schema_mode}:{})}});
  if(op.operationId!==record.operationId||op.requestDigest!==requestDigest)return reject();
  if(live){
   if(!validMax2LeaseRows({...live,owner:record.leaseOwner,now}))return reject();
  }else if((await db.prepare(SINGLE_FLIGHT_AUTONOMY_JOB_SQL).first())?.id!==g.jobId||
     !await verifyMax2AutonomyLeaseFence({db,owner:record.leaseOwner,now}))return reject();
  const lease=live?live.lease:await db.prepare('SELECT status,last_seen,metadata_json FROM dev_bridge_state WHERE bridge_id=?')
   .bind(AUTONOMY_RUNTIME_LEASE_KEY).first();
  if(lease?.status!=='LEASED:'+record.leaseOwner||lease.last_seen<=now)return reject();
  const device=live?live.device:await readMax2PinnedDevice(db,row.device_id);
  const metadata=JSON.parse(device?.metadata||'{}');
  if(device?.platform!=='windows'||Number(device.halted)!==0||metadata.remote_access_enabled!==true)
   return reject('MAX2_LOCAL_COMMAND_COMPUTE_UNAVAILABLE');
  if(mode==='claim'){
   const compute=evaluateQueuedOptionalComputeClaim({plan,device,now});
   if(!compute.ok)return reject(isTransientPinnedLocalAiClaimDelay({plan,device,code:compute.code,now})
    ?'MAX2_LOCAL_COMMAND_COMPUTE_WAIT':'MAX2_LOCAL_COMMAND_COMPUTE_UNAVAILABLE');
  }else{
   // A running inference itself consumes the one MAX2 slot. Do not treat
   // active_jobs=1 as a new claim; verify continuing owner consent instead.
   if(!runningHeartbeatValid(metadata,device.observed_at,now,p.required_compute_profile))
    return reject('MAX2_LOCAL_COMMAND_COMPUTE_UNAVAILABLE');
  }
  // Recheck the exact snapshots and real SQLite time in the actual claim
  // UPDATE. A concurrent STOP, maintenance, new job, changed lease, plan,
  // or local heartbeat cannot reuse an earlier positive read.
  const sql=' AND plan_json=? AND session_id=?'+
   ' AND EXISTS (SELECT 1 FROM computer_devices WHERE id=? AND halted=0 AND metadata=?)'+
   (mode==='running'?MAX2_RUNNING_BEAT_SQL:'')+
   ' AND EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND status=? AND last_seen=? AND metadata_json=?)'+
   ' AND ?>'+NOW_SQL+' AND ?>'+NOW_SQL+
   commandLeaseSql(mode)+
   " AND NOT EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND COALESCE(UPPER(status),'') NOT IN ('CLEAR','RUNNING'))"+
   " AND EXISTS (SELECT 1 FROM dev_jobs WHERE id=? AND status=? AND updated_at=? AND result_json=?)"+
   ' AND ?=('+SINGLE_FLIGHT_AUTONOMY_JOB_SQL+')';
  return {ok:true,required:true,sql,bindings:[row.plan_json,row.session_id,row.device_id,device.metadata,...(mode==='running'?[metadata.engine_heartbeat_at]:[]),
   'mel-autonomy-control',control.status,control.last_seen,control.metadata_json,g.expiresAt,record.deadlineAt,
   AUTONOMY_RUNTIME_LEASE_KEY,lease.status,lease.last_seen,lease.metadata_json,...(mode==='running'?[lease.last_seen]:[]),MAINTENANCE_FENCE_ID,
   raw.id,raw.status,raw.updated_at,raw.result_json,raw.id]};
 }catch{return reject('MAX2_LOCAL_COMMAND_AUTHORITY_CHECK_UNAVAILABLE');}
}
