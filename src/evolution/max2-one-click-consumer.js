import {max2PlanningSchemaMode} from './max2-local-plan-json.js';
import {candidateLaunch} from './max2-candidate-qualification.js';
// Consume only an already persisted owner delegation, under the canonical
// scheduler lease. A separately signed scope can prepare local bytes only.
// This cannot enable MAX, extend intent, repair, apply a patch or release.
import {readAutonomyControl,autonomyControlCasValues,AUTONOMY_CONTROL_CAS_PREDICATE} from './autonomy-control.js';
import {readMax2OneClickPolicy,max2OneClickIntentMatches} from './max2-one-click-policy.js';
import {isMax2LocalTeacherApproval} from './max2-preteacher-admission.js';
import {canAuthorizeMax2Pilot,normalizeMax2CutoverRequest,sealMax2OwnerCutover} from './max2-owner-cutover.js';
import {recommendPinnedAdaptiveModel} from './max2-adaptive-model-selector.js';
import {readMax2LocalReadiness} from './max2-local-only-policy.js';
import {verifyMax2AutonomyLeaseFence} from './max2-runtime-lease-fence.js';
import {AUTONOMY_RUNTIME_LEASE_KEY} from './autonomy-runtime-lease.js';
import {MAINTENANCE_FENCE_ID} from '../maintenance/maintenance-gate.js';
const wait=code=>({ok:false,code});
const hash=async v=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(v)))),b=>b.toString(16).padStart(2,'0')).join('');
export async function consumeMax2OneClickIntent({env,job,runtimeLeaseOwner,signal,fetchImpl=fetch,now=Date.now}={}){
 try{
  const policy=readMax2OneClickPolicy(env),db=env?.DB;
  if(!policy||!db?.prepare||signal?.aborted||!job?.id)return wait('MAX2_ONE_CLICK_UNAVAILABLE');
  const control=await readAutonomyControl(db),intent=control.max2_one_click_intent;
  const workerSha=String(env.MEL_DEPLOYED_GIT_SHA||(typeof MEL_DEPLOYED_GIT_SHA!=='undefined'?MEL_DEPLOYED_GIT_SHA:'')).toLowerCase();
  if(!max2OneClickIntentMatches(intent,control,policy,now())||workerSha!==intent.workerSha)return wait('MAX2_ONE_CLICK_INTENT_REQUIRED');
  if(!await verifyMax2AutonomyLeaseFence({db,owner:runtimeLeaseOwner,now:now()}))return wait('MAX2_ONE_CLICK_LEASE_REQUIRED');
  const row=await db.prepare('SELECT id,status,requested_by,goal,updated_at,optional_context,plan_json,result_json FROM dev_jobs WHERE id=?').bind(job.id).first();
  const current=row&&{...row,optional_context:JSON.parse(row.optional_context||'null'),plan_json:JSON.parse(row.plan_json||'null'),result_json:JSON.parse(row.result_json||'{}')};
  if(!current||current.updated_at!==job.updated_at||!isMax2LocalTeacherApproval(current))return wait('MAX2_LOCAL_TEACHER_REVIEW_REQUIRED');
  if(env.MEL_MAX2_LOCAL_TEACHER_ENABLED==='true'){
   const {verifyMax2LocalTeacherApprovalReceipt}=await import('./max2-local-teacher-review.js');
   if(!await verifyMax2LocalTeacherApprovalReceipt({env,job:current,intent,policy}))return wait('MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED');
  }
  const bridge=current.result_json.teacher_bridge;
  const candidateScope=candidateLaunch(env,control);
  if((control.max2_continuity?.deliveryRun||control.max2_candidate_authorization||control.reason?.startsWith('owner-candidate-package-'))&&!candidateScope)
    return wait('MAX2_LOCAL_PUBLICATION_DISABLED');
  if(candidateScope&&(bridge.request.target_sha!==workerSha||bridge.request.candidate.sha!==workerSha))
    return wait('MAX2_LOCAL_APPROVED_RELEASE_PENDING');
  const local=await readMax2LocalReadiness(env,{requirePinnedModel:true});
  if(!local.ok)return wait(local.code);
  if(local.device_id!==policy.implementationSpec.deviceId)return wait('MAX2_REVIEW_DEVICE_CHANGED');
  // Check again in the grant write. Even a change during readiness must not
  // consume the only intent for a plan the paired machine cannot transport.
  const structured=max2PlanningSchemaMode(current,bridge.request.spec?.local_planning_prompt_version)==='implement-v1';
  const transport=" AND EXISTS (SELECT 1 FROM computer_devices WHERE id=? AND platform='windows' AND halted=0 AND json_extract(metadata,'$.max2_structured_plan_contract')='v1')";
  if(structured&&!await db.prepare("SELECT 1 AS ok WHERE 1"+transport).bind(local.device_id).first())
    return wait('MAX2_LOCAL_PLAN_TRANSPORT_UNAVAILABLE');
  // A signed release can move between Teacher approval and the first
  // planning tick (e.g. while the PC lacks RAM). Keep the one-shot intent
  // intact until a fresh remote head matches. The planner still rechecks
  // independently after the grant write, including during inspection.
  if(candidateScope){
   try{
    const {inspectMax2PackageHead}=await import('./autonomy-implementation-planner.js');
    const head=await inspectMax2PackageHead(env,bridge,fetchImpl);
    if(head!==workerSha)return wait('MAX2_LOCAL_APPROVED_HEAD_UNCONFIRMED');
   }catch(error){
    const changed=error?.code==='TEACHER_APPROVAL_CANDIDATE_SHA_STALE'&&
     error.approved_candidate_sha===workerSha&&/^[a-f0-9]{40}$/.test(error.current_candidate_sha)&&error.current_candidate_sha!==workerSha;
    return wait(changed?'MAX2_LOCAL_APPROVED_RELEASE_PENDING':'MAX2_LOCAL_APPROVED_HEAD_UNCONFIRMED');
   }
  }
  // Select before sealing a new grant; signed publication scopes retain their fixed model.
  const adaptiveEnabled=policy.adaptiveImplementation===true&&!candidateScope;
  // Generic performance rows are keyed by model name and task, not digest.
  // Only pinned outcome evidence may influence an owner-authorized selection.
  let coderIssueStats=null,verifiedCoderSuccesses=null;
  if(adaptiveEnabled){
   try{
    const {readPinnedCoderIssueStats,readPinnedVerifiedCoderSuccesses}=await import('../learning/max2-coder-feedback.js');
    const observationWindow=new Map();
    coderIssueStats=await readPinnedCoderIssueStats(db,policy.modelSpecs,observationWindow);
    verifiedCoderSuccesses=await readPinnedVerifiedCoderSuccesses(db,policy.modelSpecs,observationWindow);
   }catch{/* Missing history is not evidence of success or failure. */}
  }
  const adaptiveSnapshot=local.adaptive_telemetry;
  if(adaptiveEnabled&&(!['cpu_percent','free_ram_mb','active_jobs','observed_at','gpu_available'].every(key=>Object.hasOwn(adaptiveSnapshot??{},key))))return wait('MAX2_ADAPTIVE_IMPLEMENTATION_UNAVAILABLE');
  const adaptive=await recommendPinnedAdaptiveModel({readiness:local,modelSpecs:policy.modelSpecs,
    phase:'IMPLEMENT',coderIssueStats,verifiedCoderSuccesses,messages:[{role:'user',content:String(current.goal||'')}]});
  const implementationSpec=adaptiveEnabled?policy.modelSpecs.find(s=>adaptive.ok&&s.model===adaptive.model&&s.modelDigest===adaptive.modelDigest&&s.deviceId===adaptive.deviceId):policy.implementationSpec;
  if(!implementationSpec)return wait('MAX2_ADAPTIVE_IMPLEMENTATION_UNAVAILABLE');
  // This is a digest of a real machine-checked review, not a human signature.
  const review={schema:'mel.max2.one-click-review/v1',policy,workerSha,launchGateDigest:intent.launchGateDigest,
    ownerControlVersion:intent.ownerControlVersion,jobId:current.id,jobRevision:current.updated_at,
    candidateSha:bridge.request.candidate.sha,teacherRequestId:bridge.request.request_id,
    ...(candidateScope?{candidateScope}:{}),
    ...(adaptiveEnabled?{selectedImplementationSpec:implementationSpec}:{}),
    teacherReviewDigest:await hash({request:bridge.request,review:bridge.review,evidence:bridge.evidence})};
  const safetyReviewDigest=await hash(review);
  const request=normalizeMax2CutoverRequest({schema:'mel.max2.cutover-request/v1',confirm:true,
    jobId:review.jobId,workerSha,candidateSha:review.candidateSha,teacherRequestId:review.teacherRequestId,
    safetyReviewDigest,executionPolicy:'LOCAL_ONLY',localPublication:Boolean(candidateScope),
    ...(policy.missionDecomposition===true?{missionDecomposition:true}:{}),modelSpecs:policy.modelSpecs,
    implementationSpec,ttlMinutes:policy.ttlMinutes});
  if(!request||!canAuthorizeMax2Pilot(current,request))return wait('MAX2_ONE_CLICK_EXACT_REVIEW_REQUIRED');
  const at=now();
  if(signal?.aborted||!max2OneClickIntentMatches(intent,control,readMax2OneClickPolicy(env),at)||
     !await verifyMax2AutonomyLeaseFence({db,owner:runtimeLeaseOwner,now:at}))return wait('MAX2_ONE_CLICK_FENCE_CHANGED');
  if(candidateScope&&JSON.stringify(candidateLaunch(env,control))!==JSON.stringify(candidateScope))return wait('MAX2_ONE_CLICK_FENCE_CHANGED');
  const grant=sealMax2OwnerCutover(request,control,{approvedAt:at});
  if(!grant)return wait('MAX2_ONE_CLICK_INVALID_GRANT');
  const updatedAt=Math.max(at,Number(control.updated_at)+1);
  const next={...control,updated_at:updatedAt,max2_cutover:grant,max2_one_click_review:review};
  delete next.max2_one_click_intent;
  const sql='UPDATE dev_bridge_state SET last_seen=?,status=?,metadata_json=? WHERE '+AUTONOMY_CONTROL_CAS_PREDICATE+' AND metadata_json=?'+
    " AND EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND status=? AND last_seen>?)"+
    " AND NOT EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND upper(status) NOT IN ('CLEAR','RUNNING'))"+
    " AND EXISTS (SELECT 1 FROM dev_jobs WHERE id=? AND status='TEACHER_APPROVED' AND updated_at=? AND result_json=? AND plan_json IS ? AND optional_context IS ? AND goal IS ?)"+(structured?transport:"");
  const result=await db.prepare(sql).bind(updatedAt,next.status,JSON.stringify(next),...autonomyControlCasValues(control,{exact:true}),
    AUTONOMY_RUNTIME_LEASE_KEY,'LEASED:'+runtimeLeaseOwner,at,MAINTENANCE_FENCE_ID,current.id,row.updated_at,row.result_json,row.plan_json,row.optional_context??null,row.goal??null,...(structured?[local.device_id]:[])).run();
  if(Number(result?.meta?.changes??result?.changes??0)!==1)return wait('MAX2_ONE_CLICK_FENCE_CHANGED');
  return {ok:true,code:'MAX2_ONE_CLICK_GRANT_RECORDED',adaptiveRecommendation:adaptive.ok?
    {model:adaptive.model,complexity:adaptive.complexity,activationAuthorized:adaptiveEnabled}:null};
 }catch{return wait('MAX2_ONE_CLICK_RECONCILIATION_REQUIRED');}
}
