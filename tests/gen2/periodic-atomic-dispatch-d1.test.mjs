// Run after npm ci in the existing MEL repository, using locked Miniflare.
// Disposable local D1 only: no credentials, deployment, or remote database.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { dispatchReservedCommand, settleExpiredReservation, planSha256 } from '../../src/portability/atomic-dispatch.mjs';

import { createCompanionSovereigntyExecutor, ensureCompanionSovereigntyTables } from '../../src/portability/companion-sovereignty-executor.js';
import { createPeriodicCompanionReceiptStore, runPeriodicCompanionReceiptRecovery } from '../../src/portability/periodic-companion-receipt-store.js';

let mf, db;
const SLOT = 'companion-source-control-prevalidation:remote-receipt';
const schema = 'mel.source-control.remote-receipt/v1';
const action = 'sovereignty.source_control.health';
const plan = {schema:'mel.sovereignty.local-command/v1',internal_executor:true,owner_authorized:true,steps:[{action}]};

before(async () => {
  // The lockfile uses Miniflare 5, whose constructor expects worker configs.
  // Use its compatibility converter (also used by Wrangler's local D1 CLI).
  mf = new Miniflare(convertV4MiniflareOptions({
    modules:true, script:'export default { fetch() { return new Response("local test only"); } }',
    compatibilityDate:'2026-01-01',
    d1Databases:{DB:'mel-atomic-dispatch-test'},d1Persist:false,
  }));
  db = await mf.getD1Database('DB');
  await db.prepare('CREATE TABLE mel_sovereignty_runtime_state(id TEXT PRIMARY KEY,state_json TEXT NOT NULL,updated_at INTEGER NOT NULL)').run();
  await db.prepare('CREATE TABLE computer_commands(id TEXT PRIMARY KEY,device_id TEXT NOT NULL,session_id TEXT NOT NULL,plan_json TEXT NOT NULL,status TEXT NOT NULL,created_at INTEGER NOT NULL,result_json TEXT,error_code TEXT,claimed_at INTEGER,finished_at INTEGER)').run();
});
after(async () => { if(mf) await mf.dispose(); });

async function fixture({expired=false}={}){
  await db.batch([db.prepare('DELETE FROM computer_commands'),db.prepare('DELETE FROM mel_sovereignty_runtime_state')]);
  const now=Date.now();
  const state={schema,status:'PREPARED',dispatch_phase:'RESERVED',source_sha:'a'.repeat(40),receipt:{
    command_id:crypto.randomUUID(),device_id:'fixture-pc',action,prepared_at:now-120000,deadline_at:now+(expired?-5000:120000),
  }};
  const raw=JSON.stringify(state);
  await db.prepare('INSERT INTO mel_sovereignty_runtime_state VALUES(?,?,?)').bind(SLOT,raw,now).run();
  const args={slot:SLOT,raw,sessionId:crypto.randomUUID(),planJson:JSON.stringify(plan)};
  const read=async()=>JSON.parse((await db.prepare('SELECT state_json FROM mel_sovereignty_runtime_state WHERE id=?').bind(SLOT).first()).state_json);
  const commands=async()=>(await db.prepare('SELECT * FROM computer_commands').all()).results;
  return {state,raw,args,read,commands};
}

// Fail closed if Miniflare is unavailable or if D1 batch semantics differ.
// All tests execute against the actual local binding, never a fallback mock.
test('D1 batch executes SELECT and returns the verified result',async()=>{
  const result=await db.batch([db.prepare('SELECT 1 AS verified')]);
  assert.equal(result.length,1);
  assert.equal(result[0].success,true);
  assert.equal(result[0].results[0].verified,1);
});

test('D1 rolls back both prior writes when the final SELECT raises an error',async()=>{
  const f=await fixture();
  await assert.rejects(db.batch([
    db.prepare('UPDATE mel_sovereignty_runtime_state SET state_json=? WHERE id=?').bind('{}',SLOT),
    db.prepare('INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES(?,?,?,?,?,?)').bind(f.state.receipt.command_id,'fixture-pc','fixture-session',JSON.stringify(plan),'PENDING',Date.now()),
    db.prepare("SELECT json('MEL_ATOMIC_DISPATCH_INVARIANT_FAILED') AS verified"),
  ]));
  assert.deepEqual(await f.read(),f.state);
  assert.deepEqual(await f.commands(),[]);
});

test('V3 submits a correlated command and prevents stale retries on D1',async()=>{
  const f=await fixture();
  assert.equal((await dispatchReservedCommand(db,f.args)).confirmed,true);
  const state=await f.read(), rows=await f.commands();
  assert.equal(state.dispatch_phase,'DISPATCHING');
  assert.equal(typeof state.dispatch_attempt_id,'string');
  assert.equal(state.session_id,f.args.sessionId);
  assert.equal(state.plan_sha256,await planSha256(f.args.planJson));
  assert.equal(rows.length,1);
  assert.equal(rows[0].id,f.state.receipt.command_id);
  assert.equal(rows[0].device_id,f.state.receipt.device_id);
  assert.equal(rows[0].session_id,f.args.sessionId);
  assert.equal(rows[0].plan_json,f.args.planJson);
  assert.equal((await dispatchReservedCommand(db,f.args)).confirmed,false);
  assert.deepEqual(await f.commands(),rows);
  assert.deepEqual(await f.read(),state);
});

test('parallel D1 batches admit exactly one dispatch from a shared reservation',async()=>{
  const f=await fixture();
  const results=await Promise.all(Array.from({length:8},()=>dispatchReservedCommand(db,{...f.args,sessionId:crypto.randomUUID()})));
  assert.equal(results.filter(r=>r.confirmed).length,1);
  assert.equal((await f.commands()).length,1);
  assert.equal((await f.read()).dispatch_phase,'DISPATCHING');
});

test('D1 expired reservation cannot be dispatched or recovered twice',async()=>{
  const f=await fixture({expired:true});
  const results=await Promise.all([dispatchReservedCommand(db,f.args),settleExpiredReservation(db,f.args),settleExpiredReservation(db,f.args)]);
  assert.equal(results[0].confirmed,false);
  assert.equal(results.slice(1).filter(Boolean).length,1);
  assert.deepEqual(await f.commands(),[]);
  assert.equal((await f.read()).diagnosis.outcome,'NOT_SUBMITTED');
});

test('D1 command ID collision on a different device prevents recovery',async()=>{
  const f=await fixture({expired:true});
  await db.prepare('INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES(?,?,?,?,?,?)').bind(f.state.receipt.command_id,'different-pc','old-session',f.args.planJson,'RUNNING',Date.now()).run();
  assert.equal((await dispatchReservedCommand(db,f.args)).confirmed,false);
  assert.equal(await settleExpiredReservation(db,f.args),false);
  assert.deepEqual(await f.read(),f.state);
  assert.equal((await f.commands())[0].device_id,'different-pc');
});

test('loss of acknowledgement after an actual D1 batch does not duplicate work',async()=>{
  const f=await fixture();
  const uncertain={prepare:sql=>db.prepare(sql),async batch(statements){await db.batch(statements);throw Error('response lost after commit');}};
  assert.equal((await dispatchReservedCommand(uncertain,f.args)).confirmed,false);
  assert.equal((await f.read()).dispatch_phase,'DISPATCHING');
  assert.equal((await dispatchReservedCommand(db,f.args)).confirmed,false);
  assert.equal((await f.commands()).length,1);
});

test('D1 trigger refusing the queue insertion aborts the transaction',async()=>{
  const f=await fixture();
  await db.prepare('CREATE TRIGGER refuse_queue BEFORE INSERT ON computer_commands BEGIN SELECT RAISE(IGNORE); END').run();
  try{
    assert.equal((await dispatchReservedCommand(db,f.args)).confirmed,false);
    assert.deepEqual(await f.read(),f.state);
    assert.deepEqual(await f.commands(),[]);
  }finally{await db.prepare('DROP TRIGGER refuse_queue').run();}
});

test('recreated receipt store rejects a terminal row with a different session or exact plan bytes',async()=>{
  const f=await fixture();
  assert.equal((await dispatchReservedCommand(db,f.args)).confirmed,true);
  const recover=()=>createPeriodicCompanionReceiptStore(db,'source_control').recoverOutstanding();
  const id=f.state.receipt.command_id;
  await db.prepare("UPDATE computer_commands SET status='FAILED',session_id=? WHERE id=?").bind('wrong-session',id).run();
  assert.equal((await recover()).receipt_reason,'RECEIPT_CORRELATION_MISMATCH');
  assert.equal((await f.read()).status,'PREPARED');
  await db.prepare('UPDATE computer_commands SET session_id=?,plan_json=? WHERE id=?').bind(f.args.sessionId,f.args.planJson+' ',id).run();
  assert.equal((await recover()).receipt_reason,'RECEIPT_CORRELATION_MISMATCH');
  assert.equal((await f.read()).status,'PREPARED');
  await db.prepare('UPDATE computer_commands SET plan_json=? WHERE id=?').bind(f.args.planJson,id).run();
  assert.equal((await recover()).receipt_status,'SETTLED');
  assert.equal((await f.read()).diagnosis.outcome,'FAILED');
  assert.equal((await f.commands()).length,1);
});

test('expired bound receipt cannot cancel a different plan or session',async()=>{
  const f=await fixture();
  assert.equal((await dispatchReservedCommand(db,f.args)).confirmed,true);
  const state=await f.read(), id=f.state.receipt.command_id;
  state.receipt.deadline_at=Date.now()-1;
  await db.prepare('UPDATE mel_sovereignty_runtime_state SET state_json=? WHERE id=?').bind(JSON.stringify(state),SLOT).run();
  await db.prepare('UPDATE computer_commands SET session_id=? WHERE id=?').bind('other-session',id).run();
  const recover=()=>createPeriodicCompanionReceiptStore(db,'source_control').recoverOutstanding();
  assert.equal((await recover()).receipt_reason,'RECEIPT_CORRELATION_MISMATCH');
  assert.equal((await f.commands())[0].status,'PENDING');
  await db.prepare('UPDATE computer_commands SET session_id=?,plan_json=? WHERE id=?').bind(f.args.sessionId,f.args.planJson+' ',id).run();
  assert.equal((await recover()).receipt_reason,'RECEIPT_CORRELATION_MISMATCH');
  assert.equal((await f.commands())[0].status,'PENDING');
  await db.prepare('UPDATE computer_commands SET plan_json=? WHERE id=?').bind(f.args.planJson,id).run();
  assert.equal((await recover()).receipt_status,'SETTLED');
  assert.equal((await f.commands())[0].status,'FAILED');
});

async function liveFixture({mismatch=null,hidePoll=false}={}){
  await fixture();
  await ensureCompanionSovereigntyTables(db);
  const deviceId=crypto.randomUUID(), now=Date.now();
  await db.prepare('INSERT INTO computer_devices(id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at,metadata) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .bind(deviceId,'test-only','fixture','windows','[]','[]',0,now,now,JSON.stringify({engine_heartbeat_at:now})).run();
  const binding=hidePoll?{prepare(sql){
    if(sql.includes('SELECT status,result_json,error_code')&&sql.includes('FROM computer_commands'))
      return {bind(){return {first:async()=>null};}};
    return db.prepare(sql);
  }}:db;
  let submitted=0;
  const execute=createCompanionSovereigntyExecutor({DB:binding},{
    deviceId,timeoutMs:1000,pollIntervalMs:100,persistReceipt:async()=>true,
    async dispatchReserved(receipt,{sessionId,planJson}){
      submitted++;
      const storedSession=mismatch==='session'?'different-session':sessionId;
      const storedPlan=mismatch==='plan'?planJson+' ':planJson;
      const status=hidePoll?'PENDING':'SUCCEEDED';
      await db.prepare('INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at,result_json) VALUES(?,?,?,?,?,?,?)')
        .bind(receipt.command_id,receipt.device_id,storedSession,storedPlan,status,receipt.prepared_at,JSON.stringify({outputs:[{ok:true,proof:'local fixture'}]})).run();
      return {confirmed:false}; // uncertain dispatch acknowledgement
    },
  });
  const result=await execute({capability:'sovereignty.source_control',action:'health'});
  const row=await db.prepare('SELECT * FROM computer_commands WHERE id=?').bind(result.command_id).first();
  return {result,row,submitted};
}

test('live atomic polling refuses a terminal row with mismatched session or plan',async()=>{
  for(const mismatch of ['session','plan']){
    const {result,row,submitted}=await liveFixture({mismatch});
    assert.equal(result.ok,false);
    assert.equal(result.code,'COMPANION_SOVEREIGNTY_RECEIPT_CORRELATION_MISMATCH');
    assert.equal(result.execution_outcome,'UNKNOWN');
    assert.equal(row.status,'SUCCEEDED');
    assert.equal(submitted,1);
  }
});
test('live atomic polling still accepts exact correlation after acknowledgement loss',async()=>{
  const {result,submitted}=await liveFixture();
  assert.equal(result.ok,true);
  assert.equal(result.proof,'local fixture');
  assert.equal(submitted,1);
});
test('timeout cannot cancel an unrelated pending row when atomic polling was unavailable',async()=>{
  const {result,row,submitted}=await liveFixture({mismatch:'session',hidePoll:true});
  assert.equal(result.ok,false);
  assert.equal(result.pending_cancelled,false);
  assert.equal(result.receipt_diagnosis.reason,'RECEIPT_CORRELATION_MISMATCH');
  assert.equal(row.status,'PENDING');
  assert.equal(submitted,1);
});

test('timeout records the terminal timestamp only for the exact pending command',async()=>{
  const {result,row,submitted}=await liveFixture({hidePoll:true});
  assert.equal(result.pending_cancelled,true);
  assert.equal(result.work_may_still_run,false);
  assert.equal(row.status,'FAILED');
  assert.equal(row.error_code,'COMPANION_SOVEREIGNTY_TIMEOUT');
  assert.ok(Number.isSafeInteger(row.finished_at));
  assert.ok(row.finished_at>=row.created_at);
  assert.equal(row.claimed_at,null);
  assert.equal(submitted,1);
});

test('scheduled recovery is a no-op without DB or outstanding receipts',async()=>{
  assert.equal((await runPeriodicCompanionReceiptRecovery({})).reason,'DB_NOT_CONFIGURED');
  await fixture();
  await db.prepare('DELETE FROM mel_sovereignty_runtime_state').run();
  assert.equal((await runPeriodicCompanionReceiptRecovery({DB:db})).reason,'NO_OUTSTANDING_REMOTE_RECEIPT');
  assert.equal((await db.prepare('SELECT count(*) AS n FROM computer_commands').first()).n,0);
});

test('scheduled recovery settles expired reservation without device or deployment SHA',async()=>{
  const f=await fixture({expired:true});
  const result=await runPeriodicCompanionReceiptRecovery({DB:db});
  assert.equal(result.receipt_status,'SETTLED');
  assert.equal((await f.read()).diagnosis.outcome,'NOT_SUBMITTED');
  assert.deepEqual(await f.commands(),[]);
  assert.equal((await runPeriodicCompanionReceiptRecovery({DB:db})).reason,'NO_OUTSTANDING_REMOTE_RECEIPT');
});

test('scheduled recovery never cancels or replays an expired claimed command',async()=>{
  const f=await fixture();
  assert.equal((await dispatchReservedCommand(db,f.args)).confirmed,true);
  const state=await f.read();
  state.receipt.deadline_at=Date.now()-1;
  await db.prepare('UPDATE mel_sovereignty_runtime_state SET state_json=? WHERE id=?').bind(JSON.stringify(state),SLOT).run();
  await db.prepare("UPDATE computer_commands SET status='RUNNING',claimed_at=? WHERE id=?").bind(Date.now(),f.state.receipt.command_id).run();
  const before=await f.commands();
  const result=await runPeriodicCompanionReceiptRecovery({DB:db});
  assert.equal(result.receipt_status,'PENDING');
  assert.equal(result.remote_status,'RUNNING');
  const waiter=createPeriodicCompanionReceiptStore(db,'ai');
  assert.equal(await waiter.checkMax2Slot(),'MAX2_LOCAL_CLAIM_OVERDUE');
  assert.deepEqual(await f.commands(),before);
  assert.equal((await f.read()).status,'PREPARED');
  await db.prepare("UPDATE computer_commands SET status='FAILED',finished_at=?,error_code='DEVICE_FAILURE' WHERE id=?")
    .bind(Date.now(),f.state.receipt.command_id).run();
  assert.equal(await waiter.checkMax2Slot(),null);
  assert.equal((await f.read()).status,'SETTLED');
  assert.equal((await f.commands()).length,before.length);
});

const INFRA_SLOT='companion-infrastructure-prevalidation:remote-receipt';
async function insertExpiredInfrastructureReservation(f){
  const state={...f.state,schema:'mel.infrastructure.remote-receipt/v1',
    receipt:{...f.state.receipt,command_id:crypto.randomUUID(),deadline_at:Date.now()-1}};
  await db.prepare('INSERT INTO mel_sovereignty_runtime_state VALUES(?,?,?)')
    .bind(INFRA_SLOT,JSON.stringify(state),Date.now()).run();
  return async()=>JSON.parse((await db.prepare('SELECT state_json FROM mel_sovereignty_runtime_state WHERE id=?')
    .bind(INFRA_SLOT).first()).state_json);
}

test('scheduled recovery settles a peer despite another active reservation',async()=>{
  const f=await fixture();
  const readPeer=await insertExpiredInfrastructureReservation(f);
  const result=await runPeriodicCompanionReceiptRecovery({DB:db});
  assert.equal(result.ok,false);
  assert.equal(result.receipt_status,'PENDING');
  assert.equal(result.recoveries.find(r=>r.authority==='source_control').receipt_status,'PENDING');
  assert.equal(result.recoveries.find(r=>r.authority==='infrastructure').receipt_status,'SETTLED');
  assert.deepEqual(await f.read(),f.state);
  assert.equal((await readPeer()).diagnosis.outcome,'NOT_SUBMITTED');
  assert.deepEqual(await f.commands(),[]);
});

test('scheduled recovery isolates a corrupt authority without clearing its fence',async()=>{
  const f=await fixture();
  const readPeer=await insertExpiredInfrastructureReservation(f);
  await db.prepare('UPDATE mel_sovereignty_runtime_state SET state_json=? WHERE id=?').bind('{}',SLOT).run();
  const result=await runPeriodicCompanionReceiptRecovery({DB:db});
  assert.equal(result.ok,false);
  assert.equal(result.recoveries.find(r=>r.authority==='source_control').receipt_reason,'RECEIPT_RECOVERY_UNAVAILABLE');
  assert.equal(result.recoveries.find(r=>r.authority==='infrastructure').receipt_status,'SETTLED');
  assert.deepEqual(await f.read(),{});
  assert.equal((await readPeer()).diagnosis.outcome,'NOT_SUBMITTED');
  assert.deepEqual(await f.commands(),[]);
  await assert.rejects(createPeriodicCompanionReceiptStore(db,'infrastructure').recoverOutstanding(),
    {code:'SOURCE_CONTROL_RECEIPT_INVALID'});
});


const AI_SLOT='companion-ai-prevalidation:remote-receipt';
async function insertAiReservation({expired=false}={}){
  const now=Date.now();
  const state={schema:'mel.ai.remote-receipt/v1',status:'PREPARED',dispatch_phase:'RESERVED',
    source_sha:null,receipt:{command_id:crypto.randomUUID(),device_id:'fixture-pc',
      action:'sovereignty.ai.invoke',prepared_at:now-120000,
      deadline_at:now+(expired?-5000:120000)}};
  await db.prepare('INSERT INTO mel_sovereignty_runtime_state VALUES(?,?,?)')
    .bind(AI_SLOT,JSON.stringify(state),now).run();
  return async()=>JSON.parse((await db.prepare('SELECT state_json FROM mel_sovereignty_runtime_state WHERE id=?')
    .bind(AI_SLOT).first()).state_json);
}
async function insertFixtureCompanion(){
  await ensureCompanionSovereigntyTables(db);
  const now=Date.now();
  await db.prepare('INSERT OR REPLACE INTO computer_devices(id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at,metadata) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .bind('fixture-pc','test-only','fixture','windows','[]','[]',0,now,now,
      JSON.stringify({engine_heartbeat_at:now})).run();
}

test('MAX2 reservation retries once after exact expired peer receipt recovery',async()=>{
  await db.batch([db.prepare('DELETE FROM computer_commands'),db.prepare('DELETE FROM mel_sovereignty_runtime_state')]);
  const readAi=await insertAiReservation({expired:true});
  await insertFixtureCompanion();
  const execute=createPeriodicCompanionReceiptStore(db,'source_control').createExecutor({DB:db},{
    sourceSha:'a'.repeat(40),deviceId:'fixture-pc',timeoutMs:5000,
  });
  const result=await execute({capability:'sovereignty.source_control',action:'health'});
  assert.equal(result.code,'COMPANION_SOVEREIGNTY_TIMEOUT',JSON.stringify(result));
  assert.equal((await readAi()).status,'SETTLED');
  const rows=await db.prepare('SELECT * FROM computer_commands').all();
  assert.equal(rows.results.length,1);
  assert.equal(rows.results[0].status,'FAILED');
  assert.equal(rows.results[0].error_code,'COMPANION_SOVEREIGNTY_TIMEOUT');
  const source=JSON.parse((await db.prepare('SELECT state_json FROM mel_sovereignty_runtime_state WHERE id=?')
    .bind(SLOT).first()).state_json);
  assert.equal(source.status,'SETTLED');
});

test('MAX2 opt-in retries only pre-admission contention five times and returns an explicit no-execution proof',async()=>{
  await db.batch([db.prepare('DELETE FROM computer_commands'),db.prepare('DELETE FROM mel_sovereignty_runtime_state')]);
  const readAi=await insertAiReservation({expired:false});
  await insertFixtureCompanion();
  const execute=createPeriodicCompanionReceiptStore(db,'source_control').createExecutor({DB:db},{
    sourceSha:'a'.repeat(40),deviceId:'fixture-pc',timeoutMs:1000,retryPreAdmissionContention:true,
  });
  const result=await execute({capability:'sovereignty.source_control',action:'health'});
  assert.equal(result.code,'MAX2_CONTENTION_RETRY_EXHAUSTED',JSON.stringify(result));
  assert.equal(result.execution_outcome,'NOT_SUBMITTED');
  assert.equal(result.executed,false);
  assert.equal(result.device_reported,false);
  assert.equal(result.admitted,false);
  assert.equal(result.attempts,5);
  assert.equal(result.acquisition_attempt_ids.length,5);
  assert.equal(new Set(result.acquisition_attempt_ids).size,5);
  assert.ok(result.acquisition_attempt_ids.every(id=>/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)));
  assert.match(result.command_id,/^[0-9a-f-]{36}$/);
  assert.equal((await readAi()).status,'PREPARED');
  assert.deepEqual((await db.prepare('SELECT * FROM computer_commands').all()).results,[]);
  assert.equal((await db.prepare('SELECT * FROM mel_sovereignty_runtime_state WHERE id=?')
    .bind(SLOT).first()),null);
});

test('MAX2 does not retry through a live peer receipt reservation',async()=>{
  await db.batch([db.prepare('DELETE FROM computer_commands'),db.prepare('DELETE FROM mel_sovereignty_runtime_state')]);
  const readAi=await insertAiReservation({expired:false});
  await insertFixtureCompanion();
  const execute=createPeriodicCompanionReceiptStore(db,'source_control').createExecutor({DB:db},{
    sourceSha:'a'.repeat(40),deviceId:'fixture-pc',timeoutMs:1000,
  });
  const result=await execute({capability:'sovereignty.source_control',action:'health'});
  assert.equal(result.code,'COMPANION_RECEIPT_SLOT_BUSY',JSON.stringify(result));
  assert.equal((await readAi()).status,'PREPARED');
  assert.deepEqual((await db.prepare('SELECT * FROM computer_commands').all()).results,[]);
  assert.equal((await db.prepare('SELECT * FROM mel_sovereignty_runtime_state WHERE id=?')
    .bind(SLOT).first()),null);
});
