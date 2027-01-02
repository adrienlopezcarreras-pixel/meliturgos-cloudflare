import test from 'node:test';
import assert from 'node:assert/strict';
import { applyDueLifeCountermeasures, actionsRelayDecision, lifeFactsFromSignals } from '../src/continuity/life-contingency.js';

test('current LIFE-01 preserves a safety pause before any recovery executor', async () => {
  assert.deepEqual(lifeFactsFromSignals(null), {});
  assert.deepEqual(lifeFactsFromSignals(Object.create({release:{conclusion:'failure'}})), {});
  const calls = [];
  const result = await applyDueLifeCountermeasures({
    pausedByMistake: true, ownerAbsent: true, pausedBySafety: true, updateCiFailed: true,
  }, {
    restoreMax: async () => { calls.push('resume'); return { ok: true }; },
    keepMax: async () => { calls.push('keep-running'); return { ok: true }; },
    keepPrevious: async () => { calls.push('keep-previous'); return { ok: true }; },
  });
  assert.deepEqual(calls, ['keep-previous']);
  assert.equal(result.find(row => row.id === 'MAX_PAUSED_BY_MISTAKE').reason, 'SAFETY_PAUSE_PRESERVED');
  assert.equal(result.find(row => row.id === 'OWNER_ABSENT').activation_performed, false);
  assert.equal(result.find(row => row.id === 'MAX_PAUSED_BY_SAFETY').applied, true);
  assert.equal(actionsRelayDecision({ workerUp: false, companionOnline: false }).activation_performed, false);
  const normal = await applyDueLifeCountermeasures({ pausedByMistake: true }, {
    restoreMax: async () => { calls.push('resume'); return { ok: true }; },
  });
  assert.equal(normal[0].activation_performed, true);
  assert.deepEqual(calls, ['keep-previous', 'resume']);
});
