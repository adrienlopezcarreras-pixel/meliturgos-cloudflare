import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from '../helpers/sqlite-d1.mjs';
import { SovereigntyCandidateStore } from '../../src/portability/sovereignty-candidate-store.js';
import {
  runCompanionInfrastructurePrevalidationRuntime,
  COMPANION_INFRASTRUCTURE_LOCAL_CANDIDATES,
} from '../../src/portability/companion-infrastructure-prevalidation-runtime.js';
import { runCompanionSourceControlPrevalidationRuntime } from '../../src/portability/companion-source-control-prevalidation-runtime.js';

async function offlineCompanionDb(){
  const db=sqliteD1();
  await db.prepare(`CREATE TABLE computer_devices (
    id TEXT PRIMARY KEY,
    last_seen_at INTEGER NOT NULL,
    halted INTEGER NOT NULL DEFAULT 0,
    platform TEXT NOT NULL
  )`).run();
  return db;
}

test('offline Companion still persists all eight infrastructure alternatives as UNVERIFIED candidates',async()=>{
  const db=await offlineCompanionDb();
  try{
    const now=Date.parse('2026-10-01T06:00:00Z');
    const result=await runCompanionInfrastructurePrevalidationRuntime({DB:db},{now,force:true});
    assert.equal(result.ok,true);
    assert.equal(result.skipped,true);
    assert.equal(result.reason,'COMPANION_OFFLINE');
    assert.equal(result.candidate_count,COMPANION_INFRASTRUCTURE_LOCAL_CANDIDATES.length);

    const rows=await new SovereigntyCandidateStore(db).list({limit:50});
    assert.equal(rows.length,8);
    assert.equal(rows.every(row=>row.status==='UNVERIFIED'),true);
    assert.deepEqual(
      rows.map(row=>row.layer).sort(),
      COMPANION_INFRASTRUCTURE_LOCAL_CANDIDATES.map(row=>row.layer).sort(),
    );
  }finally{db.close();}
});

test('offline Companion still persists local Git alternative without inventing a live proof',async()=>{
  const db=await offlineCompanionDb();
  try{
    const now=Date.parse('2026-10-01T06:00:00Z');
    const result=await runCompanionSourceControlPrevalidationRuntime(
      {DB:db},
      {now,force:true,sourceSha:'a'.repeat(40)},
    );
    assert.equal(result.ok,true);
    assert.equal(result.skipped,true);
    assert.equal(result.reason,'COMPANION_OFFLINE');
    assert.equal(result.candidate_count,1);

    const rows=await new SovereigntyCandidateStore(db).list({layer:'source_control'});
    assert.equal(rows.length,1);
    assert.equal(rows[0].id,'companion-local-git');
    assert.equal(rows[0].status,'UNVERIFIED');
    assert.equal(rows[0].metadata.prevalidated,false);
    assert.equal(rows[0].metadata.activation_allowed,false);
  }finally{db.close();}
});

async function receiptRecoveryFixture(){
  const db=sqliteD1();
  await db.prepare(`CREATE TABLE mel_sovereignty_runtime_state(
    id TEXT PRIMARY KEY,state_json TEXT NOT NULL,updated_at INTEGER NOT NULL)`).run();
  await db.prepare(`CREATE TABLE computer_commands(
    id TEXT PRIMARY KEY,device_id TEXT NOT NULL,plan_json TEXT NOT NULL,
    status TEXT NOT NULL,result_json TEXT,error_code TEXT)`).run();
  const id='companion-source-control-prevalidation:remote-receipt';
  const state={schema:'mel.source-control.remote-receipt/v1',status:'PREPARED',
    source_sha:'a'.repeat(40),receipt:{command_id:'command-1',device_id:'device-1',
      action:'sovereignty.source_control.health',prepared_at:1000,deadline_at:2000}};
  const plan=JSON.stringify({schema:'mel.sovereignty.local-command/v1',
    internal_executor:true,owner_authorized:true,steps:[{action:state.receipt.action}]});
  await db.prepare('INSERT INTO mel_sovereignty_runtime_state VALUES(?,?,?)')
    .bind(id,JSON.stringify(state),1000).run();
  return {db,id,state,plan};
}

test('periodic Git recovery does not submit another command while original result is uncertain',async()=>{
  const {db,id,state,plan}=await receiptRecoveryFixture();
  try{
    const options={force:true,sourceSha:''};
    const run=()=>runCompanionSourceControlPrevalidationRuntime({DB:db},options);
    const original=JSON.stringify(state);
    assert.equal((await run()).reason,'REMOTE_RECEIPT_PENDING');
    await db.prepare('INSERT INTO computer_commands VALUES(?,?,?,?,?,?)')
      .bind('command-1','device-1',plan,'RUNNING',null,null).run();
    assert.equal((await run()).reason,'REMOTE_RECEIPT_PENDING');
    await db.prepare('UPDATE computer_commands SET status=?,result_json=? WHERE id=?')
      .bind('SUCCEEDED','{}','command-1').run();
    assert.equal((await run()).reason,'REMOTE_RECEIPT_PENDING');
    assert.equal((await db.prepare('SELECT state_json FROM mel_sovereignty_runtime_state WHERE id=?')
      .bind(id).first()).state_json,original);
    const rows=await db.prepare('SELECT * FROM computer_commands').all();
    assert.equal(rows.results.length,1);
    assert.equal(rows.results[0].result_json,'{}');
  }finally{db.close();}
});

test('periodic Git recovery settles only a verified correlated terminal receipt',async()=>{
  const {db,id,plan}=await receiptRecoveryFixture();
  try{
    await db.prepare('INSERT INTO computer_commands VALUES(?,?,?,?,?,?)')
      .bind('command-1','other-device',plan,'SUCCEEDED',JSON.stringify({outputs:[{proof:'private'}]}),null).run();
    const run=()=>runCompanionSourceControlPrevalidationRuntime({DB:db},{force:true,sourceSha:''});
    assert.equal((await run()).reason,'REMOTE_RECEIPT_PENDING');
    await db.prepare('UPDATE computer_commands SET device_id=?,plan_json=? WHERE id=?')
      .bind('device-1',JSON.stringify({...JSON.parse(plan),steps:[{action:'sovereignty.source_control.seed'}]}),'command-1').run();
    assert.equal((await run()).reason,'REMOTE_RECEIPT_PENDING');
    await db.prepare('UPDATE computer_commands SET plan_json=? WHERE id=?')
      .bind(plan,'command-1').run();
    const result=await run();
    assert.equal(result.reason,'REMOTE_RECEIPT_RECONCILED');
    assert.equal(result.skipped,true);
    const saved=JSON.parse((await db.prepare('SELECT state_json FROM mel_sovereignty_runtime_state WHERE id=?')
      .bind(id).first()).state_json);
    assert.equal(saved.status,'SETTLED');
    assert.equal(saved.diagnosis.outcome,'SUCCEEDED');
    assert.equal(JSON.stringify(saved).includes('private'),false);
    assert.equal((await run()).reason,'SOURCE_SHA_UNAVAILABLE');
    assert.equal((await db.prepare('SELECT * FROM computer_commands').all()).results.length,1);
  }finally{db.close();}
});

test('periodic Git recovery fails closed on a malformed durable receipt',async()=>{
  const {db,id}=await receiptRecoveryFixture();
  try{
    await db.prepare('UPDATE mel_sovereignty_runtime_state SET state_json=? WHERE id=?')
      .bind('{}',id).run();
    await assert.rejects(runCompanionSourceControlPrevalidationRuntime({DB:db},{force:true,sourceSha:'a'.repeat(40)}),
      {code:'SOURCE_CONTROL_RECEIPT_INVALID'});
    assert.equal((await db.prepare('SELECT * FROM computer_commands').all()).results.length,0);
  }finally{db.close();}
});

test('all eight infrastructure targets respect an outstanding shared remote receipt',async()=>{
  const {db,id,state,plan}=await receiptRecoveryFixture();
  const infraId='companion-infrastructure-prevalidation:remote-receipt';
  try{
    const infraState={...state,schema:'mel.infrastructure.remote-receipt/v1',
      source_sha:null,receipt:{...state.receipt,action:'sovereignty.storage.health'}};
    const infraPlan=JSON.stringify({...JSON.parse(plan),steps:[{action:infraState.receipt.action}]});
    await db.prepare('UPDATE mel_sovereignty_runtime_state SET id=?,state_json=? WHERE id=?')
      .bind(infraId,JSON.stringify(infraState),id).run();
    await db.prepare('INSERT INTO computer_commands VALUES(?,?,?,?,?,?)')
      .bind('command-1','device-1',infraPlan,'RUNNING',null,null).run();
    for(const targetLayer of COMPANION_INFRASTRUCTURE_LOCAL_CANDIDATES.map(row=>row.layer)){
      const result=await runCompanionInfrastructurePrevalidationRuntime({DB:db},{force:true,targetLayer});
      assert.equal(result.reason,'REMOTE_RECEIPT_PENDING',targetLayer);
      assert.equal(result.skipped,true);
    }
    assert.equal((await db.prepare('SELECT * FROM computer_commands').all()).results.length,1);
    await db.prepare('UPDATE computer_commands SET status=?,result_json=? WHERE id=?')
      .bind('SUCCEEDED',JSON.stringify({outputs:[{proof:'private'}]}),'command-1').run();
    const result=await runCompanionInfrastructurePrevalidationRuntime({DB:db},{force:true});
    assert.equal(result.reason,'REMOTE_RECEIPT_RECONCILED');
    const saved=JSON.parse((await db.prepare('SELECT state_json FROM mel_sovereignty_runtime_state WHERE id=?')
      .bind(infraId).first()).state_json);
    assert.equal(saved.status,'SETTLED');
    assert.equal(saved.diagnosis.outcome,'SUCCEEDED');
    assert.equal(JSON.stringify(saved).includes('private'),false);
    assert.equal((await db.prepare('SELECT * FROM computer_commands').all()).results.length,1);
  }finally{db.close();}
});
