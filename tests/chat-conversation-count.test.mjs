import test from 'node:test';
import assert from 'node:assert/strict';
import { handleNativeChat } from '../src/api/native-chat.js';
import { ConversationService } from '../src/conversations/conversation-service.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';

const ask = async env => {
  const request = new Request('https://mel.test/api/chat', {
    method:'POST', headers:{'content-type':'application/json'},
    body:JSON.stringify({ text:'Combien de conversations avons-nous échangées ?', conversation_id:'here', client_message_id:'turn-1' }),
  });
  return (await handleNativeChat(request, env, { authorized:true })).json();
};

test('count actual exchanges before this turn and replay the same result without inference', async t => {
  const DB = sqliteD1();
  t.after(() => DB.close());
  const conversations = new ConversationService(DB);
  for (const [conversationId, owner] of [['shared',''],['ours','owner'],['other','else'],['selftest-plan-1',''],['pending','']]) {
    await conversations.create({id:conversationId,owner});
    for (const role of conversationId === 'pending' ? ['user'] : ['user','assistant','user']) {
      await conversations.archiveMessage({conversationId,role,content:'fixture'});
    }
  }
  let calls = 0;
  const env = { DB, MELITURGOS_USER:'owner', AI:{run() { calls++; throw Error('unnecessary'); }} };
  const first = await ask(env);
  assert.equal(first.model,'d1-statistics');
  assert.match(first.text,/2 conversations/);
  assert.equal(first.archive_saved,true);
  assert.equal(await conversations.countExchanges('owner'),3);
  assert.equal((await ask(env)).text,first.text);
  assert.equal((await conversations.getMessages('here')).length,2);
  assert.equal(calls,0);
});

test('missing storage is not reported as zero exchanges', async () => {
  const result = await ask({});
  assert.equal(result.archive_saved,false);
  assert.match(result.text,/ne peux pas/);
  assert.doesNotMatch(result.text,/\d/);
});

const question='Combien de conversations avons-nous échangées ?';
const variant='Combien de conversations ?';
const conversationId='statistics';
const metadata={client_message_id:'same-key'};
async function setup(t) {
  const DB=sqliteD1();
  t.after(()=>DB.close());
  const service=new ConversationService(DB,{archiveOwner:'owner'});
  await service.create({id:conversationId,owner:'owner'});
  const calls=[];
  const env={DB,MELITURGOS_USER:'owner',AI:{run(){calls.push('unexpected');throw Error('NO_MODEL')}}};
  const send=async text=>{
    const request=new Request('https://mel.test/api/chat',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({text,conversation_id:conversationId,...metadata})});
    const r=await handleNativeChat(request,env,{authorized:true});
    return {status:r.status,data:await r.json()};
  };
  t.after(()=>assert.deepEqual(calls,[]));
  return {DB,service,send};
}

test('statistics rejects a reused key for different input without claiming the old turn was replaced',async t=>{
  const {service,send}=await setup(t);
  const original=await send(question);
  const before=await service.getMessages(conversationId);
  const other=await send(variant);
  assert.equal(other.status,409);
  assert.equal(other.data.code,'CLIENT_MESSAGE_ID_CONFLICT');
  assert.notEqual(other.data.archive_saved,true);
  assert.deepEqual(await service.getMessages(conversationId),before);
  assert.deepEqual(await send(question),original);
});

test('a partial statistics turn accepts only the original question after interruption',async t=>{
  const {service,send}=await setup(t);
  await service.archiveMessage({conversationId,role:'user',content:question,metadata});
  assert.equal((await send(variant)).status,409);
  assert.equal((await service.getMessages(conversationId)).length,1);
  const resumed=await send(question);
  assert.equal(resumed.status,200);
  const history=await service.getMessages(conversationId);
  assert.equal(history.length,2);
  assert.equal(resumed.data.text,history[1].content);
  assert.equal(resumed.data.archive_saved,true);
});

test('concurrent statistics submissions agree with the one durable exchange',async t=>{
  const {service,send}=await setup(t);
  const inputs=Array.from({length:8},(_,i)=>i%2?variant:question);
  const results=await Promise.all(inputs.map(send));
  const {user,assistant}=await service.getArchivedTurn(conversationId,metadata.client_message_id);
  assert.equal((await service.getMessages(conversationId)).length,2);
  for(const [i,{status,data}] of results.entries()){
    if(inputs[i]!==user.content) {
      assert.equal(status,409);
      assert.equal(data.code,'CLIENT_MESSAGE_ID_CONFLICT');
    } else {
      assert.equal(status,200);
      assert.equal(data.text,assistant.content);
      assert.equal(data.archive_saved,true);
    }
  }
});

test('statistics never adopts or overwrites an unrelated answer with the same key',async t=>{
  const {service,send}=await setup(t);
  await service.archiveMessage({conversationId,role:'user',content:question,metadata});
  await service.archiveMessage({conversationId,role:'assistant',content:'other answer',model:'other',metadata});
  const r=await send(question);
  assert.equal(r.status,409);
  assert.equal(r.data.code,'CLIENT_MESSAGE_ID_CONFLICT');
  assert.equal(r.data.text,undefined);
  const prior=await service.getArchivedTurn(conversationId,metadata.client_message_id);
  assert.equal(prior.assistant.content,'other answer');
  assert.equal(prior.user.content,question);
});

test('a retry after a memory outage derives memory and device position from the persisted answer',async t=>{
  const {DB,service}=await setup(t);
  const first={conversationId,deviceId:'offline',role:'assistant',content:'recorded answer',
    provenance:'initial',model:'d1-statistics',timestamp:1000,metadata};
  const sync=service.memorySync;
  service.memorySync={async sync(){throw Error('MEMORY_OFFLINE')}};
  await assert.rejects(service.archiveMessage(first),/MEMORY_OFFLINE/);
  service.memorySync=sync;
  await service.archiveMessage({...first,content:'discarded retry',provenance:'retry',timestamp:2000});
  const memory=await DB.prepare('SELECT content,source,created_at FROM memory_candidates WHERE conversation_id=?').bind(conversationId).all();
  assert.equal(memory.results.length,1);
  assert.equal(memory.results[0].content,first.content);
  assert.equal(memory.results[0].created_at,first.timestamp);
  assert.equal(memory.results[0].source,'conversation:initial:assistant');
  const checkpoint=await DB.prepare('SELECT last_message_timestamp FROM sync_checkpoints WHERE device_id=? AND conversation_id=?')
    .bind(first.deviceId,conversationId).first();
  assert.equal(checkpoint.last_message_timestamp,first.timestamp);
});

test('a statistics request with an orphaned reply fails closed without inventing its user message',async t=>{
  const {service,send}=await setup(t);
  await service.archiveMessage({conversationId,role:'assistant',content:'orphan',model:'d1-statistics',metadata});
  const r=await send(question);
  assert.equal(r.status,409);
  assert.equal(r.data.code,'CLIENT_MESSAGE_ID_CONFLICT');
  assert.equal((await service.getMessages(conversationId)).length,1);
});

test('statistics only confirms a saved exchange after reading back both immutable rows',async t=>{
  const {DB,service,send}=await setup(t);
  await DB.prepare("CREATE TRIGGER drop_reply BEFORE INSERT ON archive_messages WHEN NEW.role='assistant' BEGIN SELECT RAISE(IGNORE); END").run();
  const r=await send(question);
  assert.equal(r.status,200);
  assert.equal(r.data.archive_saved,false);
  assert.equal((await service.getMessages(conversationId)).length,1);
  await DB.prepare('DROP TRIGGER drop_reply').run();
  const retry=await send(question);
  assert.equal(retry.data.archive_saved,true);
  assert.equal((await service.getMessages(conversationId)).length,2);
});

test('the archive retry rule is validated and available exactly once',async()=>{
  const { BOOTSTRAP_CORRECTIONS } = await import('../src/learning/bootstrap-corrections.js');
  const { validateAgentExperience } = await import('../src/learning/agent-xp-protocol.js');
  const rows=BOOTSTRAP_CORRECTIONS.filter(row=>row.id==='codex-chat-archive-winning-exchange-20261218');
  assert.equal(rows.length,1);
  assert.equal(rows[0].validated,true);
  assert.deepEqual(validateAgentExperience(rows[0]),{ok:true,issues:[]});
});

test('the chat explains a conflicting key without retrying the submission',async()=>{
  const { runInNewContext }=await import('node:vm');
  const { MEL_CHAT_STREAM_SOURCE }=await import('../src/pages/mel-chat-stream.js');
  let calls=0;
  const result=runInNewContext(MEL_CHAT_STREAM_SOURCE+'\nmelChatFetch({text:"fixture"})',{
    AbortController,setTimeout,clearTimeout,fetch:async()=>{
      calls++;
      return Response.json({ok:false,code:'CLIENT_MESSAGE_ID_CONFLICT'},{status:409});
    }
  });
  await assert.rejects(result,/échange précédent est conservé.*Reformule/);
  assert.equal(calls,1);
});
