import { deferHistory, deferralBlock, target as historyTarget, waitingOrder } from './owner-mission-deferral.js';
import { max3ObservedLaunchControlMatches } from './max3-browser-launch-binding.js';
import {candidateLaunch} from './max2-candidate-qualification.js';
import {signedLocalLaunch} from './max2-owner-local-launch.js';
import {readCoreSupervision} from '../diagnostics/core-supervision.js';
import {coreMessages,max2Access} from './max2-coordination.js';
import { activeAutonomyMission } from './provider-exhaustion-rotation.js';
import { readMaintenanceFence } from '../maintenance/maintenance-gate.js';
import { createSystemBackupService } from '../backup/system-backup-runtime.js';
import { inspectBackupReadiness } from '../maintenance/global-reset.js';
import { inspectMaintenanceStorage, inspectWorkDagsForReset, assertNoActiveWorkLeases, globalCleanupReadiness } from '../maintenance/global-reset.js';
import { requireAuth } from '../core/security.js';
import { D1DevJobRepository } from '../dev/d1-dev-job-repository.js';
import { AutonomySupervisor, isSupervisedAutonomyJob } from './autonomy-supervisor.js';
import { runAutonomyRuntimeTick } from './autonomy-runtime.js';
import { tryAcquireAutonomyRuntimeLease, releaseAutonomyRuntimeLease } from './autonomy-runtime-lease.js';
import { max2OnlyDisabledReason, max2OnlyRuntime, max2ProductionRetired, max2LegacyExecutionRetired, MAX2_RETIRED } from './max2-runtime-handoff.js';
import { readAutonomyControl,postReleaseMax2Pause } from './autonomy-control.js';
import { canAuthorizeMax2Pilot, isMax2ReceiptMission, max2CutoverClockExpiredOnly } from './max2-owner-cutover.js';
import { createMax2OwnerActionRequest, readMax2OwnerActionRequest } from './max2-owner-action-request.js';
import { isMax2CanonicalJobId } from './max2-canonical-mission.js';
import {readMax2OneClickPolicy,max2OneClickIntentMatches} from './max2-one-click-policy.js';
import {continuousDeliveryPolicy} from './max2-continuity.js';
import { isMax2LocalTeacherApproval } from './max2-preteacher-admission.js';
import { readMax2LocalReadiness, readMax2LocalReleasePreflight } from './max2-local-only-policy.js';
import { getAutonomyReadiness } from './autonomy-readiness.js';
import { getAutonomyControl, setAutonomyControl, setOwnerMaxAutonomy, isReleaseAutonomyPause, isRollbackAutonomyPause, isOwnerAutonomyStop } from './autonomy-control.js';
import { AUTONOMY_RUNTIME_CRON } from './autonomy-schedule.js';
import { getAutonomyLaunchReadiness, prepareAutonomyLaunch, writeAutonomyLaunchReadinessPublicCache } from './launch-readiness.js';
import { D1AlternativeRegistryStore } from '../portability/d1-alternative-registry-store.js';
import { sovereigntyCoverageFromRegistry } from '../portability/prevalidated-alternative-registry.js';
import { liveTechnicalSovereigntyReport } from '../portability/technical-sovereignty-live.js';
import { planSovereigntyGapClosure } from '../portability/sovereignty-gap-planner.js';
import { SovereigntyCandidateStore } from '../portability/sovereignty-candidate-store.js';
import { parseHttpChatProviderDescriptors } from '../augmentio/http-chat-adapter.js';
import { evaluateCandidateReadiness, readinessRequirementsForDescriptor } from '../portability/sovereignty-candidate-readiness.js';
import { localSovereigntyProfile } from '../portability/local-sovereignty-profile.js';
import { resetAutonomyActivityList } from './autonomy-activity.js';
import { buildExecutionActivity } from './max2-activity.js';
import { readAutonomyProgressWatchdog, resetAutonomyProgressWatchdog } from './autonomy-progress-watchdog.js';

// Only explicit authenticated launch preparation refreshes the public diagnostic.
 // A public GET remains read-only and the cache never authorizes execution.
async function prepareOwnerAutonomyLaunch(env, repository) {
  const prepared = await prepareAutonomyLaunch(env, { repository });
  const readiness = prepared?.readiness;
  let cache_status = 'PUBLIC_LAUNCH_READINESS_NOT_EVALUATED';
  if (readiness?.ok === true && readiness.candidate_sha) {
    const cache = await writeAutonomyLaunchReadinessPublicCache(env, readiness);
    cache_status = cache.status;
  }
  return { ...prepared, cache_status };
}

const TERMINAL = new Set(['COMPLETED', 'COMMITTED', 'CANCELLED', 'FAILED']);
const CANONICAL_CANDIDATE_BRANCH = 'candidate/mel-clean-autonomy';

function safeJob(job) {
  const bridge = job?.result_json?.teacher_bridge || null;
  const completion = job?.result_json?.autonomy_completion || null;
  const workProof = job?.result_json?.autonomy_proofs?.work_dag_resume || null;
  return {
    id: String(job?.id || ''),
    status: String(job?.status || ''),
    requested_by: String(job?.requested_by || ''),
    roadmap_id: job?.optional_context?.roadmap_id || null,
    phase_id: job?.optional_context?.phase_id || null,
    priority: job?.optional_context?.priority || null,
    candidate_branch: job?.candidate_branch || null,
    teacher: bridge ? {
      status: bridge.status || null,
      request_id: bridge.request?.request_id || bridge.review?.request_id || null,
      verdict: bridge.review?.verdict || null,
      owner_override: bridge.review?.owner_override === true,
    } : null,
    completion: completion ? {
      status: completion.status || null,
      candidate_sha: completion.candidate_sha || null,
      ci_run_id: completion.ci?.run_id || null,
      verified_at: completion.completed_at || null,
    } : null,
    work_dag_resume_proof: workProof?.status === 'VERIFIED' ? {
      status: 'VERIFIED',
      recovered_interrupted_node: workProof.recovered_interrupted_node === true,
      providers_attempted: Number(workProof.providers_attempted || 0),
      verified_at: workProof.verified_at || null,
    } : null,
    created_at: job?.created_at || null,
    updated_at: job?.updated_at || null,
  };
}

function safeRoadmapItem(item) {
  if (!item) return null;
  return {
    id: item.id || null,
    phase_id: item.phase_id || null,
    phase: item.phase || null,
    title: item.title || null,
    status: item.status || null,
    priority: item.priority || null,
    next: item.next || null,
  };
}

// Configuration observation only; neither a readiness receipt nor an owner grant.
import { cloudRunView } from '../max3/cloud-run-view.js';
import { changeCloudQueue } from '../max3/cloud-queue.js';
import { readMax3CloudActivity } from '../max3/cloud-activity.js';
import { autonomyControlCasValues } from './autonomy-control.js';
import { cloudEnabled, cloudReady } from '../max3/cloud.js';
const max3Runtime = env => env?.MEL_AUTONOMY_ENGINE === 'MAX3_ONLY';
const runtimeDisabledReason = env => max3Runtime(env)
  ? (cloudEnabled(env) || env?.MAX3_ASSIGNMENT_ENABLED === 'true' ? null : 'MAX3_ASSIGNMENT_DISABLED')
  : max2OnlyDisabledReason(env);

function readRuntimeConfiguration(env, control) {
  const validSha = value => {
    const sha = String(value || '').trim().toLowerCase();
    return /^[a-f0-9]{40}$/.test(sha) ? sha : null;
  };
  const deployed = validSha(env?.MEL_DEPLOYED_GIT_SHA) ||
    validSha(typeof MEL_DEPLOYED_GIT_SHA !== 'undefined' ? MEL_DEPLOYED_GIT_SHA : null);
  const approved = validSha(control?.launch_approved_sha);
  const retired = max2ProductionRetired(env);
  return {
    engine: retired ? MAX2_RETIRED : max3Runtime(env) ? 'MAX3_ONLY' : max2OnlyRuntime(env) ? 'MAX2_ONLY' : 'OTHER_OR_UNSPECIFIED',
    runtime_enabled: !retired && (max3Runtime(env) ? runtimeDisabledReason(env) === null : env?.MEL_MAX2_RUNTIME_ENABLED === 'true'),
    local_runtime_enabled: !retired && !max3Runtime(env) && env?.MEL_MAX2_LOCAL_RUNTIME_ENABLED === 'true',
    disabled_reason: retired ? MAX2_RETIRED : runtimeDisabledReason(env),
    deployed_sha: deployed,
    launch_approved_sha: approved,
    sha_match: deployed && approved ? deployed === approved : null,
    local_execution_proven: false,
  };
}

export async function getAutonomyState(env, { repository = null, autonomyControlState = null, roadmap = null } = {}) {
  const repo = repository || new D1DevJobRepository(env.DB);
  const supervisor = new AutonomySupervisor({ repository: repo, ...(roadmap ? { roadmap } : {}) });
  const [supervision, state, readiness, control, progressWatchdog] = await Promise.all([
    readCoreSupervision(env.DB,Date.now(),env.MEL_DEPLOYED_GIT_SHA),
    supervisor.state(),
    getAutonomyReadiness({ repository: repo }),
    getAutonomyControl(env.DB, { memoryState: autonomyControlState }),
    readAutonomyProgressWatchdog(env.DB),
  ]);
  const access=!max2LegacyExecutionRetired(env)&&max2OnlyRuntime(env)?max2Access(env,control):null;
  const autonomyJobs = state.jobs.filter(isSupervisedAutonomyJob);
  const pendingJobs = autonomyJobs.filter(job => !TERMINAL.has(String(job.status || '').toUpperCase()));
  const slot = control.paused ? null : activeAutonomyMission(pendingJobs);
  const active = slot ? [slot] : [];
  const recent = autonomyJobs.slice().sort((a, b) => Number(b.updated_at || 0) - Number(a.updated_at || 0)).slice(0, 20).map(safeJob);
  return {
    ok: true,
    mode: control.max_autonomy ? 'OWNER_MAX_AUTONOMY' : 'SUPERVISED_AUTONOMY',
    runtime_configuration: readRuntimeConfiguration(env, control),
    candidate_only: true,
    zero_added_cost: true,
    runtime_schedule: AUTONOMY_RUNTIME_CRON,
    repository: env.MEL_GITHUB_REPOSITORY || 'adrienlopezcarreras-pixel/meliturgos-cloudflare',
    candidate_branch: env.MEL_GITHUB_BRANCH || CANONICAL_CANDIDATE_BRANCH,
    teacher_branch: env.MEL_TEACHER_BRANCH || env.MEL_GITHUB_BRANCH || CANONICAL_CANDIDATE_BRANCH,
    deployed_code_branch: env.MEL_GITHUB_BRANCH || null,
    control,
    readiness: {
      status: readiness.status,
      self_development_ready: readiness.self_development_ready,
      manifest_01: readiness.manifest_01,
      gates: readiness.gates,
      blockers: readiness.blockers,
      next_action: readiness.next_action,
    },
    progress_watchdog: progressWatchdog,
    supervision,
    max2_access:access,
    core_observed_at:Date.now(),
    core_messages: coreMessages({access,control,watchdog:progressWatchdog,active:slot,jobs:autonomyJobs,supervision}),
    counts: {
      total_autonomy_jobs: autonomyJobs.length,
      owner_requested: autonomyJobs.filter(job => job?.requested_by === 'owner-chat').length,
      roadmap_requested: autonomyJobs.filter(job => job?.requested_by === 'mel-autonomy').length,
      active: active.length,
      waiting: pendingJobs.length - active.length,
      completed: autonomyJobs.filter(job => ['COMPLETED', 'COMMITTED'].includes(String(job.status || '').toUpperCase())).length,
      waiting_teacher: autonomyJobs.filter(job => String(job.status || '').toUpperCase() === 'WAITING_TEACHER').length,
      teacher_approved: autonomyJobs.filter(job => String(job.status || '').toUpperCase() === 'TEACHER_APPROVED').length,
      failed: autonomyJobs.filter(job => String(job.status || '').toUpperCase() === 'FAILED').length,
    },
    history_deferral: pendingJobs.some(row => row.id === historyTarget)
      ? {job_id:historyTarget, reason:deferralBlock(pendingJobs.find(row => row.id === historyTarget))} : null,
    waiting_jobs: waitingOrder(pendingJobs.filter(job => job.id !== slot?.id)).map(safeJob),
    active_jobs: active.slice().sort((a, b) => (a?.requested_by === 'owner-chat' ? 0 : 1) - (b?.requested_by === 'owner-chat' ? 0 : 1) || Number(a.created_at || 0) - Number(b.created_at || 0)).map(safeJob),
    recent_activity: recent,
    next: safeRoadmapItem(state.next),
  };
}

function scheduleAcceptedMaxTick({ env, fetchImpl = fetch, waitUntil = null } = {}) {
  // Preview explicitly drives its own canonical tick. Never dispatch the
  // main-branch runtime workflow from an isolated (or partially flagged) preview.
  if (env?.MEL_RUNTIME_ENV === 'preview' || env?.MEL_PREVIEW_ISOLATED === 'true')
    return { status: 'SCHEDULED', via: 'preview-manual-tick', detached: false };
  const token = String(env?.MEL_GITHUB_TOKEN || '').trim();
  const repository = String(env?.MEL_GITHUB_REPOSITORY || 'adrienlopezcarreras-pixel/meliturgos-cloudflare');
  const kick = async () => {
    if (!token) return { status: 'SCHEDULED', via: 'hourly-cron' };
    const response = await fetchImpl(
      `https://api.github.com/repos/${repository}/actions/workflows/gen2-42-runtime-tick.yml/dispatches`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.github+json',
          'content-type': 'application/json',
          'user-agent': 'mel-autonomy',
          'x-github-api-version': '2022-11-28',
        },
        body: JSON.stringify({ ref: 'main', inputs: { chain_depth: '0' } }),
      },
    );
    return response.status === 204
      ? { status: 'ACCEPTED', via: 'gen2-42-runtime-tick' }
      : { status: 'SCHEDULED', via: 'hourly-cron', dispatch_status: response.status };
  };
  if (typeof waitUntil === 'function') {
    waitUntil(kick().catch(() => null));
    return { status: 'ACCEPTED', detached: true };
  }
  return { status: 'SCHEDULED', via: 'hourly-cron', detached: false };
}

export async function maybeHandleAutonomyApi(request, env, { repository = null, fetchImpl = fetch, autonomyControlState = null, roadmap = null, waitUntil = null, prepareLaunch = prepareOwnerAutonomyLaunch } = {}) {
  const url = new URL(request.url);
  const isPublicControl = url.pathname === '/api/gen2/autonomy/control';
  const isState = url.pathname === '/api/gen2/autonomy/state' || url.pathname === '/api/gen2/autonomy/status';
  const isTick = url.pathname === '/api/gen2/autonomy/tick';
  const isDeferral = url.pathname === '/api/gen2/autonomy/defer-history';
  const isNextMission = url.pathname === '/api/gen2/autonomy/next-mission';
  const isDeleteMission = url.pathname === '/api/gen2/autonomy/delete-mission';
  const isPause = url.pathname === '/api/gen2/autonomy/pause';
  const isResume = url.pathname === '/api/gen2/autonomy/resume';
  const ownerDispatch = url.pathname === '/api/gen2/autonomy/owner-local-launch';
  const isMax = ownerDispatch || url.pathname === '/api/gen2/autonomy/max' || url.pathname === '/api/gen2/autonomy/owner-max';
  const isMax2Repair = url.pathname === '/api/gen2/autonomy/max2-repair';
  const isLaunchReadiness = url.pathname === '/api/gen2/autonomy/launch-readiness';
  const isLaunchPrepare = url.pathname === '/api/gen2/autonomy/launch-prepare';
  const isSovereignty = url.pathname === '/api/gen2/autonomy/sovereignty';
  const isActivity = url.pathname === '/api/gen2/autonomy/activity';
  const isActivityReset = url.pathname === '/api/gen2/autonomy/activity/reset';
  const isMaintenanceInspect = url.pathname === '/api/gen2/autonomy/maintenance/inspect';
  const isCouncilOwner = url.pathname === '/api/gen2/autonomy/council-owner-approval';
  if (!isPublicControl && !isState && !isActivity && !isActivityReset && !isMaintenanceInspect && !isCouncilOwner && !isTick && !isDeferral && !isNextMission && !isDeleteMission && !isPause && !isResume && !isMax && !isMax2Repair && !isLaunchReadiness && !isLaunchPrepare && !isSovereignty) return null;

  if (isPublicControl) {
    if (request.method !== 'GET') return Response.json({ ok: false, code: 'METHOD_NOT_ALLOWED' }, { status: 405, headers: { allow: 'GET' } });
    const control = await getAutonomyControl(env.DB, { memoryState: autonomyControlState });
    return Response.json({
      ok: true,
      ...(cloudEnabled(env) && url.searchParams.get('max3_cloud') === '1' ? {
        deployed_sha: readRuntimeConfiguration(env,control).deployed_sha,
        release_run_id: typeof MEL_MAX3_RELEASE_RUN_ID === 'undefined' ? null : MEL_MAX3_RELEASE_RUN_ID,
        cloud_ready: cloudReady(env,control,readRuntimeConfiguration(env,control).deployed_sha)
          && (await readMaintenanceFence(env.DB)).paused === false,
      } : {}),
      paused: control.paused === true,
      max_autonomy: control.max_autonomy === true,
      owner_override: control.owner_override === true,
      status: control.status,
      updated_at: control.updated_at,
      owner_control_version: control.owner_control_version,
      max_remembered: control.max_remembered === true,
      ...(control.max2_continuity?.deliveryRun?await (await import('./max2-delivery.js')).deliveryProjection(env,control):{}),
      max2_release_reauthorization_required: control.max2_release_reauthorization_required === true ||
        (((!max3Runtime(env) && max2OnlyRuntime(env)) || control.max2_cutover != null) && !continuousDeliveryPolicy(env,control)),
      owner_stopped: isOwnerAutonomyStop(control),
      repairing: Boolean(control.repair) && !control.repair_invalid,
      repair_state_invalid: control.repair_invalid === true,
      // Fixed release and rollback labels are public. Owner-written pause text stays private.
      source: (isReleaseAutonomyPause(control) || isRollbackAutonomyPause(control)) ? control.source : null,
      reason: (isReleaseAutonomyPause(control) || isRollbackAutonomyPause(control)) ? control.reason : null,
      launch_approved_sha: control.launch_approved_sha,
    }, { headers: { 'cache-control': 'no-store' } });
  }

  let signed=null;
  if(ownerDispatch){
    if(max2LegacyExecutionRetired(env))return Response.json({ok:false,code:MAX2_RETIRED},{status:409,headers:{'cache-control':'no-store'}});
    signed=await signedLocalLaunch(request,env,readRuntimeConfiguration(env,null).deployed_sha);
    if(!signed)return Response.json({ok:false,code:'SIGNED_OWNER_DISPATCH_REQUIRED'},{status:403});
  }else{
    const auth = requireAuth(request, env);
    if (!auth.ok) return auth.response;
  }

  // Reuse the canonical owner MAX endpoint for a read-only initial cutover
  // draft. No migration, launch preparation, model call, lease or grant.
  if (isMax && request.method === 'GET') {
    const reply = (code, extra = {}, status = 409) => Response.json({
      ok: status === 200, code, executionPolicy: 'LOCAL_ONLY',
      activation_authorized: false, provider_invocation_attempted: false,
      ...extra,
    }, { status, headers: { 'cache-control': 'no-store' } });
    if (!max2OnlyRuntime(env)) return reply('MAX2_LOCAL_ONLY_REQUIRED');
    const disabled = max2OnlyDisabledReason(env);
    if (disabled) return reply(disabled);
    const jobId = url.searchParams.get('job_id');
    if (!jobId || !/^[A-Za-z0-9_.:-]{1,180}$/.test(jobId))
      return reply('MAX2_EXACT_JOB_REQUIRED', {}, 400);
    if (!isMax2CanonicalJobId(jobId)) return reply('MAX2_CANONICAL_JOB_MISMATCH');
    if (!env.DB?.prepare) return reply('MAX2_LOCAL_CANONICAL_DB_REQUIRED');
    try {
      const control = await readAutonomyControl(env.DB);
      const workerSha = readRuntimeConfiguration(env, control).deployed_sha;
      if (!workerSha || control.paused !== false || control.max_autonomy !== true ||
          control.owner_stopped === true || control.repair || control.repair_invalid ||
          control.max2_cutover || control.max2_release_reauthorization_required ||
          control.launch_approved_sha !== workerSha || !control.launch_gate_digest ||
          !Number.isSafeInteger(control.owner_control_version) || control.owner_control_version <= 0)
        return reply('MAX2_OWNER_LAUNCH_REQUIRED');
      const row = await env.DB.prepare('SELECT id,status,requested_by,updated_at,plan_json,result_json FROM dev_jobs WHERE id=?')
        .bind(jobId).first();
      const job = row && { ...row, plan_json: JSON.parse(row.plan_json || 'null'), result_json: JSON.parse(row.result_json || '{}') };
      const bridge = job?.result_json?.teacher_bridge;
      const candidateSha = bridge?.request?.candidate?.sha;
      const teacherRequestId = bridge?.request?.request_id;
      if (!isMax2LocalTeacherApproval(job) || !canAuthorizeMax2Pilot(job, { jobId, candidateSha, teacherRequestId }))
        return reply('MAX2_LOCAL_TEACHER_REVIEW_REQUIRED');
      if (!/^[a-f0-9]{40}$/.test(candidateSha) || !/^[A-Za-z0-9_.:-]{1,180}$/.test(teacherRequestId))
        return reply('MAX2_EXACT_REVIEW_REQUIRED');
      const local = await readMax2LocalReadiness(env, { requirePinnedModel: true });
      if (!local.ok) return reply(local.code, { reason_detail: local.detail ?? null });
      // These are actual observed IDs, not model inventory or a safety
      // attestation. The owner must supply both independently verified
      // planning manifests, the coder manifest and the reviewed digest.
      return reply('MAX2_INITIAL_CUTOVER_DRAFT', {
        draft: { schema: 'mel.max2.cutover-request/v1', confirm: false,
          jobId, candidateSha, workerSha, teacherRequestId,
          executionPolicy: 'LOCAL_ONLY', localPublication: false },
        device_id: local.device_id, profile: local.profile,
        owner_control_version: control.owner_control_version,
        missing_fields: ['safetyReviewDigest','modelSpecs','implementationSpec','ttlMinutes'],
      }, 200);
    } catch { return reply('MAX2_CUTOVER_DRAFT_UNAVAILABLE'); }
  }

  if (isMax2Repair) {
    if(max2LegacyExecutionRetired(env))return Response.json({ok:false,code:MAX2_RETIRED},{status:409,headers:{'cache-control':'no-store'}});
    // Separate owner-authenticated candidate operation. This route never
    // calls prepareLaunch or schedules a runtime tick.
    const {handleMax2RepairOwnerRequest}=await import('./max2-repair-revision.js');
    return handleMax2RepairOwnerRequest(request,env,{fetchImpl});
  }

  if (isState) {
    if (request.method !== 'GET') return Response.json({ ok: false, code: 'METHOD_NOT_ALLOWED' }, { status: 405, headers: { allow: 'GET' } });
    // The owner launch control must not depend on enumerating every roadmap job
    // or on the local admission probe. Same authentication as the full state;
    // this projection neither prepares a launch nor grants authorization.
    if (url.searchParams.get('view') === 'launch') {
      const control = await getAutonomyControl(env.DB, { memoryState: autonomyControlState });
      return Response.json({ ok: true, control, runtime_configuration: readRuntimeConfiguration(env, control) },
        { headers: { 'cache-control': 'no-store' } });
    }
    const [state, localAdmission] = await Promise.all([
      getAutonomyState(env, { repository, autonomyControlState, roadmap }),
      max2OnlyRuntime(env) && !max2OnlyDisabledReason(env) ? readMax2LocalReleasePreflight(env) : null,
    ]);
    // Authenticated state only: a fresh read of stored admission metadata.
    // No additional command, inference, or authorization. No device ID or
    // raw telemetry is returned by the existing release preflight contract.
    return Response.json({ ...state, max2_local_admission: localAdmission }, { headers: { 'cache-control': 'no-store' } });
  }

  if (isActivity) {
    if (request.method !== 'GET') return Response.json({ ok: false, code: 'METHOD_NOT_ALLOWED' }, { status: 405, headers: { allow: 'GET' } });
    if (cloudEnabled(env)) {
      const [control,pc] = await Promise.all([
        readAutonomyControl(env.DB, { memoryState: autonomyControlState }).catch(()=>null),
        env.DB.prepare("SELECT last_seen,status FROM dev_bridge_state WHERE bridge_id=?").bind("primary").first().catch(()=>null)
      ]);
      const now=Date.now();
      const cloud=await readMax3CloudActivity(env,control,now,{full:true});
      if(request.headers.get('x-max3-activity')==='steps')cloud.run=await cloudRunView(cloud,env,fetchImpl);
      const active=cloud.queue?.active;
      return Response.json({ok:true,observed_at:new Date(now).toISOString(),
        scheduler_slot:{executing:!!active,roadmap_id:active?.id||null},
        plan:cloud.queue?{current:active?{roadmap_id:active.id,status:'RUNNING',goal:active.title}:null,
          next:cloud.queue.waiting.slice(0,4)}:null,
        timeline:cloud.receipts?.map(r=>({evolution_id:r.id,stage:r.status,status:r.status,at:r.at}))||[],
        control:control?{paused:control.paused,reason:control.reason,max_autonomy:control.max_autonomy}:null,
        max3_cloud:cloud,pc_executor:pc?{online:pc.status==='ONLINE'&&pc.last_seen<=now&&now-pc.last_seen<60000}:null},
        {headers:{'cache-control':'no-store'}});
    }
    return Response.json(await buildExecutionActivity(env, { repository }), { headers: { 'cache-control': 'no-store' } });
  }

  if (isMaintenanceInspect) {
    if (request.method !== 'GET') return Response.json({ ok:false, code:'METHOD_NOT_ALLOWED' }, { status:405, headers:{ allow:'GET' } });
    const [storage, work] = await Promise.all([
      inspectMaintenanceStorage(env.DB),
      inspectWorkDagsForReset(env.DB),
    ]);
    let leases = { active:null, status:'UNVERIFIED' };
    try { leases = await assertNoActiveWorkLeases(env.DB); }
    catch (error) {
      if (error?.message === 'MAINTENANCE_WORK_LEASES_ACTIVE') leases = {active:true,status:'WORK_LEASES_ACTIVE'};
      else throw error;
    }
    const maintenance_fence = await readMaintenanceFence(env.DB);
    let backup = {verified:false,restore_tested:false,status:'BACKUP_CHECK_UNAVAILABLE'};
    try {
      backup = await inspectBackupReadiness(createSystemBackupService(env));
    } catch (error) {
      backup = {verified:false,restore_tested:false,status:'BACKUP_CHECK_FAILED'};
    }
    return Response.json({
      ok:true, mode:'READ_ONLY', storage, work, leases, backup, maintenance_fence,
      reset_available:false,
      blockers:[...globalCleanupReadiness().blockers,
        ...(maintenance_fence.paused ? ['ACTIVE_OR_UNRECOVERED_MAINTENANCE_FENCE'] : []),
        ...(leases.status === 'WORK_LEASES_ACTIVE' ? ['ACTIVE_WORK_LEASES'] : [])],
    }, { headers:{'cache-control':'no-store'} });
  }

  if (isActivityReset) {
    if (request.method !== 'POST') return Response.json({ ok: false, code: 'METHOD_NOT_ALLOWED' }, { status: 405, headers: { allow: 'POST' } });
    const reset = await resetAutonomyActivityList(env.DB);
    return Response.json({ ok: true, reset, activity: await buildExecutionActivity(env, { repository }) }, { headers: { 'cache-control': 'no-store' } });
  }

  if (isDeferral) {
    const headers = { 'cache-control':'no-store' };
    if (request.method !== 'POST') return Response.json({ok:false,code:'METHOD_NOT_ALLOWED'},
      {status:405,headers:{...headers,allow:'POST'}});
    if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json')
      return Response.json({ok:false,code:'JSON_REQUIRED'}, {status:415,headers});
    const body = await request.json().catch(() => null);
    try {
      const result = await deferHistory(repository || new D1DevJobRepository(env.DB), body);
      return Response.json(result, {status:result.ok ? 200 : 409, headers});
    } catch {
      return Response.json({ok:false,code:'DEFERRAL_UNVERIFIED_READ_STATE'}, {status:503,headers});
    }
  }

  if (isNextMission || isDeleteMission) {
    if (request.method !== 'POST') return Response.json({ ok: false, code: 'METHOD_NOT_ALLOWED' }, { status: 405, headers: { allow: 'POST' } });
    if (cloudEnabled(env)) {
      const headers={'cache-control':'no-store'};
      if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||''))
        return Response.json({ok:false,code:'JSON_REQUIRED'},{status:415,headers});
      const body=await request.json().catch(()=>null);
      const control=await readAutonomyControl(env.DB,{memoryState:autonomyControlState});
      const report=await readMax3CloudActivity(env,control);
      const result=report?.launch_authorized && await changeCloudQueue(env.DB,report,body,isDeleteMission,
        autonomyControlCasValues(control,{exact:true}));
      return Response.json(result||{ok:false,code:'MAX3_QUEUE_CHANGED'},{status:result?200:409,headers});
    }
    // A Cloud click must never fall through to a local job after a mode change.
    // Local MAX3 reservations use the existing empty-body command and its own
    // checks for an untouched assignment, even when the Cloud engine is off.
    const intent=await request.clone().json().catch(()=>null);
    if (request.headers.get('x-mel-queue')==='max3'||intent?.sha!=null||intent?.run_id!=null)
      return Response.json({ok:false,code:'MAX3_QUEUE_UNAVAILABLE'},{status:409});
    if (isNextMission && max2ProductionRetired(env))
      return Response.json({ok:false,code:MAX2_RETIRED},{status:409,headers:{'cache-control':'no-store'}});
    const repo = repository || new D1DevJobRepository(env.DB);
    const control = await getAutonomyControl(env.DB, { memoryState: autonomyControlState });

    const jobs = typeof repo.listActiveAutonomyJobs === 'function'
      ? await repo.listActiveAutonomyJobs()
      : await repo.list({ full: true });
    const current = activeAutonomyMission(jobs);
    if (!current && isNextMission) {
      if (control.paused !== false || isOwnerAutonomyStop(control))
        return Response.json({ ok: false, code: 'AUTONOMY_PAUSED' }, { status: 409, headers: { 'cache-control': 'no-store' } });
      const tick = await runAutonomyRuntimeTick(env, {
        repository: repo, fetchImpl, autonomyControlState, roadmap, ownerLeaseWaitMs: 90_000,
      });
      const state = await getAutonomyState(env, { repository: repo, autonomyControlState, roadmap });
      return Response.json({ ok: true, mission_request: 'RUNTIME_TICK', tick, state },
        { headers: { 'cache-control': 'no-store' } });
    }
    if (!current || current.requested_by !== 'mel-autonomy')
      return Response.json({ ok: false, code: 'NO_ACTIVE_ROADMAP_MISSION' }, { status: 409, headers: { 'cache-control': 'no-store' } });

    const status = String(current.status || '').toUpperCase();
    const bridgeStatus = String(current.result_json?.dev_bridge?.status || '').toUpperCase();
    const teacherStatus = String(current.result_json?.teacher_bridge?.status || '').toUpperCase();
    const bridgeHandoffStarted = current.result_json?.bridge_preparation?.status === 'READY'
      || current.result_json?.dev_bridge != null;
    const hasMax2Receipt = isMax2ReceiptMission(current);
    const emptyMax3Reservation = status === 'MAX3_ASSIGNED' && isDeleteMission
      && Object.keys(current.result_json || {}).length === 1 && !!current.result_json?.max3_assignment
      && current.plan_json == null && current.patch_json == null && current.candidate_branch == null
      && Array.isArray(current.files_json) && current.files_json.length === 0
      && Array.isArray(current.tests_json) && current.tests_json.length === 0;
    if ((!['PLANNING', 'COUNCIL_COMPLETE', 'TEACHER_APPROVED', 'REPAIR_REQUIRED'].includes(status) && !emptyMax3Reservation)
        || (hasMax2Receipt && status !== 'TEACHER_APPROVED')
        || ['RUNNING', 'IN_PROGRESS', 'CLAIMED', 'READY_FOR_REVIEW'].includes(bridgeStatus)
        || ['WAITING_TEACHER', 'PENDING', 'REQUESTED'].includes(teacherStatus)
        || bridgeHandoffStarted) {
      return Response.json({
        ok: false,
        code: isDeleteMission ? 'AUTONOMY_MISSION_NOT_SAFE_TO_CANCEL' : 'AUTONOMY_MISSION_NOT_SAFE_TO_SKIP',
      }, { status: 409, headers: { 'cache-control': 'no-store' } });
    }

    let changedAt = Date.now();
    const marker = isDeleteMission ? {
      autonomy_owner_cancel: {
        schema: 'mel.autonomy-owner-cancel/v1',
        cancelled_at: changedAt,
        previous_status: status,
        owner_control_version: control.owner_control_version,
      },
    } : {
      autonomy_owner_skip: {
        schema: 'mel.autonomy-owner-skip/v1',
        skipped_at: changedAt,
        previous_status: status,
      },
    };
    const nextStatus = isDeleteMission ? 'CANCELLED' : 'QUEUED';
    let updatedMission;
    if (hasMax2Receipt) {
      const action = isDeleteMission ? 'cancel' : 'skip';
      let parked = null;
      if (env.DB?.prepare) {
        const lease = await tryAcquireAutonomyRuntimeLease({ db:env.DB });
        if (lease.acquired) {
          try {
            const { parkInterruptedPlan, parkInterruptedCode } = await import('./max2-incomplete-code.js');
            const park = current.result_json?.max2_local_journal?.at(-1)?.nodeId === 'max2-implement-1'
              ? parkInterruptedCode : parkInterruptedPlan;
            parked = await park({ env, job:current, runtimeLeaseOwner:lease.owner, ownerAction:action });
          } finally {
            await releaseAutonomyRuntimeLease({ db:env.DB, owner:lease.owner });
          }
        }
      }
      if (parked?.kind === 'LOCAL_TEACHER_OWNER_ACTION' && parked.action === action) {
        updatedMission = await repo.get(current.id);
        changedAt = parked.archivedAt;
      } else {
        const existing = readMax2OwnerActionRequest(current);
        const pending = existing?.action === action ? existing : createMax2OwnerActionRequest(current, action, changedAt);
        if (!pending)
          return Response.json({ ok:false, code:isDeleteMission?'AUTONOMY_MISSION_NOT_SAFE_TO_CANCEL':'AUTONOMY_MISSION_NOT_SAFE_TO_SKIP' }, { status:409 });
        try {
          updatedMission = existing === pending ? current : await repo.update(current.id, {
            result_json: { ...current.result_json, max2_owner_action_request: pending },
          }, { expected:current });
        } catch (error) {
          if (error?.code !== 'JOB_UPDATE_CONFLICT') throw error;
          return Response.json({ ok:false, code:'AUTONOMY_MISSION_CHANGED' }, { status:409 });
        }
        updatedMission = await repo.get(current.id);
        if (JSON.stringify(readMax2OwnerActionRequest(updatedMission)) !== JSON.stringify(pending))
          return Response.json({ ok:false, code:'AUTONOMY_MISSION_CHANGED' }, { status:409 });
        const state = await getAutonomyState(env, { repository:repo, autonomyControlState, roadmap });
        return Response.json({ ok:true, tick:{status:'MISSION_STOP_REQUESTED', mission_job_id:current.id}, state },
          { status:202, headers:{'cache-control':'no-store'} });
      }
    } else {
      try {
        updatedMission = await repo.update(current.id, {
          status: nextStatus,
          result_json: {
            ...(current.result_json || {}),
            ...marker,
          },
        }, { expected: current });
      } catch (error) {
        if (error?.code !== 'JOB_UPDATE_CONFLICT') throw error;
        return Response.json({ ok: false, code: 'AUTONOMY_MISSION_CHANGED' }, { status: 409, headers: { 'cache-control': 'no-store' } });
      }
    }
    const markerName = isDeleteMission ? 'autonomy_owner_cancel' : 'autonomy_owner_skip';
    const timestampName = isDeleteMission ? 'cancelled_at' : 'skipped_at';
    if (updatedMission?.status !== nextStatus || updatedMission.result_json?.[markerName]?.[timestampName] !== changedAt)
      return Response.json({ ok: false, code: 'AUTONOMY_MISSION_CHANGED' }, { status: 409, headers: { 'cache-control': 'no-store' } });
    const latestControl = await getAutonomyControl(env.DB, { memoryState: autonomyControlState });
    const ensured = latestControl.paused === false && !isOwnerAutonomyStop(latestControl)
      ? await new AutonomySupervisor({ repository: repo, ...(roadmap ? { roadmap } : {}) }).ensureNextJob()
      : {};
    const state = await getAutonomyState(env, { repository: repo, autonomyControlState, roadmap });
    return Response.json({
      ok: true,
      tick: {
        status: isDeleteMission ? 'MISSION_CANCELLED' : 'MISSION_SKIPPED',
        mission_job_id: updatedMission.id,
        next_job_id: ensured.job?.id || null,
        next_roadmap_id: ensured.job?.optional_context?.roadmap_id || ensured.next?.id || null,
        next_status: ensured.job?.status || null,
      },
      state,
    }, { headers: { 'cache-control': 'no-store' } });
  }

  if (isCouncilOwner) {
    return Response.json({ ok: false, code: 'COUNCIL_REMOVED' }, { status: 410, headers: { 'cache-control': 'no-store' } });
  }

  if (isSovereignty) {
    if (request.method !== 'GET') return Response.json({ ok: false, code: 'METHOD_NOT_ALLOWED' }, { status: 405, headers: { allow: 'GET' } });
    const store = new D1AlternativeRegistryStore(env.DB);
    const registry = await store.load();
    const coverage = sovereigntyCoverageFromRegistry(registry);
    const architecture = liveTechnicalSovereigntyReport(registry, {
      maxAutonomy: (await getAutonomyControl(env.DB, { memoryState: autonomyControlState })).max_autonomy === true,
    });
    let sovereigntyWatchReport = null;
    try {
      const watchRow = await env.DB.prepare('SELECT state_json FROM capability_watch_state WHERE id=?')
        .bind('sovereignty-replacement-watch').first();
      sovereigntyWatchReport = watchRow?.state_json ? JSON.parse(watchRow.state_json)?.report || null : null;
    } catch {}
    const gapPlan = planSovereigntyGapClosure({
      registry,
      watchReport: sovereigntyWatchReport,
    });
    const candidateStore = new SovereigntyCandidateStore(env.DB);
    const candidateRows = await candidateStore.list({ limit: 100 });
    const configuredAiReadiness = parseHttpChatProviderDescriptors(env).map((descriptor) => {
      const portableDescriptor = {
        id: descriptor.id,
        provider: descriptor.providerId,
        credential_ref: descriptor.secretEnv || null,
        added_cost_eur: descriptor.estimatedCost,
        cost_provenance: descriptor.costProvenance,
      };
      const requirements = readinessRequirementsForDescriptor('ai', portableDescriptor);
      const readiness = evaluateCandidateReadiness(
        { layer: 'ai', id: descriptor.id },
        {
          env,
          descriptor: portableDescriptor,
          requiredConfig: requirements.required_config,
          requiredSecrets: requirements.required_secrets,
        }
      );
      return {
        id: descriptor.id,
        provider: descriptor.providerId,
        model: descriptor.modelId,
        ready_for_live_test: readiness.ready_for_live_test,
        blocking_reason: readiness.blocking_reason,
        zero_cost_verified: readiness.zero_cost_verified,
        credential_refs: readiness.secret_refs,
        missing_credentials: readiness.missing_secrets,
        low_refusal_candidate: descriptor.lowRefusal === true,
        secret_values_exposed: false,
      };
    });

    const candidateSummary = {
      total: candidateRows.length,
      unverified: candidateRows.filter(row => row.status === 'UNVERIFIED').length,
      testing: candidateRows.filter(row => row.status === 'TESTING').length,
      prevalidated: candidateRows.filter(row => row.status === 'PREVALIDATED').length,
      blocked: candidateRows.filter(row => row.status === 'BLOCKED').length,
      rejected: candidateRows.filter(row => row.status === 'REJECTED').length,
      configured_ai_readiness: configuredAiReadiness,
      top: candidateRows
        .filter(row => row.status !== 'REJECTED')
        .sort((a,b) => Number(b.seen_count||0)-Number(a.seen_count||0) || Number(b.last_seen_at||0)-Number(a.last_seen_at||0))
        .slice(0,20)
        .map(row => ({
          layer: row.layer,
          id: row.id,
          provider_hint: row.provider_hint,
          status: row.status,
          seen_count: row.seen_count,
          last_seen_at: row.last_seen_at,
        })),
    };

    let localDevice = null;
    try {
      const row = await env.DB.prepare(`SELECT id,name,platform,halted,last_seen_at
        FROM computer_devices WHERE platform='windows'
        ORDER BY last_seen_at DESC LIMIT 1`).first();
      if (row) {
        localDevice = {
          id: row.id,
          name: row.name,
          platform: row.platform,
          halted: Number(row.halted) === 1,
          last_seen_at: Number(row.last_seen_at || 0),
          online: Number(row.halted) !== 1 && Date.now() - Number(row.last_seen_at || 0) < 20000,
        };
      }
    } catch {}
    const localSovereignty = localSovereigntyProfile({
      registry,
      device: localDevice,
    });
    return Response.json({
      ok: true,
      status: 'TECHNICAL_SOVEREIGNTY_STATUS',
      fully_sovereign: coverage.fully_covered === true && architecture.fully_sovereign === true,
      alternative_coverage: coverage,
      architecture_contract: {
        fully_sovereign: architecture.fully_sovereign,
        ready_layer_count: architecture.ready_layer_count,
        layer_count: architecture.layer_count,
        ready_layers: architecture.ready_layers,
        blocked_layers: architecture.blocked_layers,
      },
      registry_count: registry.all.length,
      gap_plan: gapPlan,
      replacement_candidates: candidateSummary,
      local_sovereignty: localSovereignty,
      generated_at: new Date().toISOString(),
    }, { headers: { 'cache-control': 'no-store' } });
  }

  if (isLaunchReadiness) {
    if (request.method !== 'GET') return Response.json({ ok: false, code: 'METHOD_NOT_ALLOWED' }, { status: 405, headers: { allow: 'GET' } });
    const repo = repository || new D1DevJobRepository(env.DB);
    return Response.json(await getAutonomyLaunchReadiness(env, { repository: repo }), { headers: { 'cache-control': 'no-store' } });
  }

  if (request.method !== 'POST') return Response.json({ ok: false, code: 'METHOD_NOT_ALLOWED' }, { status: 405, headers: { allow: 'POST' } });
  const repo = repository || new D1DevJobRepository(env.DB);

  if (isLaunchPrepare) {
    const prepared = await prepareOwnerAutonomyLaunch(env, repo);
    return Response.json(prepared, {
      status: prepared.ok ? 200 : 409,
      headers: { 'cache-control': 'no-store' },
    });
  }

  if (isPause) {
    const body = await request.clone().json().catch(() => ({}));
    const control = await setAutonomyControl(env.DB, {
      paused: true,
      source: 'owner-ui',
      reason: body?.reason || 'owner-emergency-stop',
      memoryState: autonomyControlState,
    });
    const state = await getAutonomyState(env, { repository: repo, autonomyControlState, roadmap });
    return Response.json({ ok: true, control, state }, { headers: { 'cache-control': 'no-store' } });
  }

  if (isResume) {
    const disabled=runtimeDisabledReason(env);
    if(disabled)return Response.json({ok:false,code:disabled},{status:409,headers:{'cache-control':'no-store'}});
    const current = await getAutonomyControl(env.DB, { memoryState: autonomyControlState });
    const prepared = await prepareLaunch(env, repo);
    if (!prepared.ok || prepared.readiness?.launch_ready !== true) {
      return Response.json({
        ok: false,
        code: 'AUTONOMY_LAUNCH_GATE_BLOCKED',
        preparation_status: prepared.status || 'LAUNCH_EVIDENCE_INCOMPLETE',
        cache_status: prepared.cache_status,
        readiness: prepared.readiness || null,
      }, { status: 409, headers: { 'cache-control': 'no-store' } });
    }
    let control;
    try { control = await setAutonomyControl(env.DB, {
      paused: false,
      source: 'owner-ui-launch-gate',
      reason: null,
      launch_approved_sha: prepared.readiness.candidate_sha,
      launch_approved_at: prepared.readiness.evaluated_at,
      launch_gate_digest: prepared.readiness.gate_digest,
      memoryState: autonomyControlState,
      expected_updated_at: current.updated_at,
    }); } catch (error) {
      if (error?.code !== 'AUTONOMY_CONTROL_CHANGED') throw error;
      return Response.json({ok:false,code:'AUTONOMY_CONTROL_CHANGED'}, {status:409,headers:{'cache-control':'no-store'}});
    }
    const state = await getAutonomyState(env, { repository: repo, autonomyControlState, roadmap });
    return Response.json({ ok: true, launch: prepared, control, state }, { headers: { 'cache-control': 'no-store' } });
  }

  if (isMax) {
    const body = signed?.body ?? await request.clone().json().catch(() => ({}));
    const enabled = body?.enabled !== false;
    // UI clients may bind an action to the expected engine. Never launch a
    // different generation after a stale read or deployment change.
    if(Object.hasOwn(body||{},'expected_engine')&&(body.expected_engine!=='MAX3_ONLY'||env?.MEL_AUTONOMY_ENGINE!=='MAX3_ONLY'))
      return Response.json({ok:false,code:'MAX_ENGINE_CHANGED'},{status:409,headers:{'cache-control':'no-store'}});
    const max2Requested=Object.hasOwn(body||{},'max2_cutover');
    const oneClickRequested=Object.hasOwn(body||{},'max2_one_click');
    const oneClickPolicy=oneClickRequested?readMax2OneClickPolicy(env):null;
    if(oneClickRequested&&(!enabled||body.max2_one_click!==true||max2Requested||!oneClickPolicy))
      return Response.json({ok:false,code:'MAX2_ONE_CLICK_POLICY_UNAVAILABLE'},{status:409,headers:{'cache-control':'no-store'}});
    if(max3Runtime(env)&&(max2Requested||oneClickRequested))
      return Response.json({ok:false,code:'MAX2_CUTOVER_DISABLED'},{status:409,headers:{'cache-control':'no-store'}});
    const disabled=runtimeDisabledReason(env);
    if(enabled&&disabled)return Response.json({ok:false,code:disabled},{status:409,headers:{'cache-control':'no-store'}});
    if(enabled&&max2OnlyRuntime(env)&&max2Requested&&body.max2_cutover?.executionPolicy!=='LOCAL_ONLY')
      return Response.json({ok:false,code:'MAX2_LOCAL_ONLY_REQUIRED'},{status:409,headers:{'cache-control':'no-store'}});
    if(max2Requested&&(!enabled||env.MEL_MAX2_RUNTIME_ENABLED!=='true'))
      return Response.json({ok:false,code:'MAX2_CUTOVER_DISABLED'},{status:409,headers:{'cache-control':'no-store'}});
    if(max2Requested&&body.max2_cutover?.executionPolicy==='LOCAL_ONLY'&&env.MEL_MAX2_LOCAL_RUNTIME_ENABLED!=='true')
      return Response.json({ok:false,code:'MAX2_LOCAL_RUNTIME_DISABLED'},{status:409,headers:{'cache-control':'no-store'}});
    if(max2Requested&&body.max2_cutover?.executionPolicy==='LOCAL_ONLY'&&body.max2_cutover?.localPublication===true&&env.MEL_MAX2_LOCAL_PUBLICATION_ENABLED!=='true')
      return Response.json({ok:false,code:'MAX2_LOCAL_PUBLICATION_DISABLED'},{status:409,headers:{'cache-control':'no-store'}});
    if(max2Requested&&body.max2_cutover?.repairRevisionDigest!==undefined&&env.MEL_MAX2_REPAIR_RUNTIME_ENABLED!=='true')
      return Response.json({ok:false,code:'MAX2_REPAIR_RUNTIME_DISABLED'},{status:409,headers:{'cache-control':'no-store'}});
    // Preserve the established feature-policy refusals above, then reject an
    // invalid mission identity before any D1 lookup, review binding or launch.
    if(max2Requested&&!isMax2CanonicalJobId(body.max2_cutover?.jobId))
      return Response.json({ok:false,code:'MAX2_CANONICAL_JOB_MISMATCH'},{status:409,headers:{'cache-control':'no-store'}});
    // Bind the browser's reviewed control version to the POST, not only
    // to its preceding GET. The existing CAS still fences later changes.
    // Other explicit owner API callers retain the canonical grant checks.
    const reviewed=body?.max2_reviewed_owner_control_version;
    const reviewBound=Object.hasOwn(body||{},'max2_reviewed_owner_control_version');
    const reviewRefusal=(code,extra={})=>Response.json({ok:false,code,...extra},{status:409,headers:{'cache-control':'no-store'}});
    if(reviewBound){
      const cutover=body?.max2_cutover;
      if(!enabled||!max2Requested||!max2OnlyRuntime(env)||cutover?.executionPolicy!=='LOCAL_ONLY'||
        cutover?.repairRevisionDigest!==undefined||!Number.isSafeInteger(reviewed)||reviewed<=0)
        return reviewRefusal('MAX2_REVIEW_BINDING_INVALID');
      const observed=await readAutonomyControl(env.DB).catch(()=>null);
      if(observed?.owner_control_version!==reviewed||observed.paused!==false||observed.max_autonomy!==true||
        observed.owner_stopped===true||observed.max2_cutover||observed.max2_release_reauthorization_required)
        return reviewRefusal('MAX2_REVIEW_CHANGED');
      const local=await readMax2LocalReadiness(env,{requirePinnedModel:true});
      if(!local.ok)return reviewRefusal(local.code,{reason_detail:local.detail??null});
      const specs=[...(Array.isArray(cutover.modelSpecs)?cutover.modelSpecs:[]),cutover.implementationSpec];
      if(specs.length!==3||specs.some(spec=>spec?.deviceId!==local.device_id))
        return reviewRefusal('MAX2_REVIEW_DEVICE_CHANGED');
    }
    const current = await getAutonomyControl(env.DB, { memoryState: autonomyControlState });
    // A stale browser launch cannot undo a STOP or a changed owner decision.
    // The existing expected_updated_at CAS still fences changes during prep.
    // A STOP request remains unbound so it cannot be trapped by stale state.
    if(enabled&&body?.expected_engine==='MAX3_ONLY'&&!max3ObservedLaunchControlMatches(body,current))
      return reviewRefusal('MAX3_LAUNCH_CONTROL_CHANGED');
    // A release command must never undo a STOP, overwrite the deployment
    // in progress, or consume the same signed launch twice.
    if(signed && ((current.owner_stopped && !postReleaseMax2Pause(current)) ||
        current.source==='release-predeploy-binder' || current.source==='owner-release-command' &&
        current.reason?.endsWith('-'+signed.run)))return reviewRefusal('MAX2_POST_RELEASE_PAUSE_REQUIRED');
    if(oneClickRequested&&(!Number.isSafeInteger(body.max2_observed_control_version)||body.max2_observed_control_version<=0||
       current.owner_control_version!==body.max2_observed_control_version||
       current.updated_at!==body.max2_observed_control_revision))
      return reviewRefusal('MAX2_LAUNCH_CONTROL_CHANGED');
    if(reviewBound&&current.owner_control_version!==reviewed)return reviewRefusal('MAX2_REVIEW_CHANGED');
    if(oneClickRequested&&current.max2_cutover&&current.paused!==true&&!max2CutoverClockExpiredOnly(current,current.status))
      return reviewRefusal('MAX2_EXISTING_MANDATE_RECONCILIATION_REQUIRED');
    if (enabled && current.max_autonomy === true && current.paused !== true && !max2Requested &&
      (!oneClickRequested||max2OneClickIntentMatches(current.max2_one_click_intent,current,oneClickPolicy))) {
      const state = await getAutonomyState(env, { repository: repo, autonomyControlState, roadmap });
      return Response.json({
        ok: true,
        already_active: true,
        control: current,
        tick: { status: 'ALREADY_ACTIVE' },
        state,
      }, { headers: { 'cache-control': 'no-store' } });
    }
    let prepared = null;
    if (enabled) {
      prepared = await prepareLaunch(env, repo);
      if (!prepared.ok || prepared.readiness?.launch_ready !== true) {
        return Response.json({
          ok: false,
          code: 'AUTONOMY_LAUNCH_GATE_BLOCKED',
        preparation_status: prepared.status || 'LAUNCH_EVIDENCE_INCOMPLETE',
        cache_status: prepared.cache_status,
          readiness: prepared.readiness || null,
        }, { status: 409, headers: { 'cache-control': 'no-store' } });
      }
    }
    let control;
    if(signed && (prepared?.readiness?.ok!==true||prepared.readiness.candidate_sha!==signed.sha||
        !/^[a-f0-9]{64}$/.test(prepared.readiness.gate_digest)))return reviewRefusal('MAX2_OWNER_SHA_GATE_INVALID');
    try { control = await setOwnerMaxAutonomy(env.DB, {
      enabled,
      // The owner STOP must pause execution, not merely leave MAX mode:
      // regular runtime ticks can otherwise keep advancing pending jobs.
      paused: enabled ? false : true,
      source: signed ? 'owner-release-command' : enabled ? 'owner-ui-launch-gate' : 'owner-ui',
      reason: signed ? (signed.delivery?'owner-delivery-':signed.prepare?'owner-candidate-package-':'owner-local-launch-')+signed.run : enabled ? 'owner-max-autonomy' : 'owner-stop',
      launch_approved_sha: prepared?.readiness?.candidate_sha,
      launch_approved_at: prepared?.readiness?.evaluated_at,
      launch_gate_digest: prepared?.readiness?.gate_digest,
      memoryState: autonomyControlState,
      ...(enabled ? { expected_updated_at: current.updated_at } : {}),
      ...(max2Requested?{max2_cutover_request:body.max2_cutover,requireLocalTeacher:max2OnlyRuntime(env)}:{}),
      ...(oneClickRequested?{max2_one_click_policy:oneClickPolicy}:{}),
    }); } catch (error) {
      if(error?.code==='MAX2_ONE_CLICK_AUTHORITY_REQUIRED')return reviewRefusal(error.code);
      if(error?.code==='MAX2_CUTOVER_AUTHORITY_REQUIRED')return Response.json({ok:false,code:error.code},{status:409,headers:{'cache-control':'no-store'}});
      if (error?.code !== 'AUTONOMY_CONTROL_CHANGED') throw error;
      return Response.json({ok:false,code:'AUTONOMY_CONTROL_CHANGED'}, {status:409,headers:{'cache-control':'no-store'}});
    }
    if (!enabled) {
      await resetAutonomyProgressWatchdog(env.DB, { status: 'DISABLED' }).catch(() => null);
    }
    if(signed){
      // The existing minute trigger owns the next tick. Never dispatch
      // another workflow, a model, or an extra execution slot here.
      const persisted=await readAutonomyControl(env.DB);
      if(persisted.updated_at!==control.updated_at||persisted.launch_approved_sha!==signed.sha||
        Boolean(candidateLaunch(env,persisted))!==signed.prepare||
        (signed.delivery&&candidateLaunch(env,persisted)?.deliveryRun!==signed.run)||
        !max2OneClickIntentMatches(persisted.max2_one_click_intent,persisted,oneClickPolicy))
        return reviewRefusal('MAX2_CONTROL_READBACK_CHANGED');
      return Response.json({ok:true,sha:signed.sha,paused:false,max_autonomy:true,scope:'LOCAL_ONLY',
        ...(signed.prepare?{candidate_preparation:true}:{}),...(signed.delivery?{delivery_until_stop:true}:{}),local_publication:false,advanced:false},{headers:{'cache-control':'no-store'}});
    }
    const tick = enabled
      ? scheduleAcceptedMaxTick({ env, fetchImpl, waitUntil })
      : { status: 'NOT_STARTED' };
    const state = await getAutonomyState(env, { repository: repo, autonomyControlState, roadmap });
    return Response.json({ ok: true, persisted: true, launch: prepared, control, tick, state }, { headers: { 'cache-control': 'no-store' } });
  }

  const tickBody = isTick ? await request.clone().json().catch(() => ({})) : {};
  const previewTeacherRebase = isTick && env?.MEL_PREVIEW_ISOLATED === 'true' && tickBody?.preview_teacher_rebase === true;
  const tick = await runAutonomyRuntimeTick(env, { repository: repo, fetchImpl, autonomyControlState, roadmap, ownerLeaseWaitMs: 90_000, previewTeacherRebase });
  const state = await getAutonomyState(env, { repository: repo, autonomyControlState, roadmap });
  return Response.json({ ok: true, tick, state }, { headers: { 'cache-control': 'no-store' } });
}
