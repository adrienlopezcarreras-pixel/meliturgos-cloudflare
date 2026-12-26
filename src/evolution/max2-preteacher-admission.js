import { isRetiredLocalReviewPreflight } from './development-preflight.js';
import {proofStrategyCouncilProposal} from './max2-incident-learning.js';
import { deriveDevelopmentJobId } from './development-request-identity.js';
import {isBoundedIncidentPlan,isMax2ProofPlan} from './max2-local-plan-json.js';
// Read-only admission for preparation of a local Teacher request.
// This is NOT a cutover grant, an inference permission, or a release gate.
import { verifyMax2AutonomyLeaseFence } from './max2-runtime-lease-fence.js';
import { canAuthorizeMax2Pilot, isMax2ReceiptMission } from './max2-owner-cutover.js';
import { ROADMAP_RECERTIFICATION_PROFILES } from '../roadmap/runtime-recertification.js';
import {isResumableMax2Round} from './max2-retry-round.js';

const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const STAGES = new Set(['PLANNING', 'COUNCIL_COMPLETE']);
const wait = code => ({ allowed: false, code, executionPolicy: 'LOCAL_ONLY',
  inferenceAllowed: false, developmentAllowed: false, releaseAuthorized: false });
export function deployedSha(env) {
  try {
    const sha = String(env?.MEL_DEPLOYED_GIT_SHA ||
      (typeof MEL_DEPLOYED_GIT_SHA !== 'undefined' ? MEL_DEPLOYED_GIT_SHA : '')).toLowerCase();
    return SHA.test(sha) ? sha : null;
  } catch { return null; }
}
async function controlSnapshot(db, sha) {
  const row = await db.prepare('SELECT status,last_seen,metadata_json FROM dev_bridge_state WHERE bridge_id=?')
    .bind('mel-autonomy-control').first();
  const raw = JSON.parse(row?.metadata_json || '{}');
  if (!['RUNNING', 'MAX_AUTONOMY'].includes(row?.status) ||
    raw.owner_stopped === true ||          // on garde seulement l’arrêt propriétaire
    raw.repair != null || raw.repair_invalid === true)
  return null;
  // A read of a different generation must not reserve this mission. The
  // scheduler reconciles the live binding before it retries the read.
  if(raw.paused || raw.max_autonomy!==true || raw.max2_cutover || raw.max2_release_reauthorization_required ||
     raw.launch_approved_sha!==sha || !DIGEST.test(raw.launch_gate_digest||'') ||
     !Number.isSafeInteger(raw.owner_control_version) || raw.owner_control_version<=0) return null;
  return { version: raw.owner_control_version, lastSeen: row.last_seen,
    status: row.status, metadata: row.metadata_json };
}
export function isMax2LocalTeacherRequest(job) {
  const b = job?.result_json?.teacher_bridge, p = job?.plan_json?.preflight;
  const retiredReceipt = b?.request?.council?.status === 'REMOVED' &&
    b.request.council.removed === true &&
    b.request.council.code === 'COUNCIL_REMOVED' &&
    (Object.keys(b.request.council).length === 3 ||
     Object.keys(b.request.council).length === 4 && b.request.council.development_allowed === false);
  const historicalPreflight = p?.removed !== true && p?.code !== 'COUNCIL_REMOVED' &&
    p?.council?.degraded === true && p.council.development_allowed === false;
  const historical = b?.request?.council?.status === 'DEGRADED' &&
    b.request.council.removed !== true && b.request.council.development_allowed === false &&
    historicalPreflight;
  // Existing local preparations may receive a new retired receipt. Their
  // negative historical preflight remains unchanged, not an authorization.
  const retired = retiredReceipt && (isRetiredLocalReviewPreflight(p) || historicalPreflight);
  return Boolean(b?.request?.type === 'MEL_TEACHER_REVIEW_REQUEST' &&
    typeof b.request.request_id === 'string' && b.request.request_id.length &&
    SHA.test(b.request.target_sha || '') &&
    b.request.candidate?.sha === b.request.target_sha &&
    b.request.provenance?.job_id === job.id &&
    b.request.spec?.execution_policy === 'LOCAL_ONLY' &&
    b.request.spec?.code_generation_allowed === false &&
    b.evidence?.execution_policy === 'LOCAL_ONLY' &&
    b.evidence?.candidate_sha === b.request.target_sha &&
    job.plan_json?.max2_execution_policy === 'LOCAL_ONLY' &&
    p?.execution_policy === 'LOCAL_ONLY' &&
    p.provider_invocation_attempted === false && p.cloud_fallback_allowed === false &&
    (retired || historical));
}
// A production initial grant must bind the actual local review and its
// matching SHA. A repair grant uses its separately signed repair protocol.
export function isMax2LocalTeacherApproval(job) {
  const b=job?.result_json?.teacher_bridge;
  return isMax2LocalTeacherRequest(job) && b.status==='ANSWERED' &&
    b.request.spec?.strategy_recovery_review===undefined &&
    b.review?.request_id===b.request.request_id &&
    b.review?.target_sha===b.request.target_sha &&
    b.review?.verdict==='APPROVE_PLAN' && b.review?.development_allowed===true;
}
// Only untouched pre-implementation legacy reviews can be retired here.
// Anything with a package, repair, handoff or execution receipt needs its
// dedicated recovery route, never an automatic reset.
export function isRetirableMax1TeacherReview(job) {
  const j=job?.result_json,b=j?.teacher_bridge;
  return Boolean(job?.requested_by==='mel-autonomy' &&
    ['WAITING_TEACHER','TEACHER_APPROVED'].includes(job.status) &&
    ['WAITING_TEACHER','ANSWERED'].includes(b?.status) &&
    b?.request?.request_id && !isMax2LocalTeacherRequest(job) &&
    !isMax2ReceiptMission(job) &&
    !j.teacher_handoff && !j.last_teacher_handoff && !j.dev_bridge &&
    !j.bridge_package && !j.bridge_preparation_attempt &&
    !j.mentor_proposal_checkpoint && !j.candidate_ci_failure &&
    !j.autonomy_completion && !j.council_review &&
    !j.work_dag && !j.implementation_proposal && !j.bridge_preparation &&
    !j.repair_cycle && !j.runtime_retry &&
    Array.isArray(job.files_json) && job.files_json.length===0 &&
    !job.patch_json && Array.isArray(job.tests_json) && job.tests_json.length===0 &&
    (j.max2_legacy_teacher_archive==null || Array.isArray(j.max2_legacy_teacher_archive)));
}
// An old local approval may be retired only before any implementation work.
export function isRetirableMax2LocalApproval(job){
 const j=job?.result_json,b=j?.teacher_bridge,r=b?.request;
 return Boolean(job?.status==='TEACHER_APPROVED'&&isMax2LocalTeacherApproval(job)&&
   r?.version===2&&r.provenance?.source==='MEL_RUNTIME_CRON'&&b.evidence?.runtime_generated===true&&
   canAuthorizeMax2Pilot(job,{jobId:job.id,teacherRequestId:r.request_id,candidateSha:r.target_sha})&&
   !j.teacher_handoff&&!j.last_teacher_handoff&&!j.dev_bridge&&!j.bridge_package&&
   !j.autonomy_completion&&!j.council_review&&!job.patch_json&&
   Array.isArray(job.files_json)&&job.files_json.length===0&&
   Array.isArray(job.tests_json)&&job.tests_json.length===0);
}
// Reinspection can keep a slot that the scheduler already claimed. This
// marker cannot turn a passive row into a holder or admit another queue pass.
export function hasResumedMax2TeacherSlot(job){
 const p=job?.result_json?.autonomy_queue_pass;
 return job?.requested_by==='mel-autonomy'&&['TEACHER_APPROVED','WAITING_TEACHER'].includes(job.status)&&
   isResumableMax2Round(job)&&p.passive===false&&['TEACHER_APPROVED','WAITING_TEACHER'].includes(p.previous_status)&&
   Number.isSafeInteger(p.deferred_at)&&p.deferred_at>0&&Number.isSafeInteger(p.resumed_at)&&p.resumed_at>0;
}
// A priority incident can keep its slot across a release without a
// second queue pass. Reverify every prior receipt and the ledger link
// before retiring a replacement. No new authority follows from this shape.
export function hasRetainedIncidentSlot(job){
 const j=job?.result_json,prior=j?.max2_local_planning_archive;
 return job?.status==='TEACHER_APPROVED'&&j?.autonomy_queue_pass==null&&isBoundedIncidentPlan(job)&&
  Array.isArray(prior)&&prior.length>=1&&prior.length<=3&&
  prior[0]?.schema==='mel.max2.completed-planning-archive/v1'&&prior.every((a,i)=>a?.jobId===job.id&&
   (['mel.max2.completed-planning-archive/v1','mel.max2.unsubmitted-planning-archive/v1'].includes(a.schema)||
    i===1&&a.schema==='mel.max2.failed-planning-archive/v1'&&a.proof?.status==='FAILED'&&
    a.proof.errorCode==='SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE'));
}
// A rejected pair can retain the already occupied slot for one new
// inspection. This shape only permits the historical receipt checks below
// the scheduler lease. It cannot claim a queue entry or authorize a model.
export function hasRetainedProofSlot(job){
 const j=job?.result_json,prior=j?.max2_local_planning_archive;
 const resumed=hasResumedMax2TeacherSlot(job);
 if(job?.status!=='TEACHER_APPROVED'||(!resumed&&j?.autonomy_queue_pass!=null)||
    !Array.isArray(prior)||prior.length!==(resumed?2:1)||!isMax2ProofPlan(job))return false;
 const first=prior[0],request=first?.workDag?.max2_authority?.teacherRequestId;
 if(!request||first.schema!=='mel.max2.completed-planning-archive/v1'||first.jobId!==job.id||
    !Array.isArray(j.teacher_bridge_history))return false;
 const spec=j.teacher_bridge_history.find(h=>h?.request?.request_id===request)?.request?.spec;
 return spec?.local_planning_prompt_version===7&&spec.local_proof_transport==='bounded-text-v1'&&
   spec.local_proof_questions===undefined;
}
// A signed checkpoint may precede beforeDispatch. Neither STARTED nor
// the absence of a receipt proves execution. Recheck the slot and D1 below
// the lease before replacing any of these three disjoint shapes.
function retirablePlanShape(job,completed,unsubmitted=false){
 const j=job?.result_json,b=j?.teacher_bridge,d=j?.work_dag,r=j?.max2_local_journal;
 const spec=b?.request?.spec,version=spec?.local_planning_prompt_version;
 // Historical V1 has no explicit version. Only the known runtime
 // contracts can be archived alongside it. Never infer a version from text.
 if((completed||unsubmitted)&&version===undefined)return false;
 const started=unsubmitted&&d?.nodes?.[0]?.status==='RUNNING';
 if(unsubmitted){
  const audit=d?.audit;
  if((r!==undefined&&(!Array.isArray(r)||r.length!==0))||
     !Array.isArray(audit)||audit.length!==(started?2:1)||audit[0]?.event!=='WORK_DAG_CREATED'||
     (started&&(audit[1]?.event!=='WORK_NODE_STARTED'||audit[1].node_id!=='max2-plan-1'||
       audit[1].kind!=='TASK'||audit[1].attempt!==1))||
     !Number.isSafeInteger(d.created_at)||d.created_at<=0||d.created_at>job.updated_at||
     !audit.every(e=>Number.isSafeInteger(e.at)&&e.at>0&&e.at<=job.updated_at)||
     !Array.isArray(d.nodes)||!d.nodes.every(n=>typeof n?.payload?.requestDigest==='string'&&/^[a-f0-9]{64}$/.test(n.payload.requestDigest)))return false;
 }
 if(version!==undefined){
  if(![5,6,7,8].includes(version)||spec.local_teacher_prompt_version!==2)return false;
  const paired=spec.local_coder_prompt_version===2&&spec.local_focus?.schema==='mel.max2.local-focus/v1';
  if((spec.local_focus!==undefined||spec.local_coder_prompt_version!==undefined)&&!paired)return false;
  if(version===7&&(paired||!isMax2ProofPlan(job)||spec.roadmap_id!==job.optional_context.roadmap_id))return false;
  if((version===6||version===8)&&(!paired||j.verify_existing_rejection?.repair_required))return false;
 }
 // A second planner can expire unclaimed or terminate before its RUNNING
 // checkpoint is reconciled. The first receipt must remain fully proven.
 // This shape only admits a read. Both commands are reverified separately.
 const interrupted=!completed&&!unsubmitted&&version!==undefined&&Array.isArray(r)&&r.length===2;
 if(interrupted){
  const events=d?.audit;
  if(!Array.isArray(events)||![4,5].includes(events.length)||events[0]?.event!=='WORK_DAG_CREATED'||
     events[1]?.event!=='WORK_NODE_STARTED'||events[1].node_id!=='max2-plan-1'||events[1].attempt!==1||
     events[2]?.event!=='WORK_NODE_COMPLETED'||events[2].node_id!=='max2-plan-1'||events[2].artifact_count!==1||
     (events.length===5&&events[3]?.event!=='WORK_DAG_YIELDED_FOR_RESUME')||
     events.at(-1)?.event!=='WORK_NODE_STARTED'||events.at(-1).node_id!=='max2-plan-2'||events.at(-1).attempt!==1||
     !events.every(e=>Number.isSafeInteger(e?.at)&&e.at>0&&e.at<=job.updated_at))return false;
 }
 const planCount=version===8?1:2;
 const done=completed?planCount:interrupted?1:0;
 const dispatched=completed||interrupted?planCount:unsubmitted?0:1;
 const prior=j?.max2_local_planning_archive??[];
 const resumed=(completed||interrupted)&&hasResumedMax2TeacherSlot(job)&&Array.isArray(prior)&&prior.length===1&&
    ['mel.max2.completed-planning-archive/v1','mel.max2.failed-planning-archive/v1','mel.max2.interrupted-pair-archive/v1','mel.max2.unsubmitted-planning-archive/v1'].includes(prior[0]?.schema)&&prior[0].jobId===job.id;
 // A rejected pair may be followed by one incomplete replacement.
 // A further failure can only yield the slot, never start another call.
 const afterPair=!completed&&!unsubmitted&&!interrupted&&version===6&&
   spec.local_incident_plan==='bounded-text-v1'&&
   (prior.length===1||prior.length===2&&prior[1]?.schema==='mel.max2.failed-planning-archive/v1');
 if(!j||!Array.isArray(prior)||(prior.length&&!resumed&&!hasRetainedProofSlot(job)&&
    !((unsubmitted||completed||afterPair)&&hasRetainedIncidentSlot(job)))||
    !d||d.status!==(completed?'COMPLETED':'RUNNING')||d.job_id!==job.id||d.candidate_branch!=='candidate/mel-clean-autonomy'||
    d.candidate_sha!==b?.request?.target_sha||d.max2_execution_policy!=='LOCAL_ONLY'||
    d.max2_authority?.schema!=='mel.max2.dag-authority/v1'||d.max2_authority?.executionPolicy!=='LOCAL_ONLY'||
    d.max2_authority?.jobId!==job.id||d.max2_authority?.candidateSha!==d.candidate_sha||
    d.max2_authority?.teacherRequestId!==b?.request?.request_id||
    (!unsubmitted&&(!Array.isArray(r)||r.length!==dispatched||r.some((item,i)=>item?.nodeId!=='max2-plan-'+(i+1))))||
    !Array.isArray(d.nodes)||d.nodes.length!==planCount||!Array.isArray(d.artifacts)||d.artifacts.length!==done)return false;
 if(dispatched===2&&['commandId','operationId','sessionId'].some(key=>r[0][key]===r[1][key]))return false;
 if(!d.nodes.every((n,i)=>{
   const running=i===done&&(!unsubmitted||started);
   return n?.id==='max2-plan-'+(i+1)&&n.kind==='TASK'&&n.idempotent===true&&
    (i<done?n.status==='COMPLETED'&&n.attempts===1&&n.result!=null:
     n.status===(running?'RUNNING':'PENDING')&&n.attempts===(running?1:0)&&n.result==null)&&
    n.error==null&&n.teacher_request==null&&n.teacher_review==null&&!n.local_receipt&&
    Array.isArray(n.depends_on)&&n.depends_on.length===0&&Array.isArray(n.artifacts)&&n.artifacts.length===(i<done?1:0)&&
    n.payload?.schema==='mel.max2.receipt-step/v1'&&n.payload.phase==='PLAN'&&n.payload.policy==='LOCAL_ONLY';
 }))return false;
 // Reuse every existing prohibition on implementation, other receipts,
 // repair, handoff, patches and tests without moving the real checkpoint.
 return isRetirableMax2LocalApproval({...job,result_json:{...j,work_dag:null,max2_local_journal:[]}});
}
export function isRetirableMax2FailedPlanning(job){ return retirablePlanShape(job,false); }
export function max2RetirementPurpose(job){
 if(retirablePlanShape(job,false,true))return 'retire-unsubmitted-planning';
 if(isRetirableMax2FailedPlanning(job))return 'retire-failed-planning';
 if(retirablePlanShape(job,true))return 'retire-completed-planning';
 return 'retire-local-approval';
}
function preparable(job, purpose) {
  if(purpose==='retire-unsubmitted-planning')return retirablePlanShape(job,false,true)&&job.optional_context?.work_mode!=='VERIFY_RUNTIME';
  if(purpose==='retire-completed-planning')return retirablePlanShape(job,true)&&job.optional_context?.work_mode!=='VERIFY_RUNTIME';
  if(purpose==='retire-failed-planning')return isRetirableMax2FailedPlanning(job)&&job.optional_context?.work_mode!=='VERIFY_RUNTIME';
  const verification = purpose === 'verify' || purpose === 'verify-claim';
  if (verification && (!Object.hasOwn(ROADMAP_RECERTIFICATION_PROFILES,job?.optional_context?.roadmap_id || '') ||
      job?.result_json?.runtime_recertification || job?.result_json?.dev_bridge || job?.result_json?.bridge_package ||
      job?.result_json?.teacher_handoff || job?.patch_json || (job?.files_json?.length || 0) > 0)) return false;
  const parked=job?.status==='WAITING_DEPENDENCY'&&
    (purpose==='reinspect-parked'&&job.result_json?.dependency_wait?.reason==='MAX2_LOCAL_TEACHER_RETRY_LIMIT'||
     purpose==='return-proof-turn'&&job.result_json?.dependency_wait?.reason==='MAX2_TEACHER_PROOF_TURN')&&
    job.result_json.dependency_wait.previous_status==='WAITING_TEACHER'&&
    job.result_json.teacher_bridge?.status==='WAITING_TEACHER'&&!job.result_json.teacher_bridge.review&&
    isMax2LocalTeacherRequest(job)&&!job.result_json.last_teacher_review&&!job.result_json.dev_bridge&&
    !job.result_json.bridge_package&&!job.result_json.teacher_handoff&&!job.patch_json&&
    !job.files_json?.length&&!job.tests_json?.length;
  // Admission for inspection only. A priority repair deferred by a real
  // candidate change must additionally prove its request and every failed
  // command before the runtime can reclaim the vacant slot.
  const deferred=purpose==='reinspect-core'&&isDeferredCoreTeacher(job);
  const strategicReview=purpose==='prepare'&&job?.status==='PLANNING'&&isMax2ProofPlan(job)&&
    isMax2LocalTeacherRequest(job)&&Boolean(proofStrategyCouncilProposal(job));
  const stage = parked || deferred ? true : purpose === 'verify' ? job?.status === 'PLANNING' :
    purpose === 'verify-claim' || purpose === 'claim' ? job?.status === 'QUEUED' :
    purpose === 'mirror' ? job?.status === 'WAITING_TEACHER' &&
      job.result_json?.teacher_bridge?.status === 'WAITING_TEACHER' &&
      isMax2LocalTeacherRequest(job) :
    purpose === 'retire-local-approval' ? isRetirableMax2LocalApproval(job) :
    purpose === 'retire' ? isRetirableMax1TeacherReview(job) :
    purpose === 'prepare' && STAGES.has(job?.status);
  return typeof job?.id === 'string' && job.id.length > 0 &&
    job.requested_by === 'mel-autonomy' && stage &&
    (verification ? job.optional_context?.work_mode === 'VERIFY_RUNTIME' : job.optional_context?.work_mode !== 'VERIFY_RUNTIME') &&
    (strategicReview || parked || purpose === 'mirror' || purpose === 'retire' || purpose === 'retire-local-approval' || !job.result_json?.teacher_bridge) && !isMax2ReceiptMission(job) &&
    !job.result_json?.work_dag && !job.result_json?.implementation_proposal &&
    !job.result_json?.bridge_preparation && !job.result_json?.repair_cycle &&
    !job.result_json?.runtime_retry;
}

// The caller must be the canonical scheduler holding its existing lease,
// pass its canonical repository, and claim QUEUED jobs through its existing
// atomic claim first. Call again immediately before any guarded write;
// use the repository's existing expected-revision CAS. No writes here.
export function inspectMax2PreTeacherAdmission(args) {
  return inspectPreparation(args, false);
}

// Re-enter only the original, unimplemented, supervised chat request.
// A chat request never acquires the identity or rights of an internal job.
export function pendingOwnerPreflight(job) {
  const c=job?.optional_context;
  return job?.requested_by==='owner-chat' && /^owner-chat-[a-f0-9]{32}$/.test(job.id) &&
    ['QUEUED','COUNCIL_COMPLETE'].includes(job.status) && job.approval_status==='PENDING' &&
    c?.source==='owner-chat' && c.candidate_branch_only===true && c.zero_added_cost===true &&
    c.rule==='AI_COUNCIL_BEFORE_CODE' && !c.work_mode && !c.roadmap_id &&
    typeof job.goal==='string' && job.goal.trim().length>0 && job.goal.length<=4000 &&
    !job.candidate_branch && job.patch_json==null && Array.isArray(job.files_json) && !job.files_json.length &&
    Array.isArray(job.tests_json) && !job.tests_json.length && !isMax2ReceiptMission(job) &&
    !Object.keys(job.result_json||{}).length &&
    Object.keys(job.plan_json||{}).every(k=>['max2_execution_policy','preflight','module_lab','chat_preflight_retry'].includes(k)) &&
    (!job.plan_json?.preflight || job.plan_json.max2_execution_policy==='LOCAL_ONLY' &&
      job.plan_json.preflight.execution_policy==='LOCAL_ONLY' &&
      job.plan_json.preflight.provider_invocation_attempted===false &&
      job.plan_json.preflight.cloud_fallback_allowed===false &&
      (isRetiredLocalReviewPreflight(job.plan_json.preflight) ||
       job.plan_json.preflight.council?.degraded===true && job.plan_json.preflight.council.development_allowed===false));
}
export async function matchesOwnerPreflight(job) {
  const c=job?.optional_context;
  return pendingOwnerPreflight(job) && job.id===await deriveDevelopmentJobId({
    requestedBy:'owner-chat',source:'owner-chat',conversationId:c.conversation_id,
    requestKey:c.request_key,goal:job.goal});
}
export async function inspectOwnerPreflightResume(args) {
  if (!await matchesOwnerPreflight(args?.job)) return wait('MAX2_OWNER_CHAT_PREFLIGHT_INELIGIBLE');
  return inspectPreparation({...args,purpose:'owner-preflight'},true);
}
async function inspectPreparation({
  env, repository, job, runtimeLeaseOwner, signal, purpose = 'prepare', now = Date.now
} = {}, ownerResume) {
  const eligible = ownerResume ? pendingOwnerPreflight : preparable;
  if (signal?.aborted) return wait('MAX2_PRETEACHER_ABORTED');
  if (env?.MEL_AUTONOMY_ENGINE !== 'MAX2_ONLY' ||
      env?.MEL_MAX2_RUNTIME_ENABLED !== 'true' ||
      env?.MEL_MAX2_LOCAL_RUNTIME_ENABLED !== 'true')
    return wait('MAX2_PRETEACHER_DISABLED');
  const sha = deployedSha(env);
  // Keep the exact same admission fence, but distinguish missing deployment
  // identity, scheduler plumbing, and ineligible persisted mission state.
  // Return fixed codes only, never raw job content or authority material.
  if (!sha) return wait('MAX2_PRETEACHER_WORKER_SHA_REQUIRED');
  if (!env?.DB?.prepare || !repository?.get)
    return wait('MAX2_PRETEACHER_CANONICAL_REPOSITORY_REQUIRED');
  if (!eligible(job, purpose)) {
    if (job?.optional_context?.work_mode === 'VERIFY_RUNTIME')
      return wait('MAX2_PRETEACHER_RUNTIME_VERIFICATION_REQUIRED');
    if (isMax2ReceiptMission(job))
      return wait('MAX2_PRETEACHER_RECEIPT_RECOVERY_REQUIRED');
    if (job?.requested_by !== 'mel-autonomy')
      return wait('MAX2_PRETEACHER_INTERNAL_MISSION_REQUIRED');
    return wait('MAX2_PRETEACHER_MISSION_STATE_REQUIRED');
  }
  if (job.updated_at == null) return wait('MAX2_PRETEACHER_JOB_REVISION_REQUIRED');
  if (typeof runtimeLeaseOwner !== 'string' || !runtimeLeaseOwner.trim())
    return wait('MAX2_PRETEACHER_LEASE_OWNER_REQUIRED');
  try {
    const before = await controlSnapshot(env.DB, sha);
    if (!before) return wait('MAX2_PRETEACHER_OWNER_AUTHORITY_REQUIRED');
    if (!await verifyMax2AutonomyLeaseFence({ db: env.DB, owner: runtimeLeaseOwner, now: now() }))
      return wait('MAX2_PRETEACHER_LEASE_REQUIRED');
    const current = await repository.get(job.id);
    if (!eligible(current, purpose) || current.id !== job.id ||
        (ownerResume && current.goal !== job.goal) ||
        current.updated_at !== job.updated_at || current.status !== job.status ||
        JSON.stringify(current.optional_context) !== JSON.stringify(job.optional_context) ||
        JSON.stringify(current.plan_json) !== JSON.stringify(job.plan_json) ||
        JSON.stringify(current.result_json) !== JSON.stringify(job.result_json))
      return wait('MAX2_PRETEACHER_JOB_CHANGED');
    if (!await verifyMax2AutonomyLeaseFence({ db: env.DB, owner: runtimeLeaseOwner, now: now() }))
      return wait('MAX2_PRETEACHER_LEASE_REQUIRED');
    const after = await controlSnapshot(env.DB, sha);
    if (signal?.aborted) return wait('MAX2_PRETEACHER_ABORTED');
    if (!after || JSON.stringify(after) !== JSON.stringify(before))
      return wait('MAX2_PRETEACHER_OWNER_AUTHORITY_CHANGED');
    if (env.MEL_AUTONOMY_ENGINE !== 'MAX2_ONLY' ||
        env.MEL_MAX2_RUNTIME_ENABLED !== 'true' ||
        env.MEL_MAX2_LOCAL_RUNTIME_ENABLED !== 'true' || deployedSha(env) !== sha)
      return wait('MAX2_PRETEACHER_DISABLED');
    return { allowed: true, code: ownerResume ? 'MAX2_OWNER_CHAT_PREFLIGHT_ONLY' : purpose === 'verify' || purpose === 'verify-claim' ? 'MAX2_RUNTIME_VERIFICATION_ONLY' : 'MAX2_PRETEACHER_PREPARATION_ONLY',
      executionPolicy: 'LOCAL_ONLY', jobId: current.id,
      jobRevision: current.updated_at, workerSha: sha, ownerControlVersion: before.version,
      inferenceAllowed: false, developmentAllowed: false, releaseAuthorized: false };
  } catch { return wait('MAX2_PRETEACHER_AUTHORITY_UNAVAILABLE'); }
}

export function isDeferredCoreTeacher(job){
 const j=job?.result_json,p=j?.autonomy_queue_pass,d=j?.dependency_wait;
 const last=Array.isArray(j?.teacher_bridge_history)?j.teacher_bridge_history.at(-1):null;
 const rev=job?.plan_json?.revision;
 return job?.requested_by==='mel-autonomy'&&job.optional_context?.source==='error-ledger'&&
  (job.status==='QUEUED'&&d==null||job.status==='WAITING_DEPENDENCY'&&d?.previous_status==='QUEUED'&&d.reason==='ROADMAP_PRIORITY_ABSOLUTE')&&
  p?.passive===true&&p.round===2&&p.previous_status==='WAITING_TEACHER'&&Number.isSafeInteger(p.deferred_at)&&p.deferred_at>0&&!p.resumed_at&&
  j.teacher_bridge===null&&!j.teacher_reinspection&&last?.status==='STALE'&&last.stale_reason==='CANDIDATE_SHA_DRIFT'&&
  last.request?.spec?.local_planning_prompt_version===6&&rev?.reason==='TEACHER_REQUEST_STALE_SHA'&&
  rev.previous_request_id===last.request.request_id&&rev.previous_target_sha===last.request.target_sha&&
  SHA.test(last.current_candidate_sha||'')&&last.current_candidate_sha!==rev.previous_target_sha&&rev.current_candidate_sha===last.current_candidate_sha&&
  Array.isArray(j.max2_local_teacher_retry_archive)&&j.max2_local_teacher_retry_archive.length>=2;
}
