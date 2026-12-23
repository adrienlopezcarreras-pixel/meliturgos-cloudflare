import {resumeParkedTeacher,reinspectExhaustedCoreTeacher} from './max2-resume-parked-teacher.js';
import {teacherProofTurn} from './max2-teacher-proof-turn.js';
import {isolateDrainedInference} from './max2-inference-drain.js';
import {collectIncidentLearningQuestions,collectProofLearningQuestions,preferLabelledProofPlan,rejectedLabelledProofPlan,rejectedProofPlanFormat,rejectedProofPlanFormats,selectProofRetryFormat,proofStrategyRecoveryProposal,proofStrategyCouncilProposal} from './max2-incident-learning.js';
import { runMax2RuntimeHandoff, max2OnlyRuntime, max2OnlyDisabledReason } from './max2-runtime-handoff.js';
import {isMax2ReceiptMission} from './max2-owner-cutover.js';
import {inspectMax2RepairEvidence} from './max2-repair-evidence.js';
import { objectiveVerificationProfile, isFounderVerificationGoal } from './objective-verification-profiles.js';
import { isAcceptedRoadmapCodeJob } from '../roadmap/roadmap-code-acceptance.js';
import { fetchObjectiveMissionTestEvidence } from './roadmap-test-evidence.js';
import { recoverNoopReview } from './noop-review-recovery.js';
import { computeRoadmapTruth } from '../roadmap/roadmap-truth.js';
import { requiresRuntimeReceipt, awaitingOriginalReceipts, withRuntimeRecertification, executeRuntimeRecertification,
  readPlannedEvolutionTruth, isCurrentRuntimeRecertificationJob } from '../roadmap/runtime-recertification.js';
import { rememberCouncilRejectedPackage } from './council-rejected-package.js';
import {beginAutomaticRepair} from './autonomy-repair.js';
import {getAutonomyControl} from './autonomy-control.js';
import { MAX_AUTONOMOUS_REPAIR_ATTEMPTS as MAX_OWNER_MAX_REPAIR_ATTEMPTS } from './autonomy-repair-policy.js';
import { fetchFounderMissionTestEvidence } from './founder-mission-test-evidence.js';
import { staleCouncilDeferral } from '../teachers/council-inference-policy.js';
import { jobActivityTimestamp } from './autonomy-job-epoch.js';
import { createRuntimeEvolutionLoader } from '../roadmap/evolution-storage.js';
import { D1DevJobRepository } from '../dev/d1-dev-job-repository.js';
import { currentRoadmap, AutonomySupervisor, providerRetryContext, listAutonomySchedulerJobs } from './autonomy-supervisor.js';
import { boundedCouncilDeferral, activeAutonomyMission, singleFlightAutonomyMission } from './provider-exhaustion-rotation.js';
import {isResumableMax2Round} from './max2-retry-round.js';
import { prepareDevelopmentRequest, prepareLocalDevelopmentRequest } from './development-preflight.js';
import { isMax2LocalMission } from './max2-local-only-policy.js';
import { inspectOwnerPreflightResume, matchesOwnerPreflight, inspectMax2PreTeacherAdmission, isDeferredCoreTeacher, isMax2LocalTeacherRequest, isRetirableMax1TeacherReview, max2RetirementPurpose } from './max2-preteacher-admission.js';
import {hasUsableMax2TeacherInspection,localTeacherEnabled,runMax2LocalTeacherReview,retireStaleMax2LocalTeacherApproval} from './max2-local-teacher-review.js';
import { createGitHubCodeReader } from '../capabilities/github-code-capabilities.js';
import { createTeacherReviewRequest, degradedCouncilForTeacher } from '../teachers/teacher-request.js';
import { queueRuntimeTeacherRequest } from '../teachers/runtime-teacher-bridge.js';
import { mirrorRuntimeTeacherRequestToGitHub } from '../teachers/github-request-mirror.js';
import { reconcileRuntimeTeacherReplies } from '../teachers/github-reply-reconciler.js';
import { reconcileRuntimeCompletions, findGreenFullCandidateRun, reconcileFailedCandidateRuns } from '../teachers/github-completion-reconciler.js';
import { reviewVerificationEvidence } from './council-review.js';
import { requiredLiveChecks, runLiveChecks, liveProofGate } from './verify-existing-live-checks.js';
import { runBoundedRuntimeWorkProof, reserveRuntimeWorkProof } from './autonomy-proof.js';
import { prepareApprovedImplementationProposal } from './autonomy-implementation-planner.js';
import { prepareApprovedBridgePackage } from './autonomy-bridge-preparer.js';
import { droppedTeacherApproval } from '../teachers/owner-max-approval.js';
import { readActivityListEpoch } from './autonomy-activity.js';
import { providerWaitProgressIdentity } from './autonomy-progress-identity.js';

// Bound active reconciliation/sweeps to the same activity generation as the
// scheduler. The underlying repository still retains its complete journal.
export function currentAutonomyRepository(repository, epochMs = 0, { singleFlight = false } = {}) {
  const epoch = Math.max(0, Number(epochMs) || 0);
  return new Proxy(repository, {
    get(target, key) {
      // A raw scheduler batch must never bypass this scoped list filter.
      if (key === 'listAutonomySchedulerSnapshot') return undefined;
      if ((key === 'list' || key === 'listActiveAutonomyJobs') && typeof target[key] === 'function') return async (...args) => {
        const rows = singleFlight ? await listAutonomySchedulerJobs(target) : await target[key](...args);
        const jobs = rows.filter(job => (!epoch || jobActivityTimestamp(job) >= epoch)
          && String(job?.status || '').toUpperCase() !== 'CANCELLED');
        const holder = singleFlightAutonomyMission(jobs);
        return singleFlight ? jobs.filter(job => job.requested_by !== 'mel-autonomy' || job.id === holder?.id) : jobs;
      };
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

import {autonomyTickAdvanced} from './autonomy-progress-events.js';
export {autonomyTickAdvanced};

// MEL-FOUNDER-02: a tick states its outcome explicitly. A tick that only
// resumed the same persisted step (no useful event) is NO_PROGRESS, never a
// success; WAITING_EXTERNAL keeps a provider/Teacher/CI wait out of stalls.
export function autonomyTickOutcome({ advanced = false, waitingExternal = false, workRemaining = true } = {}) {
  if (advanced) return 'ADVANCED';
  if (!workRemaining) return 'IDLE_COMPLETE';
  return waitingExternal ? 'WAITING_EXTERNAL' : 'NO_PROGRESS';
}

const INSPECTION_FILES = [
  'AUTONOMY_STATE.json',
  'TEACHER_BRIDGE.md',
  'src/roadmap/master-roadmap.js',
  'src/evolution/autonomy-supervisor.js',
  'src/evolution/autonomy-proof.js',
  'src/evolution/autonomy-implementation-planner.js',
  'src/evolution/autonomy-bridge-preparer.js',
  'src/dev/runtime-api.js',
  'src/dev/bridge-job-runner.js',
  'src/work/work-dag.js',
  'src/work/autonomous-work-loop.js',
  'src/teachers/runtime-teacher-bridge.js',
  'src/teachers/github-completion-reconciler.js',
];

export { MAX_AUTONOMOUS_REPAIR_ATTEMPTS as MAX_OWNER_MAX_REPAIR_ATTEMPTS } from './autonomy-repair-policy.js';

// A moving candidate branch or a rejected GitHub dispatch is an execution
// problem after tests passed, not a failed implementation. Preserve the exact
// Council/Teacher-approved package and let the existing bounded retry
// inspect the new candidate SHA and fail closed on overlapping files.
const BRIDGE_PUBLICATION_FAILURES = Object.freeze({
  'git.push': 'CANDIDATE_PUSH_NOT_FAST_FORWARD',
  'git.ls-remote': 'CANDIDATE_HEAD_MOVED_BEFORE_CI_DISPATCH',
  'github.actions.workflow_dispatch': 'FULL_CANDIDATE_CI_DISPATCH_FAILED',
});
export function bridgePublicationFailureOnly(failedTests = []) {
  return Array.isArray(failedTests) && failedTests.length > 0
    && failedTests.every(row => row?.passed !== true
      && BRIDGE_PUBLICATION_FAILURES[String(row?.command || '')] === String(row?.error || ''));
}

// The same reviewed file bytes must never be re-applied after Council
// explicitly rejected the implementation. A bridge CAS race is retryable;
// an attributed Council rejection is not. Legacy rows recorded the
// attributable needs_repair bit but lacked repair_required in council_review.
export function councilRejectedApprovedPackage(job) {
  const review = job?.result_json?.council_review;
  if (review?.decision !== 'REJECTED' || review?.addressed_in_repair_at) return false;
  if (review?.repair_required === false) return false;
  return review?.repair_required === true
    || (review?.repair_required == null && job?.result_json?.dev_bridge?.needs_repair === true);
}

export function failureSignature(tests = []) {
  return (Array.isArray(tests) ? tests : [])
    .filter((row) => row && row.passed !== true)
    .map((row) => String(row.error || row.stderr || '').trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, 500);
}

// A failure the mentor has not been shown is not an exhausted attempt.
// Identical repeats still stop at the cap. Distinct texts stop at the cap too.
export function repairBudgetDecision({ attempts = 0, maxAttempts = MAX_OWNER_MAX_REPAIR_ATTEMPTS, failedTests = [], presentedSignatures = [] } = {}) {
  const signature = failureSignature(failedTests);
  const seen = (Array.isArray(presentedSignatures) ? presentedSignatures : []).map((item) => String(item || '')).filter(Boolean);
  const unseen = Boolean(signature) && !seen.includes(signature);
  const nextAttempt = Number(attempts || 0) + (unseen ? 0 : 1);
  const nextPresented = unseen ? [...seen, signature].slice(0, maxAttempts) : seen;
  const capped = Number.isFinite(maxAttempts) && maxAttempts > 0;
  if (capped && ((unseen && seen.length >= maxAttempts) || (!unseen && nextAttempt > maxAttempts))) {
    return { action: 'EXHAUST', signature, unseen, nextPresented: seen, attempts: Number(attempts || 0) };
  }
  return { action: 'REPAIR', signature, unseen, nextPresented, attempts: nextAttempt };
}

export const MENTOR_PROPOSAL_GATE = 'import-and-long-edit-v1';

export function unansweredExhaustedRepair(job) {
  if (isMax2ReceiptMission(job)) return null;
  if (String(job?.status || '').toUpperCase() !== 'FAILED') return null;
  if (String(job?.error || '') !== 'MAX_REPAIR_ATTEMPTS_EXHAUSTED') return null;
  const result = job?.result_json && typeof job.result_json === 'object' ? job.result_json : {};
  const cycleTests = result.repair_cycle?.failed_tests;
  const tests = failureSignature(cycleTests) ? cycleTests : (result.dev_bridge?.tests || cycleTests || []);
  const decision = repairBudgetDecision({
    attempts: Number(result.repair_cycle?.attempts || result.runtime_retry?.attempts || 0),
    failedTests: tests,
    presentedSignatures: result.repair_cycle?.presented_signatures || [],
  });
  if (decision.action === 'REPAIR' && decision.unseen) return { ...decision, gate: MENTOR_PROPOSAL_GATE };
  const text = failureSignature(tests);
  if (result.repair_cycle?.gate === MENTOR_PROPOSAL_GATE) return null;
  if (!/Unresolved import|SyntaxError/.test(text)) return null;
  return { ...decision, action: 'REPAIR', unseen: true, gate: MENTOR_PROPOSAL_GATE };
}

// One provider failure yields the slot. Do not spend a hidden second call
// on the same mission before the next one starts.
export function mentorRejectionRelaunch() {
  return null;
}

const STALE_TEACHER_APPROVAL_CODES = new Set([
  'TEACHER_APPROVAL_CANDIDATE_SHA_STALE',
  'TEACHER_APPROVAL_CANDIDATE_SHA_REQUIRED',
  'TEACHER_APPROVAL_CANDIDATE_BRANCH_MISMATCH',
  'TEACHER_APPROVAL_CANDIDATE_BRANCH_REQUIRED',
  // [GPT6] The Bridge preparer reports SHA drift under its own diagnostic codes.
  'BRIDGE_PREPARATION_CANDIDATE_STALE',
  // Older preparers and strict source readers can surface the raw pin code.
  'CODE_HEAD_PIN_MISMATCH',
  'CANDIDATE_HEAD_CHANGED_DURING_INSPECTION',
]);

// A diagnostic that has not changed is not rewritten every minute: each
// rewrite is a D1 write and an evolution-ledger event. Refresh at most hourly.
const DIAGNOSTIC_REFRESH_MS = 60 * 60 * 1000;
function sameDiagnostic(previous, next) {
  if (!previous || typeof previous !== 'object') return false;
  const age = Date.now() - Date.parse(String(previous.observed_at || ''));
  if (!(age >= 0 && age < DIAGNOSTIC_REFRESH_MS)) return false;
  const strip = value => JSON.stringify({ ...value, observed_at: null });
  return strip(previous) === strip(next);
}

function safeDiagnosticCode(error, fallback = 'IMPLEMENTATION_PLANNING_FAILED') {
  // CODEX: this existing adapter throws a TypeError without .code. Admit only
  // its known constant, never arbitrary provider messages or private details.
  const knownMessage = error?.message === 'WORKERS_AI_BINDING_UNAVAILABLE' ? error.message : null;
  const raw = String(error?.code || knownMessage || fallback).toUpperCase();
  return /^[A-Z0-9_:-]{1,120}$/.test(raw) ? raw : fallback;
}

// CODEX: preserve nonterminal work and let independent roadmap work proceed.
export function providerDeferral(code, now = Date.now()) {
  const value = String(code || '');
  const retryable = new Set([
    'WORKERS_AI_BINDING_UNAVAILABLE', 'NO_ZERO_COST_PROVIDER_AVAILABLE',
    'MENTOR_NO_ZERO_COST_CODE_PROVIDER', 'NO_ELIGIBLE_PROVIDER', 'MODEL_UNAVAILABLE', 'ALL_PROVIDERS_FAILED',
    'MENTOR_PROVIDER_TIMEOUT', 'MENTOR_NO_VALID_CODE_PROPOSAL', 'MENTOR_JSON_INVALID', 'MENTOR_JSON_REQUIRED',
    'CODE_INSPECTION_TIMEOUT', 'COUNCIL_UNAVAILABLE', 'COUNCIL_INSUFFICIENT_RESPONSES', 'COUNCIL_PROVIDER_COOLDOWN_PENDING', 'COUNCIL_REVIEW_DEADLINE', 'COUNCIL_NOT_ENOUGH_ZERO_COST_PROVIDERS', 'COUNCIL_NOT_ENOUGH_MEMBERS',
    'COUNCIL_REQUIRED_ROLE_RESPONSES_MISSING', 'COUNCIL_MEL_SYNTHESIS_REQUIRED', 'COUNCIL_PROVIDER_NOT_FOUND',
  ]);
  return retryable.has(value.split(':')[0])
    ? { code: value, observed_at: now, retry_after: now + 5 * 60_000 } : null;
}

// [Codex] Missing evidence is a resumable wait, never a failed implementation
// or permission to generate an unnecessary patch. Reuse the scheduler's
// existing bounded deferral and CAS; never revive terminal/concurrent work.
export async function persistVerificationWait(repository, jobId, { code, liveChecks = [], ciRunId = null, candidateSha = null, lookupStage = null, now = Date.now() } = {}) {
  const latest = await repository.get(jobId);
  if (latest?.status !== 'TEACHER_APPROVED') return latest;
  const diagnostic = /^[A-Za-z0-9_.:-]{1,160}$/.test(String(code || '')) ? code : 'VERIFY_EXISTING_EVIDENCE_REQUIRED';
  return repository.update(jobId, { result_json: {
    ...latest.result_json,
    verify_existing: {
      status: 'WAITING_VERIFICATION', objective_assessment: 'ALREADY_IMPLEMENTED_UNVERIFIED',
      code: diagnostic, live_checks: liveChecks, ci_run_id: ciRunId,
      candidate_sha: candidateSha, lookup_stage: /^[A-Z_]{1,40}$/.test(String(lookupStage || '')) ? lookupStage : null, observed_at: new Date(now).toISOString(),
    },
    autonomy_deferral: { code: diagnostic, observed_at: now, retry_after: now + 5 * 60_000 },
  } }, { expected: latest });
}

// Retry only diagnostic persistence, never the provider call or job transition.
async function persistDiagnosticResult(repository, latest, result, field) {
  try {
    return await repository.update(latest.id, { result_json: result }, { expected: latest });
  } catch (error) {
    if (error?.code !== 'JOB_UPDATE_CONFLICT') throw error;
    const fresh = await repository.get(latest.id);
    // A CAS retry must not resurrect an in-flight attempt after a concurrent
    // Mentor worker completed its diagnostic. Treat the bridge decision,
    // rejection history and attempt marker as one concurrency unit for BOTH
    // diagnostic persistence and attempt-marker persistence.
    const identity = job => JSON.stringify([
      job?.id, job?.status, job?.approval_status, job?.candidate_branch, job?.plan_json,
      job?.files_json, job?.patch_json, job?.tests_json,
      job?.result_json?.teacher_bridge, job?.result_json?.implementation_proposal,
      job?.result_json?.bridge_preparation, job?.result_json?.dev_bridge,
      job?.result_json?.autonomy_deferral, job?.result_json?.[field],
      job?.result_json?.bridge_preparation_diagnostic,
      job?.result_json?.mentor_attempt_history,
      job?.result_json?.bridge_preparation_attempt,
    ]);
    if (!fresh || identity(fresh) !== identity(latest)) return fresh;
    const merged = { ...fresh.result_json, [field]: result[field] };
    if (result.autonomy_deferral) merged.autonomy_deferral = result.autonomy_deferral;
    else delete merged.autonomy_deferral;
    // A CAS collision on the diagnostic must not discard the Mentor failure
    // history that drives provider escalation, or leave an already-finished
    // bridge attempt marked as running. The identity guard above ensures no
    // competing mission transition or bridge decision was overwritten.
    if (field === 'bridge_preparation_diagnostic') {
      for (const key of ['mentor_attempt_history', 'bridge_preparation_attempt']) {
        if (Object.hasOwn(result, key)) merged[key] = result[key];
        else delete merged[key];
      }
    }
    return repository.update(fresh.id, { result_json: merged }, { expected: fresh });
  }
}

export async function persistImplementationDiagnostic(repository, jobId, diagnostic) {
  const latest = await repository.get(jobId);
  if (latest?.status !== 'TEACHER_APPROVED') return latest;
  const result = latest.result_json && typeof latest.result_json === 'object' ? { ...latest.result_json } : {};
  const next = {
    status: diagnostic.status === 'READY' ? 'READY' : 'NOT_READY',
    code: diagnostic.status === 'READY' ? null : safeDiagnosticCode({ code: diagnostic.code }),
    observed_at: new Date().toISOString(),
    ...(diagnostic.receipt ? {receipt:{
      commandId:diagnostic.receipt.commandId||null,
      deviceId:diagnostic.receipt.deviceId||null,
      status:diagnostic.receipt.status||null,
      errorCode:diagnostic.receipt.errorCode||null,
      sessionId:diagnostic.receipt.sessionId||null,
      claimedAt:diagnostic.receipt.claimedAt||null,
      finishedAt:diagnostic.receipt.finishedAt||null,
    }}:{}),
  };
  const previous = result.implementation_planning_diagnostic;
  const deferred = providerDeferral(next.code);
  const owned = result.autonomy_deferral?.phase === 'implementation'
    || (!result.autonomy_deferral?.phase && previous?.code != null
      && result.autonomy_deferral?.code === previous.code);
  if (sameDiagnostic(previous, next)
      && (deferred ? owned && result.autonomy_deferral?.context === providerRetryContext(latest)
        && Number(result.autonomy_deferral?.retry_after) > Date.now() : !owned)) return latest;
  result.implementation_planning_diagnostic = next;
  if (deferred) {
    const context = providerRetryContext(latest);
    const previousDelay = latest.result_json?.autonomy_deferral;
    const attempts = owned && previousDelay?.code === next.code && previousDelay?.context === context
      ? Number(previousDelay.attempts || 0) + 1 : 1;
    // One provider failure yields the slot. A second and third identical try
    // used to sit in front of every other mission.
    const maxAttempts = 1;
    result.autonomy_deferral = { ...deferred, phase: 'implementation', context, attempts,
      max_attempts: maxAttempts, exhausted: attempts >= maxAttempts };
  }
  else if (owned) delete result.autonomy_deferral;
  return persistDiagnosticResult(repository, latest, result, 'implementation_planning_diagnostic');
}

async function requeueStaleTeacherApproval(repository, jobId, diagnosticCode, staleError = null, { attemptId } = {}) {
  const latest = await repository.get(jobId);
  if (!latest) return null;
  if (latest.result_json?.bridge_preparation_attempt?.attempt_id !== attemptId) return latest;
  const bridge = latest?.result_json?.teacher_bridge;
  if (String(latest.status || '').toUpperCase() !== 'TEACHER_APPROVED' || bridge?.status !== 'ANSWERED') {
    return latest;
  }

  const now = new Date().toISOString();
  const code = STALE_TEACHER_APPROVAL_CODES.has(String(diagnosticCode || ''))
    ? String(diagnosticCode)
    : 'TEACHER_APPROVAL_CANDIDATE_SHA_STALE';
  const result = latest.result_json && typeof latest.result_json === 'object' ? { ...latest.result_json } : {};
  const history = Array.isArray(result.teacher_bridge_history) ? [...result.teacher_bridge_history] : [];
  history.push(bridge);
  result.teacher_bridge_history = history.slice(-20);
  result.last_teacher_review = {
    request_id: bridge?.review?.request_id || bridge?.request?.request_id || null,
    verdict: bridge?.review?.verdict || null,
    feedback: bridge?.review?.feedback || '',
    evidence: Array.isArray(bridge?.review?.evidence) ? bridge.review.evidence.slice(0, 100) : [],
    reviewed_at: bridge?.reviewed_at || now,
  };
  result.teacher_bridge = null;
  delete result.implementation_proposal;
  delete result.bridge_package;
  delete result.bridge_preparation_attempt;
  delete result.mentor_proposal_checkpoint;
  // READY describes the old pin, not the package being replanned. Preserve
  // that diagnostic as history rather than advertising two current states.
  if (result.bridge_preparation_diagnostic) {
    result.bridge_preparation_diagnostic_history = [
      ...(Array.isArray(result.bridge_preparation_diagnostic_history) ? result.bridge_preparation_diagnostic_history : []),
      { ...result.bridge_preparation_diagnostic, invalidated_by: code, invalidated_at: now },
    ].slice(-10);
    delete result.bridge_preparation_diagnostic;
  }
  if (result.bridge_preparation) result.bridge_preparation = {
    ...result.bridge_preparation, status: 'NOT_READY', code, invalidated_at: now,
  };
  // Retain SHA evidence across the requeue: clearing teacher_bridge otherwise
  // hides the exact candidate drift that caused repeated FOUNDER retries.
  const expectedSha = String(staleError?.approved_candidate_sha || staleError?.expected_sha || bridge?.request?.candidate?.sha || '').toLowerCase();
  const observedSha = String(staleError?.current_candidate_sha || staleError?.observed_sha || '').toLowerCase();
  const shaEvidence = {
    ...( /^[0-9a-f]{40}$/.test(expectedSha) ? { approved_candidate_sha: expectedSha } : {}),
    ...( /^[0-9a-f]{40}$/.test(observedSha) ? { observed_candidate_sha: observedSha } : {}),
  };
  result.implementation_planning_diagnostic = {
    status: 'NOT_READY',
    code,
    ...shaEvidence,
    observed_at: now,
  };

  const plan = latest.plan_json && typeof latest.plan_json === 'object' ? { ...latest.plan_json } : {};
  plan.preflight = null;
  plan.revision = {
    requested_at: now,
    previous_request_id: bridge?.review?.request_id || bridge?.request?.request_id || null,
    reason: code,
  };

  return repository.update(jobId, {
    status: 'QUEUED',
    plan_json: plan,
    result_json: result,
    error: null,
  }, { expected: latest });
}

// A Mentor run longer than the scheduled invocation is cut by the platform
// before it can persist anything: MAX then retried the same job every minute
// with no trace (FOUNDER-02, 2026-10-24, 157 lease-busy ticks). Mark each
// attempt first; an attempt still marked after the cut-off was killed.
export const BRIDGE_ATTEMPT_KILLED_AFTER_MS = 3 * 60_000;
export const BRIDGE_ATTEMPT_MAX_KILLED = 3;

export function bridgePreparationHold(attempt) {
  if (attempt?.exhausted) return { status: 'NOT_READY', code: 'BRIDGE_PREPARATION_KILLED' };
  if (attempt?.claimed) return null;
  if (attempt?.in_progress) return { status: 'NOT_READY', code: 'BRIDGE_PREPARATION_IN_PROGRESS' };
  return { status: 'NOT_READY', code: 'BRIDGE_PREPARATION_CLAIM_NOT_PERSISTED' };
}

export async function markBridgePreparationAttempt(repository, jobId, { now = Date.now() } = {}) {
  const latest = await repository.get(jobId);
  if (latest?.status !== 'TEACHER_APPROVED') return { job: latest, killed: 0, exhausted: false };
  const result = latest.result_json && typeof latest.result_json === 'object' ? { ...latest.result_json } : {};
  const previous = result.bridge_preparation_attempt || {};
  const previousStart = Number(previous.started_at);
  // A recent persisted claim still belongs to the first Mentor invocation.
  // Never replace its token or spend a second provider call before timeout.
  // Even a future timestamp is treated as occupied (fail closed).
  if (Number.isFinite(previousStart) && previousStart > 0
      && now - previousStart <= BRIDGE_ATTEMPT_KILLED_AFTER_MS) {
    return { job: latest, killed: Number(previous.killed || 0),
      exhausted: false, claimed: false, in_progress: true };
  }
  const unfinished = previousStart > 0 && now - previousStart > BRIDGE_ATTEMPT_KILLED_AFTER_MS;
  const killed = unfinished ? Number(previous.killed || 0) + 1 : Number(previous.killed || 0);
  if (killed >= BRIDGE_ATTEMPT_MAX_KILLED) {
    delete result.bridge_preparation_attempt;
    result.bridge_preparation_diagnostic = {
      status: 'NOT_READY', code: 'BRIDGE_PREPARATION_KILLED',
      mentor_failure_codes: [], observed_at: new Date(now).toISOString(),
    };
    // Exhausted: the supervisor moves to the next mission instead of looping.
    result.autonomy_deferral = { code: 'BRIDGE_PREPARATION_KILLED', phase: 'bridge', observed_at: now,
      context: providerRetryContext(latest),
      retry_after: now + 60 * 60_000, attempts: killed, max_attempts: BRIDGE_ATTEMPT_MAX_KILLED, exhausted: true };
    const job = await persistDiagnosticResult(repository, latest, result, 'bridge_preparation_diagnostic');
    return { job, killed, exhausted: true };
  }
  // Only the invocation that persisted this unique marker may spend Mentor
  // tokens preparing the bridge. A CAS conflict may return a newer row without
  // persisting our attempt; that is NOT permission to run another preparation.
  const attemptId = crypto.randomUUID();
  result.bridge_preparation_attempt = { started_at: now, killed, attempt_id: attemptId };
  const job = await persistDiagnosticResult(repository, latest, result, 'bridge_preparation_attempt');
  const claimed = job?.status === 'TEACHER_APPROVED'
    && job?.result_json?.bridge_preparation_attempt?.attempt_id === attemptId;
  return { job, killed, exhausted: false, claimed };
}

export async function persistBridgePreparationDiagnostic(repository, jobId, diagnostic, { attemptId } = {}) {
  const latest = await repository.get(jobId);
  if (latest?.status !== 'TEACHER_APPROVED') return latest;
  // A late Mentor result must not release a newer claim, alter its failure
  // budget, or invalidate the newly approved context. CAS alone is insufficient
  // when this routine first reads the row after another worker has taken over.
  if (latest.result_json?.bridge_preparation_attempt?.attempt_id !== attemptId) return latest;
  const result = latest.result_json && typeof latest.result_json === 'object' ? { ...latest.result_json } : {};
  const failures = Array.isArray(diagnostic?.failures)
    ? diagnostic.failures.slice(0, 8).map((row) => ({
        stage: String(row?.stage || '').slice(0, 24),
        code: safeDiagnosticCode({ code: row?.error || row?.code }, 'MENTOR_PROPOSAL_REJECTED'),
        ...(row?.provider ? { provider: String(row.provider).slice(0, 80) } : {}),
        ...(row?.detail ? { detail: String(row.detail).slice(0, 180) } : {}),
      }))
    : [];
  const next = {
    status: diagnostic.status === 'READY' ? 'READY' : 'NOT_READY',
    code: diagnostic.status === 'READY' ? null : safeDiagnosticCode({ code: diagnostic.code }, 'BRIDGE_PREPARATION_FAILED'),
    mentor_failure_codes: failures,
    observed_at: new Date().toISOString(),
  };
  const previous = result.bridge_preparation_diagnostic;
  // Rejected Mentor rounds are remembered across ticks: they are shown to the
  // next round and, after three, unlock the large code models. Without this the
  // small model was retried forever with an empty error history.
  let historyChanged = false;
  const contractRejection = ['ROADMAP_CODE_AND_REGRESSION_REQUIRED', 'ROADMAP_CODE_SCOPE_VIOLATION', 'ROADMAP_CODE_CONTRACT_STALE'].includes(next.code);
  if (next.code === 'MENTOR_NO_VALID_CODE_PROPOSAL' || contractRejection) {
    const history = Array.isArray(result.mentor_attempt_history) ? result.mentor_attempt_history : [];
    // Only code the model actually wrote counts toward the large model: a
    // timeout, quota or write conflict is our pipeline's failure, not the
    // small model's, and must not spend the large model's free allocation.
    const round = failures
      .filter(row => !/TIMEOUT|UNAVAILABLE|CONFLICT|QUOTA|RATE_LIMIT|PROVIDER/.test(row.code))
      .map(row => ({ name: row.stage, error: row.code, ...(row.detail ? { stderr: row.detail } : {}) }));
    if (!round.length && contractRejection) round.push({ name: 'contract', error: next.code });
    if (round.length) result.mentor_attempt_history = [...history, ...round].slice(-9);
    if (round.length || next.code === 'MENTOR_NO_VALID_CODE_PROPOSAL') historyChanged = true;
  } else if (next.status === 'READY' && result.mentor_attempt_history) {
    delete result.mentor_attempt_history;
    historyChanged = true;
  }
  const deferred = providerDeferral(next.code);
  const owned = result.autonomy_deferral?.phase === 'bridge'
    || (!result.autonomy_deferral?.phase && previous?.code != null
      && result.autonomy_deferral?.code === previous.code);
  // A finished attempt always clears its marker, even with an unchanged diagnostic.
  if (!historyChanged && !result.bridge_preparation_attempt && sameDiagnostic(previous, next)
      && (deferred ? owned && result.autonomy_deferral?.context === providerRetryContext(latest)
        && Number(result.autonomy_deferral?.retry_after) > Date.now() : !owned)) return latest;
  result.bridge_preparation_diagnostic = next;
  delete result.bridge_preparation_attempt;
  if (deferred) {
    const context = providerRetryContext(latest);
    const previousDelay = latest.result_json?.autonomy_deferral;
    const attempts = owned && previousDelay?.code === next.code && previousDelay?.context === context
      ? Number(previousDelay.attempts || 0) + 1 : 1;
    const maxAttempts = 1;
    result.autonomy_deferral = { ...deferred, phase: 'bridge', context, attempts,
      max_attempts: maxAttempts, exhausted: attempts >= maxAttempts };
  }
  else if (owned) delete result.autonomy_deferral;
  return persistDiagnosticResult(repository, latest, result, 'bridge_preparation_diagnostic');
}

function deployedInspectionSha(env = {}) {
  const direct = String(env?.MEL_DEPLOYED_GIT_SHA || '').trim();
  if (/^[0-9a-f]{40}$/i.test(direct)) return direct.toLowerCase();
  try {
    const value = typeof MEL_DEPLOYED_GIT_SHA !== 'undefined' ? String(MEL_DEPLOYED_GIT_SHA || '').trim() : '';
    return /^[0-9a-f]{40}$/i.test(value) ? value.toLowerCase() : '';
  } catch {
    return '';
  }
}

function deployedInspectionBranch(env = {}) {
  const direct = String(env?.MEL_DEPLOYED_GIT_BRANCH || '').trim();
  if (direct) return direct;
  try {
    return typeof MEL_DEPLOYED_GIT_BRANCH !== 'undefined' ? String(MEL_DEPLOYED_GIT_BRANCH || '').trim() : '';
  } catch {
    return '';
  }
}

export function resolveAutonomyInspectionRef(env = {}, canonicalBranch = '') {
  const branch = String(canonicalBranch || '').trim();
  const pinnedSha = deployedInspectionSha(env);
  const deployedBranch = deployedInspectionBranch(env);
  const isolatedPreview = String(env?.MEL_PREVIEW_ISOLATED || '').toLowerCase() === 'true'
    || String(env?.MEL_RUNTIME_ENV || '').toLowerCase() === 'preview';
  if (isolatedPreview && deployedBranch === 'main' && pinnedSha) return pinnedSha;
  return branch;
}

function codeConfig(env = {}) {
  const repository = String(env.MEL_GITHUB_REPOSITORY || 'adrienlopezcarreras-pixel/meliturgos-cloudflare');
  const canonicalBranch = String(env.MEL_GITHUB_BRANCH || 'candidate/mel-clean-autonomy').trim();
  const teacherBranch = String(env.MEL_TEACHER_BRANCH || canonicalBranch).trim();
  if (!canonicalBranch.startsWith('candidate/') || !teacherBranch.startsWith('candidate/')) {
    throw Object.assign(new Error('AUTONOMY_BRANCH_NOT_CANDIDATE'), { code: 'AUTONOMY_BRANCH_NOT_CANDIDATE' });
  }
  if (canonicalBranch !== teacherBranch) {
    const error = new Error('AUTONOMY_CANDIDATE_BRANCH_DIVERGENCE');
    error.code = 'AUTONOMY_CANDIDATE_BRANCH_DIVERGENCE';
    error.canonical_branch = canonicalBranch;
    error.teacher_branch = teacherBranch;
    throw error;
  }
  return { repository, branch: canonicalBranch };
}

function requestedInspectionPaths(job) {
  return [...(job?.result_json?.dev_bridge?.needs_repair === true && Array.isArray(job?.result_json?.candidate_ci_failure?.files) ? job.result_json.candidate_ci_failure.files : []),
    ...(Array.isArray(job?.optional_context?.inspection_paths) ? job.optional_context.inspection_paths : [])]
    .map(path => String(path || '').trim())
    .filter(path => path && path.length <= 240 && !path.startsWith('/') && !path.split('/').includes('..') && /^[a-zA-Z0-9_./-]+$/.test(path))
    .slice(0, 12);
}

function requestedInspectionQueries(job) {
  const values = [
    job?.optional_context?.roadmap_id,
    job?.optional_context?.target_capability_id,
    ...(Array.isArray(job?.optional_context?.inspection_queries) ? job.optional_context.inspection_queries : []),
  ];
  return [...new Set(values.map(value => String(value || '').trim().slice(0, 240)).filter(Boolean))].slice(0, 10);
}

import {isCoderFeedback,previousCoderFeedback} from '../learning/max2-coder-feedback.js';
import {INCIDENT_FIELDS_FORMAT,isMax2ProofPlan,PROOF_DETAILS,PROOF_SHORT_LINES,proofQuestionText,localPlanTransport} from './max2-local-plan-json.js';
import {roadmapPlanFormat} from './max2-roadmap-plan.js';
import {codeContractForRoadmapJob} from '../roadmap/roadmap-code-contracts.js';
import {initialLocalContract,selectLocalCodeFocus} from './max2-roadmap-focus.js';

async function inspectCandidateCode(env, job, { fetchImpl = fetch, minimal = false, localContract = null } = {}) {
  const configured=Number(env?.MEL_AUTONOMY_INSPECTION_BUDGET_MS ?? 45_000);
  const budget=Number.isFinite(configured)&&configured>0?Math.min(configured,45_000):45_000;
  const controller=new AbortController();
  const error=Object.assign(new Error('CODE_INSPECTION_TIMEOUT'),{code:'CODE_INSPECTION_TIMEOUT',status:503});
  const scopedFetch=(url,options={})=>controller.signal.aborted
    ? Promise.reject(error)
    : fetchImpl(url,{...options,signal:controller.signal});
  let timer;
  try {
    return await Promise.race([
      inspectCandidateCodeUnbounded(env,job,{fetchImpl:scopedFetch,minimal,localContract,signal:controller.signal}),
      new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort(error);reject(error);},budget);}),
    ]);
  } finally {clearTimeout(timer);}
}

async function inspectCandidateCodeUnbounded(env, job, { fetchImpl = fetch, minimal = false, localContract = null, signal } = {}) {
  const { repository, branch } = codeConfig(env);
  const deployedSha = deployedInspectionSha(env);
  const inspectionRef = resolveAutonomyInspectionRef(env, branch);
  // A production deployment SHA describes main/release state, not the mutable
  // candidate branch. Pin only when inspectionRef itself is that immutable SHA
  // (isolated preview). Normal production candidate inspection is protected by
  // headBefore/headAfter equality instead of requiring candidate HEAD == main.
  const pinnedSha = /^[0-9a-f]{40}$/i.test(String(inspectionRef || ''))
    && String(inspectionRef).toLowerCase() === String(deployedSha || '').toLowerCase()
    ? deployedSha
    : '';
  const liveReader = createGitHubCodeReader({
    repository,
    branch: inspectionRef,
    token: String(env?.MEL_GITHUB_TOKEN || ''),
    pinnedSha,
    fetchImpl,
  });
  const headBefore = await liveReader.head();
  if (!/^[0-9a-f]{40}$/i.test(String(headBefore?.sha || ''))) {
    throw Object.assign(new Error('AUTONOMY_CANDIDATE_HEAD_INVALID'), { code: 'AUTONOMY_CANDIDATE_HEAD_INVALID' });
  }
  // Inspect an immutable snapshot captured at the start. Concurrent candidate
  // commits may advance the branch, but they cannot change the evidence under
  // review. Later approval/implementation stages still reject stale SHAs.
  const snapshotSha = String(headBefore.sha).toLowerCase();
  const snapshotReader = createGitHubCodeReader({
    repository,
    branch: snapshotSha,
    token: String(env?.MEL_GITHUB_TOKEN || ''),
    pinnedSha: snapshotSha,
    fetchImpl,
  });
  const evidence = [];
  const inspectionQueries = minimal ? [] : requestedInspectionQueries(job);
  for (const query of inspectionQueries) {
    try {
      signal?.throwIfAborted();
      const search = await snapshotReader.search({ query });
      signal?.throwIfAborted();
      evidence.push({
        kind: 'CODE_SEARCH',
        query,
        branch,
        repository,
        matches: search.matches.slice(0, 8),
      });
    } catch (error) {
      signal?.throwIfAborted();
      evidence.push({ kind: 'CODE_SEARCH_FAILED', query, code: error?.code || error?.message || 'UNKNOWN' });
    }
  }

  // V7 has no paired local_focus. Read the actual recipe targets before
  // Teacher instead of collecting only the two generic roadmap files.
  const proofPaths=minimal&&isMax2ProofPlan(job)?codeContractForRoadmapJob(job).code_paths:[];
  const requestedPaths = [...proofPaths,...requestedInspectionPaths(job)];
  const contractPaths=localContract?[...localContract.code_paths,...localContract.test_paths]:[];
  const contractFiles=[];
  const inspectionFiles = minimal
    ? [...new Set([
        ...requestedPaths,
        'src/evaluation/capability-watch-runtime.js',
        'src/roadmap/master-roadmap.js',
      ])].slice(0, 3)
    : [...new Set([...INSPECTION_FILES, ...requestedPaths])];
  for (const path of new Set([...contractPaths,...inspectionFiles])) {
    signal?.throwIfAborted();
    try {
      let file;
      try {
        file = await snapshotReader.read(path);
      } catch (error) {
        if (error?.code !== 'CODE_FILE_TOO_LARGE') throw error;
        // Only reconstruct a fully covered immutable snapshot. Bound both
        // requests and aggregate bytes; partial evidence is never CODE_READ.
        const chunks = [];
        let first, next = 1, bytes = 0;
        for (let attempt = 0; attempt < 20; attempt++) {
          signal?.throwIfAborted();
          const part = await snapshotReader.read(path, {start_line:next,end_line:next+199});
          signal?.throwIfAborted();
          if (part.path !== path || part.repository !== repository ||
              part.branch !== snapshotSha || part.source_ref !== snapshotSha ||
              typeof part.sha !== 'string' || !part.sha.trim() || typeof part.content !== 'string' ||
              !Number.isSafeInteger(part.end_line) ||
              part.partial !== (part.start_line > 1 || part.end_line < part.total_lines) ||
              part.start_line !== next || !Number.isSafeInteger(part.total_lines) ||
              part.end_line !== Math.min(next+199,part.total_lines) ||
              part.end_line < next ||
              part.content.split('\n').length !== part.end_line-next+1 ||
              (first && (part.sha !== first.sha || part.total_lines !== first.total_lines))) throw error;
          first ??= part;
          bytes += new TextEncoder().encode(part.content).length + (chunks.length ? 1 : 0);
          if (bytes > 1_000_000) throw error;
          chunks.push(part.content);
          next = part.end_line+1;
          if (part.end_line === part.total_lines) {
            file = {...first,content:chunks.join('\n'),partial:false,end_line:part.total_lines};
            break;
          }
        }
        if (!file) throw error;
      }
      signal?.throwIfAborted();
      // A reconstructed source has normalized line endings. Record its
      // coverage explicitly without claiming byte-identical blob content.
      const segmented = Number.isSafeInteger(file.total_lines) && file.partial === false;
      if(contractPaths.includes(path)&&file.path===path&&file.branch===snapshotSha&&file.repository===repository){
        contractFiles.push({path,content:file.content});
      }
      evidence.push({
        kind: 'CODE_READ',
        path: file.path,
        sha: file.sha || '',
        bytes: new TextEncoder().encode(file.content || '').length,
        ...(segmented ? {read_mode:'segmented',start_line:1,end_line:file.total_lines,total_lines:file.total_lines} : {}),
        branch: file.branch,
        repository: file.repository,
      });
    } catch (error) {
      signal?.throwIfAborted();
      evidence.push({ kind: 'CODE_READ_FAILED', path, code: error?.code || error?.message || 'UNKNOWN' });
    }
  }

  signal?.throwIfAborted();
  const successful = evidence.filter((item) => item.kind === 'CODE_READ' || (item.kind === 'CODE_SEARCH' && item.matches?.length));
  if (!successful.length) {
    throw Object.assign(new Error('AUTONOMY_CODE_INSPECTION_FAILED'), { code: 'AUTONOMY_CODE_INSPECTION_FAILED' });
  }
  let headAfter = null;
  try {
    headAfter = await liveReader.head();
  } catch {
    // The immutable snapshot remains valid evidence even if a later freshness
    // probe is temporarily unavailable. Approval remains bound to snapshotSha.
  }
  signal?.throwIfAborted();
  const headAfterSha = /^[0-9a-f]{40}$/i.test(String(headAfter?.sha || ''))
    ? String(headAfter.sha).toLowerCase()
    : null;
  const advice=job.result_json?.max2_code_recovery?'FORMAT':job.result_json?.max2_validation?.feedback;
  const feedback=localContract?(isCoderFeedback(advice)?advice:await previousCoderFeedback(env.DB,job).catch(()=>null)):null;
  const localFocus=localContract?await selectLocalCodeFocus({job,candidateSha:snapshotSha,files:contractFiles,feedback:feedback||undefined,
    productionContract:env.MEL_MAX2_TEACHER_PRODUCTION_CONTRACT==='v1'?1:undefined}):null;
  signal?.throwIfAborted();
  return {
    localFocus,feedback,
    status: 'COMPLETE',
    candidate_sha: snapshotSha,
    candidate_sha_source: headBefore.source || null,
    candidate_remote_verified: headBefore.remote_verified === true,
    candidate_head_after: headAfterSha,
    candidate_head_changed_during_inspection: Boolean(headAfterSha && headAfterSha !== snapshotSha),
    evidence,
  };
}

export async function prepareAutonomyTeacherRequest(args = {}) {
  return prepareAutonomyTeacherRequestInternal(args);
}

// The production entry is module-private. Public/direct callers cannot pass
// an admission callback to bypass the canonical scheduler and SQL fence.
async function prepareAutonomyTeacherRequestInternal({ env, repository, job, fetchImpl = fetch, minimalInspection = false, signal } = {}, admitLocal = null) {
  signal?.throwIfAborted();
  if (!repository || !job) throw Object.assign(new Error('AUTONOMY_RUNTIME_INPUT_REQUIRED'), { code: 'AUTONOMY_RUNTIME_INPUT_REQUIRED' });
  let current = await repository.get(job.id);
  signal?.throwIfAborted();
  if (!current) throw Object.assign(new Error('JOB_NOT_FOUND'), { code: 'JOB_NOT_FOUND' });
  const productionLocalOnly = current.requested_by==='mel-autonomy'&&max2OnlyRuntime(env);
  const resumeOwner = Boolean(admitLocal && job.requested_by==='owner-chat');
  const fenced = productionLocalOnly || resumeOwner;
  const ownerLocal = resumeOwner || (current.requested_by==='owner-chat' &&
    max2OnlyRuntime(env) && await matchesOwnerPreflight(current));
  const reviewOnly = productionLocalOnly || ownerLocal;
  if (resumeOwner && current.updated_at!==job.updated_at)
    throw Object.assign(new Error('MAX2_OWNER_CHAT_CHANGED'),{code:'MAX2_OWNER_CHAT_CHANGED'});
  if (fenced) {
    if (!admitLocal) throw Object.assign(new Error('MAX2_LOCAL_PRETEACHER_REQUIRED'),{code:'MAX2_LOCAL_PRETEACHER_REQUIRED'});
    await admitLocal(current);
  }
  if (current.result_json?.teacher_bridge?.status === 'WAITING_TEACHER') {
    // The review is already waiting. A later write must not leave the job
    // looking runnable (COUNCIL_COMPLETE) or every tick selects it and stalls.
    if (String(current.status || '').toUpperCase() !== 'WAITING_TEACHER') {
      await repository.update(current.id, { status: 'WAITING_TEACHER', error: null });
    }
    return { ...current.result_json.teacher_bridge, reused: true };
  }
  if (current.result_json?.teacher_bridge?.status === 'ANSWERED') {
    const council=fenced&&productionLocalOnly&&isMax2ProofPlan(current)?proofStrategyCouncilProposal(current):null;
    if(council){
      // An unchanged, already persisted proposal is waiting for an independent quorum.
      // Do not repeatedly spend the inspection budget while that prerequisite is absent.
      const alreadyInspected=JSON.stringify(current.result_json.max2_strategy_council)===JSON.stringify(council);
      {
        const {repository:repoName,branch}=codeConfig(env);
        const head=await createGitHubCodeReader({repository:repoName,branch:resolveAutonomyInspectionRef(env,branch),
          token:String(env?.MEL_GITHUB_TOKEN||''),fetchImpl}).head();
        signal?.throwIfAborted();
        await admitLocal(current);
        if(head?.remote_verified!==true||! /^[a-f0-9]{40}$/.test(head.sha||''))
          throw Object.assign(new Error('MAX2_LOCAL_TEACHER_CODE_EVIDENCE_INCOMPLETE'),{code:'MAX2_LOCAL_TEACHER_CODE_EVIDENCE_INCOMPLETE'});
        if(head.sha!==council.candidateSha){
          const result=current.result_json,history=result.teacher_bridge_history??[];
          if(!Array.isArray(history)||history.length>=20)
            throw Object.assign(new Error('MAX2_LOCAL_TEACHER_CODE_EVIDENCE_INCOMPLETE'),{code:'MAX2_LOCAL_TEACHER_CODE_EVIDENCE_INCOMPLETE'});
          const archived={...result.teacher_bridge,status:'STALE',stale_at:new Date().toISOString(),
            stale_reason:'STRATEGY_CANDIDATE_SHA_DRIFT',current_candidate_sha:head.sha,
            strategy_recovery_review:result.max2_strategy_recovery_review,strategy_council:result.max2_strategy_council??null,
            strategy_block:result.max2_strategy_block,strategy_recovery:result.max2_strategy_recovery??null};
          const saved=await repository.update(current.id,{result_json:{...result,teacher_bridge:null,
            max2_strategy_recovery_review:null,max2_strategy_council:null,
            teacher_bridge_history:[...history,archived]}},{expected:current});
          if(saved?.result_json?.teacher_bridge!==null||saved.result_json.max2_strategy_recovery_review!==null||
             saved.result_json.max2_strategy_council!==null||
             JSON.stringify(saved.result_json.teacher_bridge_history)!==JSON.stringify([...history,archived]))
            throw Object.assign(new Error('MAX2_LOCAL_TEACHER_CODE_EVIDENCE_INCOMPLETE'),{code:'MAX2_LOCAL_TEACHER_CODE_EVIDENCE_INCOMPLETE'});
          throw Object.assign(new Error('MAX2_STRATEGY_CANDIDATE_REINSPECTION_REQUIRED'),{code:'MAX2_STRATEGY_CANDIDATE_REINSPECTION_REQUIRED'});
        }
        if(alreadyInspected)throw Object.assign(new Error('MAX2_LOCAL_PROOF_STRATEGIES_EXHAUSTED'),{
          code:'MAX2_LOCAL_PROOF_STRATEGIES_EXHAUSTED',candidateSha:council.candidateSha});
      }
      const contract=codeContractForRoadmapJob(current);
      if(!contract.code_paths.length||!contract.test_paths.length)
        throw Object.assign(new Error('MAX2_LOCAL_TEACHER_CODE_EVIDENCE_INCOMPLETE'),{code:'MAX2_LOCAL_TEACHER_CODE_EVIDENCE_INCOMPLETE'});
      // Recovery must inspect regression targets as well as implementation paths.
      const inspection=await inspectCandidateCode(env,current,{fetchImpl,minimal:true,localContract:contract});
      signal?.throwIfAborted();
      await admitLocal(current);
      if(inspection.candidate_sha!==council.candidateSha||inspection.candidate_head_after!==council.candidateSha||
         ![...contract.code_paths,...contract.test_paths].every(path=>
           hasUsableMax2TeacherInspection(inspection,codeConfig(env).repository,council.candidateSha,path)))
        throw Object.assign(new Error('MAX2_LOCAL_TEACHER_CODE_EVIDENCE_INCOMPLETE'),{code:'MAX2_LOCAL_TEACHER_CODE_EVIDENCE_INCOMPLETE'});
      throw Object.assign(new Error('MAX2_LOCAL_PROOF_STRATEGIES_EXHAUSTED'),{
        code:'MAX2_LOCAL_PROOF_STRATEGIES_EXHAUSTED',candidateSha:council.candidateSha});
    }
    return current.result_json.teacher_bridge;
  }

  const priorReview = current.result_json?.last_teacher_review || null;
  const localOnly = productionLocalOnly || isMax2LocalMission(env, current);
  let preflight = current.plan_json?.preflight || null;
  const localPreflight = (!productionLocalOnly || current.plan_json?.max2_execution_policy === 'LOCAL_ONLY')
    && preflight?.execution_policy === 'LOCAL_ONLY'
    && preflight?.provider_invocation_attempted === false
    && preflight?.cloud_fallback_allowed === false
    // A partial legacy preflight cannot be consumed by createTeacherReviewRequest.
    // Preserve it as history and regenerate only the non-generative local checks.
    && degradedCouncilForTeacher(preflight?.council);
  if (!preflight || (localOnly && !localPreflight)) {
    const historicalPreflight = preflight;
    globalThis.__melTickStage = localOnly ? 'local-teacher-preflight' : 'council-models';
    const request = {
      goal: current.goal,
      context: {
        ...(current.optional_context && typeof current.optional_context === 'object' ? current.optional_context : {}),
        job_id: current.id,
        origin: 'autonomy-runtime-cron',
        council_excluded_providers: (!staleCouncilDeferral(current) && Array.isArray(current.result_json?.council_model_exclusions)
          ? current.result_json.council_model_exclusions : [])
          .filter(row => row && typeof row.id === 'string' && Number(row.until) > Date.now())
          .slice(0, 40),
        rule: 'AI_COUNCIL_BEFORE_CODE',
        teacher_revision: priorReview ? {
          previous_request_id: priorReview.request_id || null,
          verdict: priorReview.verdict || null,
          feedback: priorReview.feedback || '',
        } : null,
      },
      minResponses: 2, signal,
    };
    if (localOnly) {
      // No legacy binding, cloud synthesis, pool discovery, or simulated
      // independent quorum. Teacher approval and owner grant remain required.
      preflight = prepareLocalDevelopmentRequest(request);
    } else {
      const councilEnv = env?.MEL_CLOUD_AI ? { ...env, AI: env.MEL_CLOUD_AI, MEL_INFERENCE: undefined } : env;
      preflight = await prepareDevelopmentRequest({ ...request, env: councilEnv });
    }
    signal?.throwIfAborted();
    const plan = current.plan_json && typeof current.plan_json === 'object' ? { ...current.plan_json } : {};
    if (localOnly) {
      // A lost request-env marker or a later Teacher revision must not turn
      // this mission into a cloud job. Retain the old Council as history.
      plan.max2_execution_policy = 'LOCAL_ONLY';
      if (historicalPreflight) {
        const history = Array.isArray(plan.preflight_local_transition_history)
          ? plan.preflight_local_transition_history : [];
        plan.preflight_local_transition_history = [...history, historicalPreflight];
      }
    }
    plan.preflight = preflight;
    if (fenced) await admitLocal(current);
    current = await repository.update(current.id, { plan_json: plan, status: 'COUNCIL_COMPLETE' }, { expected: current });
    if (fenced) await admitLocal(current);
  }

  signal?.throwIfAborted();
  if (ownerLocal) {
    const {persistModuleLabNeed}=await import('./owner-development-queue.js');
    current=await persistModuleLabNeed(repository,current,admitLocal);
    if (resumeOwner) await admitLocal(current);
  }
  globalThis.__melTickStage = 'code-inspection';
  const {localFocus,feedback,...inspection} = await inspectCandidateCode(env, current, { fetchImpl, minimal: minimalInspection,
    localContract: productionLocalOnly ? (current.optional_context?.source==='error-ledger'
      ? await (await import('./core-repair.js')).verifiedIncidentContract(env.DB,current)
      : initialLocalContract(current)) : null });
  signal?.throwIfAborted();
  const { repository: repoName, branch } = codeConfig(env);
  // A search hit or an empty read is not sufficient for a local Teacher.
  // Leave the job in preparation instead of persisting an unusable request.
  const proofPlan=productionLocalOnly&&!localFocus&&isMax2ProofPlan(current);
  const requiredPath=proofPlan?codeContractForRoadmapJob(current).code_paths[0]:undefined;
  const strategyBlock=current.result_json?.max2_strategy_block;
  // A persisted exhaustion is not a new attempt budget. Only a different
  // inspected candidate or roadmap can leave this exact blocked context.
  if(proofPlan&&strategyBlock?.code==='MAX2_LOCAL_PROOF_STRATEGIES_EXHAUSTED'&&
     strategyBlock.candidateSha===inspection.candidate_sha&&
     strategyBlock.roadmapId===current.optional_context?.roadmap_id){
    const recovery=proofStrategyRecoveryProposal(strategyBlock);
    const prior=current.result_json?.max2_strategy_recovery_review;
    const existing=current.result_json?.teacher_bridge?.request?.spec?.strategy_recovery_review;
    if(reviewOnly&&fenced&&localTeacherEnabled(env)&&recovery&&
       JSON.stringify(current.result_json?.max2_strategy_recovery)===JSON.stringify(recovery)&&
       !(prior?.targetSha===strategyBlock.candidateSha&&prior?.roadmapId===strategyBlock.roadmapId)&&
       !(existing?.candidateSha===strategyBlock.candidateSha&&existing?.roadmapId===strategyBlock.roadmapId)&&
       inspection.candidate_head_after===inspection.candidate_sha&&
       hasUsableMax2TeacherInspection(inspection,repoName,inspection.candidate_sha,requiredPath)){
      const request=createTeacherReviewRequest({
        goal:current.goal,council:preflight.council,inspection,
        spec:{roadmap_id:strategyBlock.roadmapId,candidate_only:true,zero_added_cost:true,
          execution_policy:'LOCAL_ONLY',code_generation_allowed:false,local_teacher_prompt_version:2,
          strategy_recovery_review:recovery.reviewRequest},
        candidate:{repository:repoName,branch,sha:inspection.candidate_sha},
        patchSummary:'Diagnostic strategy review only; no implementation or replay.',
        security:{candidate_only:true,no_secret_exposure:true,no_destructive_d1:true,zero_added_cost:true,production_deploy_allowed:false},
        provenance:{source:'MEL_RUNTIME_CRON',job_id:current.id,roadmap_id:strategyBlock.roadmapId,
          repository:repoName,branch,candidate_sha:inspection.candidate_sha}
      });
      signal?.throwIfAborted();
      await admitLocal(current);
      return queueRuntimeTeacherRequest(repository,current.id,request,{
        runtime_generated:true,execution_policy:'LOCAL_ONLY',candidate_sha:inspection.candidate_sha,
        inspection_files:inspection.evidence.filter(item=>item.kind==='CODE_READ').map(item=>item.path)
      },{expected:current,beforeWrite:admitLocal});
    }
    throw Object.assign(new Error(strategyBlock.code),{code:strategyBlock.code,candidateSha:inspection.candidate_sha});
  }
  if (reviewOnly && !hasUsableMax2TeacherInspection(inspection,repoName,inspection.candidate_sha,requiredPath)) {
    throw Object.assign(new Error('MAX2_LOCAL_TEACHER_CODE_EVIDENCE_INCOMPLETE'),{code:'MAX2_LOCAL_TEACHER_CODE_EVIDENCE_INCOMPLETE'});
  }
  if (ownerLocal && inspection.candidate_head_after!==inspection.candidate_sha)
    throw Object.assign(new Error('MAX2_CANDIDATE_HEAD_CHANGED'),{code:'MAX2_CANDIDATE_HEAD_CHANGED'});
  const incidentPlan=productionLocalOnly&&localFocus&&current.optional_context?.source==='error-ledger'&&
    !current.result_json?.verify_existing_rejection?.repair_required&&!current.result_json?.max2_repair_revision;
  const issues=proofPlan&&current.result_json?.max2_plan_recovery?.issues;
  const retryDetails=!!proofQuestionText(issues,PROOF_DETAILS);
  const proofQuestions=retryDetails?issues:proofPlan?await collectProofLearningQuestions(env.DB,current):null;
  const learned=proofPlan&&!proofQuestions&&env.MEL_MAX2_LOCAL_PUBLICATION_ENABLED==='OWNER_SIGNED_CANDIDATE'&&
    await preferLabelledProofPlan(env.DB,(await import('./max2-one-click-policy.js')).readMax2OneClickPolicy(env)?.implementationSpec?.deviceId,Date.now());
  const rejectedFormats=proofPlan?await rejectedProofPlanFormats(env.DB,current,inspection.candidate_sha):[];
  const rejectedLines=proofPlan&&(rejectedFormats.includes(PROOF_SHORT_LINES)||await rejectedLabelledProofPlan(env.DB,current));
  const retryLines=retryDetails&&issues.some(id=>id==='FORMAT'||id==='LENGTH');
  const rejectedDetails=proofPlan&&(rejectedFormats.includes(PROOF_DETAILS)||await rejectedProofPlanFormat(env.DB,current,PROOF_DETAILS));
  const rejectedGuided=proofPlan&&rejectedFormats.includes('keys-en-v3');
  const retryStrategy=retryDetails||learned||rejectedLines||rejectedDetails||rejectedGuided;
  const learningQuestions=incidentPlan?await collectIncidentLearningQuestions(env.DB,current):null;
  const transport=incidentPlan||proofPlan?await localPlanTransport(env,Date.now(),retryStrategy):null;
  const hasQuestions=!!proofQuestionText(proofQuestions);
  const linesAdmissible=proofQuestions
    ?hasQuestions&&proofQuestions.some(id=>id==='FORMAT'||id==='LENGTH')
    :env.MEL_MAX2_LOCAL_PUBLICATION_ENABLED==='OWNER_SIGNED_CANDIDATE';
  const selectedFormat=proofPlan&&retryStrategy&&transport==='bounded-text-v1'
    ?selectProofRetryFormat({rejectedLines,rejectedDetails,rejectedGuided,preferLines:learned||retryLines,hasQuestions,linesAdmissible})
    :null;
  if(proofPlan&&retryStrategy&&(!selectedFormat&&(transport==='bounded-text-v1'||rejectedLines||rejectedDetails||rejectedGuided))){
    throw Object.assign(new Error('MAX2_LOCAL_PROOF_STRATEGIES_EXHAUSTED'),{code:'MAX2_LOCAL_PROOF_STRATEGIES_EXHAUSTED',candidateSha:inspection.candidate_sha});
  }
  const roadmapFormat=productionLocalOnly&&localFocus&&!incidentPlan&&!proofPlan&&roadmapPlanFormat(current,localFocus);
  const firstFocusedPlan=localFocus&&!current.result_json?.teacher_bridge_history?.length&&
    !current.result_json?.max2_local_planning_archive?.length&&!current.result_json?.teacher_reinspection;
  const request = createTeacherReviewRequest({
    goal: current.goal,
    council: preflight.council,
    inspection,
    spec: {
      roadmap_id: current.optional_context?.roadmap_id || null,
      priority: current.optional_context?.priority || 'P0',
      candidate_only: true,
      zero_added_cost: true,
      objective: current.goal,
      teacher_revision: priorReview ? {
        previous_request_id: priorReview.request_id || null,
        verdict: priorReview.verdict || null,
        feedback: priorReview.feedback || '',
      } : null,
      ...(ownerLocal ? {execution_policy:'LOCAL_ONLY',code_generation_allowed:false} : {}),
      ...(productionLocalOnly ? {execution_policy:'LOCAL_ONLY',code_generation_allowed:false,local_teacher_prompt_version:2,
       ...(env.MEL_MAX2_TEACHER_PRODUCTION_CONTRACT==='v1'?{local_teacher_contract_version:1}:{}),
       ...(current.result_json?.teacher_reinspection?.strategy==='compact-feedback-v1'
         ?{local_teacher_reinspection:'compact-feedback-v1'}:{}),
       local_planning_prompt_version:proofPlan?7:
        incidentPlan||roadmapFormat?6:
        firstFocusedPlan&&!current.result_json?.verify_existing_rejection?.repair_required&&!current.result_json?.max2_repair_revision?8:
        localFocus?6:5} : {}),
      ...(localFocus ? {local_focus:localFocus,local_coder_prompt_version:2} : {}),
      ...(roadmapFormat?{local_roadmap_format:roadmapFormat}:{}),
      ...(incidentPlan?{local_incident_plan:transport}:{}),
      ...(learningQuestions?{local_incident_questions:learningQuestions}:{}),
      ...(proofQuestions?{local_proof_questions:proofQuestions}:{}),
      ...(incidentPlan&&transport==='bounded-text-v1'?{local_incident_format:INCIDENT_FIELDS_FORMAT}:{}),
      ...(proofPlan?{local_proof_result:'ok-v1'}:{}),
      ...(proofPlan&&env.MEL_MAX2_LOCAL_PUBLICATION_ENABLED==='OWNER_SIGNED_CANDIDATE'
        ?{local_proof_code:isResumableMax2Round(current)&&
           current.result_json.autonomy_queue_pass.passive===false&&current.result_json.max2_code_recovery?.attempt>=2?
           'pair-v3':current.result_json?.max2_code_recovery?.attempt>=1?
           'check-fixture-v2':'handler-fixture-v1'}:{}),
      ...(proofPlan&&transport==='bounded-text-v1'?{local_proof_transport:transport,
        ...(selectedFormat?{local_proof_format:selectedFormat,...(selectedFormat==='keys-en-v3'?{}:{local_proof_path:requiredPath})}:
          {local_proof_format:proofQuestions?'keys-en-v3':'keys-en-v2'})}:{}),
      ...(localFocus&&feedback ? {local_coder_feedback:feedback} : {}),
      next: reviewOnly ? 'Review only; implementation requires a separate exact owner cutover.' : 'ChatGPT Teacher reviews repository evidence and may implement the smallest tested candidate change.',
    },
    candidate: { repository: repoName, branch, sha: inspection.candidate_sha },
    patchSummary: reviewOnly ? 'No model call or patch. Review only; no implementation authority.' : 'No patch generated by the runtime before Teacher review. Candidate-only implementation is delegated to the authorized Teacher/development channel.',
    tests: [],
    security: {
      candidate_only: true,
      no_secret_exposure: true,
      no_destructive_d1: true,
      zero_added_cost: true,
      production_deploy_allowed: false,
    },
    unknowns: [
      'Candidate implementation and CI evidence do not exist yet for this job.',
      'Production deployment is outside this autonomous runtime cycle.',
    ],
    rollback: { strategy: 'candidate branch only; revert candidate commit if tests regress' },
    provenance: {
      source: 'MEL_RUNTIME_CRON',
      job_id: current.id,
      roadmap_id: current.optional_context?.roadmap_id || null,
      repository: repoName,
      branch,
      candidate_sha: inspection.candidate_sha,
      revision_of: priorReview?.request_id || null,
    },
  });

  signal?.throwIfAborted();
  globalThis.__melTickStage = 'teacher-request';
  if (fenced) await admitLocal(current);
  return queueRuntimeTeacherRequest(repository, current.id, request, {
    runtime_generated: true,
    ...(reviewOnly ? {execution_policy:'LOCAL_ONLY'} : {}),
    council_status: preflight.council?.status,
    candidate_sha: inspection.candidate_sha,
    inspection_files: inspection.evidence.filter((item) => item.kind === 'CODE_READ').map((item) => item.path),
    revision_of: priorReview?.request_id || null,
  }, reviewOnly ? {expected:current,beforeWrite:admitLocal} : undefined);
}

// A supervised chat request that lost waitUntil can finish its original
// read-only inspection. No grant consumption, inference, mirror or handoff.
async function resumeOwnerPreflight({env,job,runtimeLeaseOwner,signal,fetchImpl}) {
  const wait = code => ({handled:true,kind:'WAIT',code,advanced:false,
    releaseAuthorized:false,cloudFallbackAllowed:false});
  if (job.status==='WAITING_TEACHER') return wait('MAX2_OWNER_CHAT_WAITING_TEACHER');
  if (job.plan_json?.chat_preflight_retry?.after>Date.now()) return wait('MAX2_OWNER_CHAT_RETRY_PENDING');
  const canonical=new D1DevJobRepository(env.DB);
  const inspect=current=>inspectOwnerPreflightResume({env,repository:canonical,job:current,runtimeLeaseOwner,signal});
  const admission=await inspect(job);
  if (!admission.allowed) return wait(admission.code);
  const repository=canonical.scopeAutonomyRuntimeWrites({owner:runtimeLeaseOwner,
    controlVersion:admission.ownerControlVersion,signal,
    chatPreflight:{id:job.id,goal:job.goal,context:JSON.stringify(job.optional_context),sha:admission.workerSha}});
  let last=job;
  const recheck=async current=>{
    const checked=await inspect(current);
    if (!checked.allowed || checked.ownerControlVersion!==admission.ownerControlVersion ||
        checked.workerSha!==admission.workerSha || checked.jobId!==job.id ||
        current.goal!==job.goal || JSON.stringify(current.optional_context)!==JSON.stringify(job.optional_context))
      throw Object.assign(new Error('MAX2_OWNER_CHAT_CHANGED'),{code:'MAX2_OWNER_CHAT_CHANGED'});
    last=current;
  };
  let teacher;
  try {
    teacher=await prepareAutonomyTeacherRequestInternal({env,repository,job,signal,fetchImpl,minimalInspection:true},recheck);
  } catch (error) {
    signal?.throwIfAborted();
    if (['MAX2_OWNER_CHAT_CHANGED','JOB_UPDATE_CONFLICT','TEACHER_REQUEST_NOT_PERSISTED'].includes(error?.code))
      return wait('MAX2_OWNER_CHAT_CHANGED');
    if (!['CODE_HEAD_READ_FAILED','AUTONOMY_CODE_INSPECTION_FAILED','MAX2_LOCAL_TEACHER_CODE_EVIDENCE_INCOMPLETE',
      'MAX2_CANDIDATE_HEAD_CHANGED','CODE_INSPECTION_TIMEOUT'].includes(error?.code)) throw error;
    await recheck(last);
    const attempt=Math.min(6,(Number(last.plan_json?.chat_preflight_retry?.attempt)||0)+1);
    const retry={attempt,code:error.code,after:Date.now()+Math.min(900000,60000*2**(attempt-1))};
    await repository.update(last.id,{plan_json:{...last.plan_json,chat_preflight_retry:retry}},{expected:last});
    return wait(error.code==='CODE_HEAD_READ_FAILED'?'MAX2_CANDIDATE_HEAD_UNAVAILABLE':error.code);
  }
  const saved=await canonical.get(job.id);
  if(saved?.status!=='WAITING_TEACHER'||saved.requested_by!=='owner-chat'||!isMax2LocalTeacherRequest(saved)||
     saved.result_json.teacher_bridge.request.request_id!==teacher?.request?.request_id)
    return wait('MAX2_PRETEACHER_RECEIPT_UNVERIFIED');
  return {...wait('MAX2_OWNER_CHAT_WAITING_TEACHER'),kind:'TEACHER_REQUEST_QUEUED',advanced:true,teacher};
}

async function prepareMax2TeacherFromScheduler({env,job,runtimeLeaseOwner,signal,fetchImpl}) {
  const wait = code => ({handled:true,kind:'WAIT',code,advanced:false,
    releaseAuthorized:false,cloudFallbackAllowed:false});
  if(job?.result_json?.max2_owner_action_request!=null){
    const {readMax2OwnerActionRequest}=await import('./max2-owner-action-request.js');
    const request=readMax2OwnerActionRequest(job);
    if(!request)return wait('MAX2_OWNER_ACTION_INVALID');
    const {parkInterruptedPlan,parkInterruptedCode}=await import('./max2-incomplete-code.js');
    const park=job.result_json?.max2_local_journal?.at(-1)?.nodeId==='max2-implement-1'
      ?parkInterruptedCode:parkInterruptedPlan;
    const parked=await park({env,job,runtimeLeaseOwner,signal,ownerAction:request.action});
    return parked||wait('MAX2_OWNER_ACTION_PENDING');
  }
  if(job?.status==='TEACHER_APPROVED'&&localTeacherEnabled(env)){
    if(job.result_json?.work_dag?.status==='RUNNING'&&job.result_json?.max2_local_journal?.length){
      const {parkInterruptedPlan}=await import('./max2-incomplete-code.js');
      const parked=await parkInterruptedPlan({env,job,runtimeLeaseOwner,signal}).catch(()=>null);
      if(parked)return parked;
    }
    if(job.result_json?.work_dag?.status==='COMPLETED'&&job.result_json?.max2_local_journal?.length===2&&isMax2ProofPlan(job)){
      const {recoverRejectedPlan}=await import('./max2-incomplete-code.js');
      const reopened=await recoverRejectedPlan({env,job,runtimeLeaseOwner,signal}).catch(()=>null);
      if(reopened)return reopened;
    }
    if(job.result_json?.max2_implementation_intent && job.result_json?.max2_local_journal?.length===3){
      const {recoverIncompleteCode}=await import('./max2-incomplete-code.js');
      const reopened=await recoverIncompleteCode({env,job,runtimeLeaseOwner,signal}).catch(()=>null);
      if(reopened)return reopened;
    }
    const canonical=new D1DevJobRepository(env?.DB);
    const admission=await inspectMax2PreTeacherAdmission({env,repository:canonical,job,runtimeLeaseOwner,signal,purpose:max2RetirementPurpose(job)});
    if(admission.allowed){
      const repository=canonical.scopeAutonomyRuntimeWrites({owner:runtimeLeaseOwner,controlVersion:admission.ownerControlVersion,signal});
      const retired=await retireStaleMax2LocalTeacherApproval({env,job,repository,runtimeLeaseOwner,signal});
      if(retired)return retired;
    }
  }
  const retire=isRetirableMax1TeacherReview(job);
  if (!retire && !['QUEUED','PLANNING','COUNCIL_COMPLETE','WAITING_TEACHER'].includes(job?.status)) return null;
  const canonical = new D1DevJobRepository(env?.DB);
  const inspect = (current,purpose='prepare') => inspectMax2PreTeacherAdmission({
    env,repository:canonical,job:current,runtimeLeaseOwner,signal,purpose});
  const purpose = retire ? 'retire' : job.status === 'QUEUED' ? 'claim' : job.status === 'WAITING_TEACHER' ? 'mirror' : 'prepare';
  const admission = await inspect(job,purpose);
  if (!admission.allowed) return wait(admission.code);
  const repository = canonical.scopeAutonomyRuntimeWrites({
    owner:runtimeLeaseOwner,controlVersion:admission.ownerControlVersion,signal});
  const recheck = async (current,stage='prepare') => {
    const checked = await inspect(current,stage);
    if (!checked.allowed || checked.ownerControlVersion !== admission.ownerControlVersion ||
        checked.workerSha !== admission.workerSha || checked.jobId !== admission.jobId)
      throw Object.assign(new Error(checked.allowed?'MAX2_PRETEACHER_AUTHORITY_CHANGED':checked.code),
        {code:checked.allowed?'MAX2_PRETEACHER_AUTHORITY_CHANGED':checked.code});
  };
  if (purpose === 'retire') {
    // Preserve the exact old review and preflight, without treating either
    // as current authority. No deletion, truncation or fabricated answer.
    const result={...job.result_json},plan={...(job.plan_json||{})};
    result.max2_legacy_teacher_archive=[...(result.max2_legacy_teacher_archive||[]),{
      schema:'mel.max2.legacy-teacher-archive/v1',jobId:job.id,jobRevision:job.updated_at,
      previousStatus:job.status,teacherBridge:result.teacher_bridge,
      lastTeacherReview:result.last_teacher_review??null,preflight:plan.preflight??null}];
    result.teacher_bridge=null;result.last_teacher_review=null;
    plan.preflight=null;plan.max2_execution_policy='LOCAL_ONLY';
    await recheck(job,'retire');
    const saved=await repository.update(job.id,{status:'PLANNING',result_json:result,plan_json:plan,error:null},{expected:job});
    if(saved?.status!=='PLANNING'||saved.result_json?.teacher_bridge!==null||
       saved.result_json?.max2_legacy_teacher_archive?.at(-1)?.jobRevision!==job.updated_at)
      return wait('MAX2_LEGACY_TEACHER_ARCHIVE_UNVERIFIED');
    return {...wait('MAX2_LOCAL_REVIEW_REQUIRED'),kind:'LEGACY_TEACHER_ARCHIVED',advanced:true};
  }
  if (purpose === 'mirror') {
    if(localTeacherEnabled(env)){
      const change=await reinspectExhaustedCoreTeacher({env,job,runtimeLeaseOwner,signal,fetchImpl});
      if(change)return change;
      return runMax2LocalTeacherReview({env,job,repository,runtimeLeaseOwner,signal,fetchImpl});
    }
    // Read-only request transport; no provider inference, auto-approval or
    // implementation. The existing mirror is idempotent by request ID.
    await recheck(job,'mirror');
    const mirror = await mirrorRuntimeTeacherRequestToGitHub({env,job,
      state:job.result_json.teacher_bridge,fetchImpl,signal});
    const code = mirror.status === 'FAILED' ? mirror.code || 'MAX2_TEACHER_MIRROR_FAILED' :
      mirror.status === 'SKIPPED_NO_GITHUB_TOKEN' ? 'MAX2_TEACHER_TRANSPORT_TOKEN_REQUIRED' : 'MAX2_WAITING_TEACHER';
    return {...wait(code),teacherMirror:mirror};
  }
  if (purpose === 'claim') {
    await recheck(job,'claim');
    job = isResumableMax2Round(job)
      ? await repository.resumeSecondPassQueued(job.id,{expected:job})
      : await repository.claimQueuedAutonomy(job.id,{expected:job});
    if (!job) return wait('MAX2_PRETEACHER_QUEUE_CLAIM_REQUIRED');
  }
  await recheck(job);
  let teacher;
  try {
    teacher = await prepareAutonomyTeacherRequestInternal({
      env,repository,job,fetchImpl,signal,minimalInspection:true},recheck);
  } catch (error) {
    // Unavailable candidate evidence is an external wait, never authority
    // to select another branch, invoke inference or fabricate a review.
    if (error?.code === 'CODE_HEAD_READ_FAILED') {
      signal?.throwIfAborted();
      return wait('MAX2_CANDIDATE_HEAD_UNAVAILABLE');
    }
    if(isMax2ProofPlan(job)&&['MAX2_LOCAL_PROOF_STRATEGIES_EXHAUSTED','MAX2_LOCAL_PROOF_MEMORY_UNAVAILABLE'].includes(error?.code)){
      signal?.throwIfAborted();
      if(error.code==='MAX2_LOCAL_PROOF_STRATEGIES_EXHAUSTED'&&/^[a-f0-9]{40}$/.test(error.candidateSha||'')){
        const prior=job.result_json?.max2_strategy_block;
        const roadmapId=job.optional_context?.roadmap_id;
        const sameBlock=prior?.candidateSha===error.candidateSha&&prior?.code===error.code&&prior?.roadmapId===roadmapId;
        const block=sameBlock?prior:{
          code:error.code,candidateSha:error.candidateSha,roadmapId,
          blockedAt:Date.now(),replay:false
        };
        const proposal=proofStrategyRecoveryProposal(block);
        const previous=job.result_json?.max2_strategy_recovery;
        let recovery=previous;
        if(!sameBlock||JSON.stringify(previous)!==JSON.stringify(proposal)){
          await recheck(job);
          const saved=await repository.update(job.id,{result_json:{...job.result_json,max2_strategy_block:block,
            max2_strategy_recovery:proposal
          }},{expected:job});
          recovery=saved?.result_json?.max2_strategy_recovery;
        }
        // Expose only a correlated, non-authorizing proposal to supervision.
        // This is not a Teacher approval or a request to execute a plan.
        if(recovery?.schema==='mel.max2.strategy-recovery/v1'&&
           recovery.candidateSha===block.candidateSha&&recovery.roadmapId===block.roadmapId&&
           recovery.executionAuthorized===false&&recovery.replay===false&&recovery.teacherReviewRequired===true){
          const council=sameBlock?proofStrategyCouncilProposal(job):null;
          if(council){
            const previousCouncil=job.result_json?.max2_strategy_council;
            if(JSON.stringify(previousCouncil)!==JSON.stringify(council)){
              const latest=await canonical.get(job.id);
              if(!latest||JSON.stringify(proofStrategyCouncilProposal(latest))!==JSON.stringify(council))
                return wait(error.code);
              await recheck(latest);
              const saved=await repository.update(latest.id,{result_json:{...latest.result_json,
                max2_strategy_council:council}},{expected:latest});
              if(JSON.stringify(saved?.result_json?.max2_strategy_council)!==JSON.stringify(council))
                return wait(error.code);
            }
            // The local-only Council has no qualified independent quorum.
            // Never route this diagnostic through the legacy cloud Council.
            return {...wait('MAX2_STRATEGY_COUNCIL_LOCAL_QUORUM_REQUIRED'),
              strategyRecovery:proposal,strategyCouncil:council};
          }
          return {...wait(error.code),strategyRecovery:proposal};
        }
      }
      return wait(error.code);
    }
    if(isMax2ProofPlan(job)&&error?.code==='MAX2_STRATEGY_CANDIDATE_REINSPECTION_REQUIRED'){
      signal?.throwIfAborted();
      return {...wait('MAX2_LOCAL_TEACHER_REINSPECTION_REQUIRED'),kind:'LOCAL_TEACHER_STALE_ARCHIVED',advanced:true};
    }
    if(isMax2ProofPlan(job)&&['MAX2_LOCAL_TEACHER_CODE_EVIDENCE_INCOMPLETE','AUTONOMY_CODE_INSPECTION_FAILED',
       'CODE_INSPECTION_TIMEOUT'].includes(error?.code)){
      signal?.throwIfAborted();
      return wait('MAX2_LOCAL_TEACHER_CODE_EVIDENCE_INCOMPLETE');
    }
    throw error;
  }
  const persisted = await canonical.get(job.id);
  if (!isMax2LocalTeacherRequest(persisted) ||
      persisted.result_json.teacher_bridge.request.request_id !== teacher.request?.request_id)
    return wait('MAX2_PRETEACHER_RECEIPT_UNVERIFIED');
  return {...wait('MAX2_WAITING_TEACHER'),kind:'TEACHER_REQUEST_QUEUED',advanced:true,teacher};
}

/**
 * One bounded autonomous heartbeat. It reconciles trusted GitHub Teacher
 * replies and CI-verified candidate completions first, then ensures the next
 * P0 autonomy job exists. After correlated Teacher approval MEL produces her
 * own multi-AI implementation plan and a second bounded Mentor pass converts
 * that plan into complete source files + allowed tests for the local Dev Bridge.
 * A Teacher approval is valid only for the exact candidate SHA it reviewed. If
 * the branch moves, the job is safely re-queued for a fresh Council + Teacher
 * cycle instead of planning against unreviewed code. Production is never
 * committed or deployed here.
 */
export function autonomyWorkRemaining(state) {
  // An inaccessible evolution queue is never proof that MEL has no work.
  return (Array.isArray(state?.active) && state.active.length > 0)
    || Boolean(state?.next)
    || (Array.isArray(state?.outstandingRoadmapIds) && state.outstandingRoadmapIds.length > 0)
    || state?.evolution?.status === 'UNAVAILABLE';
}

export function autonomyQueueReadBlocker(state) {
  return state?.evolution?.status === 'UNAVAILABLE'
    ? (state.evolution.code || 'EVOLUTION_QUEUE_READ_FAILED')
    : null;
}

export async function runAutonomyRuntimeTick(env, { fetchImpl = fetch, repository = null, benchmarkEvaluator = null, benchmarkModelId = '', roadmap = null, maxAutonomy = false, epochMs = null, onlyJobId = null, repairOnly = false, runtimeSignal = null, runtimeDeadline = null, runtimeLeaseOwner = null, previewTeacherRebase = false } = {}) {
  runtimeSignal?.throwIfAborted();
  const only=max2OnlyRuntime(env);
  const disabled=max2OnlyDisabledReason(env);
  if(disabled)return {ok:true,status:disabled,advanced:false,
    progress:{advanced:false,events:[],work_remaining:true,waiting_external:true,block_reason:disabled},
    max2:{kind:'WAIT',code:disabled,releaseAuthorized:false,cloudFallbackAllowed:false}};
  // Reconciliation may retain old proofs, but cannot start a legacy benchmark.
  if(only){benchmarkEvaluator=null;benchmarkModelId='';}
  // Isolation is bookkeeping only. End this tick and re-evaluate all grants
  // and the canonical job on the next one before doing any work.
  if(only&&maxAutonomy&&!repairOnly&&!onlyJobId&&runtimeLeaseOwner&&
     await isolateDrainedInference({env,leaseOwner:runtimeLeaseOwner,signal:runtimeSignal})){
    const code='MAX2_LOCAL_INFERENCE_ISOLATED';
    return {ok:true,status:code,advanced:false,
      progress:{advanced:false,events:[],work_remaining:true,waiting_external:true,block_reason:code},
      max2:{kind:'WAIT',code,replayAllowed:false,releaseAuthorized:false,cloudFallbackAllowed:false}};
  }
  const jobRepository = repository || new D1DevJobRepository(env.DB);
  const activityEpoch = epochMs ?? await readActivityListEpoch(env?.DB, { strict: true });
  const currentRepository = currentAutonomyRepository(jobRepository, activityEpoch, { singleFlight: true });
  const focused = Boolean(onlyJobId);
  globalThis.__melTickStage = 'teacher-replies';
  // MAX2 reply writes use the canonical lease/owner/CAS fence in the same
  // D1 statement, not just a pre-write authority snapshot.
  const canonicalTeacherRepo = only ? new D1DevJobRepository(env?.DB) : null;
  const teacherRepository = only ? {
    list: () => currentRepository.list(),
    get: id => currentRepository.get(id),
    update: async (id, patch, options = {}) => {
      const job = options.expected;
      if (job?.id !== id) throw Object.assign(new Error('JOB_UPDATE_CONFLICT'),{code:'JOB_UPDATE_CONFLICT'});
      const admission=await inspectMax2PreTeacherAdmission({env,repository:canonicalTeacherRepo,job,runtimeLeaseOwner,signal:runtimeSignal,purpose:'mirror'});
      if(!admission.allowed)throw Object.assign(new Error(admission.code),{code:admission.code});
      return canonicalTeacherRepo.scopeAutonomyRuntimeWrites({owner:runtimeLeaseOwner,controlVersion:admission.ownerControlVersion,signal:runtimeSignal}).update(id,patch,options);
    },
  } : currentRepository;
  const reconciliation = only && localTeacherEnabled(env) ? {ok:true,applied:[],skipped:'MAX2_LOCAL_TEACHER_ONLY'} : focused && !repairOnly && !only ? { ok: true, applied: [], skipped: 'FOCUSED_JOB' } : await reconcileRuntimeTeacherReplies({ repository: teacherRepository, env, fetchImpl, localOnly:only, onlyJobId:only?onlyJobId:null }).catch((error) => ({
    ok: false,
    error: error?.code || error?.message || 'TEACHER_RECONCILE_FAILED',
    applied: [],
  }));

  runtimeSignal?.throwIfAborted();
  globalThis.__melTickStage = 'completions';
  const completions = focused && !repairOnly ? { ok: true, completed: [], rejected: [], skipped: 'FOCUSED_JOB' } : await reconcileRuntimeCompletions({ repository: currentRepository, env, fetchImpl, benchmarkEvaluator, benchmarkModelId }).catch((error) => ({
    ok: false,
    error: error?.code || error?.message || 'COMPLETION_RECONCILE_FAILED',
    completed: [],
    rejected: [],
  }));

  runtimeSignal?.throwIfAborted();
  globalThis.__melTickStage = 'candidate-ci';
  const candidateCI = focused && !repairOnly ? { ok: true, repaired: [], skipped: 'FOCUSED_JOB' } : await reconcileFailedCandidateRuns({ repository: currentRepository, env, fetchImpl });

  runtimeSignal?.throwIfAborted();
  // A full-CI failure is discovered here, rather than through the Bridge's
  // result API. Reserve the same repair lane before the supervisor can rotate
  // or select another objective in this tick.
  if (maxAutonomy && !repairOnly && env?.DB && candidateCI.repaired?.length) {
    const failed = await jobRepository.get(candidateCI.repaired[0].job_id);
    if (failed?.requested_by === 'mel-autonomy' && failed.status === 'REPAIR_REQUIRED') {
      if(only||isMax2ReceiptMission(failed))return {status:'MAX2_REPAIR_REAUTHORIZATION_REQUIRED',repairing:false,job:failed,candidate_ci:candidateCI,
        max2_repair_evidence:await inspectMax2RepairEvidence(failed),
        progress:{advanced:false,events:[],work_remaining:true,waiting_external:true,active_jobs:1,
          job_id:failed.id,job_status:failed.status,block_reason:'MAX2_REPAIR_REAUTHORIZATION_REQUIRED'}};
      const control=await beginAutomaticRepair(env.DB,failed,await getAutonomyControl(env.DB));
      return {status:'REPAIR_RESERVED',repairing:true,control,job:failed,candidate_ci:candidateCI,
        progress:{advanced:false,events:[],work_remaining:true,waiting_external:true,active_jobs:1,
          job_id:failed.id,job_status:failed.status,block_reason:'REPAIR_RESERVED'}};
    }
  }

  const registry = !roadmap && maxAutonomy && !repairOnly && env?.DB ? currentRoadmap() : null;
  const runtimeTruth = registry
    ? await computeRoadmapTruth(env.DB, [{ items: registry }], { deployedSha: env.MEL_DEPLOYED_GIT_SHA })
    : await readPlannedEvolutionTruth(env, roadmap);
  const recertificationRoadmap = registry
    ? withRuntimeRecertification(registry, runtimeTruth, {
      acceptedCodeIds: (await listAutonomySchedulerJobs(jobRepository)).filter(isAcceptedRoadmapCodeJob).map(job => job.optional_context.roadmap_id),
    }) : null;
  const evolutionLoader = !roadmap ? createRuntimeEvolutionLoader(env) : null;
  const supervisor = new AutonomySupervisor({
    ownerPreflightReady: only ? row=>!(row.plan_json?.chat_preflight_retry?.after>Date.now()) &&
      matchesOwnerPreflight(row) : null,
    runtimeTruth,
    singleFlight: true,
    repository: jobRepository,
    epochMs: activityEpoch,
    ...(roadmap ? { roadmap } : recertificationRoadmap ? { roadmap: recertificationRoadmap } : {}),
    evolutionLoader,
    onlyJobId,
  });
  // Only a freshly audited correction needs a second read. Reconcile it
  // before reporting the next objective, including on the local-only path.
  const stateAfterVerification = async verification => {
    const id = verification.job?.optional_context?.roadmap_id;
    if (verification.status !== 'VERIFIED' || !requiresRuntimeReceipt(id))
      return { verification, after: await supervisor.state() };
    const refreshed = await readPlannedEvolutionTruth(env, [{ id, mode: 'VERIFY_RUNTIME' }]).catch(() => null);
    const after = await supervisor.state({ runtimeTruth: refreshed });
    // The durable receipt is not a fresh certification by itself. Do not
    // rewrite or replay it when the live audit join cannot be confirmed.
    const confirmed = isCurrentRuntimeRecertificationJob(verification.job, refreshed);
    return { after, verification: confirmed ? verification : {
      ...verification, status: 'BLOCKED', code: awaitingOriginalReceipts(verification.job, refreshed)
        ? 'ORIGINAL_RUNTIME_RECEIPTS_REQUIRED' : 'ROADMAP_RECERTIFICATION_PROOF_RECHECK_REQUIRED',
    } };
  };
  let reopenedUnansweredRepair = false;
  if (!focused&&!only) {
  const existing = await listAutonomySchedulerJobs(jobRepository);
  const holder = singleFlightAutonomyMission(existing);
  const epoch = Number(activityEpoch) || 0;
  for (const candidate of Array.isArray(existing) ? existing : []) {
    if (epoch && jobActivityTimestamp(candidate) < epoch) continue;
    if (isMax2ReceiptMission(candidate)) continue;
    const by = String(candidate?.requested_by || '');
    if (by !== 'mel-autonomy' && !by.startsWith('owner-chat')) continue;
    if (by === 'mel-autonomy' && holder && candidate.id !== holder.id) continue;
    const decision = unansweredExhaustedRepair(candidate);
    const relaunch = mentorRejectionRelaunch(candidate);
    if (!decision && !relaunch) continue;
    const result = candidate.result_json && typeof candidate.result_json === 'object' ? { ...candidate.result_json } : {};
    if (relaunch && !decision) {
      delete result.autonomy_deferral;
      delete result.bridge_preparation_attempt;
      result.mentor_relaunch_count = 1;
      result.mentor_relaunched_at = new Date().toISOString();
      await jobRepository.update(candidate.id, { status: 'TEACHER_APPROVED', error: null, result_json: result });
      reopenedUnansweredRepair = true;
      break;
    }
    delete result.implementation_proposal;
    delete result.bridge_package;
    delete result.bridge_preparation;
    result.autonomy_blocked = false;
    delete result.autonomy_block_reason;
    result.repair_cycle = {
      ...(result.repair_cycle || {}),
      status: 'REQUESTED',
      source: 'UNANSWERED_FAILURE',
      presented_signatures: decision.nextPresented,
      gate: decision.gate || MENTOR_PROPOSAL_GATE,
      attempts: Number(result.repair_cycle?.attempts || 0),
      max_attempts: MAX_OWNER_MAX_REPAIR_ATTEMPTS,
      reopened_at: new Date().toISOString(),
    };
    await jobRepository.update(candidate.id, { status: 'TEACHER_APPROVED', error: null, result_json: result });
    reopenedUnansweredRepair = true;
    break;
  }
  }
  const stateBefore = await supervisor.state();
  const allowProofTurn=only&&maxAutonomy&&!repairOnly&&!onlyJobId&&runtimeLeaseOwner&&localTeacherEnabled(env);
  const proofTurn=(job,waitCode)=>teacherProofTurn({env,state:stateBefore,truth:runtimeTruth,supervisor,
    job,waitCode,runtimeLeaseOwner,signal:runtimeSignal});
  if(allowProofTurn&&stateBefore.waiting.some(row=>row.result_json?.dependency_wait?.reason==='MAX2_TEACHER_PROOF_TURN')){
    const restored=await proofTurn();
    if(restored)return restored;
  }
  globalThis.__melTickStage = 'ensure-next-job';
  // The old runtime may already have archived a stale Teacher request
  // before the new Worker was available. Reconcile only an exact priority
  // incident and never displace another mission or run two steps in one tick.
  if(only&&maxAutonomy&&!repairOnly&&!onlyJobId&&runtimeLeaseOwner&&!singleFlightAutonomyMission(stateBefore.active)){
    const pending=[...stateBefore.active,...stateBefore.waiting].filter(isDeferredCoreTeacher);
    const stale=pending.length?pending[Math.floor(Date.now()/60000)%pending.length]:null;
    if(stale){
      const change=await reinspectExhaustedCoreTeacher({env,job:stale,runtimeLeaseOwner,signal:runtimeSignal,fetchImpl});
      if(change)return {ok:true,status:change.code,advanced:true,max2:change,
        progress:{advanced:true,events:['MAX2_LOCAL_TEACHER_STALE_ARCHIVED'],work_remaining:true,job_id:stale.id,job_status:'PLANNING'}};
    }
  }
  const ensured = await supervisor.ensureNextJob();
  let job = ensured.job;
  if (!job && only && maxAutonomy && !repairOnly && !onlyJobId && runtimeLeaseOwner &&
      !ensured.complete && !stateBefore.next &&
      stateBefore.waiting.some(row=>row.result_json?.dependency_wait?.reason==='MAX2_LOCAL_TEACHER_RETRY_LIMIT')) {
    const resumed=await resumeParkedTeacher({env,runtimeLeaseOwner,signal:runtimeSignal,fetchImpl,
      epochMs:activityEpoch,eligible:row=>supervisor.canReinspectTeacher(row,stateBefore)});
    if(resumed){
      const code=resumed.cpuRecovery?'MAX2_TEACHER_CPU_REINSPECTION_QUEUED':'MAX2_PARKED_TEACHER_REINSPECTION_QUEUED';
      return {ok:true,status:code,advanced:false,job:resumed,
        progress:{advanced:false,events:[],work_remaining:true,waiting_external:true,
          block_reason:code,job_id:resumed.id,job_status:resumed.status},
        max2:{kind:'WAIT',code,releaseAuthorized:false,cloudFallbackAllowed:false}};
    }
  }
  // A reviewed software diagnostic has a separate, non-inference lane.
  // Never send VERIFY_RUNTIME to the Teacher gate (which must reject it).
  if (only && job?.optional_context?.work_mode === 'VERIFY_RUNTIME') {
    const canonical = new D1DevJobRepository(env?.DB);
    const inspect = (j,purpose) => inspectMax2PreTeacherAdmission({
      env,repository:canonical,job:j,runtimeLeaseOwner,signal:runtimeSignal,purpose});
    const blocked = code => ({ok:true,advanced:false,
      job:{id:job.id,status:job.status},
      runtime_recertification:{status:'BLOCKED',code},
      progress:{advanced:false,events:[],work_remaining:true,waiting_external:true,
        active_jobs:1,job_id:job.id,job_status:job.status,block_reason:code},
      max2:{kind:'WAIT',code,releaseAuthorized:false,cloudFallbackAllowed:false}});
    const admission = await inspect(job,job.status === 'QUEUED' ? 'verify-claim' : 'verify');
    if (!admission.allowed) return blocked(admission.code);
    const scoped = canonical.scopeAutonomyRuntimeWrites({
      owner:runtimeLeaseOwner,controlVersion:admission.ownerControlVersion,signal:runtimeSignal});
    if (job.status === 'QUEUED') {
      const claimed = isResumableMax2Round(job)
        ? await scoped.resumeSecondPassQueued(job.id,{expected:job})
        : await scoped.claimQueuedAutonomy(job.id,{expected:job});
      if (!claimed) return blocked('MAX2_PRETEACHER_QUEUE_CLAIM_REQUIRED');
      job=claimed;
    }
    const current = await inspect(job,'verify');
    if (!current.allowed || current.workerSha !== admission.workerSha ||
        current.ownerControlVersion !== admission.ownerControlVersion)
      return blocked(current.allowed?'MAX2_PRETEACHER_AUTHORITY_CHANGED':current.code);
    runtimeSignal?.throwIfAborted();
    const persistedVerification = await executeRuntimeRecertification(env,scoped,job,{
      // Diagnostic recipes must not construct or call Workers AI. A throwing
      // AI binding is absence, not a failed software receipt.
      createRuntime: async ({env:runtimeEnv}) => {
        const {createGen2Runtime} = await import('../core/orchestrator/gen2-runtime.js');
        const isolated = new Proxy(runtimeEnv, {
          get(target, prop, receiver) {
            if (prop === 'AI' || prop === 'MEL_CLOUD_AI') return undefined;
            return Reflect.get(target, prop, receiver);
          },
        });
        return createGen2Runtime({env:isolated});
      },
    });
    const { verification, after }=await stateAfterVerification(persistedVerification);
    const verified=verification.status==='VERIFIED';
    const verificationReturn = {ok:true,advanced:verified,job:verification.job,
      runtime_recertification:{status:verification.status,code:verification.code},
      progress:{advanced:verified,events:verified?['JOB_COMPLETED','ROADMAP_RUNTIME_RECERTIFIED']:[],
        work_remaining:true,waiting_external:!verified,block_reason:verification.code,
        active_jobs:verification.status==='BLOCKED'&&verification.job.status!=='COMPLETED'?1:0,job_id:verification.job.id,job_status:verification.job.status,
        completed_roadmap_items:after.completedIds.filter(id=>!id.startsWith('ROADMAP-PROOF-')).length,
        next_roadmap_id:after.next?.id||null},
      max2:{kind:'RUNTIME_VERIFICATION',code:verification.code,releaseAuthorized:false,cloudFallbackAllowed:false}};
    // Isolated preview's Teacher proof cannot wait behind every runtime
    // recertification. After one verified receipt releases the slot, select
    // the next non-recertification mission and continue into its Teacher handoff.
    if (!(previewTeacherRebase && verified)) return verificationReturn;
    const teacherSupervisor = new AutonomySupervisor({
      singleFlight: true,
      repository: jobRepository,
      epochMs: activityEpoch,
      ...(roadmap ? { roadmap } : recertificationRoadmap ? { roadmap: recertificationRoadmap } : {}),
      evolutionLoader,
      onlyJobId,
      skipRuntimeRecertification: true,
    });
    const teacherEnsured = await teacherSupervisor.ensureNextJob();
    job = teacherEnsured.job;
    if (!job) return verificationReturn;
  }
  // A MAX2-selected mission is handled here before any legacy optional
  // proof, Council round, repair mutation or Mentor fallback.
  if(job){
    const prepare=job.requested_by==='owner-chat'?resumeOwnerPreflight:prepareMax2TeacherFromScheduler;
    const preparation=only?await prepare({env,job,runtimeLeaseOwner,signal:runtimeSignal,fetchImpl}):null;
    if(allowProofTurn&&preparation?.kind==='WAIT'&&job.status==='WAITING_TEACHER'){
      const reserved=await proofTurn(job,preparation.code);
      if(reserved)return reserved;
    }
    // A one-click intent is consumed once, against the selected canonical
    // mission, by this same lease holder. No new scheduler or automatic enable.
    let delegation=null;
    if(only&&!preparation&&job.status==='TEACHER_APPROVED'){
      const {consumeMax2OneClickIntent}=await import('./max2-one-click-consumer.js');
      delegation=await consumeMax2OneClickIntent({env,job,runtimeLeaseOwner,signal:runtimeSignal,fetchImpl});
    }
    const pilot=preparation||await runMax2RuntimeHandoff({env,job,runtimeLeaseOwner,signal:runtimeSignal,fetchImpl});
    // A pending delegation waiting for RAM, CPU or a valid lease is not a
    // missing manual form. Keep the actual blocker, without counting a grant
    // or an admission as completed inference.
    if(pilot?.code==='MAX2_OWNER_CUTOVER_REQUIRED'&&delegation?.ok===false&&
       !['MAX2_ONE_CLICK_INTENT_REQUIRED','MAX2_ONE_CLICK_UNAVAILABLE'].includes(delegation.code))
      pilot.code=delegation.code;
    runtimeSignal?.throwIfAborted();
    if(pilot.handled){
      const current=await jobRepository.get(job.id),state=await supervisor.state();
      // Saving a refusal is a durable observation. It neither approves
      // planning nor keeps a failed or passively queued mission active.
      const review=pilot.kind==='LOCAL_TEACHER_REVIEW_RECORDED'&&
        current?.result_json?.teacher_bridge?.request?.spec?.strategy_recovery_review?.kind!=='STRATEGY_RECOVERY_REVIEW_ONLY';
      const reviewCode=review&&pilot.verdict==='REJECT'?'MAX2_LOCAL_TEACHER_REJECTED':
        review&&pilot.verdict==='NEEDS_CHANGES'?'MAX2_LOCAL_TEACHER_REVISION_REQUIRED':null;
      const code=reviewCode||pilot.code;
      const event=reviewCode||({
        TEACHER_REQUEST_QUEUED:'MAX2_TEACHER_REQUEST_QUEUED',
        LEGACY_TEACHER_ARCHIVED:'MAX2_LEGACY_TEACHER_ARCHIVED',
        LOCAL_TEACHER_REVIEW_RECORDED:'MAX2_LOCAL_TEACHER_REVIEW_RECORDED',
        LOCAL_TEACHER_STALE_ARCHIVED:'MAX2_LOCAL_TEACHER_STALE_ARCHIVED',
        LOCAL_TEACHER_RETRY_ARCHIVED:'MAX2_LOCAL_TEACHER_RETRY_ARCHIVED',
      })[pilot.kind]||'MAX2_RECEIPT_STEP_PERSISTED';
      const events=pilot.kind!=='LOCAL_TEACHER_PARKED'&&pilot.advanced?[event]:[];
      const activeJobs=!current||pilot.kind==='LOCAL_TEACHER_PARKED'||
        ['QUEUED','WAITING_DEPENDENCY','FAILED','CANCELLED','COMPLETED'].includes(current.status)?0:1;
      if(pilot.bridgePreparation?.status==='READY'&&pilot.bridgePreparation.reused!==true)events.push('BRIDGE_PACKAGE_PREPARED');
      if(reconciliation?.applied?.some(row=>row.job_id===job.id && row.status==='TEACHER_APPROVED'))events.push('MAX2_TEACHER_REPLY_RECONCILED');
      if(ensured.created===true)events.push('JOB_CREATED');
      if(completions?.completed?.length)events.push('JOB_COMPLETED');
      const advanced=autonomyTickAdvanced(events);
      return {ok:true,advanced,progress:{advanced,events,outcome:autonomyTickOutcome({advanced,waitingExternal:!advanced,workRemaining:true}),
        work_remaining:true,waiting_external:!advanced,block_reason:code||null,active_jobs:activeJobs,job_id:job.id,job_status:current?.status||job.status,
        completed_roadmap_items:(state.completedIds||[]).filter(id=>!id.startsWith('ROADMAP-PROOF-')).length,next_roadmap_id:state.next?.id||null},
        reconciliation,candidate_ci:candidateCI,completions,ensured:{created:ensured.created,next:ensured.next||null},
        job:{id:job.id,status:current?.status||job.status,goal:job.goal,roadmap_id:job.optional_context?.roadmap_id||null},
        ...(pilot.teacher?{teacher:pilot.teacher}:{}),...(pilot.teacherMirror?{teacher_mirror:pilot.teacherMirror}:{}),
        ...(pilot.strategyRecovery?{strategy_recovery:pilot.strategyRecovery}:{}),
        ...(pilot.strategyCouncil?{strategy_council:pilot.strategyCouncil}:{}),
        implementation:pilot.implementation?{status:pilot.implementation.status}:null,bridge_preparation:pilot.bridgePreparation?{
          status:pilot.bridgePreparation.status,reused:pilot.bridgePreparation.reused===true,candidate_sha:pilot.bridgePreparation.candidate_sha,
          candidate_branch:pilot.bridgePreparation.candidate_branch,files:pilot.bridgePreparation.files,tests:pilot.bridgePreparation.tests}:null,
        max2:{kind:pilot.kind,code,releaseAuthorized:false,cloudFallbackAllowed:false,...(pilot.repairEvidence?{repairEvidence:pilot.repairEvidence}:{})},next:state.next};
    }
  }
  // Admission into the passive D1 queue is not permission to run a model.
  // Losing the atomic slot race means this tick does no fresh Council work.
  if (job?.requested_by === 'mel-autonomy' && String(job.status || '').toUpperCase() === 'QUEUED') {
    job = typeof jobRepository.claimQueuedAutonomy === 'function'
      ? await jobRepository.claimQueuedAutonomy(job.id,{expected:job})
      : null;
  }
  if (job?.optional_context?.work_mode === 'VERIFY_RUNTIME') {
    const persistedVerification = await executeRuntimeRecertification(env, jobRepository, job);
    const { verification, after } = await stateAfterVerification(persistedVerification);
    const verified = verification.status === 'VERIFIED';
    return { ok: true, advanced: verified, job: verification.job,
      runtime_recertification: { status: verification.status, code: verification.code },
      progress: { advanced: verified, events: verified ? ['JOB_COMPLETED','ROADMAP_RUNTIME_RECERTIFIED'] : [],
        work_remaining: true, waiting_external: !verified, block_reason: verification.code,
        active_jobs: verification.status === 'BLOCKED' && verification.job.status !== 'COMPLETED' ? 1 : 0,
        completed_roadmap_items: after.completedIds.filter(id => !id.startsWith('ROADMAP-PROOF-')).length, next_roadmap_id: after.next?.id || null,
        job_id: verification.job.id, job_status: verification.job.status } };
  }
  const initialJobId = job?.id || null;
  const initialJobStatus = String(job?.status || '').toUpperCase() || null;
  const initialCompletedCount = Array.isArray(stateBefore?.completedIds) ? stateBefore.completedIds.filter(id => !id.startsWith('ROADMAP-PROOF-')).length : 0;
  if (maxAutonomy && job?.status === 'READY_FOR_REVIEW') {
    // The supervisor already selected the unique current-epoch holder.
    const recovered = await recoverNoopReview({ env, repository: currentRepository, job, fetchImpl }).catch(() => null);
    if (recovered) job = recovered;
  }
  let teacher = null;
  let councilProviderProgress = null;
  let teacherMirror = null;
  let runtimeProof = null;
  let implementation = null;
  let bridgePreparation = null;

  // A Council veto or failed execution has priority over optional model diagnostics.
  // Never reserve a proof window while a repair transition must preserve the
  // exact reviewed state, particularly when the reviewed bytes are unavailable.
  const pendingRepair = job?.status === 'REPAIR_REQUIRED'
    || (job?.status === 'READY_FOR_REVIEW' && job.result_json?.dev_bridge?.needs_repair === true);
  if (job && !pendingRepair) {
    try {
      globalThis.__melTickStage = 'work-dag-proof';
      if (!env?.AI || typeof env.AI.run !== 'function') {
        throw Object.assign(new Error('AI_BINDING_MISSING'), { code: 'AI_BINDING_MISSING' });
      }
      // Production 26/10: this proof hung every tick past 50 s and the job
      // never left QUEUED. It is evidence, not the work: bounded, then skipped.
      runtimeSignal?.throwIfAborted();
      const reservation = await reserveRuntimeWorkProof(jobRepository, job.id);
      runtimeSignal?.throwIfAborted();
      if (!reservation.run) {
        runtimeProof = reservation;
      } else {
        runtimeSignal?.throwIfAborted();
        runtimeProof = await runBoundedRuntimeWorkProof(env, {
          repository: jobRepository, targetJobId: job.id, signal: runtimeSignal,
        });
      }
    } catch (error) {
      runtimeSignal?.throwIfAborted();
      runtimeProof = {
        status: 'NOT_VERIFIED',
        code: error?.code || error?.message || 'RUNTIME_WORK_DAG_PROOF_FAILED',
      };
    }
    // A reservation can persist even when fanout fails. Never carry the old
    // CAS snapshot into the next state transition.
    job = await jobRepository.get(job.id);
  }

  // A repair result stays inside the same approved goal. Distinguish an
  // implementation/test failure from an executor failure that happened before
  // tests ran: the latter should retry the exact approved package instead of
  // regenerating code unnecessarily.
  runtimeSignal?.throwIfAborted();
  const jobStatus = String(job?.status || '').toUpperCase();
  const repairRequested = job && (
    jobStatus === 'REPAIR_REQUIRED'
    || (jobStatus === 'READY_FOR_REVIEW' && job.result_json?.dev_bridge?.needs_repair === true)
  );
  if (repairRequested) {
    const teacherState = job.result_json?.teacher_bridge;
    if (teacherState?.status === 'ANSWERED' && teacherState?.review?.verdict === 'APPROVE_PLAN' && teacherState?.review?.development_allowed === true) {
      const result = job.result_json && typeof job.result_json === 'object' ? { ...job.result_json } : {};
      const previousAttempts = Number(result?.repair_cycle?.attempts || result?.runtime_retry?.attempts || 0);
      const failedTests = (Array.isArray(result?.dev_bridge?.tests) ? result.dev_bridge.tests : [])
        .filter((row) => row?.passed !== true)
        .slice(0, 8)
        .map((row) => ({
          name: String(row?.name || row?.command || '').slice(0, 200),
          command: String(row?.command || '').slice(0, 100),
          exit_code: Number(row?.exit_code || 0),
          error: String(row?.error || '').slice(0, 300),
          stdout: String(row?.stdout || '').slice(0, 2000),
          stderr: String(row?.stderr || '').slice(0, 2000),
        }));
      const decision = repairBudgetDecision({
        attempts: previousAttempts,
        maxAttempts: maxAutonomy === true ? MAX_OWNER_MAX_REPAIR_ATTEMPTS : Infinity,
        failedTests,
        presentedSignatures: result.repair_cycle?.presented_signatures || [],
      });
      const nextAttempt = maxAutonomy === true ? decision.attempts : previousAttempts + 1;
      const councilRejected = councilRejectedApprovedPackage(job);
      const verificationRejected = result.council_review?.mode === 'VERIFY_EXISTING'
        && result.council_review?.decision === 'REJECTED' && result.council_review?.verification_repair_required === true
        && !result.council_review?.addressed_in_repair_at;
      const executorFailure = jobStatus === 'REPAIR_REQUIRED' && !councilRejected && !verificationRejected
        && (failedTests.length === 0 || bridgePublicationFailureOnly(failedTests));
      const failureSource = verificationRejected ? 'COUNCIL_VERIFICATION_REJECTED'
        : executorFailure ? 'DEV_BRIDGE_EXECUTOR_FAILURE' : 'DEV_BRIDGE_TEST_FAILURE';

      if (maxAutonomy === true && decision.action === 'EXHAUST') {
        result.repair_cycle = {
          ...(result.repair_cycle || {}),
          status: 'EXHAUSTED',
          source: failureSource,
          attempts: previousAttempts,
          max_attempts: MAX_OWNER_MAX_REPAIR_ATTEMPTS,
          failed_tests: failedTests,
          presented_signatures: decision.nextPresented,
          exhausted_at: new Date().toISOString(),
        };
        result.runtime_retry = {
          attempts: previousAttempts,
          max_attempts: MAX_OWNER_MAX_REPAIR_ATTEMPTS,
          last_error: String(result?.dev_bridge?.error || result?.dev_bridge?.diff_summary || failureSource).slice(0, 300),
          exhausted: true,
          updated_at: new Date().toISOString(),
        };
        result.autonomy_blocked = true;
        result.autonomy_block_reason = 'MAX_REPAIR_ATTEMPTS_EXHAUSTED';
        job = await jobRepository.update(job.id, {
          status: 'FAILED',
          result_json: result,
          error: 'MAX_REPAIR_ATTEMPTS_EXHAUSTED',
        }, { expected: job });
      } else {
        const requestedAt = new Date().toISOString();
        result.repair_cycle = {
          status: 'REQUESTED',
          source: verificationRejected ? 'COUNCIL_VERIFICATION_REJECTED' : maxAutonomy === true
            ? (executorFailure ? 'OWNER_MAX_EXECUTOR_FAILURE' : 'OWNER_MAX_TEST_FAILURE')
            : failureSource,
          attempts: nextAttempt,
          max_attempts: maxAutonomy === true ? MAX_OWNER_MAX_REPAIR_ATTEMPTS : null,
          failed_tests: failedTests,
          presented_signatures: decision.nextPresented,
          failed_result_received_at: job.result_json?.dev_bridge?.received_at || null,
          requested_at: requestedAt,
        };
        result.runtime_retry = {
          attempts: nextAttempt,
          max_attempts: maxAutonomy === true ? MAX_OWNER_MAX_REPAIR_ATTEMPTS : null,
          last_error: String(result?.dev_bridge?.error || result?.dev_bridge?.diff_summary || failureSource).slice(0, 300),
          executor_retry: executorFailure,
          updated_at: requestedAt,
        };

        if (!executorFailure) {
          if (councilRejected) {
            let rejectedFiles=job.files_json;
            const rejectedHead=String(job.result_json?.council_review?.head||'');
            if (/^[a-f0-9]{40}$/.test(rejectedHead) && env?.MEL_GITHUB_REPOSITORY) {
              // D1 may already contain a newer generated proposal. Bind the
              // negative proof to the actual reviewed commit, not that new code.
              const published=job.result_json?.dev_bridge?.applied_files;
              const paths=[...new Set((Array.isArray(published)&&published.length?published:job.files_json||[])
                .map(file=>typeof file==='string'?file:file?.path).filter(Boolean))].slice(0,10);
              try {
                globalThis.__melTickStage='council-rejected-content';
                const rejectedReader=createGitHubCodeReader({repository:env.MEL_GITHUB_REPOSITORY,
                  branch:env.MEL_GITHUB_BRANCH||'candidate/mel-clean-autonomy',
                  pinnedSha:rejectedHead,token:String(env.MEL_GITHUB_TOKEN||''),
                  fetchImpl:(url,init={})=>fetchImpl(url,{...init,redirect:'manual',signal:init.signal||AbortSignal.timeout(15000)})});
                if (!paths.length) throw new Error('COUNCIL_REJECTED_CONTENT_PATHS_MISSING');
                rejectedFiles=await Promise.all(paths.map(async path=>({path,content:(await rejectedReader.read(path)).content})));
              } catch {
                return {ok:true,status:'COUNCIL_REJECTED_CONTENT_UNAVAILABLE',job,
                  progress:{advanced:false,events:[],work_remaining:true,waiting_external:true,
                    active_jobs:1,job_id:job.id,job_status:job.status,block_reason:'COUNCIL_REJECTED_CONTENT_UNAVAILABLE'}};
              }
            }
            result.council_rejected_packages = await rememberCouncilRejectedPackage({...job,files_json:rejectedFiles}, requestedAt);
          }
          // A failed test OR a Council veto invalidates the generated package.
          // Keep the vetted goal and bounded repair budget, but never reuse
          // identical code that a later independent reviewer rejected.
          delete result.implementation_proposal;
          delete result.bridge_package;
          delete result.bridge_preparation;
          if (verificationRejected) {
            result.verify_existing_rejection = { head: result.council_review.head,
              objections: result.council_review.objections || [], repair_required: true, observed_at: requestedAt };
            result.council_review = { ...result.council_review, addressed_in_repair_at: requestedAt };
          }
          if (councilRejected) result.council_review = {
            ...result.council_review,
            addressed_in_repair_at: requestedAt,
          };
        }
        // An executor-only failure keeps the exact approved package intact so
        // the corrected bridge can retry it atomically on the next heartbeat.
        job = await jobRepository.update(job.id, {
          status: 'TEACHER_APPROVED',
          result_json: result,
          error: null,
        }, { expected: job });
      }
    }
  }

  if (job && ['PLANNING', 'CLAIMED', 'COUNCIL_COMPLETE', 'READY_FOR_REVIEW'].includes(String(job.status || '').toUpperCase())) {
    try {
      globalThis.__melTickStage = 'council-teacher';
      teacher = await prepareAutonomyTeacherRequest({ env, repository: jobRepository, job, fetchImpl, signal: runtimeSignal });
      runtimeSignal?.throwIfAborted();
      job = await jobRepository.get(job.id);
    } catch (error) {
      runtimeSignal?.throwIfAborted();
      const code = safeDiagnosticCode(error);
      const deferred = providerDeferral(code);
      if (!deferred) throw error;
      const latest = await jobRepository.get(job.id);
      if (latest && !['FAILED', 'CANCELLED', 'COMPLETED'].includes(String(latest.status))) {
        const existing = !staleCouncilDeferral(latest) && Array.isArray(latest.result_json?.council_model_exclusions)
          ? latest.result_json.council_model_exclusions : [];
        const now = Date.now();
        const quarantine = new Map(existing
          .filter(row => row && typeof row.id === 'string' && Number(row.until) > now)
          .map(row => [row.id, { id: row.id, until: Number(row.until) }]));
        for (const id of (Array.isArray(error?.council_model_exclusions) ? error.council_model_exclusions : [])) {
          if (typeof id === 'string' && /^[a-zA-Z0-9_.:@/\-]{1,160}$/.test(id) && !quarantine.has(id)) {
            quarantine.set(id, { id, until: now + 10 * 60_000 });
          }
        }
        const freshAttempts = (Array.isArray(error?.council_model_attempts) ? error.council_model_attempts : [])
          .slice(-80).map(row => ({
            provider_id: String(row.provider_id || '').slice(0, 100),
            model_id: String(row.model_id || '').slice(0, 100),
            role: String(row.role || '').slice(0, 70),
            status: String(row.status || '').slice(0, 20),
            duration_ms: Math.max(0, Number(row.duration_ms) || 0),
            error: row.error ? String(row.error).slice(0, 100) : null,
          }));
        // Zero new calls during provider cooldown must never erase the
        // previous *real* model failures, which explain the outage to MAX.
        const attempts = freshAttempts.length
          ? freshAttempts
          : (Array.isArray(latest.result_json?.council_model_attempts)
            ? latest.result_json.council_model_attempts.slice(-80) : []);
        const isCooldown = code === 'COUNCIL_PROVIDER_COOLDOWN_PENDING';
        const requestedRetry = Number(error?.retry_after);
        const retryAt = isCooldown && Number.isFinite(requestedRetry)
          ? Math.max(now + 1_000, Math.min(now + 30 * 60_000, requestedRetry))
          : deferred.retry_after;
        const councilDeferral = boundedCouncilDeferral({ job: latest, deferred, retryAt, freshAttempts, now });
        const persistedCouncilJob = await jobRepository.update(job.id, {
          // A claimed PLANNING mission must release the lane after three
          // review windows, preserving its proof and lower-priority requeue.
          ...(councilDeferral.exhausted ? { status: 'QUEUED' } : {}),
          result_json: {
            ...latest.result_json,
            ...(staleCouncilDeferral(latest) ? { council_previous_policy_failure: { deferral: latest.result_json?.autonomy_deferral, attempts: latest.result_json?.council_model_attempts || [], exclusions: latest.result_json?.council_model_exclusions || [] } } : {}),
            autonomy_deferral: councilDeferral,
            council_model_attempts: attempts,
            council_model_exclusions: [...quarantine.values()].slice(0, 40),
            ...(isCooldown ? { council_provider_cooldown: {
              status: 'WAITING_FOR_AUTHORIZED_PROVIDERS',
              authorized: Number(error?.authorized_count || 0),
              eligible: Number(error?.eligible_count || 0),
              required: Number(error?.required || 2),
              retry_after: retryAt,
            } } : { council_provider_cooldown: null }),
          },
        }, { expected: latest });
        // Carry only the newly persisted, non-exhausted Council window.
        // A cancelled or rotated mission cannot authorize a fresh retry.
        const persistedDelay = persistedCouncilJob?.result_json?.autonomy_deferral;
        if (persistedCouncilJob?.id === latest.id
          && ['PLANNING', 'CLAIMED', 'COUNCIL_COMPLETE', 'READY_FOR_REVIEW'].includes(String(persistedCouncilJob.status || '').toUpperCase())
          && persistedDelay?.phase === 'council'
          && persistedDelay.code === code
          && persistedDelay.exhausted !== true
          && persistedDelay.context === providerRetryContext(persistedCouncilJob)
          && !staleCouncilDeferral(persistedCouncilJob)
          && Number.isSafeInteger(persistedDelay.retry_after)
          && persistedDelay.retry_after > Date.now()) {
          councilProviderProgress = {
            job_id: persistedCouncilJob.id, reason: code, phase: 'council',
            retry_after: persistedDelay.retry_after,
            attempts: persistedDelay.attempts, max_attempts: persistedDelay.max_attempts,
          };
        }
      }
      teacher = { status: 'NOT_READY', code };
      job = null;
    }
  }

  if (job && droppedTeacherApproval(job)) {
    job = await jobRepository.update(job.id, { status: 'TEACHER_APPROVED', error: null });
  }

  if (job && String(job.status || '').toUpperCase() === 'WAITING_TEACHER' && job.result_json?.teacher_bridge) {
    try {
      teacherMirror = await mirrorRuntimeTeacherRequestToGitHub({
        env,
        job,
        state: job.result_json.teacher_bridge,
        fetchImpl,
      });
    } catch (error) {
      teacherMirror = {
        status: 'FAILED',
        code: error?.code || error?.message || 'TEACHER_MIRROR_FAILED',
        request_id: job.result_json.teacher_bridge?.request?.request_id || null,
      };
    }
  }

  if (job && String(job.status || '').toUpperCase() === 'TEACHER_APPROVED') {
    try {
      globalThis.__melTickStage = 'implementation';
      implementation = await prepareApprovedImplementationProposal({
        env,
        repository: jobRepository,
        job,
        fetchImpl,
      });
      runtimeSignal?.throwIfAborted();
      await persistImplementationDiagnostic(jobRepository, job.id, { status: 'READY' });
      job = await jobRepository.get(job.id);
    } catch (error) {
      runtimeSignal?.throwIfAborted();
      implementation = {
        status: 'NOT_READY',
        code: safeDiagnosticCode(error),
      };
      if (STALE_TEACHER_APPROVAL_CODES.has(implementation.code)) {
        // Invalidate only the attempt that was present at inspection time.
        job = await requeueStaleTeacherApproval(jobRepository, job.id, implementation.code, error, {
          attemptId: job.result_json?.bridge_preparation_attempt?.attempt_id,
        });
      } else {
        const failedJournal=job?.result_json?.max2_local_journal?.at(-1)||null;
        let failedReceipt=null;
        if(failedJournal?.commandId&&failedJournal?.deviceId){
          try{
            failedReceipt=await env.DB.prepare('SELECT id,status,error_code,session_id,claimed_at,finished_at FROM computer_commands WHERE id=? AND device_id=?')
              .bind(failedJournal.commandId,failedJournal.deviceId).first();
          }catch{}
        }
        await persistImplementationDiagnostic(jobRepository, job.id, {
          ...implementation,
          receipt:failedJournal&&failedReceipt?{
            commandId:failedJournal.commandId,
            deviceId:failedJournal.deviceId,
            status:failedReceipt.status,
            errorCode:failedReceipt.error_code,
            sessionId:failedReceipt.session_id,
            claimedAt:failedReceipt.claimed_at,
            finishedAt:failedReceipt.finished_at,
          }:null,
        });
        job = await jobRepository.get(job.id);
        const candidateSha=implementation.candidate_sha||implementation.candidateSha||
          job?.result_json?.teacher_bridge?.request?.target_sha;
        if(env.MEL_MAX2_EXTERNAL_CONSULTATION_ENABLED==='true'&&/^[a-f0-9]{40}$/.test(String(candidateSha||''))){
          const last=job?.result_json?.max2_local_journal?.at(-1);
          if(last?.deviceId&&candidateSha){
            const control=await getAutonomyControl(env.DB).catch(()=>null);
            const ownerStopped=control?.paused===true||control?.owner_stopped===true;
            let receipt=null;
            try{
              receipt=await env.DB.prepare("SELECT status,error_code,created_at,claimed_at,finished_at FROM computer_commands WHERE id=? AND device_id=?")
                .bind(last.commandId,last.deviceId).first();
            }catch{}
            const question=[
              'MEL implementation failed and must adapt its strategy.',
              `job=${job.id}`,
              `diagnostic=${implementation.code}`,
              `candidate=${candidateSha}`,
              `command=${last.commandId}`,
              `status=${receipt?.status||'UNKNOWN'}`,
              `error=${receipt?.error_code||'UNKNOWN'}`,
            ].join('\n');
            const {queueMax2ExternalConsultation}=await import('./max2-consultation.js');
            const queued=await queueMax2ExternalConsultation({
              env,deviceId:last.deviceId,jobId:job.id,candidateSha,question,
              ownerEnabled:true,ownerStopped,localOnly:false,
            });
            if(queued.kind==='MAX2_CONSULTATION_SUBMITTED'||queued.code==='MAX2_CONSULTATION_PENDING'||queued.kind==='WAIT'){
              const prior=Array.isArray(job.result_json?.max2_consultation_queue)?job.result_json.max2_consultation_queue:[];
              const entry={jobId:job.id,candidateSha,question,commandId:queued.commandId||null,
                fingerprint:queued.fingerprint||null,status:queued.consultationSent?'SENT':'PENDING',
                diagnostic:implementation.code,at:Date.now()};
              if(!prior.some(item=>item?.fingerprint===entry.fingerprint)){
                await jobRepository.update(job.id,{result_json:{
                  ...job.result_json,
                  max2_consultation_queue:[...prior,entry],
                  max2_consultation_state:{status:entry.status,diagnostic:implementation.code,at:entry.at},
                }},{expected:job}).catch(()=>null);
                job=await jobRepository.get(job.id);
              }
            }
          }
        }
      }
    }

    // [GPT] A no-code verification decision must never enter Mentor/Dev Bridge.
    // Await independently collected live test evidence and Council review;
    // neither this plan nor a Teacher approval may certify DONE_VERIFIED.
    if (implementation?.status === 'VERIFY_EXISTING') {
      // Evidence is the green full-candidate-ci on the exact approved SHA; the
      // Council judges it, and only the completion reconciler marks COMPLETED.
      let ciRunId = null;
      let ciLookupFailure = null;
      try {
        globalThis.__melTickStage = 'candidate-ci-run';
        ciRunId = await findGreenFullCandidateRun(env, implementation.candidate_sha, { fetchImpl });
      } catch (error) {
        const status = Number(error?.status || 0);
        const cause = /^[A-Z0-9_]{1,60}$/.test(String(error?.code || '')) ? ':' + error.code : '';
        ciLookupFailure = 'FULL_CANDIDATE_CI_LOOKUP_FAILED'
          + (Number.isInteger(status) && status >= 300 && status <= 599 ? '_HTTP_' + status : cause);
      }
      runtimeSignal?.throwIfAborted();
      const required = requiredLiveChecks(job?.goal, implementation?.selected?.text);
      const liveChecks = ciRunId ? await runLiveChecks(env, required, { signal: runtimeSignal }).catch(error => {
        runtimeSignal?.throwIfAborted();
        return [];
      }) : [];
      runtimeSignal?.throwIfAborted();
      const gate = ciLookupFailure ? { ok: false, code: ciLookupFailure }
        : ciRunId ? liveProofGate(required, liveChecks, { goal: job?.goal, candidateSha: implementation.candidate_sha }) : { ok: false, code: 'FULL_CANDIDATE_CI_REQUIRED' };
      const needsMissionProof = isFounderVerificationGoal(job?.goal) || Boolean(objectiveVerificationProfile(job?.goal));
      const fetchMissionProof = objectiveVerificationProfile(job?.goal) ? fetchObjectiveMissionTestEvidence : fetchFounderMissionTestEvidence;
      const founderProof = gate.ok && needsMissionProof
        ? await fetchMissionProof({ job,
          repository: String(env.MEL_GITHUB_REPOSITORY || 'adrienlopezcarreras-pixel/meliturgos-cloudflare'),
          candidateSha: implementation.candidate_sha, runId: ciRunId,
          token: env.MEL_GITHUB_TOKEN, fetchImpl,
        }).catch(() => ({ ok:false, code:'MISSION_TEST_GITHUB_LOOKUP_FAILED' }))
        : null;
      runtimeSignal?.throwIfAborted();
      const council = gate.ok && job ? await reviewVerificationEvidence(env, {
        job, implementation, ciRunId, liveChecks, missionTestProof: founderProof, signal: runtimeSignal, repository: jobRepository, deadline: runtimeDeadline,
      }).catch(() => null) : null;
      runtimeSignal?.throwIfAborted();
      const proofFailureCode = council?.decision === 'MISSION_TEST_EVIDENCE_REQUIRED' && founderProof?.ok === false && /^MISSION_TEST_[A-Z0-9_]+$/.test(String(founderProof.code || ''))
        ? founderProof.code : null;
      const verificationCode = !gate.ok ? gate.code : (proofFailureCode || council?.decision || 'COUNCIL_REVIEW_UNAVAILABLE');
      if (job && (!gate.ok || !council || ['COUNCIL_UNAVAILABLE', 'INSUFFICIENT_REVIEWERS', 'REVIEW_INPUT_INVALID', 'MISSION_TEST_EVIDENCE_REQUIRED', 'OBJECTIVE_FUNCTIONAL_EVIDENCE_REQUIRED'].includes(council.decision))) {
        await persistVerificationWait(jobRepository, job.id, {
          code: verificationCode,
          liveChecks, ciRunId, candidateSha: implementation.candidate_sha,
          lookupStage: founderProof?.lookup_stage || null,
        });
      }
      bridgePreparation = {
        status: council?.decision === 'APPROVED' ? 'VERIFIED_BY_COUNCIL' : 'AWAITING_LIVE_EVIDENCE',
        code: verificationCode,
        live_checks: liveChecks,
        candidate_sha: implementation.candidate_sha,
        candidate_branch: implementation.candidate_branch,
        ci_run_id: ciRunId || null,
        files: [],
        tests: [],
      };
      job = job ? await jobRepository.get(job.id) : job;
    }

    let attempt = null;
    if (implementation?.status === 'READY' && job && String(job.status || '').toUpperCase() === 'TEACHER_APPROVED') {
      attempt = await markBridgePreparationAttempt(jobRepository, job.id).catch(() => null);
      if (attempt?.job) job = attempt.job;
      // One lost write is not a stall. Retry once when nobody else holds the claim.
      if (attempt && !attempt.claimed && !attempt.in_progress && !attempt.exhausted) {
        const retry = await markBridgePreparationAttempt(jobRepository, job.id).catch(() => null);
        if (retry) {
          attempt = retry;
          if (attempt.job) job = attempt.job;
        }
      }
    }
    const hold = implementation?.status === 'READY' && job?.status === 'TEACHER_APPROVED'
      ? bridgePreparationHold(attempt) : null;
    if (hold?.code === 'BRIDGE_PREPARATION_KILLED') {
      bridgePreparation = { status: 'NOT_READY', code: 'BRIDGE_PREPARATION_KILLED', failures: [] };
    } else if (hold?.code === 'BRIDGE_PREPARATION_IN_PROGRESS') {
      bridgePreparation = { status: 'NOT_READY', code: 'BRIDGE_PREPARATION_IN_PROGRESS', failures: [] };
    } else if (implementation?.status === 'READY' && job && String(job.status || '').toUpperCase() === 'TEACHER_APPROVED' && hold) {
      bridgePreparation = { status: 'NOT_READY', code: hold.code, failures: [] };
    } else if (implementation?.status === 'READY' && job && String(job.status || '').toUpperCase() === 'TEACHER_APPROVED' && attempt?.claimed) {
      const attemptId = attempt.job.result_json.bridge_preparation_attempt.attempt_id;
      try {
        globalThis.__melTickStage = 'bridge-package';
        bridgePreparation = await prepareApprovedBridgePackage({
          env,
          repository: jobRepository,
          job,
          fetchImpl,
        });
        runtimeSignal?.throwIfAborted();
        await persistBridgePreparationDiagnostic(jobRepository, job.id, { status: 'READY' }, { attemptId });
        job = await jobRepository.get(job.id);
      } catch (error) {
        runtimeSignal?.throwIfAborted();
        bridgePreparation = {
          status: 'NOT_READY',
          code: safeDiagnosticCode(error, 'BRIDGE_PREPARATION_FAILED'),
          failures: Array.isArray(error?.failures) ? error.failures : [],
        };
        // [GPT6] A stale approved SHA must restart Teacher review even when
        // detected by Bridge preparation rather than implementation planning.
        if (STALE_TEACHER_APPROVAL_CODES.has(bridgePreparation.code)) {
          job = await requeueStaleTeacherApproval(jobRepository, job.id, bridgePreparation.code, error, { attemptId });
        } else {
          await persistBridgePreparationDiagnostic(jobRepository, job.id, bridgePreparation, { attemptId });
          job = await jobRepository.get(job.id);
        }
      }
    }
  }

  const state = await supervisor.state();
  const finalJobStatus = String(job?.status || '').toUpperCase() || null;
  const progressEvents = [];
  if (ensured?.created === true) progressEvents.push('JOB_CREATED');
  if (Array.isArray(reconciliation?.applied) && reconciliation.applied.length > 0) progressEvents.push('TEACHER_REPLY_RECONCILED');
  if (Array.isArray(completions?.completed) && completions.completed.length > 0) progressEvents.push('JOB_COMPLETED');
  if (Array.isArray(completions?.rejected) && completions.rejected.length > 0) progressEvents.push('COMPLETION_REJECTED_AND_DIAGNOSED');
  if (reopenedUnansweredRepair || candidateCI.repaired.length) progressEvents.push('JOB_STATE_ADVANCED');
  if (teacher?.status === 'WAITING_TEACHER' && teacher?.reused !== true) progressEvents.push('TEACHER_REQUEST_CREATED');
  if (String(teacherMirror?.status || '').toUpperCase() === 'MIRRORED') progressEvents.push('TEACHER_REQUEST_MIRRORED');
  if (implementation?.status === 'READY' && implementation?.reused !== true) progressEvents.push('IMPLEMENTATION_PREPARED');
  if (bridgePreparation?.status === 'READY' && bridgePreparation?.reused !== true) progressEvents.push('BRIDGE_PACKAGE_PREPARED');
  if (initialJobId && job?.id === initialJobId && initialJobStatus && finalJobStatus && initialJobStatus !== finalJobStatus) {
    progressEvents.push('JOB_STATE_ADVANCED');
  }
  if ((Array.isArray(state?.completedIds) ? state.completedIds.filter(id => !id.startsWith('ROADMAP-PROOF-')).length : 0) > initialCompletedCount) {
    progressEvents.push('ROADMAP_COMPLETION_ADVANCED');
  }
  const activeCount = activeAutonomyMission(Array.isArray(state?.active) ? state.active : []) ? 1 : 0;
  const workRemaining = autonomyWorkRemaining(state);
  // A Bridge-accepted job awaiting its exact-SHA candidate CI and Council
  // decision is not idle. Keep it visible and resumable, but stop spending
  // follow-up autonomy cycles while the external review owns the next step.
  // Never hide an actual Bridge repair (needs_repair) behind this wait.
  const awaitingCandidateReview = finalJobStatus === 'READY_FOR_REVIEW'
    && String(job?.result_json?.dev_bridge?.status || '').toUpperCase() === 'READY_FOR_REVIEW'
    && job?.result_json?.dev_bridge?.needs_repair !== true;
  // A freshly persisted, context-bound provider deferral is an external wait,
  // even when the approved job has yielded its execution slot. Do not count
  // it as stalled work or immediately chain another Actions run.
  const directDeferral = job?.result_json?.autonomy_deferral;
  const directFailure = directDeferral?.phase === 'implementation' ? implementation
    : directDeferral?.phase === 'bridge' ? bridgePreparation : null;
  const directProviderWait = directFailure?.status === 'NOT_READY'
    && directFailure.code === directDeferral?.code
    && Boolean(providerDeferral(directDeferral.code))
    && directDeferral.context === providerRetryContext(job)
    && Number.isFinite(directDeferral.retry_after)
    && directDeferral.retry_after > Date.now();
  const providerProgress = directProviderWait ? {
    job_id: job.id, reason: directDeferral.code, phase: directDeferral.phase,
    retry_after: directDeferral.retry_after, attempts: directDeferral.attempts,
    max_attempts: directDeferral.max_attempts,
  } : councilProviderProgress || ensured?.external_progress;
  const waitingExternal = directProviderWait
    || (teacher?.status === 'NOT_READY' && Boolean(providerDeferral(teacher.code)))
    || finalJobStatus === 'WAITING_TEACHER'
    || awaitingCandidateReview
    || bridgePreparation?.status === 'AWAITING_LIVE_EVIDENCE'
    || bridgePreparation?.code === 'BRIDGE_PREPARATION_IN_PROGRESS'
    || String(ensured?.external_progress?.status || '').length > 0;
  const blockReason = teacher?.status === 'NOT_READY' ? teacher.code : bridgePreparation?.status === 'NOT_READY'
    ? (bridgePreparation.code || 'BRIDGE_PREPARATION_NOT_READY')
    : implementation?.status === 'NOT_READY'
      ? (implementation.code || 'IMPLEMENTATION_NOT_READY')
      : runtimeProof?.status === 'NOT_VERIFIED'
        ? (runtimeProof.code || 'RUNTIME_WORK_DAG_PROOF_NOT_VERIFIED')
        : waitingExternal
          ? (awaitingCandidateReview ? 'CANDIDATE_CI_COUNCIL_REVIEW_PENDING'
            : bridgePreparation?.status === 'AWAITING_LIVE_EVIDENCE' ? bridgePreparation.code
              : (ensured?.external_progress?.status || 'WAITING_EXTERNAL_PROGRESS'))
          : autonomyQueueReadBlocker(state);
  const advanced = autonomyTickAdvanced(progressEvents);

  return {
    ok: true,
    advanced,
    progress: {
      advanced,
      outcome: autonomyTickOutcome({ advanced, waitingExternal, workRemaining }),
      events: progressEvents,
      work_remaining: workRemaining,
      waiting_external: waitingExternal,
      block_reason: blockReason,
      active_jobs: activeCount,
      completed_roadmap_items: Array.isArray(state?.completedIds) ? state.completedIds.filter(id => !id.startsWith('ROADMAP-PROOF-')).length : 0,
      next_roadmap_id: state?.next?.id || null,
      evolution_queue: state?.evolution || null,
      ...providerWaitProgressIdentity(job, providerProgress),
      job_status: finalJobStatus,
    },
    reconciliation,
    candidate_ci: candidateCI,
    completions,
    runtime_proof: runtimeProof ? {
      status: runtimeProof.status,
      reused: runtimeProof.reused === true,
      recovered_interrupted_node: runtimeProof.recovered_interrupted_node === true,
      providers_attempted: Number(runtimeProof.providers_attempted || 0),
      successful_candidates: Number(runtimeProof.successful_candidates || 0),
      code: runtimeProof.code || null,
      retry_after: runtimeProof.retry_after || null,
    } : null,
    teacher_mirror: teacherMirror ? {
      status: teacherMirror.status,
      request_id: teacherMirror.request_id || null,
      path: teacherMirror.path || null,
      code: teacherMirror.code || null,
    } : null,
    implementation: implementation ? {
      status: implementation.status,
      reused: implementation.reused === true,
      teacher_request_id: implementation.teacher_request_id || null,
      inspected_files: Array.isArray(implementation.inspected_files) ? implementation.inspected_files.map((row) => row.path).slice(0, 8) : [],
      providers_attempted: Array.isArray(implementation.providers_attempted) ? implementation.providers_attempted.length : 0,
      selected_provider: implementation.selected?.provider || null,
      selected_model: implementation.selected?.model || null,
      code: implementation.code || null,
    } : null,
    bridge_preparation: bridgePreparation ? {
      status: bridgePreparation.status,
      reused: bridgePreparation.reused === true,
      candidate_branch: bridgePreparation.candidate_branch || null,
      candidate_sha: bridgePreparation.candidate_sha || null,
      files: Array.isArray(bridgePreparation.files) ? bridgePreparation.files.slice(0, 10) : [],
      tests: Array.isArray(bridgePreparation.tests) ? bridgePreparation.tests.slice(0, 4) : [],
      mentor_mode: bridgePreparation.mentor?.mode || null,
      code: bridgePreparation.code || null,
    } : null,
    ensured: { created: ensured.created, complete: ensured.complete || false, next: ensured.next || null },
    job: job ? { id: job.id, status: job.status, goal: job.goal, roadmap_id: job.optional_context?.roadmap_id || null } : null,
    teacher: teacher ? { status: teacher.status, request_id: teacher.request?.request_id || null } : null,
    next: state.next,
  };
}

export { requeueStaleTeacherApproval };

