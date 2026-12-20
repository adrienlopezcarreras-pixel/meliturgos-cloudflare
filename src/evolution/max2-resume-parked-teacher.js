import {D1DevJobRepository} from '../dev/d1-dev-job-repository.js';
import {planSha256} from '../portability/atomic-dispatch.mjs';
import {createGitHubCodeReader} from '../capabilities/github-code-capabilities.js';
import {readAutonomyControl} from './autonomy-control.js';
import {readMax2OneClickPolicy,max2OneClickIntentMatches} from './max2-one-click-policy.js';
import {inspectMax2PreTeacherAdmission} from './max2-preteacher-admission.js';
import {readMax2LocalReadiness} from './max2-local-only-policy.js';
import {SINGLE_FLIGHT_AUTONOMY_JOB_SQL} from './provider-exhaustion-rotation.js';
import {buildLocalTeacherMessages,localTeacherEnabled,matchesPinnedIncomplete,max2LocalTeacherReadinessBlock} from './max2-local-teacher-review.js';
import {proposeParkedTeacherReinspection} from './max2-parked-teacher-reinspection-plan.js';

const strategy='compact-feedback-v1';
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const clock="(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";

// A newer SHA alone is never a strategy. Only use the shorter format once,
// after checking the exact three failed model responses against their inputs.
async function shorterReview(db,job,spec,now){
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
  if(!await matchesPinnedIncomplete({db,record:a.receipt,identity,requestDigest,now,proof:a.proof,evidence}))return null;
 }
 return {inputDigest,evidence};
}

const terminal=`EXISTS (SELECT 1 FROM computer_commands c WHERE c.id=? AND c.device_id=? AND c.session_id=?
 AND c.status='FAILED' AND c.error_code='SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE'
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
  const change=await shorterReview(db,job,spec,now);
  if(change?.evidence.length!==3)return null;
  const head=await createGitHubCodeReader({repository:repo,branch:r.candidate.branch,token:String(env.MEL_GITHUB_TOKEN||''),fetchImpl}).head();
  if(head.remote_verified!==true||head.sha!==intent.workerSha)return null;
  const plan=await proposeParkedTeacherReinspection({db,job,verifiedCandidateSha:head.sha,now});
  if(!plan||!valid(await inspect()))return null;
  const raw=await db.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first();
  const c=JSON.parse(raw.metadata_json);
  if(!same(c.max2_one_click_intent,intent)||!max2OneClickIntentMatches(intent,c,policy))return null;
  const readiness=await readMax2LocalReadiness(env,{requirePinnedModel:true});
  if(max2LocalTeacherReadinessBlock({authorized:true,readiness,expectedDeviceId:spec.deviceId})||signal?.aborted)return null;
  const next={...j,teacher_bridge:null,
   autonomy_queue_pass:{passive:true,round:2,previous_status:'WAITING_DEPENDENCY',deferred_at:now},
   teacher_bridge_history:[...(j.teacher_bridge_history||[]),plan.archivedBridge],
   teacher_reinspection:{schema:'mel.max2.teacher-reinspection/v1',strategy,previous_input:change.inputDigest,
    reason:'PINNED_INCOMPLETE',prior_wait:j.dependency_wait,at:now}};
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
      AND json_extract(metadata,'$.local_compute_profile')='light')
    AND ${change.evidence.map(()=>terminal).join(' AND ')}`)
   .bind(updated,JSON.stringify(next),JSON.stringify({...job.plan_json,revision:plan.revision}),
    job.id,job.updated_at,JSON.stringify(j),JSON.stringify(job.plan_json),JSON.stringify(job.optional_context),job.goal,
    JSON.stringify(job.files_json||[]),JSON.stringify(job.tests_json||[]),JSON.stringify(job.patch_json??null),
    raw.metadata_json,intent.expiresAt,spec.deviceId,
    ...change.evidence.flatMap(({commandId,row})=>[commandId,spec.deviceId,row.session_id,row.plan_json,row.result_json,row.created_at,row.claimed_at,row.finished_at])).run();
  if(result?.meta?.changes!==1||result.success===false)return null;
  const saved=await repository.get(job.id);
  if(saved?.status!=='QUEUED'||saved.updated_at!==updated||!same(saved.result_json,next))return null;
  return {id:job.id,status:'QUEUED',strategy,releaseAuthorized:false,requiresFreshInspection:true};
 }catch{return null;}
}
