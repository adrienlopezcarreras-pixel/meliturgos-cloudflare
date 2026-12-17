import { assertActiveWorkersAIModel } from '../models/workers-ai-retirements.js';
import { harmonyFinal, responsesText } from '../models/visible-output.js';
import { requiresLocalInference, assertRemoteInferenceAllowed } from './inference-policy.js';
export { harmonyFinal };
import { ProviderAdapter } from './provider-adapter.js';

function normalizeMessages(input, context = {}) {
  if (Array.isArray(input)) return input;
  const messages = [];
  if (context.system) messages.push({ role: 'system', content: String(context.system) });
  messages.push({ role: 'user', content: typeof input === 'string' ? input : JSON.stringify(input) });
  return messages;
}

function extractText(result) {
  if (typeof result === 'string') return harmonyFinal(result);
  // Some Workers AI models (llama-3.3-70b) return a JSON answer already
  // parsed; String(object) gave "[object Object]" and lost every proposal.
  // Prefer explicit visible output. An empty legacy response must not hide it.
  for (const value of [responsesText(result), result?.response, result?.text,
    result?.result?.response, result?.choices?.[0]?.message?.content]) {
    const text = value && typeof value === 'object' ? JSON.stringify(value) : value;
    if (typeof text !== 'string') continue;
    const final = harmonyFinal(text);
    if (final.trim()) return final;
  }
  return null;
}

function boundedNumber(value, min, max) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : null;
}

const COUNCIL_NON_REASONING_MODELS = new Set([
  '@cf/google/gemma-4-26b-a4b-it',
  '@cf/zai-org/glm-4.7-flash',
]);

const RESERVED_COUNCIL_PURPOSES = new Set([
  'model-council-independent-critique',
  'model-council-synthesis',
  'state-of-play-before-development',
  'mel-council-synthesis',
]);
// The approved implementation planner also requires distinct model attempts.
// Do not turn two cloud-labelled requests into one slow local model.
const RESERVED_PLANNER_PURPOSES = new Set([
  'MEL_APPROVED_IMPLEMENTATION_PLAN',
  'MEL_APPROVED_IMPLEMENTATION_PLAN_REPAIR',
]);
const NON_REASONING_PURPOSES = new Set([
  ...RESERVED_COUNCIL_PURPOSES,
  ...RESERVED_PLANNER_PURPOSES,
  'mel-autonomous-development',
  'mel-autonomous-development-structured-repair',
  'fides-public-chat',
]);

function inferenceOptions(context = {}, modelId = '') {
  const settings = context?.inference_settings && typeof context.inference_settings === 'object'
    ? context.inference_settings
    : null;
  const out = {};
  const purpose = String(context?.purpose || '').trim();
  // A visitor must never be routed to the owner's private PC. The meter
  // consumes this marker before any provider call and still applies its cap.
  if (RESERVED_COUNCIL_PURPOSES.has(purpose) || RESERVED_PLANNER_PURPOSES.has(purpose)
      || purpose === 'fides-public-chat') out.neuron_reserve = true;
  if (settings) {
    const temperature = boundedNumber(settings.temperature, 0, 5);
    const topP = boundedNumber(settings.top_p, 0.001, 1);
    const maxTokens = boundedNumber(settings.max_tokens, 1, 8192);
    if (temperature != null) out.temperature = temperature;
    if (topP != null) out.top_p = topP;
    if (maxTokens != null) out.max_tokens = Math.round(maxTokens);
  }
  // Cloudflare documents enable_thinking=false for Gemma 4 and GLM 4.7.
  // Council probes and Mentor code proposals need the visible answer, not a
  // reasoning trace that leaves response empty. Ordinary chat is unchanged.
  if (
    NON_REASONING_PURPOSES.has(String(context?.purpose || '').trim())
    && COUNCIL_NON_REASONING_MODELS.has(String(modelId || '').trim())
  ) {
    out.chat_template_kwargs = { enable_thinking: false };
  }
  // Only an already validated/activated adapter identifier may be supplied by
  // the caller. This adapter never trains, uploads or promotes a LoRA itself.
  const lora = String(context?.lora || '').trim();
  if (lora && /^[A-Za-z0-9@._:/+\-]{1,240}$/.test(lora)) out.lora = lora;
  return out;
}

export function createWorkersAIAdapter({
  env,
  modelId,
  id = `workers-ai:${modelId}`,
  capabilities = ['GENERAL'],
  priority = 0,
  estimatedCost = null,
  costProvenance = null,
  concurrency = 2,
} = {}) {
  if (!modelId) throw new TypeError('WORKERS_AI_MODEL_REQUIRED');
  assertActiveWorkersAIModel(modelId);
  if (!env?.AI || typeof env.AI.run !== 'function') throw new TypeError('WORKERS_AI_BINDING_UNAVAILABLE');

  return new ProviderAdapter({
    id,
    providerId: 'workers-ai',
    modelId,
    capabilities,
    priority,
    estimatedCost,
    costProvenance,
    concurrency,
    authRequired: false,
    terms: 'Cloudflare Workers AI binding; availability and quota depend on configured account/binding.',
    healthCheck: async () => (!requiresLocalInference(env) && typeof env?.AI?.run === 'function' ? 'HEALTHY' : 'UNAVAILABLE'),
    quotaSnapshot: async () => ({ known: false, source: 'workers-ai-binding', note: 'Runtime binding does not expose an authoritative remaining quota snapshot here.' }),
    invoke: async ({ input, context = {}, signal } = {}) => {
      if (signal?.aborted) throw Object.assign(new Error('PROVIDER_ABORTED'), { code: 'PROVIDER_ABORTED' });
      assertRemoteInferenceAllowed(env, context);
      const guest = String(context?.purpose || '').trim() === 'fides-public-chat';
      if (guest && (env.AI.__melLocalPc === true || env.MEL_INFERENCE === 'local-pc')) {
        const code = 'FIDES_LOCAL_SUBSTITUTE_REFUSED';
        throw Object.assign(new Error(code), { code });
      }
      const messages = normalizeMessages(input, context);
      const options = inferenceOptions(context, modelId);
      signal?.throwIfAborted();
      const result = await env.AI.run(modelId, { messages, ...options }, signal ? { signal } : undefined);
      signal?.throwIfAborted();
      assertRemoteInferenceAllowed(env, context);
      const local = result?.local === true || result?.provider === 'local-pc' || String(result?.model || '').startsWith('pc:');
      if (options.neuron_reserve === true && local) {
        const code = guest ? 'FIDES_LOCAL_SUBSTITUTE_REFUSED'
          : RESERVED_PLANNER_PURPOSES.has(String(context?.purpose || '').trim())
            ? 'PLANNER_LOCAL_SUBSTITUTE_REFUSED' : 'COUNCIL_LOCAL_SUBSTITUTE_REFUSED';
        throw Object.assign(new Error(code), { code });
      }
      const text = extractText(result);
      if (!text || !String(text).trim()) {
        const error = new Error('EMPTY_WORKERS_AI_RESPONSE');
        error.code = 'EMPTY_WORKERS_AI_RESPONSE';
        throw error;
      }
      return {
        text: String(text).trim(),
        provenance: {
          provider: local ? 'local-pc' : 'workers-ai',
          model: local ? String(result?.model || 'local-pc') : modelId,
          inference_settings_applied: Object.keys(options).filter((key) => key !== 'lora'),
          lora_applied: Boolean(options.lora),
          lora: options.lora || null,
        },
        raw: result,
      };
    },
  });
}

export { inferenceOptions, extractText as extractWorkersAIText };
