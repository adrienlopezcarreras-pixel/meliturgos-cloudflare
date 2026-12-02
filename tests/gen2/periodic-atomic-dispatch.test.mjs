import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {dispatchReservedCommand, settleExpiredReservation} from '../../src/portability/atomic-dispatch.mjs';

// Unlike the current repository helper, this adapter uses a real transaction.
// It can inject a failure at the boundary or lose the response after commit.
function bindDb(sqlite, { failAfterFirst=false, loseAck=false, resetChanges=false }={}) {
  return {
    prepare(sql) {
      let params=[];
      return {bind(...args){params=args;return this;},
        async run(){const r=sqlite.prepare(sql).run(...params);return {success:true,meta:{changes:Number(r.changes)}};}};
    },
    async batch(statements){
      sqlite.exec('BEGIN IMMEDIATE');
      let committed=false;
      try {
        const results=[];
        for (const stmt of statements) {
          results.push(await stmt.run());
          if(resetChanges) sqlite.exec("UPDATE mel_sovereignty_runtime_state SET updated_at=updated_at WHERE 0");
          if (failAfterFirst && results.length===1) throw Error('injected interruption');
        }
        sqlite.exec('COMMIT'); committed=true;
        if (loseAck) throw Error('injected lost acknowledgement');
        return results;
      } catch(e) { if(!committed)sqlite.exec('ROLLBACK');throw e; }
    }
  };
}
const SLOT='companion-source-control-prevalidation:remote-receipt';
function fixture(expired=false) {
  const dir=mkdtempSync(join(tmpdir(),'mel-atomic-'));
  const path=join(dir,'test.sqlite');
  const a=new DatabaseSync(path), b=new DatabaseSync(path);
  a.exec(`CREATE TABLE mel_sovereignty_runtime_state(id TEXT PRIMARY KEY,state_json TEXT NOT NULL,updated_at INTEGER NOT NULL);
  CREATE TABLE computer_commands(id TEXT PRIMARY KEY,device_id TEXT NOT NULL,session_id TEXT NOT NULL,plan_json TEXT NOT NULL,status TEXT NOT NULL,created_at INTEGER NOT NULL);`);
  const now=Date.now();
  const state={schema:'mel.source-control.remote-receipt/v1',status:'PREPARED',dispatch_phase:'RESERVED',source_sha:'a'.repeat(40),receipt:{command_id:'command-1',device_id:'pc-1',action:'sovereignty.source_control.health',prepared_at:now-120000,deadline_at:now+(expired?-1000:120000)}};
  const raw=JSON.stringify(state);
  a.prepare('INSERT INTO mel_sovereignty_runtime_state VALUES(?,?,?)').run(SLOT,raw,now);
  const planJson=JSON.stringify({schema:'mel.sovereignty.local-command/v1',internal_executor:true,owner_authorized:true,steps:[{action:state.receipt.action}]});
  const args={slot:SLOT,raw,sessionId:'session-1',planJson};
  return {a,b,args,state,raw,read:()=>JSON.parse(b.prepare('SELECT state_json FROM mel_sovereignty_runtime_state').get().state_json),count:()=>b.prepare('SELECT count(*) n FROM computer_commands').get().n,close(){a.close();b.close();rmSync(dir,{recursive:true,force:true})}};
}
async function using(fn,expired=false){const f=fixture(expired);try{await fn(f)}finally{f.close()}}
test('successful batch stores exactly one command and dispatching state',()=>using(async f=>{
  assert.equal((await dispatchReservedCommand(bindDb(f.a),f.args)).confirmed,true);
  assert.equal(f.count(),1);assert.equal(f.read().dispatch_phase,'DISPATCHING');
}));
test('failure between writes rolls back both',()=>using(async f=>{
  assert.equal((await dispatchReservedCommand(bindDb(f.a,{failAfterFirst:true}),f.args)).confirmed,false);
  assert.equal(f.count(),0);assert.deepEqual(f.read(),f.state);
}));
test('lost acknowledgement leaves committed receipt and never resubmits',()=>using(async f=>{
  assert.equal((await dispatchReservedCommand(bindDb(f.a,{loseAck:true}),f.args)).confirmed,false);
  assert.equal(f.count(),1);assert.equal(f.read().dispatch_phase,'DISPATCHING');
  assert.equal((await dispatchReservedCommand(bindDb(f.b),f.args)).confirmed,false);
  assert.equal(f.count(),1);
}));
test('expired reservation cannot be dispatched and can be recovered',()=>using(async f=>{
  assert.equal((await dispatchReservedCommand(bindDb(f.a),f.args)).confirmed,false);
  assert.equal(await settleExpiredReservation(bindDb(f.b),f.args),true);
  assert.equal(f.count(),0);assert.equal(f.read().diagnosis.outcome,'NOT_SUBMITTED');
},true));
test('stale writer cannot dispatch after reservation is settled',()=>using(async f=>{
  assert.equal(await settleExpiredReservation(bindDb(f.b),f.args),true);
  assert.equal((await dispatchReservedCommand(bindDb(f.a),f.args)).confirmed,false);assert.equal(f.count(),0);
},true));
test('collision on another device does not overwrite or release the receipt',()=>using(async f=>{
  f.a.prepare('INSERT INTO computer_commands VALUES(?,?,?,?,?,?)').run('command-1','pc-2','other-session',f.args.planJson,'RUNNING',Date.now());
  assert.equal((await dispatchReservedCommand(bindDb(f.a),f.args)).confirmed,false);
  assert.equal(await settleExpiredReservation(bindDb(f.b),f.args),false);
  assert.equal(f.count(),1);assert.deepEqual(f.read(),f.state);
},true));
test('unexpired reservation cannot be settled',()=>using(async f=>{
  assert.equal(await settleExpiredReservation(bindDb(f.b),f.args),false);
  assert.deepEqual(f.read(),f.state);
}));
test('wrong plan fails before transaction',()=>using(async f=>{
  await assert.rejects(dispatchReservedCommand(bindDb(f.a),{...f.args,planJson:'{}'}),/MEL_ATOMIC_PLAN_MISMATCH/);
  assert.equal(f.count(),0);
}));
test('no transactional batch means fail closed',()=>using(async f=>{
  await assert.rejects(dispatchReservedCommand({},f.args),/MEL_ATOMIC_BATCH_REQUIRED/);
  assert.equal(f.count(),0);
}));
test('legacy dispatching cannot be falsely marked not submitted',()=>using(async f=>{
  await assert.rejects(settleExpiredReservation(bindDb(f.b),{...f.args,raw:JSON.stringify({...f.state,dispatch_phase:'DISPATCHING'})}),/MEL_ATOMIC_RESERVATION_INVALID/);
  assert.equal(f.count(),0);
},true));
test('unexpired duplicate command ID causes rollback, not overwrite',()=>using(async f=>{
  f.a.prepare('INSERT INTO computer_commands VALUES(?,?,?,?,?,?)').run('command-1','pc-2','other-session',f.args.planJson,'RUNNING',Date.now());
  assert.equal((await dispatchReservedCommand(bindDb(f.a),f.args)).confirmed,false);
  assert.equal(f.count(),1);assert.deepEqual(f.read(),f.state);
  assert.equal(f.b.prepare('SELECT device_id FROM computer_commands').get().device_id,'pc-2');
}));
test('database error on registry transition rolls back the queue insertion',()=>using(async f=>{
  f.a.exec("CREATE TRIGGER reject_transition BEFORE UPDATE ON mel_sovereignty_runtime_state BEGIN SELECT RAISE(ABORT,'transition refused'); END;");
  assert.equal((await dispatchReservedCommand(bindDb(f.a),f.args)).confirmed,false);
  assert.equal(f.count(),0);assert.deepEqual(f.read(),f.state);
}));

test('silent registry write refusal must roll back queue insertion',()=>using(async f=>{
  f.a.exec('CREATE TRIGGER ignore_transition BEFORE UPDATE ON mel_sovereignty_runtime_state BEGIN SELECT RAISE(IGNORE); END;');
  assert.equal((await dispatchReservedCommand(bindDb(f.a),f.args)).confirmed,false);
  assert.equal(f.count(),0);assert.deepEqual(f.read(),f.state);
}));
test('expired reservation cannot advance from an identical preexisting command',()=>using(async f=>{
  const r=f.state.receipt;
  f.a.prepare('INSERT INTO computer_commands VALUES(?,?,?,?,?,?)').run(r.command_id,r.device_id,f.args.sessionId,f.args.planJson,'RUNNING',r.prepared_at);
  assert.equal((await dispatchReservedCommand(bindDb(f.a),f.args)).confirmed,false);
  assert.equal(f.count(),1);assert.deepEqual(f.read(),f.state);
},true));
test('silent queue write refusal cannot advance the reservation',()=>using(async f=>{
  f.a.exec('CREATE TRIGGER ignore_insert BEFORE INSERT ON computer_commands BEGIN SELECT RAISE(IGNORE); END;');
  assert.equal((await dispatchReservedCommand(bindDb(f.a),f.args)).confirmed,false);
  assert.equal(f.count(),0);assert.deepEqual(f.read(),f.state);
}));
test('registry rewrite by a trigger cannot commit an incoherent queue entry',()=>using(async f=>{
  f.a.exec("CREATE TRIGGER rewrite_transition AFTER UPDATE ON mel_sovereignty_runtime_state BEGIN UPDATE mel_sovereignty_runtime_state SET state_json='{}' WHERE id=NEW.id; END;");
  assert.equal((await dispatchReservedCommand(bindDb(f.a),f.args)).confirmed,false);
  assert.equal(f.count(),0);assert.deepEqual(f.read(),f.state);
}));

test('transaction does not depend on changes() carrying across statements',()=>using(async f=>{
  assert.equal((await dispatchReservedCommand(bindDb(f.a,{resetChanges:true}),f.args)).confirmed,true);
  assert.equal(f.count(),1);assert.equal(f.read().dispatch_phase,'DISPATCHING');
}));
test('stale retry cannot recreate a removed queue row from a previous dispatch snapshot',()=>using(async f=>{
  assert.equal((await dispatchReservedCommand(bindDb(f.a),f.args)).confirmed,true);
  const dispatched=f.read();
  f.a.exec('DELETE FROM computer_commands');
  assert.equal((await dispatchReservedCommand(bindDb(f.b),f.args)).confirmed,false);
  assert.equal(f.count(),0);assert.deepEqual(f.read(),dispatched);
}));
