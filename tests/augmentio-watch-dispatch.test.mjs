import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { migrate } from '../src/persistence/migrations.js';
import { CapabilityBus } from '../src/capabilities/capability-bus.js';
import { withRuntimeNeuronMeter } from '../src/augmentio/neuron-meter-entry.js';
import { readNeuronBudget } from '../src/augmentio/neuron-budget.js';
import { runEcosystemCapabilityWatch, getEcosystemCapabilityWatchStatus } from '../src/evaluation/capability-watch-runtime.js';
import { ECOSYSTEM_WATCH_TARGETS } from '../src/evaluation/ecosystem-watch-catalog.js';
import { computeRoadmapTruth } from '../src/roadmap/roadmap-truth.js';
import { normalizeCapabilityWatchState } from '../src/evaluation/capability-watch.js';

// Use the deployed capability bus and its D1 audit sink. Web research and the
// model transports are in-memory fixtures. No permission grants or live calls.
async function fixture(t, { strict, pc, exhausted, empty, missing, fail } = {}) {
  // Same isolated mock-provider flag as scripts/run-tests.mjs. Also
  // support running this regression file on its own with node --test.
  const key = 'MEL_TEST_VERIFIED_ZERO_COST_PROVIDERS';
  const original = process.env[key];
  process.env[key] = '1';
  t.after(() => {
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  });
  const DB = sqliteD1();
  t.after(() => DB.close());
  await migrate(DB);
  const calls = { research:0, fanout:0, pc:0, cloud:0 };
  const time = Date.now();
  if (pc) {
    await DB.prepare(`INSERT INTO computer_devices(id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at,metadata)
      VALUES('pc','h','PC','windows','[]','["powershell"]',0,0,?,?)`)
      .bind(time, JSON.stringify({remote_access_enabled:true, local_compute_enabled:true, engine_heartbeat_at:time})).run();
  }
  if (exhausted) {
    const {day} = await readNeuronBudget(DB);
    await DB.prepare('INSERT INTO mel_ai_neuron_budget(day,neurons) VALUES(?,6000)').bind(day).run();
  }
  const AI = { async run() {
    calls.cloud++;
    return { response: fail ? '' : 'private model text', usage:{prompt_tokens:2,completion_tokens:2} };
  }};
  const env = withRuntimeNeuronMeter({
    DB, AI:missing ? undefined : AI, MEL_INFERENCE:strict ? 'LOCAL_ONLY' : undefined,
  }, { background:true, localRun:async () => {
    if (!pc) return null;
    calls.pc++;
    return { local:true, response:'one local model', model:'pc:local' };
  } });
  const execute = CapabilityBus.prototype.execute;
  t.mock.method(CapabilityBus.prototype, 'execute', function(id,...args) {
    if (id === 'web.research') {
      calls.research++;
      return { summary:'sourced observation', sources:empty ? [] : [{title:'Reference',url:'https://example.invalid/'}] };
    }
    if (id === 'augmentio.fanout') calls.fanout++;
    return execute.call(this, id, ...args);
  });
  const run = async () => {
    const result = await runEcosystemCapabilityWatch(env, {force:true, allowHandoff:false});
    assert.equal(result.status,'RAN');
    assert.equal(result.discoveries.handoff,null);
    assert.equal(result.results.length,ECOSYSTEM_WATCH_TARGETS.length);
    const { state } = await getEcosystemCapabilityWatchStatus(env);
    const observations = Object.values(state.last_observations);
    assert.equal(observations.length, result.results.length);
    const truth = await computeRoadmapTruth(DB, [{items:[{id:'MEL-AUG-01'}]}]);
    return {observations, item:truth.items['MEL-AUG-01']};
  };
  return {calls,run,env,DB};
}

for (const [mode, reason] of Object.entries({
  strict:'SKIPPED_LOCAL_ONLY', pc:'DEFERRED_PC_FIRST', exhausted:'DEFERRED_BUDGET',
  missing:'DEFERRED_UNAVAILABLE', empty:'SKIPPED_NO_SOURCES',
})) {
  test('optional sourced watch does not dispatch an ineligible comparison: '+mode, async t => {
    const {run,calls,DB} = await fixture(t,{[mode]:true});
    const {observations,item} = await run();
    assert.deepEqual(calls, {research:ECOSYSTEM_WATCH_TARGETS.length,fanout:0,pc:0,cloud:0});
    assert.equal(item.truth,'UNPROVEN');
    assert.equal((await readNeuronBudget(DB)).refused,0);
    for (const observation of observations) {
      assert.equal(observation.summary,'sourced observation');
      assert.equal(observation.status, mode==='empty' ? 'DEGRADED_NO_SOURCES' : 'OBSERVED');
      assert.deepEqual(observation.cross_ai,{status:reason});
    }
  });
}

test('the zero-cost governor can defer unapproved models without dispatch', async t => {
  const {run,calls} = await fixture(t);
  delete process.env.MEL_TEST_VERIFIED_ZERO_COST_PROVIDERS;
  const {observations,item} = await run();
  assert.ok(observations.every(o => o.cross_ai.status === 'DEFERRED_ZERO_COST'));
  assert.equal(calls.fanout,0);
  assert.equal(calls.cloud,0);
  assert.equal(item.truth,'UNPROVEN');
});

test('an unreadable device inventory is not evidence that the PC is offline', async t => {
  const {run,calls,DB} = await fixture(t);
  const prepare = DB.prepare.bind(DB);
  t.mock.method(DB, 'prepare', sql => {
    if (/FROM computer_devices WHERE platform/i.test(sql)) throw Error('inventory unavailable');
    return prepare(sql);
  });
  const {observations,item} = await run();
  assert.ok(observations.every(o => o.cross_ai.status === 'DEFERRED_UNAVAILABLE'));
  assert.equal(calls.fanout,0);
  assert.equal(calls.cloud,0);
  assert.equal(item.truth,'UNPROVEN');
});

test('eligibility is checked again after each observation', async t => {
  const {run,calls,env} = await fixture(t);
  const original = env.AI;
  const defaults = original.run;
  env.AI = {
    async run(...args) {
      env.MEL_INFERENCE = 'LOCAL_ONLY';
      return defaults(...args);
    },
  };
  const {observations} = await run();
  assert.equal(calls.fanout,1);
  assert.ok(observations.slice(1).every(o => o.cross_ai.status === 'SKIPPED_LOCAL_ONLY'));
});

test('eligible comparisons run through the bus, without persisting answers',async t=>{
  const {run,calls} = await fixture(t);
  const {observations,item} = await run();
  assert.ok(calls.cloud>0);
  assert.equal(calls.fanout,calls.research);
  assert.equal(item.truth,'VERIFIED_LIVE');
  assert.ok(observations.every(o=>o.cross_ai.status==='COMPLETE'));
  assert.ok(!JSON.stringify(observations).includes('private model text'));
});

test('a later skipped comparison leaves real failures visible',async t=>{
  const {run,calls,env} = await fixture(t,{fail:true});
  const first = await run();
  assert.ok(calls.cloud>0);
  assert.equal(first.item.truth,'BROKEN');
  assert.ok(first.observations.every(o=>o.cross_ai.status==='DEGRADED'));
  const attempted = calls.fanout;
  env.MEL_INFERENCE='LOCAL_ONLY';
  const after = await run();
  assert.equal(calls.fanout,attempted);
  assert.equal(after.item.truth,'BROKEN');
  assert.equal(after.item.proofs[0].ko,first.item.proofs[0].ko);
});

test('watch keeps only known comparison states, never model or provider details',()=>{
  const state = normalizeCapabilityWatchState({last_observations:{
    a:{cross_ai:{status:'DEGRADED',error:'private error',best:{text:'private answer'}}},
    b:{cross_ai:{status:'untrusted free text'}},
    c:{status:'OBSERVED'},
  }});
  assert.deepEqual(state.last_observations.a.cross_ai,{status:'DEGRADED'});
  assert.equal(state.last_observations.b.cross_ai,undefined);
  assert.equal(state.last_observations.c.cross_ai,undefined);
});
