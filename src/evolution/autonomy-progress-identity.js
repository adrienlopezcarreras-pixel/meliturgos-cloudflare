// Read-only diagnostics: never turn an external provider wait into a runnable job.
export function providerWaitProgressIdentity(job, externalProgress) {
  const direct = typeof job?.id === 'string' && job.id.trim() ? job.id : null;
  const deferred = typeof externalProgress?.job_id === 'string' && externalProgress.job_id.trim()
    ? externalProgress.job_id : null;
  const retryAfter = externalProgress?.retry_after;
  const reason = externalProgress?.reason;
  const phase = externalProgress?.phase;
  const attempts = externalProgress?.attempts;
  const maxAttempts = externalProgress?.max_attempts;
  return {
    job_id: direct || deferred,
    ...(typeof reason === 'string' && reason.trim() ? { provider_wait_reason: reason } : {}),
    ...(typeof retryAfter === 'number' && Number.isFinite(retryAfter) && retryAfter > 0
      ? { provider_retry_after: retryAfter } : {}),
    ...(['implementation', 'bridge', 'council'].includes(phase)
      ? { provider_wait_phase: phase } : {}),
    ...(Number.isSafeInteger(attempts) && attempts >= 0
      ? { provider_wait_attempts: attempts } : {}),
    ...(Number.isSafeInteger(maxAttempts) && maxAttempts > 0
      ? { provider_wait_max_attempts: maxAttempts } : {}),
  };
}

// Only bounded, typed wait metadata may cross the authenticated bootstrap
// boundary. A transport diagnostic must not expose arbitrary provider text
// or turn an absent retry into an executable instruction.
const RESOURCE_ADMISSION_REASONS = new Set([
  'AI_BUDGET_EXHAUSTED', 'AI_DAILY_NEURON_BUDGET_EXHAUSTED', 'LOCAL_COMPUTE_DISABLED',
]);
const SAFE_PROVIDER_WAIT_REASONS = new Set([
  'PROVIDER_EXHAUSTED_CONTEXT_REQUIRED', 'PROVIDER_RETRY_COOLDOWN',
  ...RESOURCE_ADMISSION_REASONS,
  'WORKERS_AI_BINDING_UNAVAILABLE', 'NO_ZERO_COST_PROVIDER_AVAILABLE',
  'MENTOR_NO_ZERO_COST_CODE_PROVIDER', 'NO_ELIGIBLE_PROVIDER', 'MODEL_UNAVAILABLE',
  'ALL_PROVIDERS_FAILED', 'MENTOR_PROVIDER_TIMEOUT', 'MENTOR_NO_VALID_CODE_PROPOSAL',
  'MENTOR_JSON_INVALID', 'MENTOR_JSON_REQUIRED', 'CODE_INSPECTION_TIMEOUT',
  'COUNCIL_UNAVAILABLE', 'COUNCIL_INSUFFICIENT_RESPONSES',
  'COUNCIL_PROVIDER_COOLDOWN_PENDING', 'COUNCIL_REVIEW_DEADLINE',
  'COUNCIL_NOT_ENOUGH_ZERO_COST_PROVIDERS', 'COUNCIL_NOT_ENOUGH_MEMBERS',
  'COUNCIL_REQUIRED_ROLE_RESPONSES_MISSING', 'COUNCIL_MEL_SYNTHESIS_REQUIRED',
  'COUNCIL_PROVIDER_NOT_FOUND',
]);

export function providerWaitProofFields(progress) {
  if (progress?.waiting_external !== true) return {};
  // Runtime resource admission emits block_reason without provider metadata.
  // It is authoritative over any stale transport retry fields.
  if (RESOURCE_ADMISSION_REASONS.has(progress.block_reason)) {
    return { provider_wait_reason: progress.block_reason };
  }
  const reason = progress.provider_wait_reason;
  if (RESOURCE_ADMISSION_REASONS.has(reason)) return { provider_wait_reason: reason };
  const { job_id: ignored, ...fields } = providerWaitProgressIdentity(null, {
    reason: SAFE_PROVIDER_WAIT_REASONS.has(reason) ? reason : null,
    retry_after: Number.isSafeInteger(progress.provider_retry_after) ? progress.provider_retry_after : null,
    phase: progress.provider_wait_phase,
    attempts: progress.provider_wait_attempts,
    max_attempts: progress.provider_wait_max_attempts,
  });
  return fields;
}

// The Actions transport recognizes one canonical retry state. Keep the
// original Council failure in provider_wait_reason for diagnosis, while the
// core/UI retains its original block_reason. This does not grant attempts.
export function providerWaitBlockReason(progress) {
  const block = progress?.block_reason || null;
  const proof = providerWaitProofFields(progress);
  if (progress?.waiting_external === true && proof.provider_wait_phase === 'council'
    && typeof progress?.job_id === 'string' && progress.job_id.trim()
    && proof.provider_wait_reason === block
    && Number.isSafeInteger(proof.provider_retry_after)
    && Number.isSafeInteger(proof.provider_wait_attempts) && proof.provider_wait_attempts > 0
    && Number.isSafeInteger(proof.provider_wait_max_attempts)
    && proof.provider_wait_attempts < proof.provider_wait_max_attempts) {
    return 'DEFERRED_PROVIDER_RETRY_PENDING';
  }
  return block;
}
