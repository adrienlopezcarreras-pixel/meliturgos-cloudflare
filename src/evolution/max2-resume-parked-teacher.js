import {teacherCpuGuard,hasEmptyTeacherOutput} from './max2-teacher-cpu-receipt.js';
import {readMax2ArchiveProfile, MAX2_ARCHIVE_PROFILE_SQL} from './max2-running-heartbeat.js';
import {D1DevJobRepository} from '../dev/d1-dev-job-repository.js';
import {planSha256} from '../portability/atomic-dispatch.mjs';
import {createGitHubCodeReader} from '../capabilities/github-code-capabilities.js';
import {readAutonomyControl} from './autonomy-control.js';
import {readMax2OneClickPolicy,max2OneClickIntentMatches} from './max2-one-click-policy.js';
import {inspectMax2PreTeacherAdmission,isDeferredCoreTeacher} from './max2-preteacher-admission.js';
import {readMax2LocalReadiness} from './max2-local-only-policy.js';
import {SINGLE_FLIGHT_AUTONOMY_JOB_SQL} from './provider-exhaustion-rotation.js';
import {buildLocalTeacherMessages,localTeacherEnabled,matchesPinnedIncomplete,matchesTeacherCpuAbort,max2LocalTeacherReadinessBlock} from './max2-local-teacher-review.js';
import {proposeParkedTeacherReinspection} from './max2-parked-teacher-reinspection-plan.js';

const strategy='compact-feedback-v1';
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const clock="(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";

// A newer SHA alone is never a strategy. Only use the shorter format once,
// after checking the exact three failed model responses against their inputs.
async function shorterReview(db,job,spec,now,cpuRecovery=false,lastCpu=job.result_json.dependency_wait?.cpu_guard===true){
 const j=job.result_json,b=j.teacher_bridge,r=b.request;
 if(r.version!==2||r.provenance.source!=='MEL_RUNTIME_CRON'||b.evidence.runtime_generated!==true||
    r.spec.local_teacher_prompt_version!==2||r.spec.local_teacher_reinspection!==undefined||
    j.teacher_reinspection||j.teacher_bridge_history?.some(h=>h?.request?.spec?.local_teacher_reinspection===strategy))return null;
 const matches=j.max2_local_teacher_receipts.filter(a=>a.requestId===r.request_id);
 const prior=j.max2_local_teacher_retry_archive.filter(a=>a.receipt.requestId===r.request_id);
 if(matches.length!==1||j.max2_local_teacher_receipts.length>=8||prior.length!==2||
    prior.some(a=>a.schema!=='mel.max2.local-teacher-retry/v1'||a.reason!=='TERMINAL_FAILURE'||!a.proof)||
    new Set([...prior.map(a=>a.receipt.commandId),matches[0].commandId]).size!==3)return null;
 const review={...job,status:'WAITING_TEACHER'};
 const messages=buildLocalTeacherMessages(review);
 const proposed=buildLocalTeacherMessages({...review,result_json:{...j,teacher_bridge:{...b,
  request:{...r,spec:{...r.spec,local_teacher_reinspection:strategy}}}}});
 if(!messages||!proposed||proposed[0].content.length>=messages[0].content.length||
    !same(proposed[1],messages[1]))return null;
 const inputDigest=await planSha256(JSON.stringify({messages,max_tokens:spec.outputLimit}));
 const identity={requestId:r.request_id,jobId:job.id,candidateSha:r.target_sha,
  model:spec.model,modelDigest:spec.modelDigest,deviceId:spec.deviceId,inputDigest};
 const requestDigest=await planSha256(JSON.stringify(r)),evidence=[];
 for(const a of [...prior,{receipt:matches[0]}]){
  const cpu=cpuRecovery&&(!a.proof?lastCpu:a.proof.errorCode===teacherCpuGuard);
  const verify=cpu?matchesTeacherCpuAbort:matchesPinnedIncomplete;
  if(!await verify({db,record:a.receipt,identity,requestDigest,now,proof:a.proof,evidence}))return null;
 }
 if(cpuRecovery&&(!prior.every(a=>same(a.receipt.identity,matches[0].identity))||
   evidence.some(({row},i,all)=>i>0&&row.created_at<all[i-1].row.finished_at)))return null;
 return {inputDigest,evidence};
}

const terminal=`EXISTS (SELECT 1 FROM computer_commands c WHERE c.id=? AND c.device_id=? AND c.session_id=?
 AND c.status='FAILED' AND c.error_code=?
 AND c.plan_json=? AND c.result_json IS ? AND c.created_at=? AND c.claimed_at=? AND c.finished_at=?)`;

// Called only when ordinary selection yielded no job. Rotation never creates
// another mission or calls an AI. All commands remain in their original journal.
export async function resumeParkedTeacher({env,runtimeLeaseOwner,signal,fetchImpl=fetch,epochMs=0,eligible}={}){
 try{
  if(!localTeacherEnabled(env)||!['true','PINNED_INCOMPLETE'].includes(env.MEL_MAX2_TEACHER_PARK_EXHAUSTED)||signal?.aborted)return null;
  const db=env.DB,now=Date.now(),repository=new D1DevJobRepository(db);
  const control=await readAutonomyControl(db),intent=control.max2_one_click_intent,policy=readMax2OneClickPolicy(env);
  if(!max2OneClickIntentMatches(intent,control,policy,now))return null;
  // Rotate across the whole eligible set, one examination per minute. Do
  // not starve newer jobs behind a permanently invalid first row.
  const row=await db.prepare(`WITH parked AS (
    SELECT id,row_number() OVER (ORDER BY updated_at,id) AS position,count(*) OVER () AS total FROM dev_jobs
    WHERE requested_by='mel-autonomy' AND status='WAITING_DEPENDENCY' AND updated_at>=?
     AND json_extract(result_json,'$.dependency_wait.reason')='MAX2_LOCAL_TEACHER_RETRY_LIMIT'
     AND json_extract(result_json,'$.teacher_reinspection') IS NULL)
   SELECT id FROM parked WHERE position=1+(? % total) AND NOT EXISTS (${SINGLE_FLIGHT_AUTONOMY_JOB_SQL}) LIMIT 1`)
   .bind(epochMs,Math.floor(now/60000)).first();
  if(!row)return null;
  const job=await repository.get(row.id);
  if(eligible?.(job)!==true)return null;
  const inspect=()=>inspectMax2PreTeacherAdmission({env,repository,job,runtimeLeaseOwner,signal,purpose:'reinspect-parked'});
  const valid=a=>a.allowed&&a.workerSha===intent.workerSha&&a.ownerControlVersion===intent.ownerControlVersion;
  if(!valid(await inspect()))return null;
  const j=job.result_json,r=j.teacher_bridge.request,spec=policy.modelSpecs[0];
  const repo=String(env.MEL_GITHUB_REPOSITORY||'adrienlopezcarreras-pixel/meliturgos-cloudflare');
  if(!job.optional_context?.roadmap_id||r.candidate.repository!==repo||r.candidate.branch!=='candidate/mel-clean-autonomy'||
     r.target_sha===intent.workerSha||(j.autonomy_queue_pass!=null&&j.autonomy_queue_pass.round!==1)||j.dependency_wait.prerequisites?.length!==0)return null;
  const cpuRecovery=j.dependency_wait.cpu_guard===true||j.max2_local_teacher_retry_archive?.some(a=>
    a?.receipt?.requestId===r.request_id&&a?.proof?.errorCode===teacherCpuGuard)===true;
  if(cpuRecovery&&env.MEL_MAX2_TEACHER_CPU_RECOVERY!=='COOLDOWN_AND_ROTATE')return null;
  const change=await shorterReview(db,job,spec,now,cpuRecovery);
  if(change?.evidence.length!==3||(cpuRecovery&&change.evidence.some(({row})=>!hasEmptyTeacherOutput(row))))return null;
  const head=await createGitHubCodeReader({repository:repo,branch:r.candidate.branch,token:String(env.MEL_GITHUB_TOKEN||''),fetchImpl}).head();
  if(head.remote_verified!==true||head.sha!==intent.workerSha)return null;
  const plan=await proposeParkedTeacherReinspection({db,job,verifiedCandidateSha:head.sha,now});
  if(!plan||!valid(await inspect()))return null;
  const raw=await db.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first();
  const c=JSON.parse(raw.metadata_json);
  if(!same(c.max2_one_click_intent,intent)||!max2OneClickIntentMatches(intent,c,policy))return null;
  const cpuRecoveryAfter=cpuRecovery?change.evidence.at(-1).row.finished_at+120000:null;
  const readiness=await readMax2LocalReadiness(env,{requirePinnedModel:true,cpuRecoveryAfter});
  if(max2LocalTeacherReadinessBlock({authorized:true,readiness,expectedDeviceId:spec.deviceId})||signal?.aborted)return null;
  const liveProfile=await readMax2ArchiveProfile(db,spec.deviceId);
  if(!liveProfile||liveProfile[0]!==readiness.profile||signal?.aborted)return null;
  const next={...j,teacher_bridge:null,
   autonomy_queue_pass:{passive:true,round:2,previous_status:'WAITING_DEPENDENCY',deferred_at:now},
   teacher_bridge_history:[...(j.teacher_bridge_history||[]),plan.archivedBridge],
   teacher_reinspection:{schema:'mel.max2.teacher-reinspection/v1',strategy,previous_input:change.inputDigest,
    reason:cpuRecovery?'CPU_GUARD':'PINNED_INCOMPLETE',prior_wait:j.dependency_wait,at:now}};
  delete next.dependency_wait;
  const updated=Math.max(job.updated_at+1,Date.now());
  const scoped=repository.scopeAutonomyRuntimeWrites({owner:runtimeLeaseOwner,controlVersion:intent.ownerControlVersion,signal});
  const result=await scoped.prepareRuntimeMutation(`UPDATE dev_jobs SET status='QUEUED',updated_at=?,result_json=?,plan_json=?,error=NULL
   WHERE id=? AND status='WAITING_DEPENDENCY' AND requested_by='mel-autonomy' AND updated_at=?
    AND result_json=? AND plan_json=? AND optional_context=? AND goal IS ?
    AND COALESCE(files_json,'[]')=? AND COALESCE(tests_json,'[]')=? AND COALESCE(patch_json,'null')=?
    AND NOT EXISTS (${SINGLE_FLIGHT_AUTONOMY_JOB_SQL})
    AND EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control' AND metadata_json=?)
    AND ${clock}<? AND EXISTS (SELECT 1 FROM computer_devices WHERE id=? AND halted=0
      AND json_extract(metadata,'$.remote_access_enabled')=1 AND json_extract(metadata,'$.local_compute_enabled')=1
      AND ${MAX2_ARCHIVE_PROFILE_SQL})
    AND ${change.evidence.map(()=>terminal).join(' AND ')}`)
   .bind(updated,JSON.stringify(next),JSON.stringify({...job.plan_json,revision:plan.revision}),
    job.id,job.updated_at,JSON.stringify(j),JSON.stringify(job.plan_json),JSON.stringify(job.optional_context),job.goal,
    JSON.stringify(job.files_json||[]),JSON.stringify(job.tests_json||[]),JSON.stringify(job.patch_json??null),
    raw.metadata_json,intent.expiresAt,spec.deviceId,...liveProfile,
    ...change.evidence.flatMap(({commandId,row})=>[commandId,spec.deviceId,row.session_id,row.error_code,row.plan_json,row.result_json,row.created_at,row.claimed_at,row.finished_at])).run();
  if(result?.meta?.changes!==1||result.success===false)return null;
  const saved=await repository.get(job.id);
  if(saved?.status!=='QUEUED'||saved.updated_at!==updated||!same(saved.result_json,next))return null;
  return {id:job.id,status:'QUEUED',strategy,...(cpuRecovery?{cpuRecovery:true}:{}),releaseAuthorized:false,requiresFreshInspection:true};
 }catch{return null;}
}

// A CORE repair occupies the active slot and has no roadmap dependency to
// park against. After the same three terminal proofs as a parked review,
// keep that exact slot for ONE new inspection. Do not waive an approval,
// create a new job, submit a command or change the prior retry counter.
export async function reinspectExhaustedCoreTeacher({env,job,runtimeLeaseOwner,signal,fetchImpl=fetch}={}){
 const deferred=isDeferredCoreTeacher(job);
 const j=job?.result_json,history=j?.teacher_bridge_history??[];
 const b=deferred?history.at(-1):j?.teacher_bridge,r=b?.request;
 const review=deferred?{...job,status:'WAITING_TEACHER',result_json:{...j,teacher_bridge:b}}:job;
 if(review?.status!=='WAITING_TEACHER'||job.optional_context?.source!=='error-ledger'||
    (!deferred&&b?.status!=='WAITING_TEACHER')||b?.review!=null||r?.spec?.local_planning_prompt_version!==6||
    !localTeacherEnabled(env)||!['true','PINNED_INCOMPLETE'].includes(env.MEL_MAX2_TEACHER_PARK_EXHAUSTED)||
    !Array.isArray(j.max2_local_teacher_retry_archive)||j.max2_local_teacher_retry_archive.length<2||
    !Array.isArray(history)||history.length>=(deferred?21:20)||history.filter(h=>h?.request?.request_id===r.request_id).length!==(deferred?1:0)||
    j.teacher_reinspection||(!deferred&&j.dependency_wait)||j.max2_implementation_intent||j.max2_local_journal?.length||
    j.max2_provider_journal?.length||j.max2_repair_revision||(!deferred&&j.autonomy_queue_pass)||j.dev_bridge||j.teacher_handoff||
    j.last_teacher_handoff||j.bridge_package||j.bridge_preparation_attempt||j.candidate_ci_failure||j.council_review||
    job.patch_json||job.files_json?.length||job.tests_json?.length||signal?.aborted)return null;
 try{
  const {verifiedIncidentContract}=await import('./core-repair.js');
  const {isBoundedIncidentPlan}=await import('./max2-local-plan-json.js');
  const db=env.DB,now=Date.now(),repository=new D1DevJobRepository(db);
  if(!isBoundedIncidentPlan(review)||!await verifiedIncidentContract(db,job,{requirePriority:true}))return null;
  const control=await readAutonomyControl(db),intent=control.max2_one_click_intent,policy=readMax2OneClickPolicy(env);
  if(!max2OneClickIntentMatches(intent,control,policy,now))return null;
  const valid=async()=>{
   const a=await inspectMax2PreTeacherAdmission({env,repository,job,runtimeLeaseOwner,signal,purpose:deferred?'reinspect-core':'mirror'});
   return a.allowed&&a.workerSha===intent.workerSha&&a.ownerControlVersion===intent.ownerControlVersion;
  };
  if(!await valid())return null;
  const spec=policy.modelSpecs[0];
  const submitted=j.max2_local_teacher_receipts.find(x=>x.requestId===r.request_id);
  if(!submitted)return null;
  // CORE keeps the slot rather than parking against a roadmap item. The
  // final CPU abort has not been archived and has no dependency_wait flag.
  // Read only the discriminator here. shorterReview re-reads all three
  // complete proofs and the terminal rows are pinned at the SQL write.
  const allowCpu=env.MEL_MAX2_TEACHER_CPU_RECOVERY==='COOLDOWN_AND_ROTATE';
  const lastCpu=allowCpu&&(await db.prepare("SELECT error_code FROM computer_commands WHERE id=? AND device_id=? AND status='FAILED'")
   .bind(submitted.commandId,spec.deviceId).first())?.error_code===teacherCpuGuard;
  const cpuRecovery=lastCpu||j.max2_local_teacher_retry_archive.some(a=>
   a.receipt.requestId===r.request_id&&a.proof?.errorCode===teacherCpuGuard);
  if(cpuRecovery&&!allowCpu)return null;
  const change=await shorterReview(db,review,spec,now,cpuRecovery,lastCpu);
  if(change?.evidence.length!==3||(cpuRecovery&&change.evidence.some(({row})=>!hasEmptyTeacherOutput(row))))return null;
  const old=submitted.identity;
  // The candidate may have moved ahead of the installed Worker while the
  // earlier review ran. All three records must pin that same pair. This
  // permits retiring failures only, never adopting a verdict from the pair.
  const current=!deferred&&old.workerSha===r.target_sha&&old.workerSha===intent.workerSha&&
   old.ownerControlVersion===intent.ownerControlVersion;
  const rotated=old.workerSha!==intent.workerSha&&old.ownerControlVersion<intent.ownerControlVersion;
  if(!current&&!rotated)return null;
  const previous=j.max2_local_teacher_retry_archive.filter(a=>a.receipt.requestId===r.request_id);
  if(!previous.every(a=>same(a.receipt.identity,old))||
     change.evidence.some(({row},i,all)=>i>0&&row.created_at<all[i-1].row.finished_at))return null;
  const repo=String(env.MEL_GITHUB_REPOSITORY||'adrienlopezcarreras-pixel/meliturgos-cloudflare');
  if(r.candidate?.repository!==repo||r.candidate.branch!=='candidate/mel-clean-autonomy')return null;
  const head=await createGitHubCodeReader({repository:repo,branch:r.candidate.branch,token:String(env.MEL_GITHUB_TOKEN||''),fetchImpl}).head();
  if(head.remote_verified!==true||head.sha!==intent.workerSha||signal?.aborted)return null;
  const raw=await db.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first();
  const ledger=await db.prepare("SELECT e.fingerprint,e.repairs,s.request_json FROM mel_error_ledger e "+
   "JOIN mel_error_repair_snapshot s ON s.fingerprint=e.fingerprint AND s.generation=e.repairs "+
   "WHERE e.status='QUEUED' AND e.job_id=? LIMIT 1").bind(job.id).first();
  if(!ledger||!same(JSON.parse(raw.metadata_json).max2_one_click_intent,intent)||
     !await verifiedIncidentContract(db,job,{requirePriority:true})||!await valid())return null;
  let readiness;
  if(cpuRecovery){
   const cpuRecoveryAfter=change.evidence.at(-1).row.finished_at+120000;
   readiness=await readMax2LocalReadiness(env,{requirePinnedModel:true,cpuRecoveryAfter});
   const code=max2LocalTeacherReadinessBlock({authorized:true,readiness,expectedDeviceId:spec.deviceId});
   if(code)return deferred||signal?.aborted?null:{handled:true,kind:'WAIT',code,advanced:false,releaseAuthorized:false,cloudFallbackAllowed:false};
  }
  const liveProfile=await readMax2ArchiveProfile(db,spec.deviceId);
  if(!liveProfile||(cpuRecovery&&liveProfile[0]!==readiness.profile)||signal?.aborted)return null;
  const at=new Date().toISOString(),reason=cpuRecovery?'TEACHER_CORE_CPU_GUARD_EXHAUSTED':'TEACHER_CORE_PINNED_INCOMPLETE_EXHAUSTED';
  const next={...j,teacher_bridge:null,teacher_bridge_history:deferred?history:[...history,{...b,status:'STALE',
   stale_at:at,stale_reason:reason,current_candidate_sha:head.sha}],
   teacher_reinspection:{schema:'mel.max2.teacher-reinspection/v1',strategy,previous_input:change.inputDigest,
    reason:cpuRecovery?'CPU_GUARD':'PINNED_INCOMPLETE',at:now}};
  if(deferred){
   next.autonomy_queue_pass={...j.autonomy_queue_pass,passive:false,resumed_at:now};
   if(j.dependency_wait)next.teacher_reinspection.prior_wait=j.dependency_wait;
   delete next.dependency_wait;
  }
  const plan={...job.plan_json,revision:{requested_at:at,previous_request_id:r.request_id,
   previous_target_sha:r.target_sha,current_candidate_sha:head.sha,reason,reuse_council_preflight:true}};
  const updated=Math.max(job.updated_at+1,Date.now());
  const scoped=repository.scopeAutonomyRuntimeWrites({owner:runtimeLeaseOwner,controlVersion:intent.ownerControlVersion,signal});
  const result=await scoped.prepareRuntimeMutation(`UPDATE dev_jobs SET status='PLANNING',updated_at=?,result_json=?,plan_json=?,error=NULL
   WHERE id=? AND status=? AND requested_by='mel-autonomy' AND updated_at=?
    AND result_json=? AND plan_json=? AND optional_context=? AND goal IS ?
    AND COALESCE(files_json,'[]')=? AND COALESCE(tests_json,'[]')=? AND COALESCE(patch_json,'null')=?
    AND ${deferred?'NOT EXISTS':'id='}(${SINGLE_FLIGHT_AUTONOMY_JOB_SQL})
    AND EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control' AND metadata_json=?)
    AND ${clock}<? AND EXISTS (SELECT 1 FROM computer_devices WHERE id=? AND halted=0
      AND json_extract(metadata,'$.remote_access_enabled')=1 AND json_extract(metadata,'$.local_compute_enabled')=1
      AND ${MAX2_ARCHIVE_PROFILE_SQL})
    AND EXISTS (SELECT 1 FROM mel_error_ledger e JOIN mel_error_repair_snapshot s
      ON s.fingerprint=e.fingerprint AND s.generation=e.repairs
      WHERE e.job_id=dev_jobs.id AND e.status='QUEUED' AND e.fingerprint=? AND e.repairs=? AND s.request_json=?
       AND e.fingerprint=e.source||'|'||e.code)
    AND ${change.evidence.map(()=>terminal).join(' AND ')}`)
   .bind(updated,JSON.stringify(next),JSON.stringify(plan),job.id,job.status,job.updated_at,JSON.stringify(j),
    JSON.stringify(job.plan_json),JSON.stringify(job.optional_context),job.goal,
    JSON.stringify(job.files_json||[]),JSON.stringify(job.tests_json||[]),JSON.stringify(job.patch_json??null),
    raw.metadata_json,intent.expiresAt,spec.deviceId,...liveProfile,ledger.fingerprint,ledger.repairs,ledger.request_json,
    ...change.evidence.flatMap(({commandId,row})=>[commandId,spec.deviceId,row.session_id,row.error_code,row.plan_json,row.result_json,row.created_at,row.claimed_at,row.finished_at])).run();
  if(result?.meta?.changes!==1||result.success===false)return null;
  const saved=await repository.get(job.id);
  if(saved?.status!=='PLANNING'||saved.updated_at!==updated||!same(saved.result_json,next)||!same(saved.plan_json,plan))return null;
  return {handled:true,kind:'LOCAL_TEACHER_STALE_ARCHIVED',
   code:cpuRecovery?'MAX2_TEACHER_CPU_REINSPECTION_QUEUED':'MAX2_LOCAL_TEACHER_REINSPECTION_REQUIRED',advanced:true,
   releaseAuthorized:false,cloudFallbackAllowed:false};
 }catch{return null;}
}
