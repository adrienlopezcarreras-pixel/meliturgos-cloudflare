import test from 'node:test';
import assert from 'node:assert/strict';
import {ProviderAdapter} from '../src/augmentio/provider-adapter.js';
import {createWorkersAIAdapter,inferenceOptions} from '../src/augmentio/workers-ai-adapter.js';
import {assertRemoteInferenceAllowed} from '../src/augmentio/inference-policy.js';
import {ParallelScheduler} from '../src/augmentio/parallel-scheduler.js';

const purposes=[
  'model-council-independent-critique','model-council-synthesis',
  'state-of-play-before-development','mel-council-synthesis','mel-council-review',
  '  MEL-COUNCIL-REVIEW  ',
];
const modelId='@cf/google/gemma-4-26b-a4b-it';
for(const purpose of purposes){
 test('retired '+purpose+' never dispatches, reserves or changes health',async()=>{
  let calls=0;
  const adapter=new ProviderAdapter({id:'local-fixture',invoke:async()=>{calls++;return {text:'unexpected'};}});
  const cloud=createWorkersAIAdapter({env:{AI:{run:async()=>{calls++;return {response:'unexpected'};}}},modelId});
  const context={purpose};
  await assert.rejects(adapter.invoke({input:'review',context}),{code:'COUNCIL_REMOVED',status:410});
  await assert.rejects(cloud.invoke({input:'review',context}),{code:'COUNCIL_REMOVED',status:410});
  assert.throws(()=>assertRemoteInferenceAllowed({},context),{code:'COUNCIL_REMOVED'});
  assert.throws(()=>inferenceOptions(context,modelId),{code:'COUNCIL_REMOVED'});
  assert.equal(calls,0);
  assert.equal(adapter.stats.calls,0);assert.equal(cloud.stats.calls,0);
  assert.equal(adapter.healthStatus,'UNKNOWN');assert.equal(cloud.healthStatus,'UNKNOWN');
 });
}
test('scheduler does not retry retired work or poison provider breaker',async()=>{
 const scheduler=new ParallelScheduler({retries:5,circuitBreakerFailures:1,backoffMs:0});
 let attempts=0,dispatch=0;
 const provider=new ProviderAdapter({id:'test',invoke:async()=>{dispatch++;}});
 const r=await scheduler.run([{id:'test'}],async()=>{attempts++;return provider.invoke({context:{purpose:'mel-council-review'}});});
 assert.equal(r[0].status,'rejected');assert.equal(r[0].reason.code,'COUNCIL_REMOVED');
 assert.equal(attempts,1);assert.equal(dispatch,0);assert.equal(scheduler.breaker('test').failures,0);
});
for(const purpose of ['MEL_APPROVED_IMPLEMENTATION_PLAN','MEL_APPROVED_IMPLEMENTATION_PLAN_REPAIR','fides-public-chat']){
 test('allowed reserved '+purpose+' keeps quota marker and refuses local substitute',async()=>{
  let calls=0;
  const cloud=createWorkersAIAdapter({env:{AI:{run:async(_,opts)=>{calls++;assert.equal(opts.neuron_reserve,true);return {response:'wrong model',local:true,model:'pc:local'};}}},modelId});
  await assert.rejects(cloud.invoke({input:'fixture',context:{purpose}}),{code:purpose==='fides-public-chat'?'FIDES_LOCAL_SUBSTITUTE_REFUSED':'PLANNER_LOCAL_SUBSTITUTE_REFUSED'});
  assert.equal(calls,1);
 });
}
test('ordinary chat and Mentor keep valid inference without reserved quota',async()=>{
 const calls=[];
 const cloud=createWorkersAIAdapter({env:{AI:{run:async(_,opts)=>{calls.push(opts);return {response:'answer'};}}},modelId});
 for(const purpose of ['chat','mel-autonomous-development']){
  const r=await cloud.invoke({input:'fixture',context:{purpose}});
  assert.equal(r.text,'answer');
 }
 assert.ok(calls.every(c=>!c.neuron_reserve));
 assert.deepEqual(calls[1].chat_template_kwargs,{enable_thinking:false});
});
test('LOCAL_ONLY and cancellation still veto normal cloud dispatch',async()=>{
 let calls=0;const cloud=createWorkersAIAdapter({env:{MEL_INFERENCE:'LOCAL_ONLY',AI:{run:async()=>{calls++;}}},modelId});
 await assert.rejects(cloud.invoke({input:'ordinary'}),{code:'LOCAL_ONLY_CLOUD_INFERENCE_DENIED'});
 const stop=new AbortController();stop.abort();
 await assert.rejects(cloud.invoke({context:{purpose:'mel-council-review'},signal:stop.signal}),{code:'PROVIDER_ABORTED'});
 assert.equal(calls,0);
});
test('retired purpose cannot reach roster, cached response or provider',async()=>{
 const {Augmentio}=await import('../src/augmentio/augmentio.js');
 let effects=0;
 const aug=new Augmentio({pool:{refreshHealth:async()=>{effects++;},list:()=>{effects++;return [];}},
   cache:{get:async()=>{effects++;return {ok:true,text:'old Council response'};}}});
 await assert.rejects(aug.fanOut({input:'fixture',context:{purpose:'model-council-synthesis'}}),{code:'COUNCIL_REMOVED',status:410});
 assert.equal(effects,0);
});
