import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultCapabilityBus } from '../src/capabilities/default-bus.js';

const context = { owner: 'test-owner', permissions: [], requestId: 'provider-fail-closed' };

for (const capability of [
  ['augmentio.fanout', { input: 'inspect safely' }],
]) {
  test(`${capability[0]} is truthfully DEGRADED and fails closed without AI binding`, async () => {
    const bus = createDefaultCapabilityBus({ env: {} });
    const record = bus.describe(capability[0]);

    assert.equal(record.enabled, true);
    assert.equal(record.risk, 'LOW');
    assert.deepEqual(record.permissions, []);
    assert.equal(record.health, 'DEGRADED');

    await assert.rejects(
      bus.execute(capability[0], capability[1], context),
      error => error?.message === 'AI_BINDING_MISSING' || error?.code === 'AI_BINDING_MISSING'
    );
  });
}

test('deterministic evolution preflight works with or without AI but refuses generation', async () => {
  let calls = 0;
  for (const env of [{}, { AI: { run: async () => { calls++; throw new Error('unexpected model call'); } } }]) {
    const bus = createDefaultCapabilityBus({ env });
    const record = bus.describe('evolution.preflight');
    assert.equal(record.enabled, true);
    assert.equal(record.risk, 'LOW');
    assert.deepEqual(record.permissions, []);
    assert.equal(record.health, 'HEALTHY');
    const preflight = await bus.execute('evolution.preflight', { goal: 'inspect safely' }, context);
    assert.equal(preflight.stage, 'INDEPENDENT_AUTHORIZATION_REQUIRED');
    assert.equal(preflight.ok, false);
    assert.equal(preflight.provider_invocation_attempted, false);
    assert.equal(preflight.development_allowed, false);
    assert.equal(preflight.code_generation_allowed, false);
    assert.equal(preflight.code_inspection_allowed, true);
  }
  assert.equal(calls, 0);
});

test('retired Council state-of-play is absent rather than degraded or callable', async () => {
  const bus = createDefaultCapabilityBus({ env: {} });
  assert.throws(() => bus.describe('council.state-of-play'), { code: 'CAPABILITY_NOT_FOUND' });
  await assert.rejects(bus.execute('council.state-of-play', { goal: 'inspect safely' }, context),
    { code: 'CAPABILITY_NOT_FOUND' });
});

test('evolution.enqueue remains MEDIUM risk and is unavailable without its required DB binding', () => {
  const bus = createDefaultCapabilityBus({ env: {} });
  const record = bus.describe('evolution.enqueue');
  assert.equal(record.enabled, true);
  assert.equal(record.risk, 'MEDIUM');
  assert.equal(record.health, 'UNAVAILABLE');
});
