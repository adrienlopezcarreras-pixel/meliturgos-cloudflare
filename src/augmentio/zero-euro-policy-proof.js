import { ZeroEuroGovernor } from './zero-euro-governor.js';
import { createDefaultAugmentioPool, workersAiRegistryEntries } from './default-pool.js';
import { withStoredZeroCostProofs, readWorkersPolicyEvidence } from './zero-cost-proof-store.js';
import { workersAiRuntimeZeroCostProvenance } from './workers-ai-zero-cost-proof.js';
import { isRetiredWorkersAIModel } from '../models/workers-ai-retirements.js';
import { requiresLocalInference } from './inference-policy.js';

async function policyCandidates(env) {
  if (env.MEL_AUTONOMY_ENGINE === 'MAX2_ONLY' || requiresLocalInference(env)) {
    const stored = await readWorkersPolicyEvidence(env.DB);
    if (!stored) return [];
    // Validate the actual registration policy without obtaining an AI
    // binding. Registry overrides and provider test fixtures are ineligible.
    return workersAiRegistryEntries()
      .filter(({ model, modelId }) => model.capabilities?.includes('CODE') && !isRetiredWorkersAIModel(modelId)
        && model.costProvenance == null && model.cost_provenance == null)
      .map(({ model, adapterId, modelId }) => ({
        id: adapterId, providerId: 'workers-ai', modelId, estimatedCost: model.cost ?? null,
        costProvenance: workersAiRuntimeZeroCostProvenance({ MEL_WORKERS_AI_ZERO_COST_PROOF_JSON: stored }, { adapterId, modelId }),
      }));
  }
  const current = await withStoredZeroCostProofs(env);
  return typeof current?.AI?.run === 'function' ? createDefaultAugmentioPool(current).list({ capability: 'CODE' }) : [];
}

// Prove governor behavior, not inference quality, billing or provider availability.
// The separate measured-neuron reservation remains mandatory for real calls.
// No model invocation, health request, fabricated positive authorization or write.
export async function verifyZeroEuroPolicy(env = {}) {
  const governor = new ZeroEuroGovernor();
  const authorized = (await policyCandidates(env))
    .filter(candidate => candidate.costProvenance?.source === 'cloudflare-workers-free-plan-short-lived-proof'
      && governor.allows(candidate));
  if (!authorized.length) throw Object.assign(new Error('ZERO_EURO_RUNTIME_PROOF_REQUIRED'), { code: 'ZERO_EURO_RUNTIME_PROOF_REQUIRED' });
  const candidate = authorized[0], proof = candidate.costProvenance;
  const reject = (changes, code) => [{ ...candidate, ...changes }, code];
  const cases = [
    reject({ costProvenance: null, cost_provenance: null }, 'ZERO_EURO_PROVENANCE_REQUIRED'),
    reject({ costProvenance: { ...proof, addedCost: null, added_cost: null } }, 'ZERO_EURO_ADDED_COST_UNKNOWN'),
    reject({ costProvenance: { ...proof, addedCost: 1 } }, 'ZERO_EURO_ADDED_COST_NOT_ZERO'),
    reject({ costProvenance: { ...proof, authorization: { ...proof.authorization, approved: false } } }, 'ZERO_EURO_AUTHORIZATION_REQUIRED'),
    reject({ estimatedCost: null, cost: null }, 'ZERO_EURO_COST_UNKNOWN'),
    reject({ estimatedCost: 1 }, 'ZERO_EURO_BUDGET_EXCEEDED'),
    reject({ id: candidate.id + '-identity-probe' }, 'ZERO_EURO_AUTHORIZATION_REQUIRED'),
  ];
  const failed = () => Object.assign(new Error('ZERO_EURO_RUNTIME_GUARD_FAILED'), { code: 'ZERO_EURO_RUNTIME_GUARD_FAILED' });
  for (const [blocked, expected] of cases) {
    const result = governor.evaluate(blocked);
    if (result.allowed !== false || result.code !== expected || governor.allows(blocked) !== false) throw failed();
    let denied = false;
    try { governor.assertAllowed(blocked); }
    catch (error) { if (error?.code !== expected) throw failed(); denied = true; }
    if (!denied) throw failed();
  }
  if (governor.evaluate(candidate).allowed !== true || !governor.allows(candidate)
    || governor.assertAllowed(candidate) !== true) throw failed();
  return { ok: true, negative_checks: cases.length, authorized_providers: authorized.length };
}
