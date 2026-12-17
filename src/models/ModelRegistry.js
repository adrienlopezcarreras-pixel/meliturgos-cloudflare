import { isRetiredWorkersAIModel } from './workers-ai-retirements.js';
import { requireValue } from '../core/contracts.js';

export class ModelRegistry {
  constructor(models = []) {
    this.models = new Map();
    this.primaryByCapability = new Map();
    for (const model of models) this.register(model);
  }

  register(model) {
    requireValue(model?.id && Array.isArray(model.capabilities), 'INVALID_MODEL');
    const record = {
      provider: 'workers-ai',
      model_id: model.id,
      context: null,
      tools: false,
      vision: false,
      audio: false,
      structured: false,
      cost: null,
      latency: null,
      health: 'UNKNOWN',
      enabled: true,
      priority: 0,
      ...model,
      capabilities: [...model.capabilities],
    };
    if (isRetiredWorkersAIModel(record.id) || isRetiredWorkersAIModel(record.model_id)) {
      record.enabled = false;
      record.health = 'UNAVAILABLE';
    }
    this.models.set(model.id, structuredClone(record));
    return this.get(model.id);
  }

  get(id) { const model = this.models.get(id); return model ? structuredClone(model) : null; }
  list() { return [...this.models.values()].map(model => structuredClone(model)); }
  getAll() { return this.list(); }
  getCapabilities() { return [...new Set(this.list().flatMap(model => model.capabilities || []))].sort(); }
  update(id, patch = {}) { const model = this.get(id); requireValue(model, 'MODEL_NOT_FOUND', 404); return this.register({ ...model, ...patch, id }); }
  disable(id) { return this.update(id, { enabled: false }); }
  health(id) { return this.get(id)?.health || 'UNKNOWN'; }
  modelsByCapability(capability) { const wanted = String(capability || '').toUpperCase(); return this.list().filter(model => model.enabled && model.health !== 'UNAVAILABLE').filter(model => (model.capabilities || []).some(cap => String(cap).toUpperCase() === wanted)).sort((a, b) => (b.priority || 0) - (a.priority || 0)); }
  getByCapabilities(caps, limit = 10) { const wanted = (Array.isArray(caps) ? caps : [caps]).map(cap => String(cap).toUpperCase()); return this.list().filter(model => model.enabled && model.health !== 'UNAVAILABLE').filter(model => wanted.every(cap => (model.capabilities || []).some(value => String(value).toUpperCase() === cap))).sort((a, b) => (b.priority || 0) - (a.priority || 0)).slice(0, limit); }
  setPrimary(capability, modelId) { const model = this.get(modelId); requireValue(model, 'MODEL_NOT_FOUND', 404); const wanted = String(capability || '').toUpperCase(); requireValue((model.capabilities || []).some(cap => String(cap).toUpperCase() === wanted), 'MODEL_CAPABILITY_MISMATCH', 409); this.primaryByCapability.set(wanted, modelId); return model; }
  getBestByCapability(capability) { const wanted = String(capability || '').toUpperCase(); const primaryId = this.primaryByCapability.get(wanted); if (primaryId) { const primary = this.get(primaryId); if (primary?.enabled && primary.health !== 'UNAVAILABLE') return primary; } return this.modelsByCapability(wanted)[0] || null; }
  getFallbackChain(primaryId, limit = 2) { const primary = this.get(primaryId); const capabilitySet = new Set((primary?.capabilities || []).map(cap => String(cap).toUpperCase())); const candidates = this.list().filter(model => model.id !== primaryId && model.enabled && model.health !== 'UNAVAILABLE').map(model => ({ model, overlap: (model.capabilities || []).reduce((score, cap) => score + (capabilitySet.has(String(cap).toUpperCase()) ? 1 : 0), 0) })).sort((a, b) => b.overlap - a.overlap || (b.model.priority || 0) - (a.model.priority || 0)).map(entry => entry.model); return candidates.slice(0, Math.max(0, Number(limit) || 0)); }
  size() { return this.models.size; }
}

// Configured IDs only. Availability deliberately remains UNKNOWN until a real successful call.
export const standardRegistry = new ModelRegistry([
  // Registry labels and cost=0 are configuration, never authorization.
  // Mentor prefers the owner's eligible TOP_MODELS with CODE capability;
  // CODE_SPECIALIST/CODE_LARGE remain classifications, not an extra gate
  // excluding a configured top fallback. Ordinary generation tries coders
  // sequentially; difficult repairs retain the independent code Council.
  // Every actual call still requires fresh zero-cost provenance, so a model
  // needing a paid plan cannot become free merely by appearing here.
  { id: '@cf/qwen/qwen2.5-coder-32b-instruct', capabilities: ['CODE_SPECIALIST'], priority: 60, cost: 0 },
  { id: '@cf/openai/gpt-oss-120b', capabilities: ['GENERAL', 'REASONING', 'CODE', 'CODE_SPECIALIST', 'CODE_LARGE', 'FALLBACK'], priority: 50, cost: 0 },
  { id: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', capabilities: ['GENERAL', 'REASONING', 'CODE', 'FALLBACK'], priority: 40, cost: 0 },
  { id: '@cf/google/gemma-4-26b-a4b-it', capabilities: ['GENERAL', 'REASONING', 'VISION', 'CODE', 'FALLBACK'], priority: 35, cost: 0 },
  { id: '@cf/zai-org/glm-4.7-flash', capabilities: ['GENERAL', 'FAST', 'STEERABLE', 'CODE', 'FALLBACK'], priority: 25, cost: 0 },
  { id: 'ninjachat-default', provider: 'ninjachat', model_id: 'ninjachat-default', capabilities: ['GENERAL', 'REASONING', 'STEERABLE', 'FALLBACK'], priority: -100, cost: null, health: 'UNKNOWN', enabled: true, role_general: true, role_reasoning: true, role_steerable: true, fallback_final: true },
]);

// Owner decision 01/11: Council and mentor call only MEL's top models, never
// the weaker free ones that lose rounds and neurons. This list is MEL's
// evolvable choice: a measured, verified better model (MEL-AUDIT-06 then
// MEL-FOUNDER-03) replaces one here. MEL_TOP_MODELS (comma list) overrides it.
export const TOP_MODELS = Object.freeze(['@cf/openai/gpt-oss-120b', '@cf/meta/llama-3.3-70b-instruct-fp8-fast']);
export function topModelIds(env = {}) {
  const configured = String(env?.MEL_TOP_MODELS || '').split(',').map(value => value.trim()).filter(Boolean);
  return configured.length ? configured.filter(id => !isRetiredWorkersAIModel(id)) : [...TOP_MODELS];
}
/** Keep only top models, in top order; fall back to all when fewer than `min` remain. */
export function preferTopModels(providers = [], env = {}, { min = 1, idOf = provider => provider?.modelId || provider?.id } = {}) {
  const top = topModelIds(env);
  const available = providers.filter(provider => !isRetiredWorkersAIModel(idOf(provider)));
  const chosen = top.map(id => available.find(provider => idOf(provider) === id || provider?.id === id)).filter(Boolean);
  return chosen.length >= min ? chosen : available;
}
