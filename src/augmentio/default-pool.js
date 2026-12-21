import { withStoredZeroCostProofs } from './zero-cost-proof-store.js';
import { requiresLocalInference } from './inference-policy.js';
import { ProviderPool } from './provider-pool.js';
import { createWorkersAIAdapter } from './workers-ai-adapter.js';
import { ZERO_EURO_POLICY } from './zero-euro-governor.js';
import { standardRegistry } from '../models/ModelRegistry.js';
import { workersAiRuntimeZeroCostProvenance } from './workers-ai-zero-cost-proof.js';
import { createHttpChatAdapter, parseHttpChatProviderDescriptors } from './http-chat-adapter.js';

function testOnlyVerifiedFreeProvenance({ adapterId, modelId }) {
  // CI/unit tests use mocked providers and make no external billable calls.
  // Keep this proof impossible to activate from the Cloudflare Worker env:
  // it is read only from the local Node process that runs the test suite.
  if (typeof process === 'undefined' || process?.env?.MEL_TEST_VERIFIED_ZERO_COST_PROVIDERS !== '1') return null;
  return {
    verified: true,
    addedCost: 0,
    source: 'node-test-fixture-no-external-billing',
    authorization: {
      approved: true,
      policy: ZERO_EURO_POLICY,
      authority: 'mel-node-test-runner',
      adapter_id: adapterId,
      provider: 'workers-ai',
      model: modelId,
    },
  };
}

function runtimeProof(env, adapterId, modelId) {
  return workersAiRuntimeZeroCostProvenance(env, { adapterId, modelId })
    ?? testOnlyVerifiedFreeProvenance({ adapterId, modelId });
}

// One D1 read per pool refresh. Only the original runtime-backed Workers AI
// adapters participate. Explicit registry grants and external adapters retain
// their own independent authorization. A late read cannot undo a newer one.
class RuntimeProviderPool extends ProviderPool {
  #generation = 0;
  #env;
  #bindings;
  constructor(adapters, env, bindings) {
    super(adapters);
    this.#env = env;
    this.#bindings = bindings;
  }

  async refreshHealth() {
    const generation = ++this.#generation;
    if (!requiresLocalInference(this.#env) && this.#env?.DB?.prepare && this.#bindings.length) {
      const current = await withStoredZeroCostProofs(this.#env);
      if (generation !== this.#generation) return this;
      for (const { adapter, adapterId, modelId } of this.#bindings) {
        adapter.costProvenance = runtimeProof(current, adapterId, modelId);
      }
    }
    return super.refreshHealth();
  }
}

// Shared model identities for registration and read-only policy checks.
// The descriptors have no provider binding, credentials or invocation path.
export function workersAiRegistryEntries(registry = standardRegistry) {
  return registry.list()
    .filter((model) => model.enabled !== false)
    .filter((model) => model.provider === 'workers-ai')
    .map(model => ({ model, adapterId: `workers-ai:${model.id}`, modelId: model.model_id || model.id }));
}

export function createDefaultAugmentioPool(env, { registry = standardRegistry } = {}) {
  if (requiresLocalInference(env)) return new ProviderPool();
  const bindings = [];
  const adapters = workersAiRegistryEntries(registry)
    .map(({ model, adapterId, modelId }) => {
      const adapter = createWorkersAIAdapter({
        env,
        id: adapterId,
        modelId,
        capabilities: model.capabilities || ['GENERAL'],
        priority: model.priority || 0,
        // Production stays fail closed: registry cost=0 is not sufficient proof.
        // Only explicitly authorized runtime provenance or the Node-only test
        // fixture bound to this exact adapter can satisfy the governor.
        estimatedCost: model.cost ?? null,
        costProvenance: model.costProvenance
          ?? model.cost_provenance
          ?? runtimeProof(env, adapterId, modelId),
        concurrency: model.concurrency || 2,
      });
      if (model.costProvenance == null && model.cost_provenance == null) {
        bindings.push({ adapter, adapterId, modelId });
      }
      return adapter;
    });

  const externalDescriptors = parseHttpChatProviderDescriptors(env);
  const registeredIds = new Set(adapters.map(adapter => adapter.id));
  for (const descriptor of externalDescriptors) {
    // Optional providers cannot shadow a core Workers AI adapter or another
    // optional adapter sharing its ID. Preserve the first trusted identity.
    if (registeredIds.has(descriptor.id)) continue;
    try {
      const adapter = createHttpChatAdapter({ env, ...descriptor });
      if (!registeredIds.has(adapter.id)) {
        adapters.push(adapter);
        registeredIds.add(adapter.id);
      }
    } catch {
      // A malformed optional provider never breaks the core Workers AI pool.
    }
  }

  return new RuntimeProviderPool(adapters, env, bindings);
}
