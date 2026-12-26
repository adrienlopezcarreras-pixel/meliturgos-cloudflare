import test from 'node:test';
import assert from 'node:assert/strict';
import { ProviderPool } from '../src/augmentio/provider-pool.js';
import { Augmentio } from '../src/augmentio/augmentio.js';
import { ZERO_EURO_POLICY } from '../src/augmentio/zero-euro-governor.js';
import { runAugmentioStateOfPlay } from '../src/teachers/augmentio-council.js';

function verifiedFree(id, { provider = '', model = '' } = {}) {
  const authorization = {
    approved: true,
    policy: ZERO_EURO_POLICY,
    authority: 'zero-euro-invocation-revalidation-test',
    adapter_id: id,
  };
  if (provider) authorization.provider = provider;
  if (model) authorization.model = model;
  return {
    verified: true,
    addedCost: 0,
    source: 'test-fixture-no-external-billing',
    authorization,
  };
}

test('Augmentio blocks a provider that becomes paid after selection but before invocation', async () => {
  let externalCalls = 0;
  const provider = {
    id: 'mutable',
    capabilities: ['GENERAL'],
    priority: 1,
    estimatedCost: 0,
    costProvenance: verifiedFree('mutable'),
    enabled: true,
    healthStatus: 'HEALTHY',
    invoke: async () => {
      externalCalls += 1;
      return { text: 'must never be called' };
    },
  };
  const pool = new ProviderPool([provider]);
  const scheduler = {
    async run(tasks, worker) {
      tasks[0].estimatedCost = 1;
      return Promise.allSettled(tasks.map((task, index) => worker(task, index, {})));
    },
  };
  const augmentio = new Augmentio({ pool, scheduler });

  await assert.rejects(
    () => augmentio.fanOut({ input: 'prove fail-closed invocation revalidation' }),
    (error) => error?.code === 'ALL_PROVIDERS_FAILED'
      && Array.isArray(error.failures)
      && error.failures.some((row) => row.includes('ZERO_EURO_BUDGET_EXCEEDED')),
  );
  assert.equal(externalCalls, 0);
});

test('removed Council does not inspect or invoke any provider', async () => {
  const pool = {
    async refreshHealth() { throw new Error('PROVIDER_HEALTH_MUST_NOT_BE_CALLED'); },
    list() { throw new Error('PROVIDER_LIST_MUST_NOT_BE_CALLED'); },
  };
  assert.deepEqual(await runAugmentioStateOfPlay({ env: {}, goal: 'test', pool, minResponses: 2 }),
    { ok: false, code: 'COUNCIL_REMOVED', removed: true });
});
