function builtWorker() {
  return typeof MEL_DEPLOYED_GIT_SHA !== 'undefined';
}

export const MAX2_RETIRED = 'MAX2_RETIRED';

export function max2ProductionRetired(env) {
  return env?.MEL_AUTONOMY_ENGINE !== 'MAX3_ONLY' &&
    (env?.MEL_MAX2_RETIRED === 'true' || builtWorker());
}

// The production retirement predicate gates the generic runtime before MAX3.
// Legacy operations must also remain retired when MAX3 is explicitly selected.
export function max2LegacyExecutionRetired(env) {
  return env?.MEL_AUTONOMY_ENGINE === 'MAX3_ONLY' || max2ProductionRetired(env);
}
