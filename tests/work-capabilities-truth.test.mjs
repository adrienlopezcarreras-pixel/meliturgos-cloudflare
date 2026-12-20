import test from 'node:test';
import assert from 'node:assert/strict';
import { createGen2Runtime } from '../src/core/orchestrator/gen2-runtime.js';

const context = { owner: 'truth-audit', permissions: [], requestId: 'work-capabilities-truth' };

function byId(runtime, id) {
  return runtime.bus.list().find((row) => row.id === id);
}

test('work read capabilities are declared low-risk and non-mutating', () => {
  const runtime = createGen2Runtime({ env: {} });
  for (const id of ['work.status', 'work.artifacts']) {
    const row = byId(runtime, id);
    assert.ok(row, `${id} must be registered`);
    assert.equal(row.risk, 'LOW');
    assert.deepEqual(row.permissions, []);
    assert.equal(row.enabled, true);
    assert.equal(row.health, 'UNAVAILABLE');
  }
});

test('work read capabilities fail closed without the D1 binding', async () => {
  const runtime = createGen2Runtime({ env: {} });
  for (const id of ['work.status', 'work.artifacts']) {
    await assert.rejects(
      () => runtime.bus.execute(id, { id: 'missing-dag' }, context),
      (error) => error?.code === 'CAPABILITY_UNAVAILABLE' && error?.status === 503,
      `${id} must refuse execution when durable state is unavailable`,
    );
  }
});

import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { CapabilityBus } from '../src/capabilities/capability-bus.js';
import { registerWorkCapabilities } from '../src/capabilities/work-capabilities.js';
import { D1WorkDagStore } from '../src/work/d1-work-dag-store.js';
import { createWorkDag, verifyWorkDag } from '../src/work/work-dag.js';

test('Work read capabilities survive a durable JSON round trip and enforce the stored digest',async()=>{
 const db=sqliteD1();
 try{
  const id='round-trip',store=new D1WorkDagStore(db,id);
  const dag=createWorkDag({id,jobId:'test',goal:'read back work',nodes:[{id:'one',
   payload:{input:{optional:undefined,labels:[undefined,,'ok'],included:false},password:'not retained'}}]});
  const saved=await store.createNew(dag);
  const restored=await new D1WorkDagStore(db,id).load();
  assert.deepEqual(restored,saved);
  assert.deepEqual(restored.nodes[0].payload,{input:{labels:[null,null,'ok'],included:false}});
  assert.equal(await verifyWorkDag(restored),true);
  const bus=new CapabilityBus(),statements=[];
  registerWorkCapabilities(bus,{db:{prepare(sql){statements.push(sql);return db.prepare(sql);}}});
  const reads=['work.status','work.artifacts'];
  const replies=await Promise.all(Array.from({length:64},(_,i)=>bus.execute(reads[i%2],{id},{...context,requestId:'read-'+i})));
  assert.equal(replies.length,64);
  assert.ok(statements.every(s=>/^SELECT /.test(s)),JSON.stringify(statements.slice(0,3)));
  const altered={...saved,goal:'altered'};
  await db.prepare('UPDATE work_dags SET record_json=? WHERE id=?').bind(JSON.stringify(altered),id).run();
  for(const name of reads)await assert.rejects(bus.execute(name,{id},context),{code:'WORK_DAG_INTEGRITY_MISMATCH'});
  const row=await db.prepare('SELECT record_json FROM work_dags WHERE id=?').bind(id).first();
  assert.deepEqual(JSON.parse(row.record_json),altered,'a read must never repair a digest by re-signing a damaged row');
 }finally{db.close?.();}
});

test('read-only Work lookup on an uninitialized DB does not create tables or mask DB errors',async()=>{
 const db=sqliteD1();
 try{
  const bus=new CapabilityBus();
  registerWorkCapabilities(bus,{db});
  for(const name of ['work.status','work.artifacts'])await assert.rejects(bus.execute(name,{id:'absent'},context),{code:'WORK_DAG_NOT_FOUND'});
  assert.equal(await db.prepare("SELECT name FROM sqlite_master WHERE name='work_dags'").first(),null);
  const failed=new CapabilityBus();
  registerWorkCapabilities(failed,{db:{prepare(){throw Object.assign(Error('offline'),{code:'D1_UNAVAILABLE'});}}});
  await assert.rejects(failed.execute('work.status',{id:'absent'},context),{code:'D1_UNAVAILABLE'});
 }finally{db.close?.();}
});
