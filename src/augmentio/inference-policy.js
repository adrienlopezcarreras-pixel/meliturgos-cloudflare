// LOCAL_ONLY is a veto, never an authorization. Retired Council purposes
// remain recognizable solely to reject stale callers before any inference.
const RETIRED_COUNCIL_PURPOSES = new Set([
  'model-council-independent-critique',
  'model-council-synthesis',
  'state-of-play-before-development',
  'mel-council-synthesis',
  'mel-council-review',
]);

export function assertInferencePurposeAllowed(context) {
  const purpose = String(context?.purpose || '').trim().toLowerCase();
  if (RETIRED_COUNCIL_PURPOSES.has(purpose)) {
    throw Object.assign(new Error('COUNCIL_REMOVED'), { code:'COUNCIL_REMOVED', status:410 });
  }
}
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
  assertInferencePurposeAllowed(context);
  if (requiresLocalInference(env, context)) denyRemoteInference();
}
