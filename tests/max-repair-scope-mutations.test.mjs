import test from 'node:test';
import assert from 'node:assert/strict';
import { scopeRepairRepository } from '../src/evolution/autonomy-repair.js';
import { currentAutonomyRepository } from '../src/evolution/autonomy-runtime-core.js';

test('repair claim cannot target a different job even if the underlying repository accepts it', async () => {
  const calls = [];
  const repo = { async claimQueuedRepair(id, options) { calls.push([id,options]); return {id}; } };
  const expected = {id:'held'};
  const scoped = scopeRepairRepository(repo,'held');
  const current = currentAutonomyRepository(scoped,0,{singleFlight:true});
  for (const view of [scoped,current]) {
    await assert.rejects(() => view.claimQueuedRepair('other', {expected}), {code:'AUTONOMY_REPAIR_JOB_OUT_OF_SCOPE'});
    await assert.rejects(() => view.claimQueuedAutonomy('other', {expected}), {code:'AUTONOMY_REPAIR_JOB_OUT_OF_SCOPE'});
  }
  assert.equal(calls.length,0);
  assert.deepEqual(await scoped.claimQueuedRepair('held',{expected}),{id:'held'});
  assert.deepEqual(await current.claimQueuedAutonomy('held',{expected}),{id:'held'});
  assert.deepEqual(calls,[['held',{expected}],['held',{expected}]]);
});

test('repair views expose neither raw mutation helpers nor independent mel.work agent transitions', () => {
  const forbidden = ['claimMelWork','heartbeatMelWork','finalizeMelWork','checkpointMelWork','prepareRuntimeMutation','scopeAutonomyRuntimeWrites','recordEvolution'];
  const repo = Object.fromEntries(forbidden.map(key => [key, () => { throw Error('unreachable'); }]));
  repo.listAutonomyAcceptanceJobs = async () => [];
  const scoped = scopeRepairRepository(repo,'held');
  const current = currentAutonomyRepository(scoped,0,{singleFlight:true});
  for (const key of forbidden) {
    assert.equal(typeof repo[key],'function');
    assert.equal(scoped[key],undefined);
    assert.equal(current[key],undefined);
  }
  assert.equal(typeof current.listAutonomyAcceptanceJobs,'function');
});
