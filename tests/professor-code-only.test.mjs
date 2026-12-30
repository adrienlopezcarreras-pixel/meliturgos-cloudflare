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

test('Code retry after a completed archived turn restores the same answer without another command',async t=>{
 const {env,other}=fixture(t);
 const reads=await codeChatTransport(env,'def somme(a,b): return a+b');
 const turn={stream:false,conversation_id:'code-retry',client_message_id:'fixture-turn-001'};
 const first=await (await ask(env,turn)).json();
 assert.equal(first.ok,true);
 const second=await (await ask(env,turn)).json();
 assert.equal((await reads()).length,1);
 assert.equal(second.replayed,true);
 assert.equal(second.text,first.text);
 assert.equal(second.model,first.model);
 const streamResponse=await ask(env,{...turn,stream:true});
 assert.match(streamResponse.headers.get('content-type'),/ndjson/);
 const events=(await streamResponse.text()).trim().split('\n').map(JSON.parse);
 assert.equal(events.find(event=>event.type==='done')?.result?.replayed,true);
 assert.equal(events.filter(event=>event.type==='delta').map(event=>event.text).join(''),first.text);
 assert.equal((await reads()).length,1);
 const collision=await ask(env,{...turn,text:'Une autre demande.'});
 assert.equal(collision.status,409);
 assert.equal((await collision.json()).code,'CLIENT_MESSAGE_ID_CONFLICT');
 assert.equal((await reads()).length,1);
 assert.deepEqual(other,[]);
});

test('concurrent Code retries admit one local inference and a lost archive never reissues it',async t=>{
 const {env,other}=fixture(t);
 const reads=await codeChatTransport(env,'def somme(a,b): return a+b');
 const turn={stream:false,conversation_id:'code-parallel-retry',client_message_id:'fixture-turn-002'};
 const outcomes=await Promise.all([ask(env,turn),ask(env,turn)]);
 const data=await Promise.all(outcomes.map(r=>r.json()));
 assert.ok(data.some(r=>r.ok===true));
 assert.equal((await reads()).length,1);
 await env.DB.prepare('DELETE FROM archive_messages WHERE conversation_id=?').bind(turn.conversation_id).run();
 const lost=await (await ask(env,turn)).json();
 assert.equal(lost.ok,false);
 assert.equal(lost.code,'LOCAL_CODE_TURN_ALREADY_ADMITTED');
 assert.equal((await reads()).length,1);
 await env.DB.prepare('DELETE FROM computer_commands').run();
 const deleted=await (await ask(env,turn)).json();
 assert.equal(deleted.code,'LOCAL_CODE_TURN_ALREADY_ADMITTED');
 assert.equal((await reads()).length,0);
 const fresh=await (await ask(env,{...turn,client_message_id:'fixture-turn-003'})).json();
 assert.equal(fresh.ok,true);
 assert.equal((await reads()).length,1);
 const separate=await (await ask(env,{...turn,conversation_id:'different-code-thread'})).json();
 assert.equal(separate.ok,true);
 assert.equal((await reads()).length,2);
 assert.deepEqual(other,[]);
});

test('Code turn reservation and command roll back together; STOP still denies a fresh key',async t=>{
 const {env,other}=fixture(t);
 const reads=await codeChatTransport(env,'def somme(a,b): return a+b');
 const turn={stream:false,conversation_id:'code-atomic-retry',client_message_id:'fixture-turn-004'};
 await env.DB.prepare('CREATE TABLE local_code_turn_admissions(turn_key TEXT PRIMARY KEY NOT NULL, command_id TEXT NOT NULL UNIQUE)').run();
 await env.DB.prepare("CREATE TRIGGER reject_reservation BEFORE INSERT ON local_code_turn_admissions BEGIN SELECT RAISE(ABORT,'fixture rollback'); END").run();
 const rejected=await (await ask(env,turn)).json();
 assert.equal(rejected.code,'LOCAL_MODEL_ADMISSION_UNAVAILABLE');
 assert.equal((await reads()).length,0);
 assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM local_code_turn_admissions').first()).n,0);
 await env.DB.prepare('DROP TRIGGER reject_reservation').run();
 await env.DB.prepare("UPDATE computer_devices SET halted=1 WHERE id='fixture-pc'").run();
 const stopped=await (await ask(env,turn)).json();
 assert.equal(stopped.ok,false);
 assert.match(stopped.code,/COMPANION_|LOCAL_/);
 assert.equal((await reads()).length,0);
 assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM local_code_turn_admissions').first()).n,0);
 await env.DB.prepare("UPDATE computer_devices SET halted=0 WHERE id='fixture-pc'").run();
 const accepted=await (await ask(env,turn)).json();
 assert.equal(accepted.ok,true);
 assert.equal((await reads()).length,1);
 assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM local_code_turn_admissions').first()).n,1);
 assert.deepEqual(other,[]);
});

test('Code rejects missing or lossy turn identities before any command',async t=>{
 const {env,other}=fixture(t);
 const reads=await codeChatTransport(env,'No command expected');
 for(const body of [
   {client_message_id:'no-thread'}, {message_id:'legacy-no-thread'},
   {conversation_id:' ',client_message_id:'blank-thread'},
   {conversation_id:'valid-thread',client_message_id:'invalid id'},
   {conversation_id:'valid-thread',client_message_id:''},
   {conversation_id:'valid-thread',client_message_id:'x'.repeat(81)},
   {conversation_id:'valid-thread',client_message_id:'first',message_id:'other'},
   {conversation_id:'t'.repeat(151),client_message_id:'turn-request-with-common-prefix-A'},
   {conversation_id:'t'.repeat(151),client_message_id:'turn-request-with-common-prefix-B'},
 ]){
   const response=await ask(env,{stream:false,...body});
   assert.equal(response.status,400);
   assert.equal((await response.json()).code,'LOCAL_CODE_TURN_IDENTITY_INVALID');
 }
 assert.equal((await reads()).length,0);
 assert.deepEqual(other,[]);
});

test('Code replays only the exact archived identity, including both mode and message keys',async t=>{
 const {env,other}=fixture(t);
 const reads=await codeChatTransport(env,'Verified answer');
 const turn={stream:false,conversation_id:'t'.repeat(150),message_id:'t'.repeat(19)};
 assert.equal((await (await ask(env,turn)).json()).ok,true);
 assert.equal((await (await ask(env,turn)).json()).replayed,true);
 for(const role of ['user','assistant']){
   for(const [field,bad,good] of [['mode','conversation','code'],['client_message_id','different',turn.message_id]]){
     const set=value=>env.DB.prepare('UPDATE archive_messages SET metadata=json_set(metadata,?,?) WHERE conversation_id=? AND role=?')
       .bind('$.'+field,value,turn.conversation_id,role).run();
     await set(bad);
     const conflict=await ask(env,turn);
     assert.equal(conflict.status,409);
     assert.equal((await conflict.json()).code,'CLIENT_MESSAGE_ID_CONFLICT');
     await set(good);
   }
 }
 assert.equal((await reads()).length,1);
 assert.deepEqual(other,[]);
});
