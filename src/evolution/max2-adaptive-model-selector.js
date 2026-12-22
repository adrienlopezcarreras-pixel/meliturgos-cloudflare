// Adaptive local model selection for MAX2 autonomy.
// Selects among known local Ollama models according to mission complexity,
// available resources (CPU/profile) and observed performance.
// Fail-closed: returns no model when resources are not confirmed sufficient.
// Never authorizes cloud fallback, never grants execution, LOCAL_ONLY only.
import { LOCAL_PC_MODEL, LOCAL_PC_CODER_MODEL } from '../models/local-pc-model.js';

const KNOWN_LOCAL = Object.freeze([
  { id: LOCAL_PC_MODEL, caps: ['GENERAL', 'REASONING'], demand: 1 },
  { id: LOCAL_PC_CODER_MODEL, caps: ['CODE'], demand: 1 },
]);

export function estimateMissionComplexity(messages = [], phase = 'PLAN') {
  const text = (Array.isArray(messages) ? messages : [])
    .map(m => (typeof m?.content === 'string' ? m.content : ''))
    .join('\n');
  const length = text.length;
  const codeSignals = /\b(function\s|class\s|import\s|export\s|```|diff\b|patch\b|src\/)/i.test(text);
  const reasoningSignals = /\b(why|how|reason|explain|analyse|démontr|pourquoi)/i.test(text);
  if (phase === 'IMPLEMENT' || codeSignals) {
    if (length > 1200) return 'high';
    if (length > 400 || reasoningSignals) return 'medium';
    return 'low';
  }
  if (length > 1800 || (reasoningSignals && length > 900)) return 'high';
  if (reasoningSignals || length > 700) return 'medium';
  return 'low';
}

export function assessLocalResources(telemetry = {}, profile = 'light') {
  const rawCpu = telemetry?.cpu_percent;
  const cpu = typeof rawCpu === 'number' ? rawCpu : NaN;
  const cpuFinite = Number.isFinite(cpu) && cpu >= 0;
  const cpuOk = cpuFinite && cpu < 55;
  const profileOk = profile === 'light' || profile === 'standard';
  const load = !cpuOk ? 'high' : cpu < 25 ? 'low' : 'medium';
  return Object.freeze({
    available: cpuOk && profileOk,
    cpuOk,
    profileOk,
    load,
    cpu,
    profile,
  });
}

export async function selectAdaptiveLocalModel({
  messages = [],
  phase = 'PLAN',
  telemetry = {},
  profile = 'light',
  performanceStore = null,
  task = null,
} = {}) {
  const complexity = estimateMissionComplexity(messages, phase);
  const resources = assessLocalResources(telemetry, profile);
  if (!resources.available) {
    return Object.freeze({
      ok: false,
      code: 'MAX2_LOCAL_RESOURCES_INSUFFICIENT',
      complexity,
      resources,
      localOnly: true,
      cloudFallbackAllowed: false,
    });
  }

  const wantedCap = (phase === 'IMPLEMENT' || /\b(code|implement|patch|coder)/i.test(String(task || '')))
    ? 'CODE'
    : 'GENERAL';
  // Both local models can handle code; prefer the specialist by default.
  let candidates = KNOWN_LOCAL.filter(m => m.caps.includes(wantedCap));
  if (wantedCap === 'CODE') {
    candidates = [...candidates, ...KNOWN_LOCAL.filter(m => m.caps.includes('GENERAL'))];
  }
  if (resources.load !== 'low' && complexity !== 'high') {
    candidates = candidates.filter(m => m.id !== LOCAL_PC_CODER_MODEL);
  }

  let selected = candidates[0]?.id || LOCAL_PC_MODEL;

  // Prefer measured performance when the store can rank.
  if (performanceStore && typeof performanceStore.rank === 'function' && candidates.length > 1) {
    try {
      const ranked = await performanceStore.rank(
        candidates.map(c => ({ id: c.id, cost: 0, priority: 0 })),
        wantedCap,
      );
      if (Array.isArray(ranked)) {
        const eligible = ranked.find(entry => candidates.some(candidate => candidate.id === entry?.id));
        if (eligible) selected = eligible.id;
      }
    } catch {
      // Keep static preference on store failure.
    }
  }

  // Under medium/high load, avoid the coder model for non-high complexity
  // to leave headroom; still allow it for high-complexity IMPLEMENT.
  if (resources.load !== 'low' && complexity !== 'high' && selected === LOCAL_PC_CODER_MODEL) {
    selected = LOCAL_PC_MODEL;
  }

  return Object.freeze({
    ok: true,
    model: selected,
    complexity,
    resources,
    capability: wantedCap,
    localOnly: true,
    cloudFallbackAllowed: false,
    activationAuthorized: false,
  });
}
