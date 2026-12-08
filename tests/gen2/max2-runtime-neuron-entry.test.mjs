import test from 'node:test';
import assert from 'node:assert/strict';
import {max2ZeroCostFixture} from '../helpers/max2-zero-cost-fixture.mjs';
import {sqliteD1} from '../helpers/sqlite-d1.mjs';
import {withRuntimeNeuronMeter} from '../../src/augmentio/neuron-meter-entry.js';
import {installNeuronCutoverSchema,initializeTrackedNeuronMeter,advanceNeuronCutover,readNeuronCutover,admitTrackedLegacyCall,closeTrackedLegacyCall} from '../../src/augmentio/neuron-cutover.js';
import {readNeuronBudget} from '../../src/augmentio/neuron-budget.js';
const sha='a'.repeat(40),t=Date.parse('2026-12-03T10:00:00Z'),model='@cf/openai/gpt-oss-120b';
const input={neuron_reserve:true,messages:[{role:'user',content:'fixture'}]};
const result={response:'ok',usage:{prompt_tokens:1000,completion_tokens:500}};
async function fixture(fn){const db=sqliteD1();try{await installNeuronCutoverSchema(db);await initializeTrackedNeuronMeter(db,{workerSha:sha});await fn(db);}finally{db.close();}}
test('default runtime meter remains legacy without cutover flag',async()=>{
 const db=sqliteD1();try{
 let calls=0;const env=withRuntimeNeuronMeter({DB:db,AI:{run:async()=>{calls++;return result;}}},{now:()=>t});
 assert.equal((await env.AI.run(model,input)).response,'ok');assert.equal(calls,1);assert.equal((await readNeuronBudget(db,{now:t})).calls,1);
 }finally{db.close();}
});
test('runtime tracked mode requires exact build identity and initialized durable state',()=>fixture(async db=>{
 let calls=0;const raw={DB:db,MEL_NEURON_METER_MODE:'TRACKED_LEGACY',MEL_DEPLOYED_GIT_SHA:sha,AI:{run:async()=>{calls++;return result;}}};
 for(const buildSha of [null,'b'.repeat(40)]){
  await assert.rejects(withRuntimeNeuronMeter(raw,{buildSha,now:()=>t}).AI.run(model,input),e=>['WORKERS_AI_METER_MODE_INVALID','WORKERS_AI_METER_CUTOVER_BLOCKED'].includes(e.code));
 }
 const env=withRuntimeNeuronMeter(raw,{buildSha:sha,now:()=>t});
 assert.equal((await env.AI.run(model,input)).response,'ok');assert.equal(calls,1);assert.equal((await readNeuronCutover(db)).pending,0);
}));
test('tracked runtime refuses unsupported modes, missing DB or an already wrapped binding',async()=>{
 let calls=0;const AI={run:async()=>{calls++;return result;}};
 for(const raw of [{AI,MEL_NEURON_METER_MODE:'SHARED_READY'},{AI,MEL_NEURON_METER_MODE:'TRACKED_LEGACY'},
 {AI:{...AI,__melNeuronBudget:true},DB:{prepare(){}},MEL_NEURON_METER_MODE:'TRACKED_LEGACY'}]){
  await assert.rejects(withRuntimeNeuronMeter(raw,{buildSha:sha,now:()=>t}).AI.run(model,input),{code:'WORKERS_AI_METER_MODE_INVALID'});
 }assert.equal(calls,0);
});
test('HTTP and scheduled consumer entry share the same tracked drain fence',()=>fixture(async db=>{
 let calls=0;const raw={DB:db,MEL_NEURON_METER_MODE:'TRACKED_LEGACY',AI:{run:async()=>{calls++;return result;}}};
 const http=withRuntimeNeuronMeter(raw,{buildSha:sha,now:()=>t}),cron=withRuntimeNeuronMeter(raw,{background:true,buildSha:sha,now:()=>t});
 await http.AI.run(model,input);await cron.AI.run(model,input);
 assert.equal((await advanceNeuronCutover(db,{workerSha:sha,expectedRevision:1,target:'DRAINING'})).kind,'COMMITTED');
 for(const env of [http,cron])await assert.rejects(env.AI.run(model,input),{code:'WORKERS_AI_METER_CUTOVER_BLOCKED'});
 assert.equal(calls,2);assert.equal((await readNeuronBudget(db,{now:t})).calls,2);
}));

import {withLearnedRuntime} from '../../src/learning-entry.js';
test('learned runtime preserves tracked meter admission and charges once',()=>fixture(async db=>{
 let calls=0;const raw={DB:db,MEL_NEURON_METER_MODE:'TRACKED_LEGACY',AI:{run:async(_model,payload)=>{calls++;assert.ok(payload.max_tokens>0);return result;}}};
 const tracked=withRuntimeNeuronMeter(raw,{buildSha:sha,now:()=>t});
 const learned=withLearnedRuntime(tracked);
 await learned.AI.run(model,input);
 assert.equal((await readNeuronBudget(db,{now:t})).calls,1);
 assert.equal((await advanceNeuronCutover(db,{workerSha:sha,expectedRevision:1,target:'DRAINING'})).kind,'COMMITTED');
 await assert.rejects(learned.AI.run(model,input),{code:'WORKERS_AI_METER_CUTOVER_BLOCKED'});
 assert.equal(calls,1);
}));
test('SQL cutover cannot skip drainage or regress to historical mode',()=>fixture(async db=>{
 await assert.rejects(db.prepare("UPDATE mel_neuron_meter_cutover SET phase='SHARED_READY',revision=2 WHERE id=1").run(),/METER_PHASE_TRANSITION_DENIED/);
 assert.equal((await advanceNeuronCutover(db,{workerSha:sha,expectedRevision:1,target:'DRAINING'})).kind,'COMMITTED');
 await assert.rejects(db.prepare("UPDATE mel_neuron_meter_cutover SET phase='TRACKED_LEGACY',revision=3 WHERE id=1").run(),/METER_PHASE_TRANSITION_DENIED/);
 await assert.rejects(db.prepare("DELETE FROM mel_neuron_meter_cutover WHERE id=1").run(),/METER_STATE_DELETE_DENIED/);
 assert.equal((await advanceNeuronCutover(db,{workerSha:sha,expectedRevision:2,target:'SHARED_READY'})).kind,'COMMITTED');
 await assert.rejects(db.prepare("UPDATE mel_neuron_meter_cutover SET phase='DRAINING',revision=4 WHERE id=1").run(),/METER_PHASE_TRANSITION_DENIED/);
}));
test('direct SQL cannot declare shared-ready while a tracked receipt remains open',()=>fixture(async db=>{
 const id='open-receipt';
 assert.equal((await admitTrackedLegacyCall(db,{workerSha:sha,id,now:t,day:'2026-12-03',cap:9000})).kind,'COMMITTED');
 assert.equal((await advanceNeuronCutover(db,{workerSha:sha,expectedRevision:1,target:'DRAINING'})).kind,'COMMITTED');
 await assert.rejects(db.prepare("UPDATE mel_neuron_meter_cutover SET phase='SHARED_READY',revision=3 WHERE id=1").run(),/METER_PHASE_TRANSITION_DENIED/);
 assert.equal((await closeTrackedLegacyCall(db,{workerSha:sha,id,now:t+1,state:'NOT_SENT'})).kind,'COMMITTED');
 assert.equal((await advanceNeuronCutover(db,{workerSha:sha,expectedRevision:2,target:'SHARED_READY'})).kind,'COMMITTED');
}));

test('removing the flag cannot reopen legacy cloud after initialization or drainage',()=>fixture(async db=>{
 let calls=0;const AI={run:async()=>{calls++;return result;}};
 for(const phase of ['TRACKED_LEGACY','DRAINING','SHARED_READY']){
  for(const mode of [undefined,'LEGACY']){
   const env=withRuntimeNeuronMeter({DB:db,AI,MEL_NEURON_METER_MODE:mode},{buildSha:sha,now:()=>t});
   await assert.rejects(env.AI.run(model,input),{code:'METER_UNTRACKED_ADMISSION_DENIED'});
  }
  if(phase==='TRACKED_LEGACY')await advanceNeuronCutover(db,{workerSha:sha,expectedRevision:1,target:'DRAINING'});
  if(phase==='DRAINING')await advanceNeuronCutover(db,{workerSha:sha,expectedRevision:2,target:'SHARED_READY'});
 }
 assert.equal(calls,0);
 const budget=await readNeuronBudget(db,{now:t});assert.equal(budget.calls,0);assert.equal(budget.neurons,0);
}));
test('installed but uninitialized cutover does not disable legacy cloud',async()=>{
 const db=sqliteD1();try{
 await installNeuronCutoverSchema(db);let calls=0;
 const env=withRuntimeNeuronMeter({DB:db,AI:{run:async()=>{calls++;return result;}}},{now:()=>t});
 await env.AI.run(model,input);assert.equal(calls,1);
 }finally{db.close();}
});

test('untracked guard read failure does not invoke or debit cloud',async()=>{
 const db=sqliteD1();try{
 let calls=0;
 const unavailable={prepare(sql){if(sql.includes('sqlite_master'))throw Error('catalog unavailable');return db.prepare(sql);}};
 const env=withRuntimeNeuronMeter({DB:unavailable,AI:{run:async()=>{calls++;return result;}}},{now:()=>t});
 await assert.rejects(env.AI.run(model,input),{code:'METER_UNTRACKED_STATE_UNAVAILABLE'});
 assert.equal(calls,0);const budget=await readNeuronBudget(db,{now:t});assert.equal(budget.calls,0);assert.equal(budget.neurons,0);
 }finally{db.close();}
});
test('local PC remains available when untracked cloud admission is blocked',()=>fixture(async db=>{
 let calls=0;const env=withRuntimeNeuronMeter({DB:db,AI:{run:async()=>{calls++;return result;}}},{now:()=>t,localRun:async()=>({response:'local',local:true})});
 const answer=await env.AI.run(model,{messages:[{role:'user',content:'fixture'}]});
 assert.equal(answer.response,'local');assert.equal(calls,0);assert.equal((await readNeuronBudget(db,{now:t})).calls,0);
}));


test('partial cutover schema cannot reopen untracked cloud or debit it',async()=>{
 for(const table of ['mel_neuron_meter_cutover','mel_neuron_legacy_inflight']){
  const db=sqliteD1();try{
   await db.prepare('CREATE TABLE '+table+' (id INTEGER PRIMARY KEY)').run();
   let calls=0;const env=withRuntimeNeuronMeter({DB:db,AI:{run:async()=>{calls++;return result;}}},{now:()=>t});
   await assert.rejects(env.AI.run(model,input),{code:'METER_UNTRACKED_STATE_UNAVAILABLE'});
   assert.equal(calls,0);assert.equal((await readNeuronBudget(db,{now:t})).calls,0);
  }finally{db.close();}
 }
});
test('orphan legacy receipts block untracked cloud and explicit initialization',async()=>{
 for(const state of ['OPEN','ACCOUNTED','NOT_SENT','UNRESOLVED']){
  const db=sqliteD1();try{
   await installNeuronCutoverSchema(db);
   // Model a damaged pre-guard database, not an accepted runtime insertion.
   await db.prepare('DROP TRIGGER mel_neuron_cutover_guard_call_insert').run();
   const spent=['ACCOUNTED','UNRESOLVED'].includes(state)?1:null;
   await db.prepare("INSERT INTO mel_neuron_legacy_inflight(id,worker_sha,started_at,day,state,finished_at,spent) VALUES(?,?,?,?,?,?,?)").bind('orphan',sha,t,'2026-12-03',state,state==='OPEN'?null:t+1,spent).run();
   let calls=0;const env=withRuntimeNeuronMeter({DB:db,AI:{run:async()=>{calls++;return result;}}},{now:()=>t});
   await assert.rejects(env.AI.run(model,input),{code:'METER_UNTRACKED_ADMISSION_DENIED'});
   assert.equal((await initializeTrackedNeuronMeter(db,{workerSha:sha})).kind,'WAIT');
   assert.equal((await readNeuronCutover(db)).kind,'WAIT');
   assert.equal(calls,0);assert.equal((await readNeuronBudget(db,{now:t})).calls,0);
  }finally{db.close();}
 }
});


test('direct SQL cannot replace the initialized meter or bypass the drain phase',()=>fixture(async db=>{
 const replace=()=>db.prepare("INSERT OR REPLACE INTO mel_neuron_meter_cutover(id,phase,revision,worker_sha) VALUES(1,'TRACKED_LEGACY',1,?)").bind(sha).run();
 await assert.rejects(replace(),/METER_STATE_INSERT_DENIED/);
 await advanceNeuronCutover(db,{workerSha:sha,expectedRevision:1,target:'DRAINING'});
 await assert.rejects(replace(),/METER_STATE_INSERT_DENIED/);
 assert.equal((await readNeuronCutover(db)).phase,'DRAINING');
}));
test('direct SQL cannot forge, replace or admit receipts outside tracked admission',()=>fixture(async db=>{
 const insert=(id,workerSha=sha,state='OPEN',replace=false)=>db.prepare("INSERT "+(replace?"OR REPLACE ":"")+"INTO mel_neuron_legacy_inflight(id,worker_sha,started_at,day,state,finished_at,spent) VALUES(?,?,?,?,?,?,?)").bind(id,workerSha,t,'2026-12-03',state,state==='OPEN'?null:t+1,state==='ACCOUNTED'?1:null).run();
 await assert.rejects(insert('fake',sha,'ACCOUNTED'),/METER_CALL_INSERT_DENIED/);
 await assert.rejects(insert('wrong-sha','b'.repeat(40)),/METER_CALL_INSERT_DENIED/);
 await admitTrackedLegacyCall(db,{workerSha:sha,id:'one',now:t,day:'2026-12-03',cap:9000});
 await assert.rejects(insert('one',sha,'OPEN',true),/METER_CALL_INSERT_DENIED/);
 await assert.rejects(insert('two'),/METER_CALL_INSERT_DENIED/);
 await assert.rejects(db.prepare("UPDATE mel_neuron_legacy_inflight SET state='NOT_SENT',finished_at=? WHERE id='one'").bind(t-1).run(),/METER_CALL_TIME_DENIED/);
 assert.equal((await closeTrackedLegacyCall(db,{workerSha:sha,id:'one',now:t+1,state:'ACCOUNTED',spent:5})).kind,'COMMITTED');
 await assert.rejects(insert('one',sha,'OPEN',true),/METER_CALL_INSERT_DENIED/);
 assert.equal((await readNeuronBudget(db,{now:t})).neurons,5);
 await advanceNeuronCutover(db,{workerSha:sha,expectedRevision:1,target:'DRAINING'});
 await assert.rejects(insert('three'),/METER_CALL_INSERT_DENIED/);
 assert.equal((await readNeuronCutover(db)).pending,0);
}));
test('direct state initialization rejects preexisting orphan receipts',async()=>{
 const db=sqliteD1();try{
  await installNeuronCutoverSchema(db);
  await db.prepare('DROP TRIGGER mel_neuron_cutover_guard_call_insert').run();
  await db.prepare("INSERT INTO mel_neuron_legacy_inflight(id,worker_sha,started_at,day,state) VALUES(?,?,?,?, 'OPEN')").bind('orphan',sha,t,'2026-12-03').run();
  await assert.rejects(db.prepare("INSERT INTO mel_neuron_meter_cutover(id,phase,revision,worker_sha) VALUES(1,'TRACKED_LEGACY',1,?)").bind(sha).run(),/METER_STATE_INSERT_DENIED/);
 }finally{db.close();}
});

const max2Id='max2-'+'1'.repeat(64);
const max2Input={messages:[{role:'user',content:'isolated test'}],max_tokens:512};
const max2Env=(db,run,options={},proof=max2ZeroCostFixture(t,[model]))=>withRuntimeNeuronMeter({DB:db,MEL_NEURON_METER_MODE:'TRACKED_LEGACY',AI:{run},MEL_WORKERS_AI_ZERO_COST_PROOF_JSON:proof},{buildSha:sha,now:()=>t,background:true,...options});
const max2Contract=(overrides={})=>({receiptId:max2Id,reservedNeurons:100,verifyFence:async()=>true,journalResult:async()=>true,...overrides});
const receiptRow=(db)=>db.prepare('SELECT state,spent FROM mel_neuron_legacy_inflight WHERE id=?').bind(max2Id).first();

test('MAX2 tracked operation journals before shared accounting and cannot replay a settled call',()=>fixture(async db=>{
 let calls=0,journaled=0;
 const env=max2Env(db,async(m,payload)=>{calls++;assert.equal(m,model);assert.deepEqual(payload,max2Input);return result;});
 const contract=max2Contract({journalResult:async record=>{
  journaled++;assert.equal(record.receiptId,max2Id);assert.equal(record.workerSha,sha);
  assert.equal((await receiptRow(db)).state,'OPEN');
  assert.equal((await readNeuronBudget(db,{now:t})).calls,0);
  assert.deepEqual(record.output,result);
  return true;
 }});
 const actual=await env.AI.runMax2Tracked(model,max2Input,contract);
 assert.equal(actual.receiptId,max2Id);assert.ok(actual.measuredNeurons>0);
 assert.equal((await receiptRow(db)).state,'ACCOUNTED');
 assert.equal((await readNeuronBudget(db,{now:t})).calls,1);
 await assert.rejects(env.AI.runMax2Tracked(model,max2Input,contract),{code:'MAX2_TRACKED_ADMISSION_DENIED'});
 assert.equal(calls,1);assert.equal(journaled,1);
}));

test('MAX2 journal loss and ambiguous provider failure never permit a second call',async()=>{
 for(const failure of ['journal','transport','usage']){
  await fixture(async db=>{
   let calls=0;const env=max2Env(db,async()=>{
    calls++;if(failure==='transport')throw Error('timeout');if(failure==='usage')return {response:'no measured usage'};return result;
   });
   const contract=max2Contract({journalResult:async()=>failure!=='journal'});
   await assert.rejects(env.AI.runMax2Tracked(model,max2Input,contract));
   assert.equal((await receiptRow(db)).state,'OPEN');
   await assert.rejects(env.AI.runMax2Tracked(model,max2Input,contract),{code:'MAX2_TRACKED_ADMISSION_DENIED'});
   assert.equal(calls,1);
   assert.equal((await readNeuronCutover(db)).pending,1);
  });
 }
});

test('MAX2 checks owner fence after atomic admission before sending',()=>fixture(async db=>{
 let calls=0,checks=0;const env=max2Env(db,async()=>{calls++;return result;});
 await assert.rejects(env.AI.runMax2Tracked(model,max2Input,max2Contract({verifyFence:async()=>++checks===1})),{code:'MAX2_TRACKED_FENCE_LOST'});
 assert.equal(calls,0);assert.equal((await receiptRow(db)).state,'NOT_SENT');
 assert.equal((await readNeuronBudget(db,{now:t})).calls,0);
}));

test('MAX2 cannot use interactive or legacy bindings or exceed shared headroom',()=>fixture(async db=>{
 let calls=0;const run=async()=>{calls++;return result;};
 assert.equal(max2Env(db,run,{background:false}).AI.runMax2Tracked,undefined);
 assert.equal(withRuntimeNeuronMeter({DB:db,AI:{run}},{now:()=>t,background:true}).AI.runMax2Tracked,undefined);
 const env=max2Env(db,run);
 await assert.rejects(env.AI.runMax2Tracked(model,max2Input,max2Contract({reservedNeurons:5400})),{code:'MAX2_TRACKED_HEADROOM_EXHAUSTED'});
 await assert.rejects(env.AI.runMax2Tracked(model,{...max2Input,stream:true},max2Contract()),{code:'MAX2_TRACKED_INPUT_INVALID'});
 assert.equal(calls,0);assert.equal(await receiptRow(db),null);
}));

test('MAX2 simultaneous callers share one admission and one charge',()=>fixture(async db=>{
 let calls=0;const env=max2Env(db,async()=>{calls++;return result;});
 const outcomes=await Promise.allSettled([env.AI.runMax2Tracked(model,max2Input,max2Contract()),env.AI.runMax2Tracked(model,max2Input,max2Contract())]);
 assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);
 assert.equal(calls,1);assert.equal((await readNeuronBudget(db,{now:t})).calls,1);
}));

test('learned runtime preserves the tracked method while invalid wrapping cannot expose it',()=>fixture(async db=>{
 let calls=0;
 const tracked=max2Env(db,async(_m,payload)=>{calls++;assert.deepEqual(payload,max2Input);return result;});
 const invalid=withRuntimeNeuronMeter(tracked,{buildSha:sha,now:()=>t,background:true});
 assert.equal(invalid.AI.runMax2Tracked,undefined);
 assert.equal(invalid.AI.__melTrackedCutover,false);
 const learned=withLearnedRuntime(tracked);
 assert.equal(learned.AI.__melTrackedCutover,true);
 assert.equal(learned.AI.__melNeuronBudget,true);
 assert.equal(typeof learned.AI.runMax2Tracked,'function');
 await learned.AI.runMax2Tracked(model,max2Input,max2Contract());
 assert.equal(calls,1);
 assert.equal((await readNeuronBudget(db,{now:t})).calls,1);
}));

test('MAX2 requires fresh model-bound zero-cost proof, even with ample quota',()=>fixture(async db=>{
 let calls=0;
 const run=async()=>{calls++;return result;};
 for(const proof of [null,{},max2ZeroCostFixture(t,['other-model']),{...max2ZeroCostFixture(t,[model]),account_plan:'WORKERS_PAID'},{...max2ZeroCostFixture(t,[model]),expires_at:new Date(t-1).toISOString()}]){
  await assert.rejects(max2Env(db,run,{},proof).AI.runMax2Tracked(model,max2Input,max2Contract()),{code:'ZERO_EURO_PROVENANCE_REQUIRED'});
 }
 assert.equal(calls,0);
 assert.equal(await receiptRow(db),null);
}));
test('MAX2 rechecks zero-cost proof after reservation and closes NOT_SENT on expiry',()=>fixture(async db=>{
 let calls=0,clock=t,checks=0;
 const proof={...max2ZeroCostFixture(t,[model]),expires_at:new Date(t+1000).toISOString()};
 const env=max2Env(db,async()=>{calls++;return result;},{now:()=>clock},proof);
 await assert.rejects(env.AI.runMax2Tracked(model,max2Input,max2Contract({verifyFence:async()=>{if(++checks===2)clock=t+1000;return true;}})),{code:'ZERO_EURO_PROVENANCE_REQUIRED'});
 assert.equal(calls,0);
 assert.equal((await receiptRow(db)).state,'NOT_SENT');
 assert.equal((await readNeuronBudget(db,{now:t})).calls,0);
}));
