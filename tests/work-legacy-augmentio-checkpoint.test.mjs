import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {sqliteD1} from './helpers/sqlite-d1.mjs';
import {CapabilityBus} from '../src/capabilities/capability-bus.js';
import {registerWorkCapabilities} from '../src/capabilities/work-capabilities.js';
import {D1WorkDagStore} from '../src/work/d1-work-dag-store.js';
import {verifyWorkDag, WorkDagRunner} from '../src/work/work-dag.js';
import {acquireD1WorkRunLease, releaseD1WorkRunLease} from '../src/work/d1-work-run-lease.js';

// Produced on 725fccd77 by the original runner with a fixed clock, one
// in-process Augmentio fixture (no testsPassed) and maxSteps=1. Never sign
// this fixture with today's implementation to "correct" its historical hash.
const fixture=()=>JSON.parse(readFileSync(new URL('./fixtures/work/augmentio-before-json-normalization.json',import.meta.url)));
const context={owner:'work-fixture',permissions:[],requestId:'old-work'};
const mismatch={code:'WORK_DAG_INTEGRITY_MISMATCH'};
async function setup(t,dag=fixture()){
 const db=sqliteD1();
 t.after(()=>db.close?.());
 const store=new D1WorkDagStore(db,dag.id);
 await store.init();
 await db.prepare('INSERT INTO work_dags(id,job_id,status,record_json,created_at,updated_at) VALUES(?,?,?,?,?,?)')
  .bind(dag.id,dag.job_id,dag.status,JSON.stringify(dag),dag.created_at,dag.updated_at).run();
 const row=()=>db.prepare('SELECT * FROM work_dags WHERE id=?').bind(dag.id).first();
 return {db,store,row};
}
test('legacy Work reload verifies the original bytes with no test pass, write or execution',async t=>{
 const old=fixture();
 await assert.rejects(verifyWorkDag(old),mismatch);
 const {db,row}=await setup(t,old);
 const before=await row(),statements=[];
 const bus=new CapabilityBus();
 registerWorkCapabilities(bus,{db:{prepare(sql){statements.push(sql);return db.prepare(sql);}}});
 const replies=await Promise.all(Array.from({length:64},(_,i)=>bus.execute(
  i%2?'work.status':'work.artifacts',{id:old.id},context)));
 for(const [i,result] of replies.entries()){
  assert.equal(result.status,'RUNNING');
  if(i%2===0)assert.deepEqual(result.artifacts,old.artifacts);
 }
 assert.ok(statements.every(s=>/^SELECT /.test(s)));
 const restored=await new D1WorkDagStore(db,old.id).load({readOnly:true});
 assert.equal(restored.integrity_sha256,old.integrity_sha256);
 assert.deepEqual(JSON.parse(JSON.stringify(restored)),old);
 assert.equal(restored.nodes[0].result.best.testsPassed,undefined);
 assert.ok(await verifyWorkDag(restored));
 assert.deepEqual(await row(),before);
});
test('a later authorized Work run starts only the next step and uses current serialization',async t=>{
 const {db,store,row}=await setup(t);
 const before=await row(),calls=[];
 const runner=new WorkDagRunner({store,executors:{
  AUGMENTIO:async()=>{calls.push('replay');throw Error('replay');},
  TASK:async node=>{calls.push(node.id);return {completed:node.id};}
 }});
 await db.prepare('CREATE TABLE dev_bridge_state (bridge_id TEXT PRIMARY KEY,status TEXT)').run();
 const lease=await acquireD1WorkRunLease(db,store.dagId);
 store.bindRunLease(lease);
 try{
  await assert.rejects(runner.run(null,{assertActive:()=>{throw Error('STOP');}}),/STOP/);
  assert.deepEqual(await row(),before);
  assert.deepEqual(calls,[]);
  const done=await runner.run();
  assert.equal(done.status,'COMPLETED');
  const persisted=JSON.parse((await row()).record_json);
  assert.ok(await verifyWorkDag(persisted));
  assert.deepEqual(persisted.artifacts,fixture().artifacts);
  assert.equal((await runner.run()).status,'COMPLETED');
  assert.deepEqual(calls,['two']);
 }finally{await releaseD1WorkRunLease(db,lease);}
});
for(const [what,mutate] of Object.entries({
 goal:d=>d.goal+='!',candidate:d=>d.nodes[0].result.candidates[0].text+='!',
 artifact:d=>d.artifacts[0].artifact.text+='!',proof:d=>d.integrity_sha256='0'.repeat(64),
 tests:d=>d.nodes[0].result.best.testsPassed=true,explicitNull:d=>d.nodes[0].result.candidates[0].testsPassed=null,
 action:d=>d.nodes[1].payload={capability:'other'},audit:d=>d.audit.pop(),
 redactedExtra:d=>d.nodes[0].result.password='extra',deepExtra:d=>d.nodes[0].result.candidates[0].provenance.provider='other',
 future:d=>d.updated_at=Date.UTC(2027,0,1)
})){
 test('legacy Work refuses modified '+what+' without rewriting the row',async t=>{
  const dag=fixture();mutate(dag);
  const {store,row}=await setup(t,dag);
  const before=await row();
  await assert.rejects(store.load({readOnly:true}),mismatch);
  await assert.rejects(store.load(),mismatch);
  assert.deepEqual(await row(),before);
 });
}
for(const field of ['job_id','status','created_at','updated_at']){
 test('legacy Work refuses a divergent '+field+' index',async t=>{
  const {db,store}=await setup(t);
  await db.prepare("UPDATE work_dags SET "+field+"=? WHERE id=?").bind(field.endsWith('_at')?10:'OTHER',store.dagId).run();
  await assert.rejects(store.load({readOnly:true}),mismatch);
 });
}

test('a concurrent replacement, even with unchanged indexes, cancels legacy decoding',async t=>{
 const {db,store,row}=await setup(t);
 const before=await row();
 let reads=0;
 const observing=new D1WorkDagStore({prepare(sql){
  if(++reads===2) db.prepare("UPDATE work_dags SET record_json='{}'").runSync();
  return db.prepare(sql);
 }},store.dagId);
 await assert.rejects(observing.load({readOnly:true}),mismatch);
 assert.equal(reads,2);
 assert.deepEqual({...await row()},{...before,record_json:'{}'});
});
