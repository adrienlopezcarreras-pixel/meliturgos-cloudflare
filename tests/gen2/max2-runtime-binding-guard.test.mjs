import test from 'node:test';
import assert from 'node:assert/strict';
import { assertMax2MeteredRuntimeBindings } from '../../src/evolution/max2-runtime-binding-guard.js';

const DB = { prepare() {} };
const metered = { __melNeuronBudget: true, __melTrackedCutover: true, run: async () => ({}) };
const local = { __melLocalPc: true, run: async () => ({}) };

test('accepts only the already metered Worker cloud binding', () => {
  const direct = { DB, AI: metered };
  assert.equal(assertMax2MeteredRuntimeBindings(direct), direct);
  const localEnv = { DB, AI: local, MEL_CLOUD_AI: metered };
  assert.equal(assertMax2MeteredRuntimeBindings(localEnv), localEnv);
});

test('rejects raw cloud and absent DB without executing a model', () => {
  for (const env of [{ DB, AI: { run() {} } }, { AI: metered }, { DB, AI: local }, { DB, AI: { __melNeuronBudget: true, run() {} } }]) {
    assert.throws(() => assertMax2MeteredRuntimeBindings(env), { code: env.DB ? 'MAX2_RUNTIME_CLOUD_METER_UNVERIFIED' : 'MAX2_RUNTIME_DB_UNAVAILABLE' });
  }
});

test('rejects an alternate shadow cloud binding', () => {
  assert.throws(() => assertMax2MeteredRuntimeBindings({ DB, AI: metered, MEL_CLOUD_AI: { run() {} } }), { code: 'MAX2_RUNTIME_CLOUD_BINDING_DIVERGED' });
});
