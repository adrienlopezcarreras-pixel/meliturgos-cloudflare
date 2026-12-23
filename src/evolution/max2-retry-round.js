export const MAX_MAX2_GENERATION_RECOVERIES = 101;

export function isMax2RetryRound(job) {
  const result = job?.result_json, pass = result?.autonomy_queue_pass;
  const field = pass?.recovery === 'plan' ? 'max2_plan_recovery'
    : pass?.recovery === 'code' ? 'max2_code_recovery' : null;
  const recovery = field && result[field];
  const prefix = pass?.recovery === 'plan' ? 'max2-rejected-plan:' : 'max2-incomplete-code:';
  return Boolean(pass?.schema === 'mel.max2.retry-round/v1' &&
    typeof pass.passive === 'boolean' && pass.previous_status === 'TEACHER_APPROVED' &&
    Number.isSafeInteger(pass.deferred_at) && pass.deferred_at > 0 &&
    Number.isSafeInteger(pass.round) && pass.round >= 3 && pass.round <= 2 * MAX_MAX2_GENERATION_RECOVERIES + 1 &&
    Number.isSafeInteger(pass.attempt) && pass.attempt >= 2 && pass.attempt <= MAX_MAX2_GENERATION_RECOVERIES && pass.attempt <= pass.round &&
    recovery?.attempt === pass.attempt && pass.archive === recovery.archive &&
    typeof pass.archive === 'string' && pass.archive.startsWith(prefix) &&
    /^[a-f0-9]{64}$/.test(pass.archive.slice(prefix.length)));
}

export function isMax2RecoverableRound(job) {
  const pass = job?.result_json?.autonomy_queue_pass;
  const recovery = pass?.recovery === 'plan' ? job.result_json.max2_plan_recovery : job?.result_json?.max2_code_recovery;
  return isMax2RetryRound(job) && (recovery.exhausted === undefined || recovery.exhausted === false);
}

export function isResumableMax2Round(job) {
  return job?.result_json?.autonomy_queue_pass?.round === 2 || isMax2RecoverableRound(job);
}
