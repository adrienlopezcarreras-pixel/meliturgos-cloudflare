export const ZERO_EURO_POLICY = 'MEL_ZERO_EURO_V1';

function clean(value) {
  return typeof value === 'string' ? value.trim() : '';
}

// Keep configuration parsing and runtime authorization on the same rules.
// Number(false), Number([]) and even Number('1e-500') all yield zero.
export function finiteCost(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return null;
  const parsed = Number(text);
  if (parsed === 0 && /[1-9]/.test(text.split(/[eE]/, 1)[0])) return null;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function declaredCost(primary, alias) {
  const amount = finiteCost(primary ?? alias);
  if (primary != null && alias != null && finiteCost(alias) !== amount) return null;
  return amount;
}

export class ZeroEuroGovernor {
  constructor() {
    // This governor is intentionally zero-euro only. Its budget cannot be
    // widened through caller configuration.
    this.maxCost = 0;
    this.policy = ZERO_EURO_POLICY;
  }

  hasVerifiedZeroCostProvenance(candidate = {}) {
    const provenance = candidate.costProvenance ?? candidate.cost_provenance;
    if (!provenance || typeof provenance !== 'object' || Array.isArray(provenance)) return false;
    if (provenance.verified !== true) return false;
    if (!clean(provenance.source)) return false;

    const addedCost = declaredCost(provenance.addedCost, provenance.added_cost);
    if (addedCost !== 0) return false;

    // Verification is evidence; authorization is a separate local policy gate.
    // The approval must be explicit and bound to the exact adapter identity so
    // a zero-cost proof cannot be copied to another provider/model accidentally.
    const authorization = provenance.authorization;
    if (!authorization || typeof authorization !== 'object' || Array.isArray(authorization)) return false;
    if (authorization.approved !== true || clean(authorization.policy) !== this.policy) return false;
    if (!clean(authorization.authority)) return false;

    const adapterId = clean(candidate.id);
    if (!adapterId || clean(authorization.adapter_id) !== adapterId) return false;

    const providerId = clean(candidate.providerId ?? candidate.provider_id);
    if (providerId && clean(authorization.provider) !== providerId) return false;

    const modelId = clean(candidate.modelId ?? candidate.model_id);
    if (modelId && clean(authorization.model) !== modelId) return false;

    return true;
  }

  evaluate(candidate = {}) {
    const provenance = candidate.costProvenance ?? candidate.cost_provenance;
    if (!provenance || typeof provenance !== 'object' || Array.isArray(provenance) || provenance.verified !== true || !clean(provenance.source)) {
      return { allowed: false, code: 'ZERO_EURO_PROVENANCE_REQUIRED' };
    }

    const addedCost = declaredCost(provenance.addedCost, provenance.added_cost);
    if (addedCost === null) return { allowed: false, code: 'ZERO_EURO_ADDED_COST_UNKNOWN' };
    if (addedCost !== 0) return { allowed: false, code: 'ZERO_EURO_ADDED_COST_NOT_ZERO' };

    if (!this.hasVerifiedZeroCostProvenance(candidate)) {
      return { allowed: false, code: 'ZERO_EURO_AUTHORIZATION_REQUIRED' };
    }

    const estimatedCost = declaredCost(candidate.estimatedCost, candidate.cost);
    if (estimatedCost === null) return { allowed: false, code: 'ZERO_EURO_COST_UNKNOWN' };
    if (estimatedCost > this.maxCost) return { allowed: false, code: 'ZERO_EURO_BUDGET_EXCEEDED' };

    return { allowed: true, code: 'ZERO_EURO_ALLOWED', estimated_cost: estimatedCost };
  }

  allows(candidate = {}) {
    return this.evaluate(candidate).allowed === true;
  }

  assertAllowed(candidate = {}) {
    const evaluation = this.evaluate(candidate);
    if (!evaluation.allowed) {
      const error = new Error(evaluation.code);
      error.code = evaluation.code;
      throw error;
    }
    return true;
  }
}
