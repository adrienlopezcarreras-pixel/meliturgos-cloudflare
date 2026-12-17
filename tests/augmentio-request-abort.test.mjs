import test from 'node:test';
import assert from 'node:assert/strict';
import handleAugmentio from '../src/api/augmentio-api.js';
import { runNativeInference, handleNativeChat } from '../src/api/native-chat.js';

const turn=()=>new Promise(resolve=>setImmediate(resolve));
const messages=[{role:'user',content:'Compare ces propositions.'}];
const url='https://mel.test/api/gen2/augmentio/fanout';
const post=(signal,body={input:'Comparer les matériaux',maxCandidates:1})=>new Request(url,{
  method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal,
});
const missing=()=>new Promise(()=>{});

test('native comparison deadline aborts its bus execution even if the operation never settles',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout']});
  let seen;
  const runtime={bus:{execute(_id,_input,context){seen=context.signal;return missing()}}};
  const task=runNativeInference({env:{AI:{run:missing}},messages,parallel:true,runtime,deadlineAt:Date.now()+1500});
  await turn();
  t.mock.timers.tick(1500);
  await assert.rejects(task,{code:'CHAT_DEADLINE_EXCEEDED'});
  assert.equal(seen?.aborted,true);
});

test('Lab ignores a JSON signal and propagates the actual client cancellation through the bus to the provider',async()=>{
  const controller=new AbortController();
  const signals=[];
  const request=post(controller.signal,{input:'Comparer les matériaux',maxCandidates:2,teacherReview:true,context:{signal:{aborted:false}}});
  const response=await handleAugmentio(request,{AI:{async run(_model,_args,options){
    signals.push(options?.signal);
    controller.abort();
    return {response:'Late answer'};
  }}});
  assert.equal(response.status,499);
  const body=await response.json();
  assert.equal(body.code,'SCHEDULER_ABORTED');
  assert.equal(body.teacherRequest,undefined);
  await turn();
  assert.equal(signals.length,1);
  assert.equal(signals[0].aborted,true);
});

test('a pre-cancelled Lab request invokes no provider',async()=>{
  const controller=new AbortController();
  const request=post(controller.signal);
  controller.abort();
  let calls=0;
  const res=await handleAugmentio(request,{AI:{async run(){calls++;return {response:'unexpected'}}}});
  assert.equal(calls,0);
  assert.equal(res.status,499);
});

test('an aborted parallel native turn cannot start ordinary inference as a fallback',async()=>{
  const controller=new AbortController();
  const request=post(controller.signal,{text:'Pourquoi la mer semble-t-elle bleue ?',parallel:true,max_candidates:1,use_companion_compute:false});
  let calls=0;
  const response=await handleNativeChat(request,{AI:{async run(){
    calls++;controller.abort();
    return {response:'late'};
  }}},{authorized:true});
  assert.equal(response.status,499);
  assert.equal((await response.json()).code,'SCHEDULER_ABORTED');
  assert.equal(calls,1);
});

test('successful comparison detaches cancellation listeners and keeps the original response',async()=>{
  const controller=new AbortController();
  let seen;
  const runtime={bus:{execute(_id,_input,context){
    seen=context.signal;
    return {best:{text:'Answer'},providersAttempted:['one'],candidates:[{text:'Answer'}]};
  }}};
  const result=await runNativeInference({env:{AI:{run:missing}},messages,parallel:true,runtime,signal:controller.signal});
  assert.equal(result.text,'Answer');
  assert.equal(seen?.aborted,false);
  controller.abort();
  assert.equal(seen.aborted,false);
});

test('Lab returns before its client deadline and a non-cooperative provider cannot trigger later work',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout']});
  const signals=[];
  const request=post(new AbortController().signal);
  let ready;
  const started=new Promise(resolve=>{ready=resolve});
  const task=handleAugmentio(request,{AI:{run(_model,_args,options){
    signals.push(options.signal);
    ready();
    return missing();
  }}});
  await Promise.race([started,task]);
  assert.ok(signals.length);
  t.mock.timers.tick(42000);
  const response=await task;
  assert.equal(response.status,504);
  assert.equal((await response.json()).code,'CHAT_DEADLINE_EXCEEDED');
  assert.ok(signals.every(s=>s.aborted));
  const attempts=signals.length;
  t.mock.timers.tick(180000);
  await turn();
  assert.equal(signals.length,attempts);
});

test('control signals stay private to one live request even for equal data and forged JSON',async()=>{
  const {comparisonContext,comparisonSignalFor}=await import('../src/augmentio/request-signal.js');
  const controller=new AbortController();
  const data={task:'verify',signal:{aborted:true}};
  const first=comparisonContext(data,controller.signal);
  const second=comparisonContext(data,new AbortController().signal);
  controller.abort();
  assert.equal(comparisonSignalFor(first).aborted,true);
  assert.equal(comparisonSignalFor(second).aborted,false);
  assert.equal(comparisonSignalFor(data),undefined);
  assert.equal(comparisonSignalFor(JSON.parse(JSON.stringify(first))),undefined);
  assert.deepEqual(first,data);
});
