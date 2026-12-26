function boundedGoal(value) {
  const goal = String(value || '').trim();
  if (!goal) throw Object.assign(new Error('DEVELOPMENT_GOAL_REQUIRED'), { code: 'DEVELOPMENT_GOAL_REQUIRED', status: 400 });
  if (goal.length > 4000) throw Object.assign(new Error('DEVELOPMENT_GOAL_TOO_LONG'), { code: 'DEVELOPMENT_GOAL_TOO_LONG', status: 400 });
  return goal;
}

// Council is retired. Preflight is a deterministic admission boundary; it
// neither calls a provider nor grants permission to generate code. The
// negative `council` receipt is retained solely for old readers.
function independentPreflight(goal, localOnly = false) {
  return {
    ok: false,
    stage: 'INDEPENDENT_AUTHORIZATION_REQUIRED',
    code: 'COUNCIL_REMOVED',
    removed: true,
    goal,
    ...(localOnly ? { execution_policy: 'LOCAL_ONLY', cloud_fallback_allowed: false } : {}),
    provider_invocation_attempted: false,
    development_allowed: false,
    code_inspection_allowed: true,
    code_generation_allowed: false,
    council: { ok: false, removed: true, code: 'COUNCIL_REMOVED' },
    next: 'COLLECT_INDEPENDENT_EVIDENCE_THEN_REQUERY_AUTHORIZATION',
  };
}

// A retired preflight is affirmative only about the absence of Council and
// the permission to inspect. It carries no authority to implement or release.
export function isRetiredLocalReviewPreflight(preflight) {
  return preflight?.stage === 'INDEPENDENT_AUTHORIZATION_REQUIRED' &&
    preflight.ok === false && preflight.removed === true &&
    preflight.code === 'COUNCIL_REMOVED' &&
    preflight.execution_policy === 'LOCAL_ONLY' &&
    preflight.provider_invocation_attempted === false &&
    preflight.cloud_fallback_allowed === false &&
    preflight.development_allowed === false &&
    preflight.code_inspection_allowed === true &&
    preflight.code_generation_allowed === false &&
    preflight.council?.ok === false &&
    preflight.council?.removed === true &&
    preflight.council?.code === 'COUNCIL_REMOVED' &&
    Object.keys(preflight.council).length === 3;
}

export async function prepareDevelopmentRequest({ goal, signal } = {}) {
  signal?.throwIfAborted();
  return independentPreflight(boundedGoal(goal));
}

export function prepareLocalDevelopmentRequest({ goal, signal } = {}) {
  signal?.throwIfAborted();
  return independentPreflight(boundedGoal(goal), true);
}

/** Inspection alone cannot authorize code generation. */
export function authorizeDevelopmentPlan(preflight, inspection) {
  if (!preflight || (preflight.stage !== 'AI_STATE_OF_PLAY_COMPLETE' && preflight.stage !== 'INDEPENDENT_AUTHORIZATION_REQUIRED') || preflight.code_inspection_allowed !== true) {
    throw Object.assign(new Error('AI_PREFLIGHT_REQUIRED'), { code: 'AI_PREFLIGHT_REQUIRED' });
  }
  if (!inspection || inspection.status !== 'COMPLETE' || !Array.isArray(inspection.evidence) || inspection.evidence.length === 0) {
    throw Object.assign(new Error('CODE_INSPECTION_REQUIRED'), { code: 'CODE_INSPECTION_REQUIRED' });
  }
  if (preflight.stage === 'INDEPENDENT_AUTHORIZATION_REQUIRED' || preflight.ok !== true) {
    throw Object.assign(new Error('INDEPENDENT_DEVELOPMENT_AUTHORIZATION_REQUIRED'), {
      code: 'INDEPENDENT_DEVELOPMENT_AUTHORIZATION_REQUIRED'
    });
  }
  if (preflight?.council?.degraded === true || preflight?.council?.status === 'DEGRADED') {
    throw Object.assign(new Error('TEACHER_REVIEW_REQUIRED_FOR_DEGRADED_COUNCIL'), {
      code: 'TEACHER_REVIEW_REQUIRED_FOR_DEGRADED_COUNCIL'
    });
  }
  throw Object.assign(new Error('INDEPENDENT_DEVELOPMENT_AUTHORIZATION_REQUIRED'), {
    code: 'INDEPENDENT_DEVELOPMENT_AUTHORIZATION_REQUIRED'
  });
}
