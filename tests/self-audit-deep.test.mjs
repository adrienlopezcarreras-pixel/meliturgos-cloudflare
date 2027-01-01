import test from 'node:test';
import assert from 'node:assert/strict';
import { registerSelfAuditCapabilities } from '../src/capabilities/self-audit-capability.js';

test('self.audit.deep returns correct counts', async () => {
  const handlers = {};
  const bus = {
    discover: (def, handler) => { handlers[def.id] = handler; },
    execute: async (id, payload) => {
      if (id === 'capability.audit') {
        return {
          rows: [
            { execution: { ok: true }, truth_status: 'OK' },
            { execution: { ok: false }, truth_status: 'OK' },
            { truth_status: 'REFUSEE' },
            { truth_status: 'VERIF_DECLARATIVE' },
            { /* no execution and not refused */ },
          ],
        };
      }
      throw new Error('Unexpected execute id');
    },
  };
  registerSelfAuditCapabilities(bus, {});
  const result = await handlers['self.audit.deep']({}, {});
  assert.deepEqual(result, { called: 2, refused: 1, failed: 1, verified: 1 });
});

test('read-only deep audit uses the real inventory without starting jobs, probes or samples', async () => {
  const { registerCapabilityAuditCapability } = await import('../src/capabilities/capability-audit-capability.js');
  const handlers = new Map(), calls = [];
  const bus = {
    discover(def, fn) { handlers.set(def.id, fn); },
    list: () => ['echo', 'chat.send', 'paid'].map(id => ({
      id, name:id, health:'HEALTHY', risk:'LOW', enabled:id !== 'paid',
    })),
    contract: id => ({ valid:id !== 'chat.send' }),
    refreshHealth: id => calls.push(id),
    execute(id, input) {
      if (id === 'capability.audit') return handlers.get(id)(input);
      calls.push(id);
    },
  };
  const env = { DB:{}, READ_ONLY:true, _startPersistentCapabilityStress: () => calls.push('job') };
  registerCapabilityAuditCapability(bus, env);
  registerSelfAuditCapabilities(bus, env);
  assert.deepEqual(await handlers.get('self.audit.deep')({}), { called:0, failed:0, verified:1, refused:2 });
  assert.deepEqual(calls, []);
});
