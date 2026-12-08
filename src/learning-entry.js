import app from './index.js';
import { applyLearnedRuntimeProfile, loadLearnedRuntimeProfile } from './learning/runtime-profile.js';

function learnedEnvironment(env) {
  if (!env?.AI || typeof env.AI.run !== 'function') return env;
  const base = env.AI;
  const fallbackMaxTokens = Math.max(512, Math.min(8192, Number(env.MEL_MAX_OUTPUT_TOKENS) || 4096));
  return {
    ...env,
    AI: {
      ...base,
      // Proxy metadata is not necessarily enumerable. Preserve only the
      // already-installed tracked entrypoint; its payload is exact-SHA bound
      // and must not be rewritten by learned inference preferences.
      ...(base.__melNeuronBudget===true?{__melNeuronBudget:true}:{}),
      ...(base.__melTrackedCutover===true?{__melTrackedCutover:true}:{}),
      ...(base.__melTrackedCutover===true&&typeof base.runMax2Tracked==='function'
        ?{runMax2Tracked:base.runMax2Tracked.bind(base)}:{}),
      async run(model, input = {}, ...rest) {
        const signal = rest[0]?.signal;
        signal?.throwIfAborted();
        let profile = null;
        try { profile = await loadLearnedRuntimeProfile(env); } catch {}
        signal?.throwIfAborted();
        const prepared = applyLearnedRuntimeProfile({ model, input, profile, fallbackMaxTokens });
        return base.run.call(base, prepared.model, prepared.payload, ...rest);
      },
    },
  };
}

export function withLearnedRuntime(env) { return learnedEnvironment(env); }

export default {
  async fetch(request, env, ctx) {
    return app.fetch(request, learnedEnvironment(env), ctx);
  },
  async scheduled(controller, env, ctx) {
    return app.scheduled(controller, learnedEnvironment(env), ctx);
  },
};
