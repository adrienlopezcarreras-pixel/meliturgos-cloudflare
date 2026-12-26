import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from './helpers/sqlite-d1.mjs';
import {codeChatTransport} from './helpers/code-chat-transport.mjs';
import {handleChatRequest} from '../src/index.js';
import {localChatRequired, skipCloudClassifier} from '../src/api/chat-local-policy.js';

const context={surface:'mel-full',role:'developer',requested_mode:'code'};
const ask=(env,opts={})=>handleChatRequest(new Request('https://mel.test/api/chat',{
 method:'POST',headers:{'content-type':'application/json'},
 body:JSON.stringify({text:'Écris une fonction Python qui additionne deux entiers.',intent_context:context,stream:true,...opts}),
}),env,{authorized:true});
const fixture=t=>{
 const DB=sqliteD1();t.after(()=>DB.close());const other=[];
 const trap={run:async model=>{other.push(model);throw Error('UNEXPECTED_INFERENCE');}};
 return {env:{DB,AI:trap,MEL_CLOUD_AI:trap,MEL_LOCAL_PC_MODEL:'qwen2.5:1.5b'},other};
};
test('Professor Code pins the local coder on NDJSON and JSON including a follow-up without programming terms',async t=>{
 const {env,other}=fixture(t);
 t.mock.method(globalThis,'fetch',async()=>{other.push('network');return new Response(null,{status:503});});
 const reads=await codeChatTransport(env,'def somme(a,b): return a+b');
 for(const stream of [true,false]){
  const body={intent_context:context,stream,conversation_id:'code-thread'};
  assert.equal(localChatRequired(env,body),true);
  assert.equal(await skipCloudClassifier(env,body),true);
  const response=await ask(env,{...body,text:stream?'Explique la récursivité en Python.':'Et maintenant ?'});
  const data=await response.text();
  assert.match(data,/somme\(a,b\)/,data.slice(-300));
  const terminal = stream ? data.trim().split('\n').map(JSON.parse).find(event => event.type === 'done') : JSON.parse(data);
  assert.equal(terminal?.model,'pc:mimo-v2.6:9b-q4_K_M');
 }
 assert.equal((await reads()).length,2);
 assert.deepEqual(other,[]);
 assert.equal(env.AI,env.MEL_CLOUD_AI);
});
for(const model of ['qwen2.5:1.5b','qwen2.5-coder:7b',undefined,''])test('Code rejects missing or different model proof '+String(model),async t=>{
 const {env,other}=fixture(t);
 const reads=await codeChatTransport(env,'UNCONFIRMED_RESPONSE',model===undefined?null:model);
 const response=await ask(env,{stream:false,text:'Explique la récursivité.'});
 const data=await response.text();
 assert.doesNotMatch(data,/UNCONFIRMED_RESPONSE/);
 assert.match(data,/LOCAL_CODE_MODEL_MISMATCH|LOCAL_MODEL_INVALID_RECEIPT/);
 assert.equal((await reads()).length,1);
 assert.deepEqual(other,[]);
});
test('Code never escapes to a remote model on missing PC, explicit local opt-out, parallel or adapter selection',async t=>{
 const {env,other}=fixture(t);
 for(const opts of [{},{capability:{id:'model.council',input:{}}},{intent_context:{...context,role:'assistant'}},{use_companion_compute:false},{parallel:true},{lora_mode:'uncensored'}]){
  const res=await ask(env,{...opts,text:'Explique la récursivité.',stream:false});
  assert.equal(res.ok,false);
  assert.match((await res.json()).code,/^(?:COMPANION_|LOCAL_)/);
 }
 assert.deepEqual(other,[]);
});
