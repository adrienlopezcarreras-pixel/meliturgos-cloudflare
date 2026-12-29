import test from 'node:test';
import assert from 'node:assert/strict';
import { withNeuronBudget } from '../src/augmentio/neuron-budget.js';
import { WORKERS_AI_RETIRED_20261120 as retired } from '../src/models/workers-ai-retirements.js';

const messages = [{ role: 'user', content: 'local routing fixture' }];

function fixture() {
  const calls = { local: 0, remote: 0 };
  const ai = { run: async () => { calls.remote++; throw Error('unexpected provider'); } };
  const env = withNeuronBudget({ MEL_INFERENCE: 'LOCAL_ONLY', AI: ai, MEL_CLOUD_AI: ai }, {
    localRun: async scope => {
      assert.equal(scope.AI, undefined);
      assert.equal(scope.MEL_CLOUD_AI, undefined);
      calls.local++;
      return { response: 'local fixture' };
    },
  });
  return { calls, env };
}

for (const id of retired) {
  test('LOCAL_ONLY rejects retired identity before local substitution: ' + id, async () => {
    const { env, calls } = fixture();
    for (const model of [id, ' ' + id.toUpperCase() + ' ']) {
      await assert.rejects(env.AI.run(model, { messages }), { code: 'WORKERS_AI_MODEL_RETIRED', status: 410 });
    }
    assert.deepEqual(calls, { local: 0, remote: 0 });
  });
}

test('LOCAL_ONLY still accepts active text without exposing the provider', async () => {
  const { env, calls } = fixture();
  const result = await env.AI.run('@cf/google/gemma-4-26b-a4b-it', { messages });
  assert.equal(result.local, true);
  assert.equal(result.provider, 'local-pc');
  assert.deepEqual(calls, { local: 1, remote: 0 });
});

test('LOCAL_ONLY still rejects cloud-only requests and preserves cancellation', async () => {
  const { env, calls } = fixture();
  await assert.rejects(env.AI.run('@cf/google/gemma-4-26b-a4b-it', { messages, image: [1] }),
    { code: 'LOCAL_ONLY_CLOUD_INFERENCE_DENIED' });
  await assert.rejects(env.AI.run(retired[0], { messages }, { signal: AbortSignal.abort() }),
    { name: 'AbortError' });
  assert.deepEqual(calls, { local: 0, remote: 0 });
});
