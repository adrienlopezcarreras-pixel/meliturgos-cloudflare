// Exact-receipt native claim path for a preliminary local Teacher verdict.
// This permission is narrower than MAX2 implementation cutover. The pinned
// device command never grants code generation, deployment, or a new owner intent.
import {readAutonomyControl,autonomyControlFromRow} from './autonomy-control.js';
import {readMax2OneClickPolicy,max2OneClickIntentMatches} from './max2-one-click-policy.js';
import {isMax2LocalTeacherRequest} from './max2-preteacher-admission.js';
import {verifyMax2AutonomyLeaseFence,validMax2LeaseRows} from './max2-runtime-lease-fence.js';
import {AUTONOMY_RUNTIME_LEASE_KEY} from './autonomy-runtime-lease.js';
import {SINGLE_FLIGHT_AUTONOMY_JOB_SQL} from './provider-exhaustion-rotation.js';
import {MAINTENANCE_FENCE_ID} from '../maintenance/maintenance-gate.js';
import {planSha256} from '../portability/atomic-dispatch.mjs';
import {isMax2Profile, evaluateQueuedOptionalComputeClaim} from '../devices/companion-compute-admission.js';

import {MAX2_DEVICE_NOW_SQL as NOW_SQL,commandLeaseSql,readMax2PinnedDevice,runningHeartbeatValid,MAX2_RUNNING_BEAT_SQL} from './max2-running-heartbeat.js';
const sha=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v);
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_.:-]{1,180}$/.test(v);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const denied=code=>({matched:true,ok:false,required:true,code,sql:'',bindings:[]});
const unbound=()=>({matched:false});

// Preserve the exact native admission denial so the owner can distinguish
// CPU pressure, RAM pressure, stale telemetry and profile/contract failures.
// The outer claim path still uses isTransientPinnedLocalAiClaimDelay to defer
// only its existing allowlisted, unclaimed transient cases.
export function max2LocalTeacherComputeClaimCode(compute){
 const code=typeof compute?.code==='string'?compute.code:'';
 return /^[A-Z0-9_:-]{1,120}$/.test(code)?code:'MAX2_LOCAL_TEACHER_CPU_ADMISSION_REQUIRED';
}

// The only discovery key is the single-flight canonical job and its durable
// receipt. Neither an untrusted plan field nor a guessed device id can select
// another mission or upgrade a candidate-generation permission.
export async function readMax2LocalTeacherCommandClaimFence({env,row,plan,now=Date.now(),mode='claim',live=null}={}){
 const db=env?.DB;
 if(!db?.prepare)return unbound();
 try{
  if(live&&mode!=='running')return denied('MAX2_LOCAL_TEACHER_AUTHORITY_REQUIRED');
  const holder=live?live.raw:await db.prepare(SINGLE_FLIGHT_AUTONOMY_JOB_SQL).first();
  if(!id(holder?.id))return unbound();
  // The reviewed roadmap format binds the goal. Read and fence the same value.
  const raw=live?live.raw:await db.prepare('SELECT id,status,requested_by,goal,updated_at,optional_context,plan_json,result_json FROM dev_jobs WHERE id=? LIMIT 1')
   .bind(holder.id).first();
  if(!raw||typeof raw.result_json!=='string')return unbound();
  const result=JSON.parse(raw.result_json),records=result?.max2_local_teacher_receipts;
  if(!Array.isArray(records)||!records.some(r=>r?.commandId===row?.id))return unbound();
  if(records.length>8||records.filter(r=>r?.commandId===row.id).length!==1)
   return denied('MAX2_LOCAL_TEACHER_RECEIPT_CONFLICT');
  if(!['claim','running'].includes(mode)||!Number.isSafeInteger(now)||now<=0||
     env.MEL_AUTONOMY_ENGINE!=='MAX2_ONLY'||env.MEL_MAX2_RUNTIME_ENABLED!=='true'||
     env.MEL_MAX2_LOCAL_RUNTIME_ENABLED!=='true'||env.MEL_MAX2_LOCAL_TEACHER_ENABLED!=='true'||
     raw.status!=='WAITING_TEACHER'||raw.requested_by!=='mel-autonomy'||
     typeof raw.plan_json!=='string'||!Number.isSafeInteger(raw.updated_at))
   return denied('MAX2_LOCAL_TEACHER_AUTHORITY_REQUIRED');
  const job={...raw,optional_context:JSON.parse(raw.optional_context||'null'),plan_json:JSON.parse(raw.plan_json),result_json:result},bridge=result.teacher_bridge;
  if(!isMax2LocalTeacherRequest(job)||bridge?.status!=='WAITING_TEACHER'||bridge.review!=null)
   return denied('MAX2_LOCAL_TEACHER_REQUEST_INVALID');
  // Status reads and ordinary commands do not inspect code. Load the parser
  // only for a bound Teacher review. A failed import denies the claim.
  const {buildLocalTeacherMessages}=await import('./max2-local-teacher-review.js');
  const request=bridge.request,rec=records.find(r=>r.commandId===row.id),messages=buildLocalTeacherMessages(job);
  // The parsed owner authority and the CAS row MUST describe the same
  // snapshot. An owner STOP between those reads must never be treated as
  // newly-authorized metadata simply because the SQL predicate is fresh.
  const controlBefore=live?live.control:await db.prepare('SELECT status,last_seen,metadata_json FROM dev_bridge_state WHERE bridge_id=?')
   .bind('mel-autonomy-control').first();
  const policy=readMax2OneClickPolicy(env),control=live?autonomyControlFromRow(controlBefore):await readAutonomyControl(db),intent=control.max2_one_click_intent;
  if(!messages||!policy||!max2OneClickIntentMatches(intent,control,policy,now))
   return denied('MAX2_LOCAL_TEACHER_OWNER_INTENT_REQUIRED');
  const spec=policy.modelSpecs[0],worker=String(env.MEL_DEPLOYED_GIT_SHA||
   (typeof MEL_DEPLOYED_GIT_SHA!=='undefined'?MEL_DEPLOYED_GIT_SHA:'')).toLowerCase();
  if(!sha(worker)||worker!==intent.workerSha||request.candidate.repository!==
     String(env.MEL_GITHUB_REPOSITORY||'adrienlopezcarreras-pixel/meliturgos-cloudflare'))
   return denied('MAX2_LOCAL_TEACHER_IDENTITY_INVALID');
  const identity={jobId:job.id,requestId:request.request_id,candidateSha:request.target_sha,
   workerSha:intent.workerSha,ownerControlVersion:intent.ownerControlVersion,
   model:spec.model,modelDigest:spec.modelDigest,deviceId:spec.deviceId,
   inputDigest:await planSha256(JSON.stringify({messages,max_tokens:spec.outputLimit}))};
  if(rec.schema!=='mel.max2.local-teacher-receipt/v1'||!same(rec.identity,identity)||
     rec.requestDigest!==await planSha256(JSON.stringify(request))||
     !id(rec.commandId)||!id(rec.sessionId)||!digest(rec.planDigest)||
     rec.commandId!==row.id||rec.sessionId!==row.session_id||row.device_id!==spec.deviceId||
     !Number.isSafeInteger(rec.deadlineAt)||rec.deadlineAt<=now||
     rec.planDigest!==await planSha256(row.plan_json))
   return denied('MAX2_LOCAL_TEACHER_RECEIPT_UNVERIFIED');
  const p=plan.steps?.[0]?.payload;
  if(plan.schema!=='mel.sovereignty.local-command/v1'||plan.owner_authorized!==true||
     plan.internal_executor!==true||plan.steps.length!==1||
     plan.steps[0].action!=='sovereignty.ai.invoke'||p?.model!==spec.model||
     p.model_digest!==spec.modelDigest||p.local_only!==true||
     !isMax2Profile(p.required_compute_profile)||p.max_tokens!==spec.outputLimit||
     p.temperature!==0||p.owner_inference_deadline_ms!==rec.deadlineAt||
     !same(p.messages,messages)||Object.keys(p).sort().join(',')!==
      'local_only,max_tokens,messages,model,model_digest,owner_inference_deadline_ms,required_compute_profile,temperature')
   return denied('MAX2_LOCAL_TEACHER_PLAN_INVALID');
  const controlRow=live?live.control:await db.prepare('SELECT status,last_seen,metadata_json FROM dev_bridge_state WHERE bridge_id=?')
   .bind('mel-autonomy-control').first();
  if(!same(controlBefore,controlRow))
   return denied('MAX2_LOCAL_TEACHER_OWNER_AUTHORITY_CHANGED');
  const lease=live?live.lease:await db.prepare('SELECT status,last_seen,metadata_json FROM dev_bridge_state WHERE bridge_id=?')
   .bind(AUTONOMY_RUNTIME_LEASE_KEY).first();
  const owner=typeof lease?.status==='string'&&lease.status.startsWith('LEASED:')?lease.status.slice(7):'';
  if(!owner||!(live?validMax2LeaseRows({...live,owner,now}):await verifyMax2AutonomyLeaseFence({db,owner,now}))||
     !Number.isSafeInteger(lease.last_seen)||lease.last_seen<=now||
     !controlRow||controlRow.metadata_json==null)
   return denied('MAX2_LOCAL_TEACHER_LEASE_REQUIRED');
  const device=live?live.device:await readMax2PinnedDevice(db,row.device_id);
  const metadata=JSON.parse(device?.metadata||'{}');
  if(device?.platform!=='windows'||Number(device.halted)!==0||
     metadata.remote_access_enabled!==true)
   return denied('MAX2_LOCAL_TEACHER_DEVICE_UNAVAILABLE');
  if(mode==='claim'){
   const compute=evaluateQueuedOptionalComputeClaim({plan,device,now});
   if(!compute.ok)return denied(max2LocalTeacherComputeClaimCode(compute));
  }else{
   // A running inference consumes the only MAX2 slot. Do not require
   // active_jobs=0 after the claim, but continue to verify owner consent.
   if(!runningHeartbeatValid(metadata,device.observed_at,now,p.required_compute_profile))
    return denied('MAX2_LOCAL_TEACHER_DEVICE_UNAVAILABLE');
  }
  // SQL CAS closes the gap between the above reads and the native claim.
  // Any STOP, replacement mission, changed request, changed lease, deadline,
  // disabled remote control or maintenance pause makes the UPDATE select zero.
  const sql=' AND plan_json=? AND session_id=?'+
   ' AND EXISTS (SELECT 1 FROM computer_devices WHERE id=? AND halted=0 AND metadata=?)'+
   (mode==='running'?MAX2_RUNNING_BEAT_SQL:'')+
   ' AND EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND status=? AND last_seen=? AND metadata_json=?)'+
   ' AND ?>'+NOW_SQL+' AND ?>'+NOW_SQL+
   commandLeaseSql(mode)+
   " AND NOT EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND COALESCE(UPPER(status),'') NOT IN ('CLEAR','RUNNING'))"+
   " AND EXISTS (SELECT 1 FROM dev_jobs WHERE id=? AND status='WAITING_TEACHER' AND updated_at=? AND result_json=? AND plan_json=? AND optional_context IS ? AND goal IS ?)"+
   ' AND ?=('+SINGLE_FLIGHT_AUTONOMY_JOB_SQL+')';
  return {matched:true,ok:true,required:true,sql,bindings:[
   row.plan_json,row.session_id,row.device_id,device.metadata,...(mode==='running'?[metadata.engine_heartbeat_at]:[]),
   'mel-autonomy-control',controlRow.status,controlRow.last_seen,controlRow.metadata_json,
   intent.expiresAt,rec.deadlineAt,
   AUTONOMY_RUNTIME_LEASE_KEY,lease.status,lease.last_seen,lease.metadata_json,...(mode==='running'?[lease.last_seen]:[]),MAINTENANCE_FENCE_ID,
   raw.id,raw.updated_at,raw.result_json,raw.plan_json,raw.optional_context??null,raw.goal??null,raw.id]};
 }catch{return denied('MAX2_LOCAL_TEACHER_CLAIM_UNVERIFIED');}
}
