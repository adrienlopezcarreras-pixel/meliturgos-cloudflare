// Cloudflare's effective cutoff, including the HTTP 410 / 5028 model list.
// https://developers.cloudflare.com/changelog/post/2026-11-05-planned-model-deprecations/
// Historical tariffs, invoices and previous votes remain readable. Selection
// and invocation must also reject stale environment values and D1 rankings.
export const WORKERS_AI_RETIRED_20261120 = Object.freeze([
  '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b',
  '@cf/nvidia/nemotron-3-120b-a12b',
  '@cf/deepseek-ai/deepseek-v4-pro-0813',
  '@cf/deepseek-ai/deepseek-v4-flash-0731',
  '@cf/qwen/qwq-32b',
  '@cf/qwen/qwen3-30b-a3b-fp8',
  '@cf/moonshotai/kimi-k2.6',
  '@cf/moonshotai/kimi-k2.7-code',
  '@cf/zai-org/glm-5.2',
  '@cf/zai-org/glm-5.3-flash',
  '@cf/meta-llama/llama-2-7b-chat-hf-lora',
  '@cf/google/gemma-2b-it-lora',
  '@cf/google/gemma-7b-it-lora',
  '@cf/meta/llama-3.1-8b-instruct-fp8',
  '@cf/meta/llama-3.2-1b-instruct',
  '@cf/meta/llama-3.2-3b-instruct',
  '@cf/myshell-ai/melotts',
  '@cf/stabilityai/stable-diffusion-xl-base-1.0',
  '@cf/runwayml/stable-diffusion-v1-5-inpainting',
  '@cf/bytedance/stable-diffusion-xl-lightning',
  '@cf/lykon/dreamshaper-8-lcm',
  '@cf/openai/whisper-tiny-en',
  '@cf/llava-hf/llava-1.5-7b-hf',
  '@cf/google/embeddinggemma-300m',
]);
const retired = new Set(WORKERS_AI_RETIRED_20261120.map(id => id.toLowerCase()));
export function isRetiredWorkersAIModel(model) {
  return typeof model === 'string' && retired.has(model.trim().toLowerCase());
}
export function assertActiveWorkersAIModel(model) {
  if (isRetiredWorkersAIModel(model)) {
    const code = 'WORKERS_AI_MODEL_RETIRED';
    throw Object.assign(new Error(code), { code, status: 410 });
  }
}
