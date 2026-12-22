// Adaptive local model selection for MAX2 autonomy.
// Selects among known local Ollama models according to mission complexity,
// available resources (CPU/profile) and observed performance.
// Fail-closed: returns no model when resources are not confirmed sufficient.
// Never authorizes cloud fallback, never grants execution, LOCAL_ONLY only.
import { LOCAL_PC_MODEL, LOCAL_PC_CODER_MODEL } from '../models/local-pc-model.js';

import { COMPANION_COMPUTE_PROFILES, isMax2Profile } from '../devices/companion-compute-admission.js';

// Conservative policy thresholds, not a statistical significance claim.
export const MAX2_ADAPTIVE_EVIDENCE_LIMITS = Object.freeze({
  minimumObservations: 5,
  rejectionRiskMargin: 0.25,
  minimumVerifiedSuccessLead: 3,
});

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

  const profileOk = isMax2Profile(profile) || profile === 'standard';
  // Standard is a legacy advisory alias; use the light floor for it.
  const limits = COMPANION_COMPUTE_PROFILES[profile === 'standard' ? 'light' : profile];
  const requiredRamMb = profileOk ? limits.ram_mb + 1024 : Infinity;
  // Retain the conservative historical CPU ceiling and reserve the
  // selected profile's budget below the admitted PC-priority limit.
  // Legacy advisory snapshots default to the stricter 70% limit.
  const cpuBudgetPercent = profileOk ? limits.cpu_percent : Infinity;
  const thresholdSupplied = Object.hasOwn(telemetry ?? {}, 'cpu_threshold_percent');
  const cpuThresholdPercent = thresholdSupplied ? telemetry.cpu_threshold_percent : 70;
  const thresholdOk = cpuThresholdPercent === 70 || cpuThresholdPercent === 80;
  const cpuOk = cpuFinite && cpu < 55 && thresholdOk &&
    cpu + cpuBudgetPercent < cpuThresholdPercent;
  // Companion admission already checks these observations. Recheck supplied
  // values here so stale or inconsistent snapshots cannot guide selection.
  const ramOk = !Object.hasOwn(telemetry ?? {}, 'free_ram_mb') ||
    (Number.isFinite(telemetry.free_ram_mb) && telemetry.free_ram_mb >= requiredRamMb);
  const idleOk = !Object.hasOwn(telemetry ?? {}, 'active_jobs') || telemetry.active_jobs === 0;
  const now = Date.now();
  const freshOk = !Object.hasOwn(telemetry ?? {}, 'observed_at') ||
    (Number.isFinite(telemetry.observed_at) && telemetry.observed_at <= now &&
      now - telemetry.observed_at <= 10000);
  const load = !cpuOk ? 'high' : cpu < 25 ? 'low' : 'medium';
  return Object.freeze({
    available: cpuOk && profileOk && ramOk && idleOk && freshOk,
    // Presence is not consent, VRAM capacity, or proof of GPU execution.
    gpuAvailable: typeof telemetry?.gpu_available === 'boolean' ? telemetry.gpu_available : null,
    gpuComputeProven: false,
    ramOk,
    requiredRamMb,
    cpuBudgetPercent,
    cpuThresholdPercent,
    thresholdOk,
    idleOk,
    freshOk,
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
  coderIssueStats = null,
  verifiedCoderSuccesses = null,
  eligibleModelIds = null,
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

  if (eligibleModelIds !== null) {
    candidates = candidates.filter(m => Array.isArray(eligibleModelIds) && eligibleModelIds.includes(m.id));
  }
  if (!candidates.length) return Object.freeze({
    ok: false, code: 'MAX2_ADAPTIVE_MODEL_NOT_PINNED', complexity, resources,
    localOnly: true, cloudFallbackAllowed: false, activationAuthorized: false,
  });
  let selected = candidates[0].id;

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

  // Only comparable validator observations can override the historical prior.
  // PARSED is not a functional success; this measures rejection risk only.
  if (wantedCap === 'CODE' && candidates.length > 1 && coderIssueStats instanceof Map) {
    const rate = id => {
      const s = coderIssueStats.get(id);
      return Number.isSafeInteger(s?.observations) && s.observations >= MAX2_ADAPTIVE_EVIDENCE_LIMITS.minimumObservations &&
        Number.isSafeInteger(s.rejections) && s.rejections >= 0 && s.rejections <= s.observations
        ? (s.rejections + 1) / (s.observations + 2) : null;
    };
    const baseline = rate(selected);
    if (baseline !== null) {
      for (const candidate of candidates) {
        const alternative = rate(candidate.id);
        // Unequal histories may be compared, but a tiny sample must not
        // override a much larger history solely on its smoothed point estimate.
        const baselineCount = coderIssueStats.get(selected)?.observations;
        const alternativeCount = coderIssueStats.get(candidate.id)?.observations;
        const comparableSize = Math.min(baselineCount, alternativeCount) * 2 >=
          Math.max(baselineCount, alternativeCount);
        if (alternative !== null && comparableSize &&
            baseline - alternative >= MAX2_ADAPTIVE_EVIDENCE_LIMITS.rejectionRiskMargin) selected = candidate.id;
      }
    }
  }

  // Verified successes are positive evidence, not a success rate. Use them
  // only as a tie-breaker when both models have comparable rejection risk.
  if (wantedCap === 'CODE' && candidates.length > 1 && verifiedCoderSuccesses instanceof Map && coderIssueStats instanceof Map) {
    const comparable = id => {
      const s = coderIssueStats.get(id);
      const n = verifiedCoderSuccesses.get(id) ?? 0;
      return Number.isSafeInteger(s?.observations) && s.observations >= MAX2_ADAPTIVE_EVIDENCE_LIMITS.minimumObservations &&
        Number.isSafeInteger(s.rejections) && s.rejections >= 0 && s.rejections <= s.observations &&
        Number.isSafeInteger(n) && n >= 0 && n <= s.observations - s.rejections
        ? { risk: (s.rejections + 1) / (s.observations + 2), n, observations: s.observations } : null;
    };
    const baseline = comparable(selected);
    if (baseline) for (const candidate of candidates) {
      const alternative = comparable(candidate.id);
      if (alternative && alternative.observations === baseline.observations &&
          alternative.risk <= baseline.risk && baseline.risk - alternative.risk < MAX2_ADAPTIVE_EVIDENCE_LIMITS.rejectionRiskMargin &&
          alternative.n >= baseline.n + MAX2_ADAPTIVE_EVIDENCE_LIMITS.minimumVerifiedSuccessLead &&
          // A fixed count lead becomes negligible as the sample grows.
          // Require a material lead in verified outcomes per observation too.
          (alternative.n - baseline.n) / baseline.observations >= MAX2_ADAPTIVE_EVIDENCE_LIMITS.rejectionRiskMargin) selected = candidate.id;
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

// Advisory only: resolve a recommendation against existing owner-pinned specs.
// Never rewrite a grant or manufacture a model digest.
export async function recommendPinnedAdaptiveModel({ readiness, modelSpecs, ...mission } = {}) {
  if (readiness?.ok !== true || readiness.execution_policy !== 'LOCAL_ONLY' || !Array.isArray(modelSpecs)) {
    return { ok: false, code: 'MAX2_ADAPTIVE_ADMISSION_REQUIRED', activationAuthorized: false };
  }
  // Canonical admission supplies a full snapshot. Reject partial snapshots
  // rather than treating missing observations as healthy. CPU-only legacy
  // advisory callers remain compatible until their contracts are migrated.
  const snapshot = readiness.adaptive_telemetry;
  const fields = ['free_ram_mb', 'active_jobs', 'observed_at', 'gpu_available'];
  if (fields.some(key => Object.hasOwn(snapshot ?? {}, key)) &&
      (!fields.every(key => Object.hasOwn(snapshot ?? {}, key)) ||
       typeof snapshot.gpu_available !== 'boolean')) {
    return { ok: false, code: 'MAX2_LOCAL_RESOURCES_INSUFFICIENT',
      localOnly: true, cloudFallbackAllowed: false, activationAuthorized: false };
  }
  const eligibleModelIds = KNOWN_LOCAL.map(m => m.id).filter(model =>
    modelSpecs.filter(spec => spec?.model === model && spec.deviceId === readiness.device_id &&
      typeof spec.modelDigest === 'string' && /^[a-f0-9]{64}$/.test(spec.modelDigest)).length === 1);
  const recommendation = await selectAdaptiveLocalModel({ ...mission, eligibleModelIds, telemetry: readiness.adaptive_telemetry, profile: readiness.profile });
  if (!recommendation.ok) return recommendation;
  const matches = modelSpecs.filter(spec => spec?.model === recommendation.model && spec.deviceId === readiness.device_id && typeof spec.modelDigest === 'string' && /^[a-f0-9]{64}$/.test(spec.modelDigest));
  if (matches.length !== 1) return { ok: false, code: 'MAX2_ADAPTIVE_MODEL_NOT_PINNED', activationAuthorized: false };
  return { ...recommendation, modelDigest: matches[0].modelDigest, deviceId: matches[0].deviceId };
}
