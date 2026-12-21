// A resource wait can yield the single slot to the scheduled, in-memory
// correction benchmark. Neither transition executes a command or a review.
import {D1DevJobRepository} from '../dev/d1-dev-job-repository.js';
import {deployedSha,inspectMax2PreTeacherAdmission} from './max2-preteacher-admission.js';
import {max2OneClickIntentMatches,readMax2OneClickPolicy} from './max2-one-click-policy.js';
import {readAutonomyControl} from './autonomy-control.js';
import {singleFlightAutonomyMission,SINGLE_FLIGHT_AUTONOMY_JOB_SQL,isSecondPassQueued} from './provider-exhaustion-rotation.js';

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
 if(!max2OneClickIntentMatches(intent,control,readMax2OneClickPolicy(env)))return denied('MAX2_LOCAL_TEACHER_OWNER_INTENT_REQUIRED');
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
 const slot=returning?`NOT EXISTS (${SINGLE_FLIGHT_AUTONOMY_JOB_SQL})`:`id=(${SINGLE_FLIGHT_AUTONOMY_JOB_SQL})
  AND NOT EXISTS (SELECT 1 FROM mel_sovereignty_runtime_state WHERE id GLOB 'companion-*-prevalidation:remote-receipt'
    AND CASE WHEN json_valid(state_json) THEN
      json_extract(state_json,'$.status') IS NOT 'SETTLED' OR
      COALESCE(json_extract(state_json,'$.diagnosis.outcome'),'') NOT IN ('SUCCEEDED','FAILED','NOT_SUBMITTED') OR
      json_type(state_json,'$.receipt.command_id') IS NOT 'text' OR
      json_extract(state_json,'$.receipt.command_id') IS NOT json_extract(state_json,'$.diagnosis.command_id') OR
      json_type(state_json,'$.receipt.device_id') IS NOT 'text' OR
      json_extract(state_json,'$.receipt.device_id') IS NOT json_extract(state_json,'$.diagnosis.device_id')
    ELSE 1 END)
  AND NOT EXISTS (SELECT 1 FROM computer_commands WHERE status IN ('PENDING','RUNNING'))`;
 const saved=await scoped.prepareRuntimeMutation(`UPDATE dev_jobs SET status=?,result_json=?,updated_at=?
  WHERE id=? AND requested_by='mel-autonomy' AND status=? AND updated_at=?
   AND result_json=? AND plan_json=? AND optional_context=? AND goal IS ?
   AND COALESCE(files_json,'[]')='[]' AND COALESCE(tests_json,'[]')='[]' AND COALESCE(patch_json,'null')='null'
   AND EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control' AND metadata_json=?)
   AND (CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))<?
   AND ${slot}`).bind(status,JSON.stringify(result),at,job.id,job.status,job.updated_at,
    JSON.stringify(job.result_json),JSON.stringify(job.plan_json),JSON.stringify(job.optional_context),job.goal,
    raw.metadata_json,intent.expiresAt).run();
 const after=await repository.get(job.id);
 const confirmed=saved?.meta?.changes===1&&after?.status===status&&after.updated_at===at&&same(after.result_json,result);
 const code=!confirmed?'MAX2_LOCAL_TEACHER_PARK_UNVERIFIED':returning?'MAX2_TEACHER_PROOF_TURN_RETURNED':'MAX2_TEACHER_PROOF_TURN_RESERVED';
 return report(after||{id:job.id,status:'UNKNOWN'},code);
}
