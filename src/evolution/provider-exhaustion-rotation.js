import { COUNCIL_INFERENCE_POLICY, staleCouncilDeferral } from '../teachers/council-inference-policy.js';
// An exhausted provider attempt is a preserved, non-runnable mission, not a
// successful implementation or permission to make a fourth identical call.
// Only a matching approved context and a completed, unclaimed preparation phase
// can yield the single execution slot to the next roadmap mission.
export function providerRetryContext(job) {
  const result = job?.result_json || {};
  return JSON.stringify([job?.candidate_branch || null,
    result.teacher_bridge?.review?.target_sha || null,
    result.teacher_bridge?.review?.request_id || null,
    result.implementation_proposal?.candidate_sha || null,
    result.implementation_proposal?.teacher_request_id || null]);
}

export function isRotatableProviderExhaustion(job) {
  if (job?.requested_by !== 'mel-autonomy' || staleCouncilDeferral(job)) return false;
  if (!['QUEUED', 'TEACHER_APPROVED'].includes(String(job?.status || '').toUpperCase())) return false;
  const delay = job?.result_json?.autonomy_deferral;
  if (!['implementation', 'bridge', 'council'].includes(delay?.phase)) return false;
  // One recorded provider failure yields the slot. The old three-attempt
  // budget kept the same mission in front of every other one.
  if (!Number.isFinite(Number(delay.attempts)) || Number(delay.attempts) < 1
      || !Number.isFinite(Number(delay.max_attempts)) || Number(delay.max_attempts) < 1) return false;
  // A bridge cut three times is already the bounded failure. Older rows omitted
  // the context, and that omission kept the lane forever (the next mission never started).
  const killedBridge = delay.code === 'BRIDGE_PREPARATION_KILLED';
  if (!killedBridge && (typeof delay.context !== 'string' || delay.context !== providerRetryContext(job))) return false;
  const bridge = String(job?.result_json?.dev_bridge?.status || '').toUpperCase();
  if (['RUNNING', 'IN_PROGRESS', 'CLAIMED', 'READY_FOR_REVIEW'].includes(bridge)) return false;
  // Match the atomic D1 admission guard: never rotate a live Teacher transport.
  const teacher = String(job?.result_json?.teacher_bridge?.status || '').toUpperCase();
  if (['WAITING_TEACHER', 'PENDING', 'REQUESTED'].includes(teacher)) return false;
  return true;
}

// Mirror the JS guard in D1's atomic INSERT admission predicate. The matching
// context is computed by SQLite from the same five persisted fields, so a
// changed SHA/request cannot bypass the single-flight fence.
export const ROTATABLE_PROVIDER_EXHAUSTION_SQL = `(
  status IN ('QUEUED','TEACHER_APPROVED')
  AND (json_extract(result_json,'$.autonomy_deferral.phase') != 'council'
    OR json_extract(result_json,'$.autonomy_deferral.inference_policy') = '${COUNCIL_INFERENCE_POLICY}')
  AND json_extract(result_json,'$.autonomy_deferral.phase') IN ('implementation','bridge','council')
  AND json_extract(result_json,'$.autonomy_deferral.attempts') >= 1
  AND json_extract(result_json,'$.autonomy_deferral.max_attempts') >= 1
  AND (
    json_extract(result_json,'$.autonomy_deferral.code') = 'BRIDGE_PREPARATION_KILLED'
    OR (
      json_type(result_json,'$.autonomy_deferral.context') = 'text'
      AND json_extract(result_json,'$.autonomy_deferral.context') = json_array(
        candidate_branch,
        json_extract(result_json,'$.teacher_bridge.review.target_sha'),
        json_extract(result_json,'$.teacher_bridge.review.request_id'),
        json_extract(result_json,'$.implementation_proposal.candidate_sha'),
        json_extract(result_json,'$.implementation_proposal.teacher_request_id')
      )
    )
  )
  AND UPPER(COALESCE(json_extract(result_json,'$.dev_bridge.status'),'')) NOT IN
    ('RUNNING','IN_PROGRESS','CLAIMED','READY_FOR_REVIEW')
  AND UPPER(COALESCE(json_extract(result_json,'$.teacher_bridge.status'),'')) NOT IN
    ('WAITING_TEACHER','PENDING','REQUESTED')
)`;

/**
 * A Council review that cannot reach an authorized provider is still a failed
 * scheduling attempt. Count one *eligible* review window, not heartbeat polls
 * or the number of model calls. This prevents zero-provider outages from
 * retaining a permanent D1 single-flight lock.
 */
export function boundedCouncilDeferral({ job, deferred, retryAt, freshAttempts = [], now = Date.now() } = {}) {
  const context = providerRetryContext(job);
  const previous = job?.result_json?.autonomy_deferral;
  const sameContext = previous?.phase === 'council' && previous?.context === context && !staleCouncilDeferral(job);
  const previousRounds = sameContext
    ? Math.max(0, Math.min(3, Number(previous.attempts) || 0)) : 0;
  const previousRetryAt = Number(previous?.retry_after);
  const stillInWindow = sameContext && Number.isFinite(previousRetryAt)
    && previousRetryAt > now;
  const attempts = Math.min(3, previousRounds + (stillInWindow ? 0 : 1));
  const invokedAndFailed = Array.isArray(freshAttempts)
    && freshAttempts.some(row => ['FAILED', 'TIMEOUT'].includes(String(row?.status || '').toUpperCase()));
  // Existing proofs and model failure traces stay with the original job;
  // this marker explains whether a counted round actually invoked a model.
  return { ...deferred, phase: 'council', context, inference_policy: COUNCIL_INFERENCE_POLICY,
    attempts, max_attempts: 3, exhausted: attempts >= 3,
    priority_penalty: Math.max(0, Number(previous?.priority_penalty) || 0) + (attempts >= 3 && previous?.exhausted !== true ? 1 : 0),
    last_round: stillInWindow ? previous?.last_round || 'WINDOW_PENDING'
      : (invokedAndFailed ? 'PROVIDER_FAILURE' : 'NO_ELIGIBLE_PROVIDER_WINDOW'),
    retry_after: stillInWindow ? previousRetryAt : retryAt };
}

// Re-queued revisions remain durable in D1, but do not own an execution slot.
// Initial QUEUED admissions lack this marker and still get their first pass.
export function isSecondPassQueued(job) {
  return job?.requested_by === 'mel-autonomy'
    && String(job?.status || '').toUpperCase() === 'QUEUED'
    && job?.result_json?.autonomy_queue_pass?.passive === true
    && !['RUNNING','IN_PROGRESS','CLAIMED','READY_FOR_REVIEW'].includes(
      String(job?.result_json?.dev_bridge?.status || '').toUpperCase())
    && !['WAITING_TEACHER','PENDING','REQUESTED'].includes(
      String(job?.result_json?.teacher_bridge?.status || '').toUpperCase());
}

// Older releases can have revisioned QUEUED rows without the new marker.
// Reconcile only rows with persisted evidence of a prior preflight/revision;
// an untouched initial QUEUED must remain eligible for its first run.
export function isLegacyRequeuedMission(job) {
  if (job?.requested_by !== 'mel-autonomy'
      || String(job?.status || '').toUpperCase() !== 'QUEUED'
      || job?.result_json?.autonomy_queue_pass) return false;
  const result = job.result_json || {};
  const plan = job.plan_json || {};
  const previousWork = Boolean(plan.revision?.previous_request_id
    || plan.revision?.reason
    || result.last_teacher_review?.request_id
    || (Array.isArray(result.teacher_bridge_history) && result.teacher_bridge_history.length)
    || result.superseded_code_contract);
  const bridge = String(result.dev_bridge?.status || '').toUpperCase();
  const teacher = String(result.teacher_bridge?.status || '').toUpperCase();
  return previousWork
    && !['RUNNING','IN_PROGRESS','CLAIMED','READY_FOR_REVIEW'].includes(bridge)
    && !['WAITING_TEACHER','PENDING','REQUESTED'].includes(teacher);
}

// QUEUED is persistent metadata, not an execution lease, unless a Teacher
// or Bridge transport is demonstrably still active. The first inference call
// must follow an atomic QUEUED -> PLANNING claim.
export function isPassiveQueuedAutonomyJob(job) {
  return job?.requested_by === 'mel-autonomy'
    && String(job?.status || '').toUpperCase() === 'QUEUED'
    && !['RUNNING','IN_PROGRESS','CLAIMED','READY_FOR_REVIEW'].includes(
      String(job?.result_json?.dev_bridge?.status || '').toUpperCase())
    && !['WAITING_TEACHER','PENDING','REQUESTED'].includes(
      String(job?.result_json?.teacher_bridge?.status || '').toUpperCase());
}
export const PASSIVE_QUEUED_AUTONOMY_SQL = `(
  status='QUEUED'
  AND UPPER(COALESCE(json_extract(result_json,'$.dev_bridge.status'),'')) NOT IN
    ('RUNNING','IN_PROGRESS','CLAIMED','READY_FOR_REVIEW')
  AND UPPER(COALESCE(json_extract(result_json,'$.teacher_bridge.status'),'')) NOT IN
    ('WAITING_TEACHER','PENDING','REQUESTED')
)`;

export const SECOND_PASS_QUEUED_SQL = `(
  status='QUEUED'
  AND json_extract(result_json,'$.autonomy_queue_pass.passive')=1
  AND UPPER(COALESCE(json_extract(result_json,'$.dev_bridge.status'),'')) NOT IN
    ('RUNNING','IN_PROGRESS','CLAIMED','READY_FOR_REVIEW')
  AND UPPER(COALESCE(json_extract(result_json,'$.teacher_bridge.status'),'')) NOT IN
    ('WAITING_TEACHER','PENDING','REQUESTED')
)`;

// No D1 row is deleted: queue entries are resumed by an atomic CAS only once
// the ordinary first-pass roadmap is exhausted.
// One persisted mission owns the whole Council -> Teacher -> Bridge -> delivery
// lifecycle. Every executor and the activity feed use this same ordering.
export function singleFlightAutonomyMission(jobs = []) {
  return jobs.filter(job => job?.requested_by === 'mel-autonomy'
    && !['COMPLETED','CANCELLED','FAILED','DONE','DONE_VERIFIED','VERIFIED','ACCEPTED','WAITING_DEPENDENCY'].includes(String(job.status).toUpperCase())
    && !isRotatableProviderExhaustion(job) && !isPassiveQueuedAutonomyJob(job))
    .sort((a,b)=>Number(Boolean(a.result_json?.autonomy_deferral?.exhausted && typeof a.result_json.autonomy_deferral.context === 'string' && a.result_json.autonomy_deferral.context !== providerRetryContext(a)))
      - Number(Boolean(b.result_json?.autonomy_deferral?.exhausted && typeof b.result_json.autonomy_deferral.context === 'string' && b.result_json.autonomy_deferral.context !== providerRetryContext(b)))
      || Number(a.created_at||0)-Number(b.created_at||0)||String(a.id).localeCompare(String(b.id)))[0] || null;
}

// SQL equivalent used inside the atomic claim, not just a preflight read.
export const SINGLE_FLIGHT_AUTONOMY_JOB_SQL = `SELECT id FROM dev_jobs
  WHERE requested_by='mel-autonomy'
    AND status NOT IN ('COMPLETED','CANCELLED','FAILED','DONE','DONE_VERIFIED','VERIFIED','ACCEPTED','WAITING_DEPENDENCY')
    AND NOT COALESCE(${ROTATABLE_PROVIDER_EXHAUSTION_SQL},0)
    AND NOT COALESCE(${PASSIVE_QUEUED_AUTONOMY_SQL},0)
  ORDER BY CASE WHEN json_extract(result_json,'$.autonomy_deferral.exhausted')=1
    AND json_type(result_json,'$.autonomy_deferral.context') = 'text'
    AND json_extract(result_json,'$.autonomy_deferral.context') != json_array(
      candidate_branch,json_extract(result_json,'$.teacher_bridge.review.target_sha'),
      json_extract(result_json,'$.teacher_bridge.review.request_id'),
      json_extract(result_json,'$.implementation_proposal.candidate_sha'),
      json_extract(result_json,'$.implementation_proposal.teacher_request_id'))
    THEN 1 ELSE 0 END, created_at ASC, id ASC LIMIT 1`;

// QUEUED alone is not evidence that execution has begun.
export function activeAutonomyMission(jobs = []) {
  return singleFlightAutonomyMission(jobs.filter(job => String(job?.status || '').toUpperCase() !== 'QUEUED'));
}
