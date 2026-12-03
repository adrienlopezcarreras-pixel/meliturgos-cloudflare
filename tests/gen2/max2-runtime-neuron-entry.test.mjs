import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from '../helpers/sqlite-d1.mjs';
import {withRuntimeNeuronMeter} from '../../src/augmentio/neuron-meter-entry.js';
import {installNeuronCutoverSchema,initializeTrackedNeuronMeter,advanceNeuronCutover,readNeuronCutover} from '../../src/augmentio/neuron-cutover.js';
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
