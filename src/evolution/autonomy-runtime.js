import { recoverVerificationEvidence } from './verification-evidence-repair.js';
import {isMax2ReceiptMission} from './max2-owner-cutover.js';
import {max2OnlyRuntime,max2OnlyDisabledReason,max2ProductionRetired,MAX2_RETIRED} from './max2-runtime-handoff.js';
import {inspectMax2RepairEvidence} from './max2-repair-evidence.js';
import { beginAutomaticRepair, repairLane, scopeRepairRepository } from './autonomy-repair.js';
import {isAcceptedRoadmapCodeJob} from '../roadmap/roadmap-code-acceptance.js';
import { jobActivityTimestamp } from './autonomy-job-epoch.js';
import { runAutonomyRuntimeTick as runCoreAutonomyRuntimeTick, autonomyTickAdvanced, currentAutonomyRepository } from './autonomy-runtime-core.js';
import { readPlannedEvolutionTruth } from '../roadmap/runtime-recertification.js';
import { createRuntimeEvolutionLoader } from '../roadmap/evolution-storage.js';
import { getAutonomyControl, setAutonomyControl, setOwnerMaxAutonomy, isLegacyOwnerMaxStop, shouldRestoreOwnerMax, isRollbackAutonomyPause, ownerControlVersion } from './autonomy-control.js';
import { AutonomySupervisor, selectActionableAutonomyJob, selectActionableAutonomyJobs, setRuntimeRoadmapRegressions, listAutonomySchedulerJobs } from './autonomy-supervisor.js';
import { activeRoadmapRegressions } from '../roadmap/roadmap-regressions.js';
import { D1DevJobRepository } from '../dev/d1-dev-job-repository.js';
import { applyOwnerMaxApproval } from '../teachers/owner-max-approval.js';
import { mirrorRuntimeTeacherRequestToGitHub } from '../teachers/github-request-mirror.js';
import { mirrorAllWaitingOwnerChatTeachers } from '../teachers/owner-chat-teacher-mirror.js';
import { recoverPassiveRuntimeStates } from './passive-state-recovery.js';
import { retireObsoleteQueueJobs } from './queue-hygiene.js';
import { tryAcquireAutonomyRuntimeLease, releaseAutonomyRuntimeLease, keepAutonomyRuntimeLeaseAlive } from './autonomy-runtime-lease.js';
import { createZeroCostBenchmarkEvaluator } from '../learning/operator-actions.js';
import { reconcileRuntimeCompletions } from '../teachers/github-completion-reconciler.js';
import { reconcileRuntimeTeacherReplies } from '../teachers/github-reply-reconciler.js';
import { recordAutonomyProgressWatchdog, resetAutonomyProgressWatchdog } from './autonomy-progress-watchdog.js';
import { readActivityListEpoch } from './autonomy-activity.js';
import { backgroundNeuronBudgetExhausted, readNeuronBonusTotal } from '../augmentio/neuron-budget.js';
import { bindLocalPcWorkersAi, localPcModelReady } from '../models/local-pc-model.js';
import { readSurvivalState, shouldResumeForSurvival } from '../legacy/survival-mode.js';
import { applyLifeCountermeasure, lifeFactsFromSignals } from '../continuity/life-contingency.js';
import { runContingencyCycle } from '../continuity/contingency-cycle.js';
import { verifyContingencyProbeReports, freshJobContingencyProbeReports } from '../continuity/contingency-probe-auth.js';
import { readContingencyProbeInbox, CONTINGENCY_PERSISTED_PROBE_MAX_AGE_MS } from '../continuity/contingency-probe-inbox.js';
import { activeWorkerContingencyObserved } from '../continuity/contingency-observations.js';
import { bindCountermeasureActions, maxControlProof } from '../continuity/countermeasure-actions.js';
import { singleFlightAutonomyMission, isRotatableProviderExhaustion } from './provider-exhaustion-rotation.js';

export * from './autonomy-runtime-core.js';

const CANONICAL_CANDIDATE_BRANCH = 'candidate/mel-clean-autonomy';
// One 8 GB GPU keeps a single coder loaded. Two developments run at the same
// time against that model. Four is the most one tick may start.
export const PC_DEVELOPMENTS_PER_TICK = 4;
export const PC_PARALLEL_DEVELOPMENTS = 2;

// Preserve narrower transport deadlines while closing all injected fetches
// belonging to this invocation on timeout, including late mock responses.
export function runtimeScopedFetch(fetchImpl, signal) {
  return async (input, init = {}) => {
    signal.throwIfAborted();
    const child = init.signal || (input instanceof Request ? input.signal : null);
    const combined = child ? AbortSignal.any([signal, child]) : signal;
    combined.throwIfAborted();
    const result = await fetchImpl(input, { ...init, signal: combined });
    combined.throwIfAborted();
    return result;
  };
}

export async function advanceMoreOnPc({ env, ready = localPcModelReady, run, seed, alreadyRan = 1, limit = PC_DEVELOPMENTS_PER_TICK, selectJobs = null, width = PC_PARALLEL_DEVELOPMENTS, resumeSameJob = false } = {}) {
  const observedEvents = new Set(Array.isArray(seed?.progress?.events) ? seed.progress.events : []);
  const observe = result => {
    for (const event of Array.isArray(result?.progress?.events) ? result.progress.events : []) observedEvents.add(event);
  };
  const unchanged = () => ({ result: seed, ran: alreadyRan, job_ids: [], observed_events: [...observedEvents] });
  // A capped or externally waiting batch must not query or wake the PC.
  const room = Math.max(0, limit - alreadyRan);
  if (!room || typeof run !== 'function' || (resumeSameJob && (seed?.progress?.work_remaining !== true || seed?.progress?.waiting_external === true))) {
    return unchanged();
  }
  const local = await ready(env).catch(() => null);
  if (!local?.ok) return unchanged();
  // Re-read the pinned job through the existing guarded runtime, but do not
  // rebuild the entire scheduler snapshot just to rediscover its ID.
  const existingPin = resumeSameJob ? (seed?.progress?.job_id || seed?.job?.id || null) : null;
  const ids = !existingPin && typeof selectJobs === 'function'
    ? (await selectJobs(room).catch(() => [])).filter(Boolean).slice(0, room)
    : [];
  if (!resumeSameJob && ids.length > 1) {
    const lanes = Math.max(1, Math.min(width, ids.length));
    const results = [];
    for (let index = 0; index < ids.length; index += lanes) {
      const slice = ids.slice(index, index + lanes);
      results.push(...await Promise.all(slice.map(onlyJobId => run({ onlyJobId }))));
    }
    for (const row of results) observe(row);
    return {
      observed_events: [...observedEvents],
      result: results[results.length - 1] || seed,
      ran: alreadyRan + ids.length,
      job_ids: results.map(row => row?.progress?.job_id || row?.job?.id || null),
      device_id: local.device_id || null,
      parallel: true,
    };
  }
  let result = seed;
  let ran = alreadyRan;
  const job_ids = [];
  const pinnedJobId = resumeSameJob
    ? (existingPin || ids[0] || null)
    : null;
  const skip = new Set(ids);
  while (ran < limit) {
    if (result?.progress?.work_remaining !== true || result?.progress?.waiting_external === true) break;
    const next = pinnedJobId
      ? await run({ onlyJobId: pinnedJobId })
      : await run({ skipJobIds: [...skip] });
    ran += 1;
    const jobId = next?.progress?.job_id || next?.job?.id || null;
    job_ids.push(jobId);
    if (pinnedJobId && jobId && jobId !== pinnedJobId) break;
    observe(next);
    if (jobId) skip.add(jobId);
    result = next;
    // Merely returning the same job ID is not progress. Stop the pinned PC
    // batch after a stalled continuation instead of repeating it until the cap.
    if (next?.progress?.advanced !== true && next?.advanced !== true && (resumeSameJob || !jobId)) break;
  }
  return { result, ran, job_ids, device_id: local.device_id || null, observed_events: [...observedEvents] };
}

async function selectablePcJobs(repository, epochMs, roadmap, count, singleFlight = true) {
  const supervisor = new AutonomySupervisor({ repository, epochMs, ...(roadmap ? { roadmap } : {}) });
  const state = await supervisor.state();
  const holder = singleFlightAutonomyMission(state.active);
  const eligible = singleFlight && holder
    ? state.active.filter(job => job.requested_by !== 'mel-autonomy' || job.id === holder.id)
    : state.active;
  const jobs = selectActionableAutonomyJobs(eligible, { epochMs, limit: count, ...(roadmap ? { roadmap } : {}) });
  // Both autonomy modes pin one objective; independent tests inside that objective may parallelize elsewhere.
  return (singleFlight ? jobs.slice(0, 1) : jobs).map(job => job.id);
}
const ACTIONABLE_FAILURE_STATES = new Set(['QUEUED', 'PLANNING', 'CLAIMED', 'COUNCIL_COMPLETE', 'TEACHER_APPROVED']);
const ACTIVE_RUNTIME_STATES = new Set([
  'QUEUED',
  'PLANNING',
  'CLAIMED',
  'COUNCIL_COMPLETE',
  'WAITING_TEACHER',
  'TEACHER_APPROVED',
  'READY_FOR_REVIEW',
]);
const FATAL_RUNTIME_CONFIGURATION_ERRORS = new Set([
  'AUTONOMY_BRANCH_NOT_CANDIDATE',
  'TEACHER_BRANCH_NOT_CANDIDATE',
  'AUTONOMY_CANDIDATE_BRANCH_DIVERGENCE',
]);

function deployedCandidateSha(env = {}) {
  const direct = String(env?.MEL_DEPLOYED_GIT_SHA || '').trim();
  if (/^[a-f0-9]{40}$/i.test(direct)) return direct.toLowerCase();
  try {
    const built = typeof MEL_DEPLOYED_GIT_SHA !== 'undefined' ? String(MEL_DEPLOYED_GIT_SHA || '').trim() : '';
    return /^[a-f0-9]{40}$/i.test(built) ? built.toLowerCase() : '';
  } catch {
    return '';
  }
}

function launchApprovalValid(env, control, options = {}) {
  if (!env?.DB || options?.skipLaunchGate === true) return { ok: true, enforced: false };
  const sha = deployedCandidateSha(env);
  if (!sha) return { ok: false, enforced: true, code: 'DEPLOYED_SHA_UNAVAILABLE', deployed_sha: null };
  if (String(control?.launch_approved_sha || '').toLowerCase() !== sha) {
    return {
      ok: false,
      enforced: true,
      code: 'LAUNCH_GATE_REQUIRED',
      deployed_sha: sha,
      approved_sha: control?.launch_approved_sha || null,
    };
  }
  return { ok: true, enforced: true, deployed_sha: sha, approved_sha: sha };
}

export async function reconcileVerifiedCompletionsBehindLaunchGate(env = {}, options = {}) {
  const repository = options.repository || (env?.DB ? new D1DevJobRepository(env.DB) : null);
  if (!repository) {
    return { ok: true, skipped: true, reason: 'COMPLETION_REPOSITORY_UNAVAILABLE', completed: [], rejected: [] };
  }
  const benchmarkRuntime = resolveRuntimeBenchmarkEvaluator(env, options);
  const epochMs = options.epochMs ?? await readActivityListEpoch(env?.DB, { strict: true });
  const reconcile = typeof options.completionReconciler === 'function'
    ? options.completionReconciler
    : reconcileRuntimeCompletions;
  try {
    return await reconcile({
      repository: currentAutonomyRepository(repository, epochMs),
      env,
      fetchImpl: options.fetchImpl || fetch,
      benchmarkEvaluator: benchmarkRuntime.evaluator,
      benchmarkModelId: benchmarkRuntime.model_id,
    });
  } catch (error) {
    return {
      ok: false,
      error: String(error?.code || error?.message || 'COMPLETION_RECONCILE_FAILED').slice(0, 180),
      completed: [],
      rejected: [],
    };
  }
}

export function resolveRuntimeBenchmarkEvaluator(env = {}, options = {}) {
  if (typeof options.benchmarkEvaluator === 'function') {
    return {
      evaluator: options.benchmarkEvaluator,
      model_id: String(options.benchmarkModelId || ''),
      error: null,
    };
  }

  try {
    const prepared = createZeroCostBenchmarkEvaluator(env, options.benchmarkDeps?.evaluatorDeps || {});
    return {
      evaluator: prepared?.evaluator || null,
      model_id: String(prepared?.model_id || ''),
      error: null,
    };
  } catch (error) {
    return {
      evaluator: null,
      model_id: '',
      error: String(error?.code || error?.message || 'BENCHMARK_EVALUATOR_UNAVAILABLE').slice(0, 180),
    };
  }
}
function waitingTeacher(job) {
  return String(job?.status || '').toUpperCase() === 'WAITING_TEACHER'
    && job?.result_json?.teacher_bridge?.status === 'WAITING_TEACHER';
}

function internalWaitingTeacher(job) {
  return job?.requested_by === 'mel-autonomy' && waitingTeacher(job);
}

function supervised(job) {
  return job?.requested_by === 'owner-chat' || job?.requested_by === 'mel-autonomy';
}

function failureCandidateSort(a, b) {
  const ownerA = a?.requested_by === 'owner-chat' ? 0 : 1;
  const ownerB = b?.requested_by === 'owner-chat' ? 0 : 1;
  return ownerA - ownerB || Number(a?.created_at || 0) - Number(b?.created_at || 0) || String(a?.id || '').localeCompare(String(b?.id || ''));
}

function mustFailClosed(error) {
  return FATAL_RUNTIME_CONFIGURATION_ERRORS.has(String(error?.code || error?.message || '').toUpperCase());
}

export function validateCandidateBranches(env = {}) {
  const canonicalBranch = String(env?.MEL_GITHUB_BRANCH || CANONICAL_CANDIDATE_BRANCH).trim();
  const teacherBranch = String(env?.MEL_TEACHER_BRANCH || canonicalBranch).trim();
  if (!canonicalBranch.startsWith('candidate/')) {
    throw Object.assign(new Error('AUTONOMY_BRANCH_NOT_CANDIDATE'), { code: 'AUTONOMY_BRANCH_NOT_CANDIDATE' });
  }
  if (!teacherBranch.startsWith('candidate/')) {
    throw Object.assign(new Error('TEACHER_BRANCH_NOT_CANDIDATE'), { code: 'TEACHER_BRANCH_NOT_CANDIDATE' });
  }
  if (canonicalBranch !== teacherBranch) {
    throw Object.assign(new Error('AUTONOMY_CANDIDATE_BRANCH_DIVERGENCE'), {
      code: 'AUTONOMY_CANDIDATE_BRANCH_DIVERGENCE',
      canonical_branch: canonicalBranch,
      teacher_branch: teacherBranch,
    });
  }
  return { canonicalBranch, teacherBranch };
}

async function hasActiveRuntimeWork(repository, epochMs = 0) {
  const jobs = await repository.list();
  const epoch = Number(epochMs) || 0;
  return jobs.some((job) => supervised(job)
    && (!epoch || jobActivityTimestamp(job) >= epoch)
    && ACTIVE_RUNTIME_STATES.has(String(job?.status || '').toUpperCase()));
}

async function ensureNextRuntimeJob(env, repository, roadmap = null, epochMs = 0, singleFlight = true) {
  try {
    const runtimeTruth = await readPlannedEvolutionTruth(env, roadmap);
    const supervisor = new AutonomySupervisor({ repository, epochMs, singleFlight, runtimeTruth, ...(roadmap ? { roadmap } : {}) });
    const ensured = await supervisor.ensureNextJob();
    return {
      created: ensured?.created === true,
      job_id: ensured?.job?.id || null,
      status: ensured?.job?.status || null,
      roadmap_id: ensured?.job?.optional_context?.roadmap_id || null,
      next_roadmap_id: ensured?.next?.id || null,
      complete: ensured?.complete === true,
    };
  } catch (error) {
    return {
      created: false,
      job_id: null,
      status: null,
      roadmap_id: null,
      next_roadmap_id: null,
      complete: false,
      error: error?.code || error?.message || 'AUTONOMY_PRE_ENSURE_FAILED',
    };
  }
}

function preservePreEnsureCreation(result, preEnsure) {
  if (!preEnsure?.created || !result || typeof result !== 'object') return result;
  const ensured = result.ensured && typeof result.ensured === 'object' ? result.ensured : {};
  return {
    ...result,
    ensured: {
      ...ensured,
      created: true,
    },
  };
}

async function recordCoreRuntimeFailure(repository, error, { maxAttempts = 3, epochMs = 0, roadmap, evolutionLoader = null, onlyJobId = null } = {}) {
  const supervisor = new AutonomySupervisor({ repository: currentAutonomyRepository(repository, epochMs), epochMs, ...(roadmap ? { roadmap } : {}), evolutionLoader });
  const active = (await supervisor.state()).active;
  const holder = singleFlightAutonomyMission(active);
  const jobs = active.filter(job => !onlyJobId || job.id === onlyJobId)
    .filter(job => job.requested_by !== 'mel-autonomy' || job.id === holder?.id);
  const schedulerSelected = selectActionableAutonomyJob(
    jobs.filter(job => ACTIONABLE_FAILURE_STATES.has(String(job?.status || '').toUpperCase())),
    { epochMs, ...(roadmap ? { roadmap } : {}) },
  );
  const candidate = schedulerSelected || jobs
    .filter(supervised)
    .filter(job => ACTIONABLE_FAILURE_STATES.has(String(job?.status || '').toUpperCase()))
    .sort(failureCandidateSort)[0] || null;
  if (!candidate) return { job_id: null, attempts: 0, quarantined: false, code: error?.code || error?.message || 'AUTONOMY_RUNTIME_FAILED' };

  const code = String(error?.code || error?.message || 'AUTONOMY_RUNTIME_FAILED').slice(0, 180);
  const result = candidate.result_json && typeof candidate.result_json === 'object' ? { ...candidate.result_json } : {};
  const previous = result.runtime_retry && typeof result.runtime_retry === 'object' ? result.runtime_retry : {};
  const attempts = Number(previous.attempts || 0) + 1;
  result.proof = {
    status: 'ÉCHEC',
    tool: String(candidate?.optional_context?.roadmap_id || ''),
    code,
    request_id: String(candidate.id || ''),
  };
  result.runtime_retry = {
    attempts,
    last_error: code,
    last_attempt_at: new Date().toISOString(),
    policy: 'retry-then-quarantine',
    explanation: attempts >= maxAttempts
      ? 'Ce travail bloquait plusieurs passages MEL. Il est isolé pour que la file continue ; le diagnostic reste visible.'
      : 'Erreur transitoire pendant ce passage. MEL retentera automatiquement sans bloquer les autres files passives.',
  };

  if (attempts >= maxAttempts) {
    result.runtime_retry.quarantined = true;
    result.autonomy_blocked = true;
    result.autonomy_block_reason = 'RUNTIME_RETRY_EXHAUSTED';
    const updated = await repository.update(candidate.id, {
      status: 'FAILED',
      result_json: result,
      error: `AUTONOMY_RUNTIME_RETRY_EXHAUSTED:${code}`,
    }, { expected: candidate });
    return { job_id: updated.id, attempts, quarantined: true, code };
  }

  const updated = await repository.update(candidate.id, {
    result_json: result,
    error: `AUTONOMY_RUNTIME_RETRY:${code}`,
  }, { expected: candidate });
  return { job_id: updated.id, attempts, quarantined: false, code };
}

async function runCoreResilient(env, coreOptions, repository) {
  // MAX2 owns its own receipt-based recovery; no legacy repair or retry mutation.
  if(max2OnlyRuntime(env))return runCoreAutonomyRuntimeTick(env,coreOptions);
  let passiveRecovery = null;
  const signal = coreOptions.runtimeSignal;
  signal?.throwIfAborted();
  try {
    passiveRecovery = await recoverPassiveRuntimeStates(repository, {
      canonicalSha: deployedCandidateSha(env),
      limit: 200,
      activeOnly: true,
    });
    signal?.throwIfAborted();
    const core = await runCoreAutonomyRuntimeTick(env, coreOptions);
    signal?.throwIfAborted();
    return core && typeof core === 'object' ? { ...core, passive_recovery: passiveRecovery } : core;
  } catch (error) {
    signal?.throwIfAborted();
    // Configuration/safety errors must never be converted into a retryable job.
    // Retrying those would hide a bad branch configuration and weaken the
    // candidate-only deployment boundary.
    if (mustFailClosed(error)) throw error;

    // A CAS conflict means another writer (Bridge result, Council, passive
    // recovery) updated the job first: the fence worked and the next tick
    // re-reads. Counting it as a job failure quarantined healthy jobs
    // (AUTONOMY_RUNTIME_RETRY_EXHAUSTED:JOB_UPDATE_CONFLICT on MANIFEST-02,
    // FOUNDER-03, FOUNDER-08). It never increments runtime_retry.
    if (String(error?.code || '') === 'JOB_UPDATE_CONFLICT') {
      return {
        ok: false,
        status: 'CORE_RETRY_PENDING',
        runtime_error: 'JOB_UPDATE_CONFLICT',
        retry: { job_id: null, attempts: 0, quarantined: false, code: 'JOB_UPDATE_CONFLICT' },
        job: null,
        next: null,
      };
    }

    const failure = await recordCoreRuntimeFailure(repository, error, { epochMs: coreOptions.epochMs, roadmap: coreOptions.roadmap, onlyJobId: coreOptions.onlyJobId, evolutionLoader: coreOptions.roadmap ? null : createRuntimeEvolutionLoader(env) }).catch(recordError => ({
      job_id: null,
      attempts: 0,
      quarantined: false,
      // A newer checkpoint won the CAS while we were recording the failure.
      // Report the conflict, not a failed attempt against the newer state.
      code: recordError?.code === 'JOB_UPDATE_CONFLICT'
        ? 'JOB_UPDATE_CONFLICT'
        : error?.code || error?.message || 'AUTONOMY_RUNTIME_FAILED',
    }));

    // Once a repeatedly blocking item is quarantined, immediately give the
    // same heartbeat one bounded chance to advance the next executable item.
    signal?.throwIfAborted();
    if (failure.quarantined) {
      try {
        const next = await runCoreAutonomyRuntimeTick(env, coreOptions);
        return { ...next, recovered_after_quarantine: failure };
      } catch (secondError) {
        signal?.throwIfAborted();
        if (mustFailClosed(secondError)) throw secondError;
        return {
          ok: false,
          status: 'CORE_RETRY_FAILED',
          runtime_error: secondError?.code || secondError?.message || 'AUTONOMY_RUNTIME_FAILED',
          quarantined: failure,
          job: null,
          next: null,
        };
      }
    }

    return {
      ok: false,
      status: 'CORE_RETRY_PENDING',
      runtime_error: failure.code,
      retry: failure,
      job: failure.job_id ? { id: failure.job_id, status: 'QUEUED' } : null,
      next: null,
    };
  }
}

export async function mirrorAllWaitingInternalTeachers({ env = {}, repository, fetchImpl = fetch, limit = 50, excludeRequestIds = [] } = {}) {
  if (!repository || typeof repository.list !== 'function') {
    throw Object.assign(new Error('INTERNAL_TEACHER_REPOSITORY_REQUIRED'), { code: 'INTERNAL_TEACHER_REPOSITORY_REQUIRED' });
  }
  const excluded = new Set((Array.isArray(excludeRequestIds) ? excludeRequestIds : []).map(value => String(value || '')).filter(Boolean));
  const jobs = await listAutonomySchedulerJobs(repository);
  const holder = singleFlightAutonomyMission(jobs);
  const waiting = jobs
    .filter(job => job.id === holder?.id)
    .filter(internalWaitingTeacher)
    .filter(job => !excluded.has(String(job?.result_json?.teacher_bridge?.request?.request_id || '')))
    .slice(0, Math.max(1, Math.min(100, Number(limit) || 50)));
  const mirrored = [];
  const failed = [];

  for (const job of waiting) {
    try {
      const result = await mirrorRuntimeTeacherRequestToGitHub({
        env,
        job,
        state: job.result_json.teacher_bridge,
        fetchImpl,
      });
      const row = {
        job_id: job.id,
        request_id: job.result_json.teacher_bridge?.request?.request_id || null,
        status: result.status,
        path: result.path || null,
      };
      if (result.status === 'FAILED' || String(result.status || '').startsWith('SKIPPED_NO_')) failed.push({ ...row, code: result.code || result.status });
      else mirrored.push(row);
    } catch (error) {
      failed.push({
        job_id: job.id,
        request_id: job.result_json.teacher_bridge?.request?.request_id || null,
        code: error?.code || error?.message || 'INTERNAL_TEACHER_MIRROR_FAILED',
      });
    }
  }

  return { attempted: waiting.length, mirrored, failed };
}

export async function approveAllWaitingTeachersUnderOwnerMax(repository, { source = 'owner-max-runtime', limit = 50, onlyJobId = null } = {}) {
  if (!repository || typeof repository.list !== 'function') {
    throw Object.assign(new Error('OWNER_MAX_REPOSITORY_REQUIRED'), { code: 'OWNER_MAX_REPOSITORY_REQUIRED' });
  }
  const jobs = await listAutonomySchedulerJobs(repository);
  const holder = singleFlightAutonomyMission(jobs);
  const waiting = jobs.filter(job => !onlyJobId || job.id === onlyJobId)
    .filter(job => job.requested_by !== 'mel-autonomy' || job.id === holder?.id)
    .filter(waitingTeacher).slice(0, Math.max(1, Math.min(100, Number(limit) || 50)));
  const applied = [];
  const failed = [];

  for (const job of waiting) {
    try {
      const result = await applyOwnerMaxApproval(repository, job.id, { source });
      applied.push({
        job_id: job.id,
        request_id: result?.review?.request_id || job?.result_json?.teacher_bridge?.request?.request_id || null,
      });
    } catch (error) {
      failed.push({
        job_id: job.id,
        code: error?.code || error?.message || 'OWNER_MAX_APPROVAL_FAILED',
      });
    }
  }

  return { attempted: waiting.length, applied, failed };
}

// An exhausted inference allowance is not a reason to discard a Teacher
// reply or leave a previously verified completion unrecorded. This lane runs
// only under the normal launch gate and invocation-scoped write authority.
// It never admits a new job, calls a model, generates code or dispatches work.
async function reconcileBudgetPausedWork(env, repository, options, control) {
  const signal = options.runtimeSignal;
  signal?.throwIfAborted();
  const current = currentAutonomyRepository(repository, options.epochMs, { singleFlight: true });
  const selected = new Set((await current.list()).filter(job => supervised(job)
    && ACTIVE_RUNTIME_STATES.has(String(job.status || '').toUpperCase())
    && (!options.onlyJobId || job.id === options.onlyJobId)).map(job => job.id));
  signal?.throwIfAborted();
  // Pin each observed job snapshot across remote verification. A concurrent
  // checkpoint or cancellation must not be overwritten by a late proof.
  const observed = new Map();
  const remember = job => {
    if (job) observed.set(job.id, job);
    return job;
  };
  const conflict = () => Object.assign(new Error('JOB_UPDATE_CONFLICT'), {code:'JOB_UPDATE_CONFLICT'});
  const scoped = new Proxy(current, { get(target, key) {
    if (key === 'list') return async () => (await target.list()).filter(job => selected.has(job.id)).map(remember);
    if (key === 'get') return async id => selected.has(id) ? remember(await target.get(id)) : null;
    if (key === 'update') return async (id, patch, writeOptions = {}) => {
      signal?.throwIfAborted();
      const expected = writeOptions.expected || observed.get(id);
      if (!selected.has(id) || !expected) throw conflict();
      const updated = await target.update(id, patch, {...writeOptions, expected});
      if (updated?.status === 'CANCELLED' && patch.status !== 'CANCELLED') throw conflict();
      return remember(updated);
    };
    return Reflect.get(target, key);
  }});
  // No inference binding or benchmark evaluator is available in this lane.
  // Existing deterministic evidence gates remain mandatory.
  const passiveEnv = { ...env, AI: undefined, MEL_CLOUD_AI: undefined, MEL_INFERENCE: undefined };
  let reconciliation = { ok: true, applied: [] };
  let completions = { ok: true, completed: [], rejected: [] };
  if (selected.size) {
    globalThis.__melTickStage = 'budget-teacher-replies';
    reconciliation = await reconcileRuntimeTeacherReplies({repository: scoped, env: passiveEnv, fetchImpl: options.fetchImpl})
      .catch(error => {
        signal?.throwIfAborted();
        return {ok:false, applied:[], error:String(error?.code || error?.message || 'TEACHER_RECONCILE_FAILED').slice(0,180)};
      });
    signal?.throwIfAborted();
    globalThis.__melTickStage = 'budget-completions';
    completions = await reconcileRuntimeCompletions({repository: scoped, env: passiveEnv,
      fetchImpl: options.fetchImpl, benchmarkEvaluator: null}).catch(error => {
        signal?.throwIfAborted();
        return {ok:false, completed:[], rejected:[], error:String(error?.code || error?.message || 'COMPLETION_RECONCILE_FAILED').slice(0,180)};
      });
    signal?.throwIfAborted();
  }
  const events = [];
  if (reconciliation.applied?.length) events.push('TEACHER_REPLY_RECONCILED');
  if (completions.completed?.length) events.push('JOB_COMPLETED');
  const snapshot = await autonomyProgressSnapshot(repository, options.roadmap || null, options.epochMs);
  signal?.throwIfAborted();
  return { ...options.budgetWait, ok: true, control, reconciliation, completions,
    budget_passive_reconciliation: true, advanced: events.length > 0,
    progress: { ...options.budgetWait.progress, ...snapshot, advanced: events.length > 0, events,
      waiting_external: true, block_reason: 'AI_DAILY_NEURON_BUDGET_EXHAUSTED' } };
}

// Every heartbeat persists/selects the next executable roadmap job before slow
// external work only when MEL is genuinely idle. Existing active work must be
// reconciled first so Teacher replies/completions keep their exact job ordering.
async function runAutonomyRuntimeTickUnlocked(env, options = {}, knownControl = null) {
  const signal = options.runtimeSignal;
  signal?.throwIfAborted();
  const control = knownControl || await getAutonomyControl(env?.DB, { memoryState: options.autonomyControlState || null });
  if (control.paused) {
    return {
      status: 'PAUSED',
      paused: true,
      advanced: false,
      candidate_branch: env?.MEL_GITHUB_BRANCH || CANONICAL_CANDIDATE_BRANCH,
      control,
    };
  }

  // Validate the candidate-only safety boundary before any pre-creation side effect.
  validateCandidateBranches(env);

  const repository = options.repository || new D1DevJobRepository(env.DB);
  const epochMs = options.epochMs ?? await readActivityListEpoch(env?.DB, { strict: true });
  if (options.budgetWait) return reconcileBudgetPausedWork(env, repository, {...options, epochMs}, control);
  const currentRepository = currentAutonomyRepository(repository, epochMs);
  let preEnsure = {
    created: false,
    job_id: null,
    status: null,
    roadmap_id: null,
    next_roadmap_id: null,
    complete: false,
  };
  try {
    if (!options.onlyJobId && !(await hasActiveRuntimeWork(repository, epochMs))) {
      preEnsure = await ensureNextRuntimeJob(env, repository, options.roadmap || null, epochMs, true);
    }
  } catch (error) {
    preEnsure = {
      ...preEnsure,
      error: error?.code || error?.message || 'AUTONOMY_PRE_ENSURE_CHECK_FAILED',
    };
  }

  signal?.throwIfAborted();
  const queueHygiene = null;

  const benchmarkRuntime = resolveRuntimeBenchmarkEvaluator(env, options);
  const coreOptions = {
    ...options,
    repository,
    epochMs,
    benchmarkEvaluator: benchmarkRuntime.evaluator,
    benchmarkModelId: benchmarkRuntime.model_id,
    maxAutonomy: control.max_autonomy === true,
  };
  const first = preservePreEnsureCreation(await runCoreResilient(env, coreOptions, repository), preEnsure);
  const passiveRecovery = first?.passive_recovery || null;
  if (first?.status==='REPAIR_RESERVED') return first;
  // MAX2 has one receipt-driven tick, not MAX1's Teacher auto-approval,
  // repeated local/cloud binding, or multi-development loop.
  if(max2OnlyRuntime(env))return {...first,control,pre_ensure:preEnsure,queue_hygiene:queueHygiene,passive_recovery:passiveRecovery,owner_max_applied:false};

  signal?.throwIfAborted();
  let internalTeacherMirror = null;
  try {
    const mirroredInCore = first?.teacher_mirror
      && ['MIRRORED', 'ALREADY_PRESENT'].includes(String(first.teacher_mirror.status || '').toUpperCase())
      && first.teacher_mirror.request_id
      ? [first.teacher_mirror.request_id]
      : [];
    internalTeacherMirror = await mirrorAllWaitingInternalTeachers({
      env,
      repository: currentRepository,
      fetchImpl: options.fetchImpl || fetch,
      excludeRequestIds: mirroredInCore,
    });
  } catch (error) {
    internalTeacherMirror = {
      attempted: 0,
      mirrored: [],
      failed: [{ job_id: null, code: error?.code || error?.message || 'INTERNAL_TEACHER_MIRROR_FAILED' }],
    };
  }

  signal?.throwIfAborted();
  let ownerChatTeacherMirror = null;
  try {
    ownerChatTeacherMirror = await mirrorAllWaitingOwnerChatTeachers({
      env,
      repository: currentRepository,
      fetchImpl: options.fetchImpl || fetch,
    });
  } catch (error) {
    ownerChatTeacherMirror = {
      attempted: 0,
      mirrored: [],
      failed: [{ job_id: null, code: error?.code || error?.message || 'OWNER_CHAT_TEACHER_MIRROR_FAILED' }],
    };
  }

  signal?.throwIfAborted();
  if (!control.max_autonomy) {
    return {
      ...first,
      control,
      pre_ensure: preEnsure,
      queue_hygiene: queueHygiene,
      passive_recovery: passiveRecovery,
      internal_teacher_mirror: internalTeacherMirror,
      owner_chat_teacher_mirror: ownerChatTeacherMirror,
      owner_max_applied: false,
    };
  }

  let ownerMaxSweep;
  try {
    ownerMaxSweep = await approveAllWaitingTeachersUnderOwnerMax(currentRepository, { source: 'owner-max-runtime', onlyJobId: options.onlyJobId || null });
  } catch (error) {
    return {
      ...first,
      control,
      pre_ensure: preEnsure,
      queue_hygiene: queueHygiene,
      passive_recovery: passiveRecovery,
      internal_teacher_mirror: internalTeacherMirror,
      owner_chat_teacher_mirror: ownerChatTeacherMirror,
      owner_max_applied: false,
      owner_max_error: error?.code || error?.message || 'OWNER_MAX_APPROVAL_FAILED',
    };
  }

  signal?.throwIfAborted();
  if (!ownerMaxSweep.applied.length) {
    const more = await advanceMoreOnPc({
      env,
      seed: first,
      limit: options.onlyJobId ? 1 : PC_DEVELOPMENTS_PER_TICK,
      resumeSameJob: true,
      run: async ({ onlyJobId } = {}) => {
        signal?.throwIfAborted();
        bindLocalPcWorkersAi(env, options.runLocalPcModel);
        return preservePreEnsureCreation(await runCoreResilient(env, { ...coreOptions, onlyJobId: onlyJobId || null }, repository), preEnsure);
      },
      selectJobs: (count) => selectablePcJobs(currentRepository, epochMs, options.roadmap, count, true),
    });
    return {
      ...more.result,
      control,
      pre_ensure: preEnsure,
      queue_hygiene: queueHygiene,
      passive_recovery: passiveRecovery,
      internal_teacher_mirror: internalTeacherMirror,
      owner_chat_teacher_mirror: ownerChatTeacherMirror,
      owner_max_applied: false,
      owner_max_sweep: ownerMaxSweep,
      batch_progress_events: more.observed_events,
      jobs_this_tick: more.ran,
    };
  }

  const second = preservePreEnsureCreation(await runCoreResilient(env, coreOptions, repository), preEnsure);
  const more = await advanceMoreOnPc({
    env,
    seed: second,
    alreadyRan: 2,
    limit: options.onlyJobId ? 2 : PC_DEVELOPMENTS_PER_TICK,
    resumeSameJob: true,
    run: async ({ onlyJobId } = {}) => {
      signal?.throwIfAborted();
      bindLocalPcWorkersAi(env, options.runLocalPcModel);
      return preservePreEnsureCreation(await runCoreResilient(env, { ...coreOptions, onlyJobId: onlyJobId || null }, repository), preEnsure);
    },
    selectJobs: (count) => selectablePcJobs(currentRepository, epochMs, options.roadmap, count, true),
  });
  return {
    ...more.result,
    control,
    pre_ensure: preEnsure,
    queue_hygiene: queueHygiene,
    passive_recovery: passiveRecovery,
    internal_teacher_mirror: internalTeacherMirror,
    owner_chat_teacher_mirror: ownerChatTeacherMirror,
    owner_max_applied: true,
    owner_max_sweep: ownerMaxSweep,
    owner_max_bypassed_stage: 'WAITING_TEACHER',
    production_release_allowed: control.max_autonomy === true,
    batch_progress_events: [...new Set([...(Array.isArray(first?.progress?.events) ? first.progress.events : []), ...more.observed_events])],
    jobs_this_tick: more.ran,
  };
}


export async function runAutonomyMaintenance(env, options = {}) {
  const repository = options.repository || new D1DevJobRepository(env?.DB);
  if (!env?.DB && !options.repository) {
    throw Object.assign(new Error('AUTONOMY_MAINTENANCE_DB_REQUIRED'), { code: 'AUTONOMY_MAINTENANCE_DB_REQUIRED', status: 503 });
  }

  const owner = String(options.runtimeLeaseOwner || `maintenance-${crypto.randomUUID()}`);
  const runtimeLeaseStore = options.runtimeLeaseStore ?? (!env?.DB ? new Map() : null);
  const lease = await tryAcquireAutonomyRuntimeLease({
    db: env?.DB || null,
    owner,
    leaseMs: options.runtimeLeaseMs ?? env?.MEL_AUTONOMY_LEASE_MS,
    memoryStore: runtimeLeaseStore,
  });

  if (!lease.acquired) {
    return {
      ok: true,
      status: 'SKIPPED_LEASE_BUSY',
      skipped: true,
      reason: 'AUTONOMY_RUNTIME_LEASE_BUSY',
      lease: { expires_at: lease.expires_at || null },
    };
  }

  try {
    let queueHygiene;
    try {
      queueHygiene = await retireObsoleteQueueJobs(repository, { limit: 200 });
    } catch (error) {
      queueHygiene = {
        attempted: 0,
        retired: [],
        failed: [{ job_id: null, code: error?.code || error?.message || 'QUEUE_HYGIENE_FAILED' }],
        policy: 'archive-not-delete',
      };
    }

    let passiveRecovery;
    try {
      passiveRecovery = await recoverPassiveRuntimeStates(repository, {
        canonicalSha: deployedCandidateSha(env),
        limit: 200,
      });
    } catch (error) {
      passiveRecovery = {
        attempted: 0,
        recovered: [],
        failed: [{ job_id: null, code: error?.code || error?.message || 'PASSIVE_RECOVERY_FAILED' }],
        canonical_sha: deployedCandidateSha(env) || null,
      };
    }

    return {
      ok: true,
      status: 'MAINTENANCE_COMPLETE',
      queue_hygiene: queueHygiene,
      passive_recovery: passiveRecovery,
    };
  } finally {
    await releaseAutonomyRuntimeLease({
      db: env?.DB || null,
      owner,
      memoryStore: runtimeLeaseStore,
    }).catch(() => false);
  }
}

async function autonomyProgressSnapshot(repository, roadmap = null, epochMs = 0) {
  try {
    const supervisor = new AutonomySupervisor({ repository, epochMs, ...(roadmap ? { roadmap } : {}) });
    const state = await supervisor.state();
    const active = Array.isArray(state?.active) ? state.active : [];
    const holder = singleFlightAutonomyMission(active);
    const selectable = holder ? active.filter(job => job.requested_by !== 'mel-autonomy' || job.id === holder.id) : active;
    const actionable = selectActionableAutonomyJob(selectable, { epochMs, ...(roadmap ? { roadmap } : {}) });
    return {
      work_remaining: active.length > 0 || Boolean(state?.next),
      active_jobs: active.length,
      next_roadmap_id: state?.next?.id || null,
      job_id: actionable?.id || holder?.id || active[0]?.id || null,
      job_status: String(actionable?.status || holder?.status || active[0]?.status || '').toUpperCase() || null,
    };
  } catch {
    return {
      work_remaining: null,
      active_jobs: null,
      next_roadmap_id: null,
      job_id: null,
      job_status: null,
    };
  }
}

function signalsFromJob(job) {
  const result = job?.result_json || {};
  const tests = Array.isArray(result.dev_bridge?.tests) ? result.dev_bridge.tests : [];
  const signals = { ...(result.life_signals || {}) };
  if (tests.some(row => row?.error === 'RELEASE_CODE_SMOKE_FAILED' || row?.name === 'release-smoke' && row?.passed === false)) {
    signals.smoke = { ...(signals.smoke || {}), ok: false };
  }
  if (tests.some(row => row?.error === 'FULL_RELEASE_CI_FAILED')) {
    signals.release = { ...(signals.release || {}), ci: 'failure' };
  }
  if (result.reconstruction && result.reconstruction.key_present === false) {
    signals.memory = { ...(signals.memory || {}), key_present: false };
  }
  if (result.reconstruction?.corrupt === true) {
    signals.memory = { ...(signals.memory || {}), corrupt: true };
  }
  return signals;
}

function countermeasureFacts({ control, watchdog, tick, job }) {
  const result = { ...(job?.result_json || {}), ...lifeFactsFromSignals(signalsFromJob(job)) };
  const stamped = result.countermeasure?.code;
  const progress = tick?.progress || {};
  const status = String(progress.job_status || job?.status || '').toUpperCase();
  const stalled = watchdog?.tripped === true;
  const rollbackDone = stamped === 'ROLLBACK_WORKER';
  return {
    stalled: stalled && stamped !== 'REQUEUE_STALE_REVIEW',
    jobStuck: stalled && Boolean(progress.job_id) && ['QUEUED', 'CLAIMED', 'TEACHER_APPROVED', 'WAITING_TEACHER', 'COUNCIL_COMPLETE'].includes(status) && stamped !== 'REQUEUE_ONE_JOB',
    idle: control?.max_autonomy === true && control?.paused !== true && progress.active_jobs === 0 && progress.work_remaining === false,
    ciRed: Boolean(result.candidate_ci_failure?.failed_candidate_sha || result.candidate_ci_failure?.run_id) && stamped !== 'DO_NOT_MERGE',
    candidateMoved: result.candidate_moved === true && stamped !== 'REBUILD_ON_CURRENT_HEAD',
    badPatch: result.bad_patch === true && stamped !== 'REJECT_CANDIDATE',
    updateCiFailed: result.update_ci_failed === true && stamped !== 'KEEP_PREVIOUS_SHA',
    deployFailed: result.deploy_failed === true && !rollbackDone,
    smokeFailed: result.smoke_failed === true && !rollbackDone,
    versionSplit: result.version_split === true && !rollbackDone,
    releaseAlreadyRunning: result.release_in_progress === true && stamped !== 'DO_NOT_START_SECOND_RELEASE',
    migrationExportFailed: result.migration_export_failed === true && stamped !== 'KEEP_SOURCE',
    migrationImportFailed: result.migration_import_failed === true && stamped !== 'KEEP_SOURCE',
    migrationSmokeFailed: result.migration_smoke_failed === true && stamped !== 'ROLLBACK_TO_SOURCE',
    migrationNotBetter: result.migration_not_better === true && stamped !== 'ROLLBACK_TO_SOURCE',
    migrationSourceDied: result.migration_source_died === true && stamped !== 'REBUILD_FROM_PRIVATE_KIT',
    memoryCorrupt: result.memory_corrupt === true && stamped !== 'RESTORE_LAST_GOOD_BACKUP',
    keyMissing: result.key_missing === true && stamped !== 'OPEN_PRIVATE_KIT_NOT_PUBLIC_SHARD',
    detected: result.detected_life_events,
  };
}

async function applyObservedCountermeasures(env, repository, control, watchdog, tick) {
  if (!repository) return [];
  const jobId = tick?.progress?.job_id;
  const job = jobId && typeof repository.get === 'function' ? await repository.get(jobId).catch(() => null) : null;
  const actions = bindCountermeasureActions({
    repository,
    jobId: job?.id || null,
    canonicalSha: deployedCandidateSha(env),
    supervisor: new AutonomySupervisor({ repository }),
    previousVersionId: job?.result_json?.previous_version_id || null,
    rollbackWorker: env?.MEL_ROLLBACK_WORKER,
    openPrivateCopy: env?.MEL_OPEN_PRIVATE_KIT,
    rebuildFromPrivateKit: env?.MEL_REBUILD_FROM_PRIVATE_KIT,
    restoreBackupBytes: env?.MEL_RESTORE_BACKUP,
  });
  // Legacy job-supplied parts_up values are untrusted and intentionally ignored.
  // The currently running Worker is known alive locally; external outages
  // require a fresh authenticated observation before they can be diagnosed.
  // Independent signed reports are written to D1 by the GitHub monitor.
  // A missing or unreadable inbox contributes no outage facts.
  const externalReports = await readContingencyProbeInbox(env?.DB).catch(() => []);
  const now = Date.now();
  const jobReports = freshJobContingencyProbeReports(job?.result_json?.contingency_probes, { now });
  // The 20-minute window applies only to signed reports accepted earlier into
  // the independent D1 inbox. Job-supplied reports keep their 3-minute limit.
  const probes = await verifyContingencyProbeReports([...externalReports, ...jobReports], {
    secret: env?.MEL_CONTINGENCY_PROBE_HMAC_KEY,
    now,
    maxAgeMs: CONTINGENCY_PERSISTED_PROBE_MAX_AGE_MS,
  });
  return runContingencyCycle({
    observed: activeWorkerContingencyObserved(probes),
    life: countermeasureFacts({ control, watchdog, tick, job }),
    actions,
    replacements: Array.isArray(job?.result_json?.replacement_trials) ? job.result_json.replacement_trials : [],
    // Keep independent signed replacement verification while adding the D1 health inbox.
    replacementAttestations: Array.isArray(job?.result_json?.replacement_probes) ? job.result_json.replacement_probes : [],
    replacementAttestationConfig: {
      secret: env?.MEL_REPLACEMENT_PROBE_HMAC_KEY,
      trustedObserver: env?.MEL_REPLACEMENT_PROBE_OBSERVER,
      expectedSourceSha: deployedCandidateSha(env),
      now: Date.now(),
    },
  });
}

export function augmentTickProgress(tick = {}) {
  const progress = tick?.progress && typeof tick.progress === 'object' ? { ...tick.progress } : {};
  // A READY packet is waiting for the external Bridge, not for another model
  // or an execution on the PC. Reporting a stall here prevents the authenticated
  // tick workflow from dispatching that very packet.
  if (tick.ok !== false && tick.paused !== true && !tick.runtime_error && !tick.owner_max_error
      && !progress.block_reason && tick.bridge_preparation?.status === 'READY'
      && tick.job?.id && String(tick.job.status).toUpperCase() === 'TEACHER_APPROVED'
      && (!progress.job_id || progress.job_id === tick.job.id)) {
    progress.work_remaining = true;
    progress.waiting_external = true;
    progress.block_reason = 'CLOUD_BRIDGE_DISPATCH_PENDING';
  }
  const events = new Set(Array.isArray(progress.events) ? progress.events : []);
  // Earlier steps in this same invocation are real progress even if its final
  // observation is waiting. Preserve final state/block/identity independently.
  for (const event of Array.isArray(tick.batch_progress_events) ? tick.batch_progress_events : []) events.add(event);
  if (Array.isArray(tick?.owner_max_sweep?.applied) && tick.owner_max_sweep.applied.length > 0) events.add('OWNER_MAX_APPROVAL_APPLIED');
  if (Array.isArray(tick?.internal_teacher_mirror?.mirrored) && tick.internal_teacher_mirror.mirrored.length > 0) events.add('TEACHER_REQUEST_MIRRORED');
  if (Array.isArray(tick?.owner_chat_teacher_mirror?.mirrored) && tick.owner_chat_teacher_mirror.mirrored.length > 0) events.add('OWNER_CHAT_TEACHER_MIRRORED');
  if (tick?.pre_ensure?.created === true) events.add('JOB_CREATED');
  const advanced = autonomyTickAdvanced([...events]);
  return {
    ...tick,
    advanced,
    progress: {
      ...progress,
      advanced,
      events: [...events],
      block_reason: progress.block_reason || tick?.owner_max_error || tick?.runtime_error || null,
    },
  };
}

export async function releaseExhaustedRepairFocus(db, control, job, memoryState = null) {
  const lane = repairLane(control);
  if (!lane || !job || lane.job_id !== job.id || !isRotatableProviderExhaustion(job)) return control;
  if (control?.paused === true || control?.max_autonomy !== true) return control;
  return setAutonomyControl(db, {
    paused: false,
    max_autonomy: true,
    source: 'repair-slot-yielded',
    reason: 'exhausted-mission-yields-single-flight',
    repair: null,
    expected_updated_at: control.updated_at,
    memoryState,
  });
}

export async function runAutonomyRuntimeTick(env, options = {}) {
  if (max2ProductionRetired(env)) return {
    ok: true, status: MAX2_RETIRED, advanced: false,
    progress: { advanced: false, events: [], work_remaining: true,
      waiting_external: true, block_reason: MAX2_RETIRED },
    max2: { kind: 'WAIT', code: MAX2_RETIRED, releaseAuthorized: false, cloudFallbackAllowed: false },
  };
  setRuntimeRoadmapRegressions(await activeRoadmapRegressions(env?.DB).catch(() => []));
  let control = await getAutonomyControl(env?.DB, { memoryState: options.autonomyControlState || null });
  if (isLegacyOwnerMaxStop(control)) {
    // Reconcile historical owner stops before selecting or admitting a job.
    // Use CAS so an explicit owner resume racing this tick is never overwritten.
    try {
      control = await setAutonomyControl(env?.DB, {
        paused: true, max_autonomy: false,
        source: 'owner-ui', reason: 'owner-stop',
        expected_updated_at: control.updated_at,
        memoryState: options.autonomyControlState || null,
      });
    } catch (error) {
      // Fail closed even when the DB/lease changed: never treat an unverified
      // owner stop as permission for this tick to dispatch AI or code.
      return { status: 'PAUSED', paused: true, advanced: false,
        block_reason: String(error?.code || 'OWNER_STOP_RECONCILE_FAILED'), control };
    }
  }
  let repository = options.repository || (env?.DB ? new D1DevJobRepository(env.DB) : null);
  if (env?.MEL_AUTONOMY_ENGINE === 'MAX3_ONLY') {
    const { runMax3RuntimeTick } = await import('../max3/runtime.js');
    return runMax3RuntimeTick(env, { repository, onlyJobId: options.onlyJobId, fetchImpl: options.fetchImpl, driver: options.max3Driver, consult: options.max3Consult });
  }
  if (repository && typeof repository.listActiveAutonomyJobs === 'function' &&
      (await repository.listActiveAutonomyJobs()).some(job => job.status === 'MAX3_ASSIGNED'))
    return { status: 'MAX3_ASSIGNMENT_ACTIVE', advanced: false };
  const only=max2OnlyRuntime(env);
  const disabled=max2OnlyDisabledReason(env);
  // No MAX1 work, implicit resume, inference binding or legacy repair while
  // MAX2 is not yet locally enabled. Preserve control and every job row.
  if(disabled){
    const reason=control.paused?'PAUSED':disabled;
    return {ok:true,status:reason,paused:control.paused===true,advanced:false,control,
      progress:{advanced:false,events:[],work_remaining:true,waiting_external:!control.paused,block_reason:reason},
      max2:{kind:'WAIT',code:reason,releaseAuthorized:false,cloudFallbackAllowed:false}};
  }
  const survival = await readSurvivalState(env?.DB).catch(() => ({ active: false }));
  // A rollback stopped MAX to swap the Worker code safely. Once that is done
  // and MAX was the owner's live choice, MEL starts again by itself: leaving
  // it stopped until a human clicks is the opposite of autonomy. Bounded by
  // rollback_count so a flaky release probe cannot loop for ever, and an
  // owner stop is never touched.
  // A staged rollback pause is owned by the release workflow until the exact
  // stable SHA is restored and explicitly authorized. Never auto-resume it
  // from a runtime tick while the Worker is being swapped.
  if (!only&&!isRollbackAutonomyPause(control) && shouldRestoreOwnerMax(control) && env?.DB) {
    const actions = bindCountermeasureActions({
      repository,
      setMax: async () => {
        control = await setOwnerMaxAutonomy(env.DB, {
          enabled: true,
          paused: false,
          source: 'rollback-auto-resume',
          reason: 'MAX_RESTORED_AFTER_ROLLBACK',
          expected_updated_at: control.updated_at,
          memoryState: options.autonomyControlState || null,
        });
        return maxControlProof(control);
      },
    });
    const applied = await applyLifeCountermeasure('MAX_PAUSED_BY_MISTAKE', actions);
    if (applied.applied !== true) throw Object.assign(new Error(applied.reason || 'MAX_RESTORE_FAILED'), { code: applied.reason || 'MAX_RESTORE_FAILED' });
  }
  if (!only&&!isRollbackAutonomyPause(control) && shouldResumeForSurvival(control, survival) && env?.DB) {
    const actions = bindCountermeasureActions({
      repository,
      keepMax: async () => {
        control = await setOwnerMaxAutonomy(env.DB, {
          enabled: true,
          paused: false,
          source: 'survival-mode',
          reason: 'owner-silent-one-year',
          expected_updated_at: control.updated_at,
          memoryState: options.autonomyControlState || null,
        });
        return maxControlProof(control);
      },
    });
    const applied = await applyLifeCountermeasure('OWNER_ABSENT', actions);
    if (applied.applied !== true) throw Object.assign(new Error(applied.reason || 'SURVIVAL_RESUME_FAILED'), { code: applied.reason || 'SURVIVAL_RESUME_FAILED' });
  }

  if(only && env?.DB && !control.owner_stopped && (control.max_remembered || control.max_autonomy)){
    const {resumeLocalSchedule}=await import('./max2-continuity.js');
    control=await resumeLocalSchedule({env,control,repository,sha:deployedCandidateSha(env),prepare:options.prepareLaunch});
  }
  if (control.paused) {
    if (control.reason === 'predeploy-release-safety') {
      await applyLifeCountermeasure('MAX_PAUSED_BY_SAFETY', {}).catch(() => null);
    }
    const watchdog = await resetAutonomyProgressWatchdog(env?.DB || null, { status: 'PAUSED' }).catch(() => null);
    return {
      status: 'PAUSED',
      paused: true,
      advanced: false,
      progress: {
        advanced: false,
        events: [],
        work_remaining: null,
        waiting_external: false,
        block_reason: 'PAUSED',
      },
      watchdog,
      candidate_branch: env?.MEL_GITHUB_BRANCH || CANONICAL_CANDIDATE_BRANCH,
      control,
    };
  }

  // The owner's PC codes first whenever local compute is actually allowed.
  // Neurons are kept for the chat and for a PC that failed. If the daily share
  // is already spent and the PC cannot code, MAX waits instead of failing.
  const local = typeof options.localPcReady === 'function'
    ? await options.localPcReady(env)
    : await localPcModelReady(env).catch(() => ({ ok: false, code: 'LOCAL_CHECK_FAILED' }));
  // A local-only request cannot be fixed by the daily reset or an owner
  // bonus. Keep the existing MAX2 lease/approval path separate.
  if (!only && env.MEL_INFERENCE === 'LOCAL_ONLY' && !local?.ok) {
    const reason = local?.code || 'LOCAL_UNAVAILABLE';
    return { status:'WAITING_LOCAL_PC', paused:false, advanced:false, control,
      local_pc:reason, local_pc_reason:local?.reason || null,
      progress:{advanced:false,events:[],work_remaining:null,waiting_external:true,block_reason:reason} };
  }
  let budgetWait = null;
  if (!only&&options.ignoreNeuronBudget !== true && !local?.ok && await backgroundNeuronBudgetExhausted(env)) {
    // Respect existing owner-granted neuron reserves; never mint a new grant.
    const bonus = env?.DB ? await readNeuronBonusTotal(env.DB).catch(() => 0) : 0;
    if (bonus <= 0) {
      const base = {
        status: 'AI_BUDGET_EXHAUSTED',
        paused: false,
        advanced: false,
        progress: { advanced: false, events: [], work_remaining: null, waiting_external: true, block_reason: 'AI_DAILY_NEURON_BUDGET_EXHAUSTED' },
        local_pc: local?.code || 'LOCAL_UNAVAILABLE',
        local_pc_reason: local?.reason || null,
        candidate_branch: env?.MEL_GITHUB_BRANCH || CANONICAL_CANDIDATE_BRANCH,
        control,
      };
      // Only a live, already launch-approved MAX may reconcile existing
      // evidence while inference is paused. Never bind a new launch or
      // expand a focused request solely because the budget is exhausted.
      if (control.max_autonomy !== true || !launchApprovalValid(env, control, options).ok || options.onlyJobId || !repository) {
        const watchdog = await recordAutonomyProgressWatchdog(env?.DB || null, base, {
          maxAutonomy: control.max_autonomy === true,
        }).catch(() => null);
        return { ...base, watchdog };
      }
      budgetWait = base;
    }
  }
  if (local?.ok&&!only) bindLocalPcWorkersAi(env, options.runLocalPcModel);

  const epochMs = await readActivityListEpoch(env?.DB, { strict: true });
  const unscopedRepository = repository;
  if (repairLane(control) && repository) repository=scopeRepairRepository(repository,repairLane(control).job_id);
  let launchApproval = launchApprovalValid(env, control, options);
  // A missing approval is not a stale one. MAX was already the owner's choice
  // and nobody stopped it: bind the commit that is actually deployed, then work.
  // A different stored SHA stays fail-closed. An owner stop is never rewritten.
  if (!only&&!launchApproval.ok && launchApproval.code === 'LAUNCH_GATE_REQUIRED' && !launchApproval.approved_sha
      && control?.max_autonomy === true && control?.paused !== true && env?.DB) {
    const prepare = options.prepareLaunch || (await import('./launch-readiness.js')).prepareAutonomyLaunch;
    const prepared = await prepare(env, { repository }).catch(() => null);
    const candidate = String(prepared?.readiness?.candidate_sha || '').trim().toLowerCase();
    if (prepared?.ok === true && prepared?.readiness?.launch_ready === true && candidate === launchApproval.deployed_sha) {
      control = await setOwnerMaxAutonomy(env.DB, {
        enabled: true,
        paused: false,
        source: 'autonomous-launch-bind',
        reason: 'deployed-sha-self-approval',
        expected_updated_at: control.updated_at,
        launch_approved_sha: candidate,
        launch_approved_at: prepared.readiness.evaluated_at || new Date().toISOString(),
        launch_gate_digest: prepared.readiness.gate_digest,
        memoryState: options.autonomyControlState || null,
      });
      launchApproval = launchApprovalValid(env, control, options);
    }
  }
  if (!launchApproval.ok) {
    let passiveCompletions;
    if (typeof options.waitUntil === 'function') {
      // The stale launch gate must fail closed immediately. Reconciling old,
      // already-verified completions can involve remote CI calls, so don't keep
      // the chat request open while doing that background-only maintenance.
      const reconciliation = reconcileVerifiedCompletionsBehindLaunchGate(env, { ...options, epochMs })
        .catch((error) => ({
          ok: false,
          queued: false,
          reason: String(error?.code || error?.message || 'PASSIVE_COMPLETION_RECONCILIATION_FAILED').slice(0, 180),
          completed: [],
          rejected: [],
        }));
      try {
        options.waitUntil(reconciliation);
        passiveCompletions = {
          ok: true,
          queued: true,
          reason: 'LAUNCH_GATE_BLOCKED_BACKGROUND_RECONCILIATION',
          completed: [],
          rejected: [],
        };
      } catch {
        passiveCompletions = {
          ok: false,
          queued: false,
          reason: 'BACKGROUND_RECONCILIATION_SCHEDULING_FAILED',
          completed: [],
          rejected: [],
        };
      }
    } else {
      passiveCompletions = await reconcileVerifiedCompletionsBehindLaunchGate(env, { ...options, epochMs });
    }
    const snapshot = repository ? await autonomyProgressSnapshot(repository, options.roadmap || null, epochMs) : {};
    const base = {
      ok: false,
      status: launchApproval.code,
      advanced: false,
      progress: {
        advanced: false,
        events: [],
        work_remaining: snapshot.work_remaining === true,
        active_jobs: snapshot.active_jobs ?? null,
        next_roadmap_id: snapshot.next_roadmap_id || null,
        job_id: snapshot.job_id || null,
        job_status: snapshot.job_status || null,
        waiting_external: false,
        block_reason: launchApproval.code,
      },
      candidate_branch: env?.MEL_GITHUB_BRANCH || CANONICAL_CANDIDATE_BRANCH,
      control,
      launch_gate: launchApproval,
      passive_completions: passiveCompletions,
    };
    base.watchdog = await recordAutonomyProgressWatchdog(env?.DB || null, base, {
      maxAutonomy: control.max_autonomy === true,
    }).catch(() => null);
    return base;
  }

  validateCandidateBranches(env);


  const owner = String(options.runtimeLeaseOwner || crypto.randomUUID());
  const runtimeLeaseStore = options.runtimeLeaseStore ?? (!env?.DB ? new Map() : null);
  const leaseArgs = {
    db: env?.DB || null,
    owner,
    leaseMs: options.runtimeLeaseMs ?? env?.MEL_AUTONOMY_LEASE_MS,
    memoryStore: runtimeLeaseStore,
  };
  const waitMs = Math.max(0, Math.min(95_000, Number(options.ownerLeaseWaitMs) || 0));
  const sleep = typeof options.sleep === 'function'
    ? options.sleep
    : (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const deadline = Date.now() + waitMs;
  let lease = await tryAcquireAutonomyRuntimeLease(leaseArgs);
  while (!lease.acquired && Date.now() < deadline) {
    const remaining = Math.max(0, Number(lease.expires_at || 0) - Date.now());
    const step = Math.min(1000, Math.max(50, remaining > 0 ? Math.min(remaining + 20, deadline - Date.now()) : 200));
    if (step <= 0) break;
    await sleep(step);
    lease = await tryAcquireAutonomyRuntimeLease(leaseArgs);
  }

  if (!lease.acquired) {
    const snapshot = repository ? await autonomyProgressSnapshot(repository, options.roadmap || null, epochMs) : {};
    const base = {
      ok: true,
      status: 'SKIPPED_LEASE_BUSY',
      skipped: true,
      advanced: false,
      reason: 'AUTONOMY_RUNTIME_LEASE_BUSY',
      progress: {
        advanced: false,
        events: [],
        work_remaining: snapshot.work_remaining === true,
        active_jobs: snapshot.active_jobs ?? null,
        next_roadmap_id: snapshot.next_roadmap_id || null,
        job_id: snapshot.job_id || null,
        job_status: snapshot.job_status || null,
        waiting_external: false,
        block_reason: 'AUTONOMY_RUNTIME_LEASE_BUSY',
      },
      candidate_branch: env?.MEL_GITHUB_BRANCH || CANONICAL_CANDIDATE_BRANCH,
      control,
      lease: { expires_at: lease.expires_at || null },
    };
    const watchdog = await recordAutonomyProgressWatchdog(env?.DB || null, base, {
      maxAutonomy: control.max_autonomy === true,
    }).catch(() => null);
    return watchdog?.tripped === true
      ? { ...base, ok: false, status: 'MAX_PROGRESS_STALLED', watchdog }
      : { ...base, watchdog };
  }

  const invocation = new AbortController();
  let resolveLeaseLost;
  const leaseLost = new Promise(resolve => { resolveLeaseLost = resolve; });
  const stopRenewal = keepAutonomyRuntimeLeaseAlive(leaseArgs, {
    expiresAt: lease.expires_at,
    onLost: reason => {
      if (invocation.signal.aborted) return;
      const error = Object.assign(new Error('AUTONOMY_RUNTIME_LEASE_LOST'), {
        code: 'AUTONOMY_RUNTIME_LEASE_LOST', reason,
      });
      // Wake the outer race even if an adapter ignores cancellation.
      resolveLeaseLost({ status: 'AUTONOMY_RUNTIME_LEASE_LOST' });
      invocation.abort(error);
    },
  });
  try {
    // A MAX3 assignment may have won after the pre-lease check.
    if (repository && typeof repository.listActiveAutonomyJobs === 'function' &&
        (await repository.listActiveAutonomyJobs()).some(job => job.status === 'MAX3_ASSIGNED'))
      return { status: 'MAX3_ASSIGNMENT_ACTIVE', advanced: false };
    // All mission mutations, including repair recovery/claims, must enter
    // under the same runtime lease. Re-read persisted control after waiting.
    if (env?.DB) {
      const current = await getAutonomyControl(env.DB, { memoryState: options.autonomyControlState || null });
      if (current.paused || current.updated_at !== control.updated_at
          || ownerControlVersion(current) !== ownerControlVersion(control)) {
        return { ok: false, status: 'AUTONOMY_CONTROL_CHANGED', paused: current.paused,
          advanced: false, control: current,
          progress: { advanced: false, events: [], waiting_external: true,
            work_remaining: null, block_reason: 'AUTONOMY_CONTROL_CHANGED' } };
      }
      control = current;
      if(only && control.max_autonomy && control.max2_cutover){
        const {advanceCompletedLocalMission}=await import('./max2-continuity.js');
        control=await advanceCompletedLocalMission({env,control,owner,signal:invocation.signal});
        if(control.paused || control.owner_stopped || ownerControlVersion(current)!==ownerControlVersion(control))
          return {ok:false,status:'AUTONOMY_CONTROL_CHANGED',paused:control.paused,advanced:false,control};
      }
    }
    invocation.signal.throwIfAborted();
    const leasedRepository = env?.DB
      ? (() => {
        if (unscopedRepository?.db !== env.DB || typeof unscopedRepository.scopeAutonomyRuntimeWrites !== 'function') {
          throw Object.assign(new Error('AUTONOMY_RUNTIME_WRITE_AUTHORITY_REQUIRED'), { code: 'AUTONOMY_RUNTIME_WRITE_AUTHORITY_REQUIRED' });
        }
        return unscopedRepository.scopeAutonomyRuntimeWrites({
          owner, controlVersion: ownerControlVersion(control), signal: invocation.signal,
        });
      })()
      : unscopedRepository;
    repository = repairLane(control) && leasedRepository
      ? scopeRepairRepository(leasedRepository, repairLane(control).job_id)
      : leasedRepository;
    let repair = repairLane(control);
    if (!budgetWait && repair && repository) {
      const yielded = await repository.get(repair.job_id);
      invocation.signal.throwIfAborted();
      const released = await releaseExhaustedRepairFocus(env?.DB, control, yielded, options.autonomyControlState || null);
      if (released !== control) {
        control = released;
        repair = repairLane(control);
        // A yielded repair focus must not retain the old job's repository filter.
        if (!repair) repository = leasedRepository;
      }
    }
    if (control.repair_invalid || (control.repair && !repair)) return {
      status:'REPAIR_STATE_UNPROVEN',paused:false,advanced:false,control,
      progress:{advanced:false,events:[],work_remaining:true,waiting_external:true,block_reason:'REPAIR_STATE_UNPROVEN'},
    };
    if (!budgetWait && !repair && control.max_autonomy===true && repository) {
      const held = (await listAutonomySchedulerJobs(repository)).find(job=>job.requested_by==='mel-autonomy'
        && jobActivityTimestamp(job)>=epochMs && job.status==='REPAIR_REQUIRED');
      invocation.signal.throwIfAborted();
      // A verified, pre-application test failure belongs to the existing
      // local delivery. Let the same lease reach the Council handoff below.
      // The scheduler snapshot may omit the result, so re-read the full row.
      let validationRepair=false;
      if(only&&held&&held.id===control.max2_cutover?.jobId&&control.max2_continuity?.deliveryRun){
        const {failureContext}=await import('./max2-validation-council.js');
        const fresh=await repository.get(held.id);
        validationRepair=Boolean(fresh&&fresh.updated_at===held.updated_at&&failureContext(fresh,control));
        invocation.signal.throwIfAborted();
      }
      if (held && !validationRepair && (only||isMax2ReceiptMission(held)))return {status:'MAX2_REPAIR_REAUTHORIZATION_REQUIRED',paused:false,advanced:false,control,
        max2_repair_evidence:await inspectMax2RepairEvidence(held),progress:{advanced:false,events:[],work_remaining:true,waiting_external:true,active_jobs:1,job_id:held.id,
          job_status:held.status,block_reason:'MAX2_REPAIR_REAUTHORIZATION_REQUIRED'}};
      if (held&&!validationRepair) { control=await beginAutomaticRepair(env.DB,held,control,{memoryState:options.autonomyControlState||null});repair=repairLane(control); }
    }
    if (only && !budgetWait && !repair && control.max_autonomy===true && !control.paused &&
        control.max2_one_click_intent && !control.max2_cutover && !invocation.signal.aborted) {
      const {admitCoreRepair}=await import('./core-repair.js');
      await admitCoreRepair({env,owner,signal:invocation.signal,workerSha:deployedCandidateSha(env),
        version:ownerControlVersion(control)}).catch(()=>null);
      invocation.signal.throwIfAborted();
    }
    if (budgetWait && repair) options={...options,repository,onlyJobId:repair.job_id,repairOnly:true};
    if (!budgetWait && repair) {
      // Restrict newly reserved repairs before any recovery or claim.
      repository = scopeRepairRepository(leasedRepository, repair.job_id);
      let held = await repository.get(repair.job_id);
      invocation.signal.throwIfAborted();
      if(only||isMax2ReceiptMission(held))return {status:'MAX2_REPAIR_REAUTHORIZATION_REQUIRED',paused:false,advanced:false,control,
        max2_repair_evidence:await inspectMax2RepairEvidence(held),progress:{advanced:false,events:[],work_remaining:true,waiting_external:true,active_jobs:1,job_id:held.id,
          job_status:held.status,block_reason:'MAX2_REPAIR_REAUTHORIZATION_REQUIRED'}};
      if (held?.status === 'FAILED' && jobActivityTimestamp(held) >= epochMs) {
        const recovered = await recoverVerificationEvidence({ env, repository, job: held, control, deployedSha: deployedCandidateSha(env),
          readControl: () => getAutonomyControl(env.DB, { memoryState: options.autonomyControlState || null }) });
        if (recovered) held = recovered;
      }
      if (!held || jobActivityTimestamp(held)<epochMs || ['FAILED','CANCELLED','COMPLETED'].includes(held.status)) {
        const waiting = isAcceptedRoadmapCodeJob(held) ? 'REPAIR_AWAITING_VERIFIED_DEPLOYMENT' : 'REPAIR_NEEDS_VALID_PACKAGE';
        return {status:waiting,paused:false,advanced:false,repairing:true,control,
          progress:{advanced:false,events:[],work_remaining:true,waiting_external:true,active_jobs:1,job_id:repair.job_id,job_status:held?.status||null,block_reason:waiting}};
      }
      invocation.signal.throwIfAborted();
      if (held.status==='QUEUED') {
        const claimed=await repository.claimQueuedRepair(held.id,{expected:held});
        if (!claimed) return {status:'REPAIR_CLAIM_NOT_AUTHORIZED',paused:false,advanced:false,repairing:true,control,
          progress:{advanced:false,events:[],work_remaining:true,waiting_external:true,block_reason:'REPAIR_CLAIM_NOT_AUTHORIZED'}};
      }
      options={...options,repository,onlyJobId:repair.job_id,repairOnly:true};
    }
  
    // A tick that never answers must not hold MAX (26/10: every tick hung for
    // minutes, the job stayed QUEUED): give up after the budget and free the lease.
    // 27/10: 50 s cut every Council plan review (438 timeouts at council-teacher).
    const tickBudgetMs = Number(options.tickBudgetMs ?? env?.MEL_AUTONOMY_TICK_BUDGET_MS ?? 240_000);
    invocation.signal.throwIfAborted();
    const runtimeDeadline = Date.now() + Math.max(0, Number.isFinite(tickBudgetMs) ? tickBudgetMs : 0);
    let timer;
    const raw = await Promise.race([
      leaseLost,
      (globalThis.__melTickStage = 'pre-ensure', runAutonomyRuntimeTickUnlocked)(env, {
        ...options, epochMs, budgetWait, repository: repository || options.repository,
        runtimeSignal: invocation.signal, runtimeLeaseOwner:owner, runtimeDeadline, fetchImpl: runtimeScopedFetch(options.fetchImpl || fetch, invocation.signal),
      }, control),
      new Promise(resolve => { timer = setTimeout(() => {
        // Settle the public timeout first, then cancel its transport and
        // prevent the losing invocation from entering another runtime stage.
        resolve({ ok: false, status: 'TICK_TIMEOUT', advanced: false, progress: { advanced: false, block_reason: 'AUTONOMY_TICK_TIMEOUT' } });
        invocation.abort(Object.assign(new Error('AUTONOMY_TICK_TIMEOUT'), { code: 'AUTONOMY_TICK_TIMEOUT' }));
      }, tickBudgetMs); }),
    ]).finally(() => clearTimeout(timer));
    if (invocation.signal.reason?.code === 'AUTONOMY_RUNTIME_LEASE_LOST') invocation.signal.throwIfAborted();
    if (raw?.status === 'TICK_TIMEOUT') {
      const snapshot = repository ? await autonomyProgressSnapshot(repository, options.roadmap || null, epochMs) : {};
      raw.progress = { ...raw.progress, ...snapshot };
      // The timeout object has no control fields. Read the current persisted
      // state, not the pre-tick snapshot: owner STOP may have raced the tick.
      // An unavailable read must never authorize work or claim MAX is active.
      raw.control = await getAutonomyControl(env?.DB, { memoryState: options.autonomyControlState || null })
        .catch(() => ({ paused: true, max_autonomy: false, reason: 'TIMEOUT_CONTROL_UNAVAILABLE' }));
      raw.paused = raw.control.paused === true;
      raw.local_pc = local?.ok ? null : local?.code || 'LOCAL_UNAVAILABLE';
      raw.local_pc_reason = local?.ok ? null : local?.reason || null;
      await import('../diagnostics/error-ledger.js')
        .then(({ recordError }) => recordError(env?.DB, { source: 'max/autonomy-tick', code: 'AUTONOMY_TICK_TIMEOUT', detail: `tick > ${tickBudgetMs} ms, étape : ${globalThis.__melTickStage || 'avant-core'}` }))
        .catch(() => null);
    }
    if (invocation.signal.reason?.code === 'AUTONOMY_RUNTIME_LEASE_LOST') invocation.signal.throwIfAborted();
    const tick = augmentTickProgress(raw);
    const watchdog = await recordAutonomyProgressWatchdog(env?.DB || null, tick, {
      maxAutonomy: control.max_autonomy === true,
    }).catch(() => null);
    const countermeasures = invocation.signal.aborted || budgetWait || repair || tick.repairing ? [] : await applyObservedCountermeasures(env, repository, control, watchdog, tick).catch(() => []);
    if (invocation.signal.reason?.code === 'AUTONOMY_RUNTIME_LEASE_LOST') invocation.signal.throwIfAborted();
    if (watchdog?.tripped === true) {
      return {
        ...tick,
        ok: false,
        status: 'MAX_PROGRESS_STALLED',
        watchdog,
        countermeasures,
        progress: {
          ...(tick.progress || {}),
          block_reason: watchdog.last_block_reason || tick?.progress?.block_reason || 'MAX_PROGRESS_STALLED',
        },
      };
    }
    return { ...tick, watchdog, countermeasures, ...(repair?{repairing:true,repair_job_id:repair.job_id}: {}) };
  } catch (error) {
    const lost = invocation.signal.reason;
    if (lost?.code !== 'AUTONOMY_RUNTIME_LEASE_LOST') throw error;
    const current = await getAutonomyControl(env?.DB, { memoryState: options.autonomyControlState || null })
      .catch(() => ({ paused: true, max_autonomy: false, reason: 'LEASE_LOSS_CONTROL_UNAVAILABLE' }));
    return { ok: false, status: lost.code, advanced: false, paused: current.paused === true,
      control: current, reason: lost.reason,
      progress: { advanced: false, events: [], work_remaining: null, waiting_external: true, block_reason: lost.code } };
  } finally {
    invocation.abort();
    stopRenewal();
    await releaseAutonomyRuntimeLease({
      db: env?.DB || null,
      owner,
      memoryStore: runtimeLeaseStore,
    }).catch(() => false);
  }
}
