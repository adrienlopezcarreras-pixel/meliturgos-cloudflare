// A resource wait can yield the single slot to the scheduled, in-memory
// correction benchmark. Neither transition executes a command or a review.
import {D1DevJobRepository} from '../dev/d1-dev-job-repository.js';
import {MAX2_DEVICE_NOW_SQL} from './max2-running-heartbeat.js';
import {historicalProofCommandSql} from './max2-plan-command-history.js';
import {deployedSha,inspectMax2PreTeacherAdmission} from './max2-preteacher-admission.js';
import {max2OneClickIntentMatches,readMax2OneClickPolicy} from './max2-one-click-policy.js';
import {readAutonomyControl} from './autonomy-control.js';
import {singleFlightAutonomyMission,SINGLE_FLIGHT_AUTONOMY_JOB_SQL,isSecondPassQueued} from './provider-exhaustion-rotation.js';

// Scope only the isolated software check. Keep receipts global. Unknown
// registrations and any uncertainty on the pinned device retain Teacher.
const activeCommand=`EXISTS (
 SELECT 1 FROM computer_commands c LEFT JOIN computer_devices p ON p.id=c.device_id
 WHERE c.status IN ('PENDING','CLAIMED','RUNNING') AND CASE
  WHEN p.id IS NULL OR typeof(c.device_id)<>'text' OR length(c.device_id) NOT BETWEEN 1 AND 180
    OR c.device_id GLOB '*[^A-Za-z0-9_.:-]*' OR instr(c.device_id,char(0))<>0 THEN 1
  WHEN c.device_id<>? THEN 0
  WHEN (${historicalProofCommandSql})<>1 OR NOT json_valid(p.metadata) THEN 1
  WHEN EXISTS (SELECT 1 FROM json_tree(c.plan_json) part
    GROUP BY part.parent,part.key HAVING count(*)>1) THEN 1
  WHEN p.halted=0 AND lower(p.platform)='windows'
    AND json_type(p.metadata,'$.remote_access_enabled')='true'
    AND json_extract(p.metadata,'$.association_archived_at') IS NULL
    AND json_extract(p.metadata,'$.command_queue_diag.state')='idle'
    AND json_type(p.metadata,'$.command_queue_diag.received_at')='integer'
    AND ${MAX2_DEVICE_NOW_SQL}-json_extract(p.metadata,'$.command_queue_diag.received_at') BETWEEN 0 AND 20000
    AND (c.claimed_at IS NULL OR (typeof(c.claimed_at)='integer'
      AND c.claimed_at>=c.created_at AND c.claimed_at<dev_jobs.created_at
      AND c.claimed_at<=${MAX2_DEVICE_NOW_SQL}-600000)) THEN 0
  ELSE 1 END)`;
const unsettledReceipt=`EXISTS (SELECT 1 FROM mel_sovereignty_runtime_state WHERE id GLOB 'companion-*-prevalidation:remote-receipt'
    AND CASE WHEN json_valid(state_json) THEN
      json_extract(state_json,'$.status') IS NOT 'SETTLED' OR
      COALESCE(json_extract(state_json,'$.diagnosis.outcome'),'') NOT IN ('SUCCEEDED','FAILED','NOT_SUBMITTED') OR
      json_type(state_json,'$.receipt.command_id') IS NOT 'text' OR
      json_extract(state_json,'$.receipt.command_id') IS NOT json_extract(state_json,'$.diagnosis.command_id') OR
      json_type(state_json,'$.receipt.device_id') IS NOT 'text' OR
      json_extract(state_json,'$.receipt.device_id') IS NOT json_extract(state_json,'$.diagnosis.device_id')
    ELSE 1 END)`;
// Accept whitespace and escaped strings without allowing JSON.parse to
// conceal duplicate fields. Common compact rows need no extra parsing.
function sameStoredValue(raw,value){
 const expected=JSON.stringify(value);
 if(typeof raw!=='string')return false;
 if(raw===expected)return true;
 try{
  if(JSON.stringify(JSON.parse(raw))!==expected)return false;
  return raw.replace(/"(?:[^"\\]|\\.)*"|[ \r\n\t]+/g,token=>
   token[0]==='"'?JSON.stringify(JSON.parse(token)):'')===expected;
 }catch{return false;}
}
function snapshotMatches(row,job){
 return row&&['result_json','plan_json','optional_context'].every(key=>sameStoredValue(row[key],job[key]))&&
  sameStoredValue(row.files_json??'[]',[])&&sameStoredValue(row.tests_json??'[]',[])&&
  sameStoredValue(row.patch_json??'null',null);
}

const reason='MAX2_TEACHER_PROOF_TURN';
const proofId='MEL-EVOL-03';
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const parked=job=>job.result_json?.dependency_wait?.reason===reason;
const empty=rows=>rows===undefined||Array.isArray(rows)&&rows.length===0;
function untouched(job){
 const r=job?.result_json,b=r?.teacher_bridge;
 return job?.requested_by==='mel-autonomy'&&job.optional_context?.source!=='error-ledger'&&
  job.optional_context?.roadmap_id&&job.optional_context.roadmap_id!==proofId&&
  b?.status==='WAITING_TEACHER'&&b.review==null&&!r.last_teacher_review&&
  empty(r.max2_local_teacher_receipts)&&empty(r.max2_local_teacher_retry_archive)&&
  !r.dev_bridge&&!r.teacher_handoff&&!r.bridge_package&&!r.autonomy_deferral&&
  job.patch_json==null&&empty(job.files_json)&&empty(job.tests_json);
}
function available(state,truth,except){
 const n=state.next;
 return n?.id===proofId&&n.mode==='VERIFY_RUNTIME'&&n.verification_capability==='evolution.proof-loop.verify'&&
  truth?.available===true&&truth.items?.[proofId]?.truth==='UNPROVEN'&&
  !state.waiting.some(j=>j.optional_context?.roadmap_id===proofId)&&
  !state.active.some(j=>j.id!==except&&j.requested_by==='mel-autonomy'&&!isSecondPassQueued(j));
}
function report(job,code){
 return {ok:true,status:code,advanced:false,job:{id:job.id,status:job.status},
  progress:{advanced:false,events:[],waiting_external:true,work_remaining:true,block_reason:code,
   active_jobs:job.status==='WAITING_TEACHER'?1:0,job_id:job.id,job_status:job.status},
  max2:{kind:'WAIT',code,releaseAuthorized:false,cloudFallbackAllowed:false}};
}

export async function teacherProofTurn({env,state,truth,supervisor,job,waitCode,signal,runtimeLeaseOwner}){
 const returning=!job, holder=singleFlightAutonomyMission(state.active);
 const pending=state.waiting.filter(parked);
 let runProof=false;
 if(returning){
  if(holder||pending.length!==1)return null;
  job=pending[0];
  const w=job.result_json.dependency_wait;
  if(w.teacher_request_id!==job.result_json.teacher_bridge?.request?.request_id||
     w.worker_sha!==job.result_json.max2_proof_turn_sha||!supervisor.canReinspectTeacher(job,state))return null;
  // Give the normal scheduler one proof opportunity, even across a restart.
  // Never strand Teacher if the recipe failed or admission was interrupted.
  const now=Date.now();
  runProof=w.worker_sha===deployedSha(env)&&now>=job.updated_at&&now-job.updated_at<300000&&
     (state.active.some(j=>j.optional_context?.roadmap_id===proofId&&j.optional_context?.work_mode==='VERIFY_RUNTIME')||
      available(state,truth)&&!state.jobs.some(j=>j.optional_context?.roadmap_id===proofId&&j.created_at>=job.updated_at));
 }else if(waitCode!=='LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE'||holder?.id!==job.id||
    pending.length||job.status!=='WAITING_TEACHER'||job.result_json?.dependency_wait||
    !available(state,truth,job.id)||!supervisor.teacherObjectiveEligible(job,state)||
    job.result_json?.max2_proof_turn_sha===deployedSha(env))return null;
 const denied=code=>returning?report(job,code):null;
 if(!untouched(job)||signal?.aborted)return denied('MAX2_LOCAL_TEACHER_PARK_UNVERIFIED');
 const db=env.DB,repository=new D1DevJobRepository(db);
 const control=await readAutonomyControl(db),intent=control.max2_one_click_intent;
 const policy=readMax2OneClickPolicy(env);
 if(!max2OneClickIntentMatches(intent,control,policy))return denied('MAX2_LOCAL_TEACHER_OWNER_INTENT_REQUIRED');
 const raw=await db.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first();
 if(!same(JSON.parse(raw?.metadata_json||'{}').max2_one_click_intent,intent))return denied('MAX2_LOCAL_TEACHER_AUTHORITY_CHANGED');
 const admission=await inspectMax2PreTeacherAdmission({env,job,repository,signal,runtimeLeaseOwner,
  purpose:returning?'return-proof-turn':'mirror'});
 if(!admission.allowed)return denied(admission.code);
 if(admission.workerSha!==intent.workerSha||admission.ownerControlVersion!==intent.ownerControlVersion)
  return denied('MAX2_LOCAL_TEACHER_AUTHORITY_CHANGED');
 if(runProof)return null;
 const scoped=repository.scopeAutonomyRuntimeWrites({owner:runtimeLeaseOwner,controlVersion:admission.ownerControlVersion,signal});
 const result={...job.result_json},at=Math.max(Date.now(),job.updated_at+1);
 if(returning)delete result.dependency_wait;
 else{
  result.max2_proof_turn_sha=admission.workerSha;
  result.dependency_wait={reason,previous_status:'WAITING_TEACHER',worker_sha:admission.workerSha,
   teacher_request_id:result.teacher_bridge.request.request_id,observed_at:new Date(at).toISOString()};
 }
 const status=returning?'WAITING_TEACHER':'WAITING_DEPENDENCY';
 // Read the same text that D1 will compare. A parsed copy alone cannot
 // reproduce escapes or whitespace written by an earlier release.
 const device=returning?[]:[policy.implementationSpec.deviceId];
 const checks=returning?'0 AS unsettled,0 AS busy':
  `${unsettledReceipt} AS unsettled,${activeCommand} AS busy`;
 const row=await db.prepare(`SELECT result_json,plan_json,optional_context,files_json,tests_json,patch_json,${checks}
  FROM dev_jobs WHERE id=? AND requested_by='mel-autonomy' AND status=? AND updated_at=? AND created_at=? AND goal IS ?`)
  .bind(...device,job.id,job.status,job.updated_at,job.created_at,job.goal).first();
 if(!snapshotMatches(row,job))return report(job,'MAX2_PRETEACHER_JOB_CHANGED');
 if(row.unsettled===1)return report(job,'MAX2_COMPANION_RECEIPT_RECONCILIATION_REQUIRED');
 if(row.busy===1)return report(job,'MAX2_TEACHER_PROOF_TURN_DEVICE_BUSY');
 // These diagnostics are observations, never a lock. Check the same
 // predicates in the write even after a clear snapshot.
 const slot=returning?`NOT EXISTS (${SINGLE_FLIGHT_AUTONOMY_JOB_SQL})`:`id=(${SINGLE_FLIGHT_AUTONOMY_JOB_SQL})
  AND NOT ${unsettledReceipt} AND NOT ${activeCommand}`;
 const saved=await scoped.prepareRuntimeMutation(`UPDATE dev_jobs SET status=?,result_json=?,updated_at=?
  WHERE id=? AND requested_by='mel-autonomy' AND status=? AND updated_at=? AND created_at=?
   AND result_json=? AND plan_json=? AND optional_context=? AND goal IS ?
   AND files_json IS ? AND tests_json IS ? AND patch_json IS ?
   AND EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control' AND metadata_json=?)
   AND ${MAX2_DEVICE_NOW_SQL}<?
   AND ${slot}`).bind(status,JSON.stringify(result),at,job.id,job.status,job.updated_at,job.created_at,
    row.result_json,row.plan_json,row.optional_context,job.goal,
    row.files_json,row.tests_json,row.patch_json,raw.metadata_json,intent.expiresAt,...device).run();
 const after=await repository.get(job.id);
 const confirmed=saved?.meta?.changes===1&&after?.status===status&&after.updated_at===at&&same(after.result_json,result);
 const code=!confirmed?'MAX2_LOCAL_TEACHER_PARK_UNVERIFIED':returning?'MAX2_TEACHER_PROOF_TURN_RETURNED':'MAX2_TEACHER_PROOF_TURN_RESERVED';
 return report(after||{id:job.id,status:'UNKNOWN'},code);
}
