import { runCompanionAiPrevalidationRuntime } from '../../src/portability/companion-ai-prevalidation-runtime.js';
import { planSha256 } from '../../src/portability/atomic-dispatch.mjs';
import { createPeriodicCompanionReceiptStore } from '../../src/portability/periodic-companion-receipt-store.js';
import { ensureCompanionSovereigntyTables } from '../../src/portability/companion-sovereignty-executor.js';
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

async function peerReceiptFixture(){
  const db=sqliteD1({transactionalBatch:true});
  await ensureCompanionSovereigntyTables(db);
  await db.prepare(`CREATE TABLE mel_sovereignty_runtime_state(
    id TEXT PRIMARY KEY,state_json TEXT NOT NULL,updated_at INTEGER NOT NULL)`).run();
  const now=Date.now()-1000;
  await db.prepare(`INSERT INTO computer_devices(id,token_hash,name,platform,capabilities,allowed_apps,
    halted,created_at,last_seen_at,metadata) VALUES(?,?,?,?,?,?,?,?,?,?)`)
    .bind('device-1','fixture','fixture','windows','[]','[]',0,now,now,
      JSON.stringify({engine_heartbeat_at:now,engine_version:'1.5.31',local_compute_enabled:true})).run();
  return db;
}

const periodicAuthorities={
  source_control:{id:'companion-source-control-prevalidation:remote-receipt',
    schema:'mel.source-control.remote-receipt/v1',capability:'sovereignty.source_control'},
  infrastructure:{id:'companion-infrastructure-prevalidation:remote-receipt',
    schema:'mel.infrastructure.remote-receipt/v1',capability:'sovereignty.storage'},
  ai:{id:'companion-ai-prevalidation:remote-receipt',
    schema:'mel.ai.remote-receipt/v1',capability:'sovereignty.ai'},
};
for(const [pendingAuthority,otherAuthority] of Object.keys(periodicAuthorities).flatMap(a=>
  Object.keys(periodicAuthorities).filter(b=>a!==b).map(b=>[a,b]))){
  test(`pending ${pendingAuthority} receipt fences ${otherAuthority} queue admission`,async()=>{
    const db=await peerReceiptFixture();
    try{
      const {id,schema,capability}=periodicAuthorities[pendingAuthority];
      const now=Date.now();
      const state={schema,
        status:'PREPARED',source_sha:'a'.repeat(40),receipt:{command_id:'older',device_id:'device-1',
          action:capability+'.health',
          prepared_at:now-1000,deadline_at:now+1000}};
      await db.prepare('INSERT INTO mel_sovereignty_runtime_state VALUES(?,?,?)')
        .bind(id,JSON.stringify(state),now).run();
      const execute=createPeriodicCompanionReceiptStore(db,otherAuthority).createExecutor({DB:db},
        {sourceSha:'a'.repeat(40),deviceId:'device-1',timeoutMs:1000});
      const result=await execute({capability:periodicAuthorities[otherAuthority].capability,action:'health'});
      assert.equal(result.code,'COMPANION_RECEIPT_PERSISTENCE_UNVERIFIED');
      assert.equal((await db.prepare('SELECT * FROM computer_commands').all()).results.length,0);
      assert.equal((await db.prepare('SELECT * FROM mel_sovereignty_runtime_state').all()).results.length,1);
    }finally{db.close();}
  });
}

test('simultaneous periodic authorities observing empty peer slots admit only one queue write',async()=>{
  const db=await peerReceiptFixture();
  let arrived=0,release;
  const barrier=new Promise(resolve=>release=resolve);
  function binding(){
    let reads=0;
    return {async batch(statements){
      const results=await db.batch(statements);
      if(results[1]?.meta?.changes===1){
        await db.prepare("UPDATE computer_commands SET status='SUCCEEDED',result_json=? WHERE status='PENDING'")
          .bind(JSON.stringify({outputs:[{ok:true}]})).run();
      }
      return results;
    },prepare(sql){
      const stmt=db.prepare(sql);
      if(sql.includes('SELECT state_json FROM mel_sovereignty_runtime_state')){
        const first=stmt.first.bind(stmt);
        stmt.first=async(...args)=>{
          const row=await first(...args);
          if(++reads===3){if(++arrived===3)release();await barrier;}
          return row;
        };
      }
      return stmt;
    }};
  }
  try{
    const a=binding(),b=binding(),c=binding(),opts={sourceSha:'a'.repeat(40),deviceId:'device-1',timeoutMs:10000};
    const git=createPeriodicCompanionReceiptStore(a,'source_control').createExecutor({DB:a},opts);
    const infra=createPeriodicCompanionReceiptStore(b,'infrastructure').createExecutor({DB:b},opts);
    const ai=createPeriodicCompanionReceiptStore(c,'ai').createExecutor({DB:c},opts);
    const results=await Promise.all([
      git({capability:'sovereignty.source_control',action:'health'}),
      infra({capability:'sovereignty.storage',action:'health'}),
      ai({capability:'sovereignty.ai',action:'health'}),
    ]);
    assert.equal(arrived,3);
    assert.equal(results.filter(row=>row.ok===true).length,1);
    assert.equal(results.filter(row=>row.code==='COMPANION_RECEIPT_PERSISTENCE_UNVERIFIED').length,2);
    assert.equal((await db.prepare('SELECT * FROM computer_commands').all()).results.length,1);
    assert.equal((await db.prepare('SELECT * FROM mel_sovereignty_runtime_state').all()).results.length,1);
  }finally{db.close();}
});

test('periodic local AI recovers its own receipt without sending another probe',async()=>{
  const {db,id,state,plan}=await receiptRecoveryFixture();
  const {id:aiId,schema,capability}=periodicAuthorities.ai;
  try{
    const aiState={...state,schema,source_sha:null,receipt:{...state.receipt,action:capability+'.health'}};
    const aiPlan=JSON.stringify({...JSON.parse(plan),steps:[{action:aiState.receipt.action}]});
    await db.prepare('UPDATE mel_sovereignty_runtime_state SET id=?,state_json=? WHERE id=?')
      .bind(aiId,JSON.stringify(aiState),id).run();
    const run=()=>runCompanionAiPrevalidationRuntime({DB:db},{force:true});
    assert.equal((await run()).reason,'REMOTE_RECEIPT_PENDING');
    await db.prepare('INSERT INTO computer_commands VALUES(?,?,?,?,?,?)')
      .bind('command-1','device-1',aiPlan,'RUNNING',null,null).run();
    assert.equal((await run()).reason,'REMOTE_RECEIPT_PENDING');
    await db.prepare('UPDATE computer_commands SET status=?,result_json=? WHERE id=?')
      .bind('SUCCEEDED',JSON.stringify({outputs:[{ready:true,model:'fixture'}]}),'command-1').run();
    const result=await run();
    assert.equal(result.reason,'REMOTE_RECEIPT_RECONCILED');
    assert.equal(result.skipped,true);
    assert.equal(result.prevalidated,undefined);
    assert.equal((await db.prepare('SELECT * FROM computer_commands').all()).results.length,1);
  }finally{db.close();}
});

test('periodic recovery expires only the exact overdue and unclaimed command',async()=>{
  for(const [status,claimedAt,finishedAt,deadlineOffset,wrongAction,wrongDevice,canExpire] of [
    ['PENDING',null,null,-1000,false,false,true],
    ['PENDING',null,null,120000,false,false,false],
    ['RUNNING',1000,null,-1000,false,false,false],
    ['CLAIMED',1000,null,-1000,false,false,false],
    ['PENDING',1000,null,-1000,false,false,false],
    ['PENDING',null,1000,-1000,false,false,false],
    ['PENDING',null,null,-1000,true,false,false],
    ['PENDING',null,null,-1000,false,true,false],
  ]){
    const {db,id,state,plan}=await receiptRecoveryFixture();
    try{
      await db.prepare('ALTER TABLE computer_commands ADD COLUMN claimed_at INTEGER').run();
      await db.prepare('ALTER TABLE computer_commands ADD COLUMN finished_at INTEGER').run();
      const now=Date.now();
      state.receipt.prepared_at=now-120000;
      state.receipt.deadline_at=now+deadlineOffset;
      await db.prepare('UPDATE mel_sovereignty_runtime_state SET state_json=? WHERE id=?')
        .bind(JSON.stringify(state),id).run();
      const remotePlan=wrongAction
        ? JSON.stringify({...JSON.parse(plan),steps:[{action:'sovereignty.source_control.health'}]})
        : plan;
      const actualPlan=wrongAction&&JSON.parse(remotePlan).steps[0].action===state.receipt.action
        ? JSON.stringify({...JSON.parse(plan),steps:[{action:'sovereignty.source_control.seed'}]})
        : remotePlan;
      await db.prepare(`INSERT INTO computer_commands(id,device_id,plan_json,status,result_json,error_code,claimed_at,finished_at)
        VALUES(?,?,?,?,?,?,?,?)`)
        .bind('command-1',wrongDevice?'other-device':'device-1',actualPlan,status,null,null,claimedAt,finishedAt).run();
      const recovered=await createPeriodicCompanionReceiptStore(db,'source_control').recoverOutstanding();
      assert.equal(recovered.reason,canExpire?'REMOTE_RECEIPT_RECONCILED':'REMOTE_RECEIPT_PENDING');
      assert.equal(recovered.replay_safe,false);
      const command=await db.prepare('SELECT * FROM computer_commands WHERE id=?').bind('command-1').first();
      assert.equal(command.status,canExpire?'FAILED':status);
      assert.equal(command.error_code,canExpire?'COMPANION_PERIODIC_RECEIPT_EXPIRED':null);
      if(canExpire){
        assert.ok(command.finished_at>=now);
        assert.equal(recovered.receipt_reason,'EXPIRED_PENDING_COMMAND_CANCELLED');
      }else{
        assert.equal(command.claimed_at,claimedAt);
        assert.equal(command.finished_at,finishedAt);
      }
      const saved=JSON.parse((await db.prepare('SELECT state_json FROM mel_sovereignty_runtime_state WHERE id=?')
        .bind(id).first()).state_json);
      assert.equal(saved.status,canExpire?'SETTLED':'PREPARED');
      assert.equal((await db.prepare('SELECT * FROM computer_commands').all()).results.length,1);
    }finally{db.close();}
  }
});

test('only expired fenced reservations can be settled when the queue row is absent',async()=>{
  for(const [phase,expired,settles] of [
    ['RESERVED',true,true],['RESERVED',false,false],
    ['DISPATCHING',true,false],[undefined,true,false],
  ]){
    const {db,id,state}=await receiptRecoveryFixture();
    try{
      const now=Date.now();
      state.dispatch_phase=phase;
      state.receipt.prepared_at=now-120000;
      state.receipt.deadline_at=now+(expired?-1000:120000);
      await db.prepare('UPDATE mel_sovereignty_runtime_state SET state_json=? WHERE id=?')
        .bind(JSON.stringify(state),id).run();
      const result=await createPeriodicCompanionReceiptStore(db,'source_control').recoverOutstanding();
      assert.equal(result.reason,settles?'REMOTE_RECEIPT_RECONCILED':'REMOTE_RECEIPT_PENDING');
      assert.equal(result.remote_status,settles?'NOT_SUBMITTED':'UNKNOWN');
      const saved=JSON.parse((await db.prepare('SELECT state_json FROM mel_sovereignty_runtime_state WHERE id=?')
        .bind(id).first()).state_json);
      assert.equal(saved.status,settles?'SETTLED':'PREPARED');
      if(settles)assert.equal(saved.diagnosis.reason,'EXPIRED_RESERVATION_NOT_DISPATCHED');
      assert.equal((await db.prepare('SELECT * FROM computer_commands').all()).results.length,0);
    }finally{db.close();}
  }
});

test('a late dispatcher cannot insert after its reservation is recovered',async()=>{
  const db=await peerReceiptFixture();
  let raced=false;
  const wrapper={prepare:sql=>db.prepare(sql),async batch(statements){
    // Pause before the transaction, not inside it.
    if(!raced){
      raced=true;
      await new Promise(resolve=>setTimeout(resolve,1100));
      const recovery=await createPeriodicCompanionReceiptStore(db,'source_control').recoverOutstanding();
      assert.equal(recovery.receipt_reason,'EXPIRED_RESERVATION_NOT_DISPATCHED');
    }
    return db.batch(statements);
  }};
  try{
    const execute=createPeriodicCompanionReceiptStore(wrapper,'source_control').createExecutor({DB:wrapper},{
      sourceSha:'a'.repeat(40),deviceId:'device-1',timeoutMs:1000,
    });
    const result=await execute({capability:'sovereignty.source_control',action:'health'});
    assert.equal(raced,true);
    assert.equal(result.ok,false);
    assert.equal((await db.prepare('SELECT * FROM computer_commands').all()).results.length,0);
  }finally{db.close();}
});

for(const lostAck of [false,true]){
  test(`periodic transaction ${lostAck?'lost acknowledgement':'rollback'} never submits twice`,async()=>{
    const db=await peerReceiptFixture();
    let batches=0;
    const wrapper={prepare:sql=>db.prepare(sql),async batch(statements){
      batches++;
      if(lostAck){
        await db.batch(statements);
        await db.prepare("UPDATE computer_commands SET status='SUCCEEDED',result_json=?")
          .bind(JSON.stringify({outputs:[{proof:'recovered'}]})).run();
        throw Error('ack lost after commit');
      }
      return db.batch([statements[0],{async run(){throw Error('interruption between writes');}}]);
    }};
    try{
      const store=createPeriodicCompanionReceiptStore(wrapper,'source_control');
      const execute=store.createExecutor({DB:wrapper},{sourceSha:'a'.repeat(40),deviceId:'device-1',timeoutMs:1000});
      const result=await execute({capability:'sovereignty.source_control',action:'health'});
      assert.equal(batches,1);
      assert.equal(result.ok,lostAck);
      const rows=(await db.prepare('SELECT * FROM computer_commands').all()).results;
      assert.equal(rows.length,lostAck?1:0);
      if(lostAck)assert.equal(result.proof,'recovered');
      assert.equal(await store.recoverOutstanding(),null);
    }finally{db.close();}
  });
}

for(const [pendingAuthority,otherAuthority] of Object.keys(periodicAuthorities).flatMap(a=>
  Object.keys(periodicAuthorities).filter(b=>a!==b).map(b=>[a,b]))){
  test(`periodic ${otherAuthority} recovers an interrupted ${pendingAuthority} reservation without dispatch`,async()=>{
    const db=await peerReceiptFixture();
    try{
      const {id,schema,capability}=periodicAuthorities[pendingAuthority];
      const now=Date.now();
      const state={schema,status:'PREPARED',dispatch_phase:'RESERVED',source_sha:'a'.repeat(40),
        receipt:{command_id:'peer-command',device_id:'device-1',action:capability+'.health',
          prepared_at:now-5000,deadline_at:now+60000}};
      const insert=()=>db.prepare('INSERT INTO mel_sovereignty_runtime_state VALUES(?,?,?)')
        .bind(id,JSON.stringify(state),now).run();
      await insert();
      const store=createPeriodicCompanionReceiptStore(db,otherAuthority);
      assert.equal((await store.recoverOutstanding()).reason,'REMOTE_RECEIPT_PENDING');
      assert.equal((await db.prepare('SELECT * FROM computer_commands').all()).results.length,0);
      state.receipt.deadline_at=now-1000;
      await db.prepare('UPDATE mel_sovereignty_runtime_state SET state_json=? WHERE id=?')
        .bind(JSON.stringify(state),id).run();
      const result=await store.recoverOutstanding();
      assert.equal(result.reason,'REMOTE_RECEIPT_RECONCILED');
      assert.equal(result.remote_status,'NOT_SUBMITTED');
      assert.equal(result.replay_safe,false);
      const rows=(await db.prepare('SELECT * FROM mel_sovereignty_runtime_state').all()).results;
      assert.equal(rows.length,1);
      assert.equal(rows[0].id,id);
      assert.equal(JSON.parse(rows[0].state_json).status,'SETTLED');
      assert.equal((await db.prepare('SELECT * FROM computer_commands').all()).results.length,0);
      assert.equal(await store.recoverOutstanding(),null);
    }finally{db.close();}
  });
}


for(const [pendingAuthority,otherAuthority] of Object.keys(periodicAuthorities).flatMap(a=>
  Object.keys(periodicAuthorities).filter(b=>a!==b).map(b=>[a,b]))){
  test(`periodic ${otherAuthority} recovers bound peer commands after restart (${pendingAuthority})`,async()=>{
    for(const scenario of [
      {status:'PENDING',expired:true,settles:true},
      {status:'PENDING',expired:false,settles:false},
      {status:'CLAIMED',expired:true,claimed:true,settles:false},
      {status:'RUNNING',expired:true,claimed:true,settles:false},
      {status:'PENDING',expired:true,claimed:true,settles:false},
      {status:'PENDING',expired:true,wrongSession:true,settles:false},
      {status:'PENDING',expired:true,wrongPlan:true,settles:false},
      {status:'SUCCEEDED',expired:true,claimed:true,terminal:true,settles:true},
    ]){
      const db=await peerReceiptFixture();
      try{
        const {id,schema,capability}=periodicAuthorities[pendingAuthority];
        const now=Date.now();
        const action=capability+'.health';
        const plan=JSON.stringify({schema:'mel.sovereignty.local-command/v1',
          internal_executor:true,owner_authorized:true,steps:[{action}]});
        const state={schema,status:'PREPARED',dispatch_phase:'DISPATCHING',
          source_sha:'a'.repeat(40),session_id:'peer-session',
          plan_sha256:await planSha256(plan),
          receipt:{command_id:'peer-command',device_id:'device-1',action,
            prepared_at:now-120000,deadline_at:now+(scenario.expired?-1000:120000)}};
        const actualPlan=scenario.wrongPlan?plan+' ':plan;
        await db.prepare('INSERT INTO mel_sovereignty_runtime_state VALUES(?,?,?)')
          .bind(id,JSON.stringify(state),now).run();
        await db.prepare(`INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,
          created_at,claimed_at,finished_at,result_json,error_code) VALUES(?,?,?,?,?,?,?,?,?,?)`)
          .bind('peer-command','device-1',scenario.wrongSession?'other-session':'peer-session',
            actualPlan,scenario.status,now-120000,scenario.claimed?now-110000:null,
            scenario.terminal?now-2000:null,
            scenario.terminal?JSON.stringify({outputs:[{ok:true,proof:'private'}]}):null,null).run();
        const before=await db.prepare('SELECT * FROM computer_commands').first();
        const result=await createPeriodicCompanionReceiptStore(db,otherAuthority).recoverOutstanding();
        assert.equal(result.reason,scenario.settles?'REMOTE_RECEIPT_RECONCILED':'REMOTE_RECEIPT_PENDING',
          JSON.stringify(scenario));
        assert.equal(result.replay_safe,false);
        const commands=(await db.prepare('SELECT * FROM computer_commands').all()).results;
        assert.equal(commands.length,1);
        const savedRows=(await db.prepare('SELECT * FROM mel_sovereignty_runtime_state').all()).results;
        assert.equal(savedRows.length,1);
        assert.equal(savedRows[0].id,id);
        const saved=JSON.parse(savedRows[0].state_json);
        assert.equal(saved.status,scenario.settles?'SETTLED':'PREPARED');
        if(scenario.settles&&!scenario.terminal){
          assert.equal(commands[0].status,'FAILED');
          assert.equal(commands[0].error_code,'COMPANION_PERIODIC_RECEIPT_EXPIRED');
          assert.ok(commands[0].finished_at>=now);
          assert.equal(saved.diagnosis.reason,'EXPIRED_PENDING_COMMAND_CANCELLED');
        }else{
          assert.deepEqual(commands[0],before);
        }
        if(scenario.terminal){
          assert.equal(saved.diagnosis.outcome,'SUCCEEDED');
          assert.equal(JSON.stringify(saved).includes('private'),false);
        }
        if(!scenario.settles)assert.deepEqual(saved,state);
      }finally{db.close();}
    }
  });
}
