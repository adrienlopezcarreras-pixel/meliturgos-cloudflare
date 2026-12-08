// MAX2 may only enter the existing runtime with the Worker-installed budget
// wrapper. This guard never creates a meter, scheduler, lease or provider call.
export function assertMax2MeteredRuntimeBindings(env) {
  const fail = code => { throw Object.assign(new Error(code), { code }); };
  if (!env?.DB?.prepare) fail('MAX2_RUNTIME_DB_UNAVAILABLE');
  if (typeof env?.AI?.run !== 'function') fail('MAX2_RUNTIME_AI_UNAVAILABLE');
  const cloud = env.AI.__melLocalPc ? env.MEL_CLOUD_AI : env.AI;
  if (typeof cloud?.run !== 'function' || cloud.__melNeuronBudget !== true || cloud.__melTrackedCutover !== true) {
    fail('MAX2_RUNTIME_CLOUD_METER_UNVERIFIED');
  }
  // An alternate cloud binding must not silently bypass the shared meter.
  if (env.MEL_CLOUD_AI && env.MEL_CLOUD_AI !== cloud) {
    fail('MAX2_RUNTIME_CLOUD_BINDING_DIVERGED');
  }
  return env;
}
