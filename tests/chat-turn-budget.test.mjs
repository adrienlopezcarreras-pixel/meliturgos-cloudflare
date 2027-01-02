import test from 'node:test';
import assert from 'node:assert/strict';
import { streamChatResponse, streamOutputTokens } from '../src/api/chat-stream.js';
import { estimateNeurons } from '../src/augmentio/neuron-budget.js';
import { localPcCommand } from '../src/models/local-pc-model.js';

const rows = async options => (await streamChatResponse(options).text()).trim().split('\n').map(s=>JSON.parse(s));
const next = () => new Promise(resolve=>setImmediate(resolve));
const messages = [{role:'user',content:'Pourquoi la mer est-elle bleue ?'}];
const never=()=>new Promise(()=>{});

test('one first-answer window covers the PC and every cloud candidate, and aborts a pending call',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout']});
  let calls=0,local=0;
  let signal;
  const env={AI:{run(model,inputs,opts){calls++;signal=opts.signal;return never();}}};
  const result=rows({env,messages,deadlineAt:Date.now()+10000,preferLocalBrain:true,
    localFallback:async()=>{local++;await new Promise(r=>setTimeout(r,7000));return {ok:false};}});
  await next();
  t.mock.timers.tick(7000);
  await next();
  assert.equal(calls,1);
  t.mock.timers.tick(3000);
  assert.equal((await result).at(-1).code,'CHAT_DEADLINE_EXCEEDED');
  assert.equal(signal.aborted,true);
  assert.equal(calls,1);
  assert.equal(local,1);
});

test('a late PC cannot start a second request or overwrite a terminal timeout',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout']});
  let finish;
  let calls=0;
  const result=rows({env:{AI:{run(){calls++;}}},messages,deadlineAt:Date.now()+2000,preferLocalBrain:true,
    localFallback:()=>new Promise(resolve=>{finish=resolve;})});
  await next();
  t.mock.timers.tick(2001);
  const events=await result;
  assert.equal(events.at(-1).code,'CHAT_DEADLINE_EXCEEDED');
  finish({ok:true,text:'late'});
  await next();
  assert.equal(calls,0);
  assert.equal(events.some(e=>e.type==='delta'),false);
});

test('long visible answers keep streaming after the first-answer deadline while gated code remains private',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout']});
  for(const gated of [false,true]){
    let c;
    const env={AI:{run(){return new ReadableStream({start(controller){c=controller;}});}}};
    const result=rows({env,messages,deadlineAt:Date.now()+10000,model:'fixture',
      verifyCompletedText:gated?never:null});
    await next();
    const write=()=>c.enqueue(new TextEncoder().encode('data: {"response":"Bonjour."}\n\n'));
    write();
    await next();
    t.mock.timers.tick(10001);
    if(!gated){write();c.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));c.close();}
    const events=await result;
    assert.equal(events.at(-1).type,gated?'error':'done');
    assert.equal(events.filter(x=>x.type==='delta').length,gated?0:2);
  }
});

test('private fragments do not keep the first candidate alive',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout']});
  let c,calls=0;
  const env={MEL_STREAM_START_TIMEOUT_MS:5000,AI:{run(){
    if(++calls>1)return {response:'Bonjour.'};
    return new ReadableStream({start(controller){c=controller;}});
  }}};
  const result=rows({env,messages});
  await next();
  t.mock.timers.tick(4000);
  c.enqueue(new TextEncoder().encode('data: {"response":"The user wants an answer."}\n\n'));
  await next();
  t.mock.timers.tick(1001);
  const events=await result;
  assert.equal(calls,2);
  assert.deepEqual(events.filter(x=>x.type==='delta').map(x=>x.text),['Bonjour.']);
});

test('explicit shared budget refusal goes straight to the one permitted local fallback',async()=>{
  let calls=0,local=0;
  const env={AI:{run(){calls++;throw Object.assign(new Error('quota'),{code:'WORKERS_AI_DAILY_NEURON_BUDGET_EXHAUSTED'});}}};
  const events=await rows({env,messages,localFallback:async()=>{local++;return {ok:true,text:'Voici une réponse locale.'};}});
  assert.equal(calls,1);
  assert.equal(local,1);
  assert.equal(events.at(-1).type,'done');
});

test('bounded short requests use fewer estimated neurons, while detailed tasks and code keep their window',()=>{
  const bounded=streamOutputTokens({},messages);
  assert.equal(bounded,2048);
  const model='@cf/openai/gpt-oss-120b';
  assert.ok(estimateNeurons(model,{messages,max_tokens:bounded}) < estimateNeurons(model,{messages,max_tokens:8192})/3);
  assert.equal(streamOutputTokens({},[...messages,{role:'user',content:'En une seule phrase, qui es-tu ?'}]),1024);
  assert.equal(streamOutputTokens({MEL_STREAM_MAX_OUTPUT_TOKENS:700},messages),700);
  assert.equal(streamOutputTokens({},messages,true),8192);
  for(const text of ['Quel est le plan complet ?', 'Pourquoi ce code est-il incorrect ?', 'Explique en détail.','Continue']){
    assert.equal(streamOutputTokens({},[{role:'user',content:text}]),8192);
  }
});

test('the interactive transport cannot silently drop the beginning of a long current request',()=>{
  assert.throws(()=>localPcCommand({messages:[{role:'user',content:'Document '+ 'é'.repeat(24000)}],interactive:true}),/LOCAL_PROMPT_TOO_LARGE/);
});

test('archive stalls cannot hide a delivered answer or report a successful save',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout']});
  let saves=0;
  const result=rows({env:{AI:{run:()=>({response:'Paris.'})}},messages,archive:()=>{saves++;return never();}});
  await next();
  t.mock.timers.tick(8001);
  const events=await result;
  assert.equal(events.at(-1).type,'done');
  assert.equal(events.at(-1).archived,false);
  assert.equal(saves,1);
});

test('interactive compaction keeps the no-tool boundary and exposes a local output limit',async()=>{
  const events=await rows({env:{},messages:[{role:'system',content:'MEL '.repeat(4000)},...messages],localOnly:true,
    localFallback:async input=>{
      const step=localPcCommand({messages:input,interactive:true,localOnly:true});
      const encoded=step.command.match(/FromBase64String\('([A-Za-z0-9+/=]+)'\)/)[1];
      const body=JSON.parse(Buffer.from(encoded,'base64').toString('utf8'));
      assert.match(body.messages[0].content,/AUCUN OUTIL/);
      assert.equal(body.messages.at(-1).content,messages[0].content);
      return {ok:true,text:'Début.',truncated:true};
    }});
  assert.equal(events.at(-1).type,'done');
  assert.equal(events.at(-1).truncated,true);
});

test('the chat budget rule is unique and available to learning',async()=>{
  const { BOOTSTRAP_CORRECTIONS }=await import('../src/learning/bootstrap-corrections.js');
  const { validateAgentExperience }=await import('../src/learning/agent-xp-protocol.js');
  const items=BOOTSTRAP_CORRECTIONS.filter(c=>c.id==='codex-chat-stream-output-reservation-20261217');
  assert.equal(items.length,1);
  assert.equal(validateAgentExperience(items[0]).ok,true);
});
