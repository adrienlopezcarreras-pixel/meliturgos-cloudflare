import test from 'node:test';
import assert from 'node:assert/strict';
import { allLifeEvents, applyLifeCountermeasure, applyDueLifeCountermeasures, applyCoreMigration, planCoreMigration } from '../src/continuity/life-contingency.js';

const recordOnly = new Set(['KEEP_PREVIOUS_SHA','DO_NOT_START_SECOND_RELEASE','KEEP_SOURCE','ROLLBACK_TO_SOURCE','DO_NOT_MERGE','OPEN_PRIVATE_KIT_NOT_PUBLIC_SHARD']);
const actions = Object.fromEntries([
  'keepPrevious','rollback','refuseSecondRelease','keepSource','rollbackToSource',
  'rebuild','requeue','reject','refuseMerge','ensureNextJob','rebuildHead',
  'keepMax','restoreMax','requeueReview','restoreBackup','openKit',
].map(name => [name, async () => ({ ok: true })]));

test('all 21 life failures resolve to a safe bounded executor or deliberate pause', async () => {
  const events = allLifeEvents();
  assert.equal(events.length, 21);
  for (const event of events) {
    const result = await applyLifeCountermeasure(event.id, actions);
    assert.equal(result.applied, true, event.id);
    assert.equal(result.activation_performed, !recordOnly.has(event.countermeasure) && event.countermeasure !== 'KEEP_PAUSE', event.id);
  }
});

test('no life failure is reported repaired if its executor is absent or fails', async () => {
  for (const event of allLifeEvents()) {
    if (event.countermeasure === 'KEEP_PAUSE') continue;
    const missing = await applyLifeCountermeasure(event.id, {});
    assert.equal(missing.applied, false, event.id);
    assert.equal(missing.activation_performed, false, event.id);
  }
});

test('overlapping deployment alarms cause only one rollback even on failure or a lost response', async () => {
  for (const outcome of ['confirmed','rejected','disconnected']) {
    let calls=0;
    const rows = await applyDueLifeCountermeasures({
      smokeFailed:true, deployFailed:true, versionSplit:true,
      detected:['UPDATE_DEPLOY_FAILED','UPDATE_PARTIAL'],
    },{rollback:async()=>{
      calls++;
      if (outcome==='disconnected') throw Object.assign(new Error('interrupted'),{code:'LOST_RECEIPT'});
      return {ok:outcome==='confirmed'};
    }});
    assert.equal(calls,1);
    assert.equal(rows.length,3);
    assert.equal(rows.filter(row=>row.activation_performed).length,Number(outcome==='confirmed'));
    assert.equal(rows.filter(row=>row.applied).length,outcome==='confirmed'?3:0);
    for(const row of rows.slice(1)) assert.equal(row.shared_with, rows[0].id);
  }
});

test('safety pause covers admission, requeue and review even when the signal arrives last',async()=>{
  for (const detected of [['EVOLUTION_IDLE','EVOLUTION_JOB_STUCK','MAX_STALLED','MAX_PAUSED_BY_SAFETY'],
      ['MAX_PAUSED_BY_SAFETY','MAX_STALLED','EVOLUTION_JOB_STUCK','EVOLUTION_IDLE']]) {
    const calls=[];
    const actions=Object.fromEntries(['ensureNextJob','requeue','requeueReview'].map(name=>[name,async()=>{
      calls.push(name);return {ok:true};
    }]));
    const rows=await applyDueLifeCountermeasures({detected},actions);
    assert.deepEqual(calls,[]);
    assert.equal(rows.filter(r=>r.reason==='SAFETY_PAUSE_PRESERVED').length,3);
  }
});

test('acceptance, pending execution and explicit non-activation do not prove a switch',async()=>{
  for(const field of [{pending:true},{skipped:true},{status:'QUEUED'},{status:'FAILED'},{applied:false},
      {activation_performed:false},{verified:false},{smoke_ok:false},{dry_run:true},{integrity_verified:false}]) {
    const execute=async()=>({ok:true,...field});
    const life=await applyLifeCountermeasure('UPDATE_SMOKE_FAILED',{rollback:execute});
    const migration=await applyCoreMigration({part:'model',ownerApproved:true,replacementReady:true,migrate:execute});
    for(const result of [life,migration]) {
      assert.equal(result.activation_performed,false);
      assert.equal(result.applied,false);
    }
  }
  assert.throws(()=>planCoreMigration({part:'constructor',replacementReady:true}),/CORE_BRICK_UNKNOWN/);
});
