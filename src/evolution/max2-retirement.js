function builtWorker() {
  return typeof MEL_DEPLOYED_GIT_SHA !== 'undefined';
}

export const MAX2_RETIRED = 'MAX2_RETIRED';

export function max2ProductionRetired(env) {
  return env?.MEL_AUTONOMY_ENGINE !== 'MAX3_ONLY' &&
    (env?.MEL_MAX2_RETIRED === 'true' || builtWorker());
}
