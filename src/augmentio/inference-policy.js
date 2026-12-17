// LOCAL_ONLY is a veto, never an authorization. The legacy hybrid PC wrapper
// has a separate, metered Council path and does not by itself grant a vote.
export function requiresLocalInference(env, context) {
  return env?.MEL_INFERENCE === 'LOCAL_ONLY'
    || context?.execution_policy === 'LOCAL_ONLY'
    || context?.executionPolicy === 'LOCAL_ONLY'
    || context?.localOnly === true;
}

export function denyRemoteInference() {
  const code = 'LOCAL_ONLY_CLOUD_INFERENCE_DENIED';
  throw Object.assign(new Error(code), { code, status:409 });
}

export function assertRemoteInferenceAllowed(env, context) {
  if (requiresLocalInference(env, context)) denyRemoteInference();
}
