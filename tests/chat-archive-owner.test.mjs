import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/ui-entry.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { createConversationService } from '../src/conversations/conversation-service.js';
import { migrate } from '../src/persistence/migrations.js';
const headers = {authorization:'Basic '+Buffer.from('owner:fixture-password').toString('base64'),'content-type':'application/json'};
const request=(env,path,opts={})=>worker.fetch(new Request('https://mel.example'+path,{ headers,...opts }),env,{waitUntil(){}});
const send=(env,id)=>request(env,'/api/chat',{method:'POST',body:JSON.stringify({conversation_id:id,text:'Combien de conversations avons-nous échangées ?'})});
const get=(env,id)=>request(env,'/api/mel/conversations/by-id?id='+id);

test('new native chats are retrievable by their owner independently, without adopting an old unattributed archive', async t=>{
  const env={DB:sqliteD1(),MELITURGOS_USER:'owner',MELITURGOS_PASSWORD:'fixture-password'};
  t.after(()=>env.DB.close());
  await migrate(env.DB);
  const store=createConversationService(env);
  for(const id of ['one','two','three']) {
    const response=await send(env,id);
    assert.equal(response.status,200);
  }
  for(const id of ['one','two','three']) {
    const result=await get(env,id);
    assert.equal(result.status,200);
    const data=await result.json();
    assert.equal(data.conversation.id,id);
    assert.equal(data.messages.length,2);
    assert.ok(data.messages.every(m=>(m.conversationId||m.conversation_id)===id));
  }
  await store.create({id:'legacy',owner:''});
  await send(env,'legacy');
  assert.equal((await get(env,'legacy')).status,404);
  await store.create({id:'someone-else',owner:'different-owner'});
  assert.equal((await send(env,'someone-else')).status,404);
  assert.deepEqual(await store.getMessages('someone-else'),[]);
});

test('the per-tab archive rule is loaded exactly once', async () => {
  const { BOOTSTRAP_CORRECTIONS } = await import('../src/learning/bootstrap-corrections.js');
  const { validateAgentExperience } = await import('../src/learning/agent-xp-protocol.js');
  const rows = BOOTSTRAP_CORRECTIONS.filter(row => row.id === 'codex-tab-owned-archive-recovery-20261217');
  assert.equal(rows.length, 1);
  assert.equal(validateAgentExperience(rows[0]).ok, true);
});

test('Professor archive keeps the validated mode and the observed outcome on a real SQL read', async t => {
  const env = {DB:sqliteD1(), MELITURGOS_USER:'owner', MELITURGOS_PASSWORD:'fixture-password'};
  t.after(()=>env.DB.close());
  await migrate(env.DB);
  for (const [mode,role] of [['code','developer'],['conversation','assistant'],['invented','assistant']]) {
    const conversation_id='archive-'+mode;
    const body={conversation_id,client_message_id:'message',text:'Combien de conversations avons-nous échangées ?',
      intent_context:{surface:'mel-full',role,requested_mode:mode}};
    const response=await request(env,'/api/chat',{method:'POST',body:JSON.stringify(body)});
    const data=await response.json();
    assert.equal(data.model,'d1-statistics');
    assert.equal(data.archive_saved,true);
    const rows=await createConversationService(env).getMessages(conversation_id);
    assert.equal(rows.length,2);
    assert.equal(rows[0].metadata.mode,mode==='invented'?undefined:mode);
    assert.equal(rows[1].metadata.mode,rows[0].metadata.mode);
    assert.equal(rows[1].metadata.outcome,'RESULT');
    assert.equal(rows[1].content,data.text);
  }
});

test('a failed or truncated connected read remains an error on replay without another command', async t => {
  const DB = sqliteD1();
  t.after(() => DB.close());
  await migrate(DB);
  const service = createConversationService({ DB }, {archiveOwner:'owner'});
  let calls = 0;
  const unexpected = async () => { calls++; throw Error('EXTERNAL_CALL'); };
  const env = { DB, MELITURGOS_USER:'owner', MELITURGOS_PASSWORD:'fixture-password',
    AI:{ run:unexpected }, MEL_PLATFORM_FETCH:unexpected, MEL_GITHUB_FETCH:unexpected };
  for (const [conversationId, extra, outcome] of [
    ['failure', {outcome:'ERROR'}, 'ERROR'],
    ['partial', {streamed:true, truncated:true}, 'PARTIAL_ERROR'],
    ['interrupted', {stream_error:'STREAM_INTERRUPTED'}, 'PARTIAL_ERROR'],
    ['old-receipt', {receipts:[{status:'FAILED'}]}, 'ERROR'],
  ]) {
    const metadata = { client_message_id:'owner-message-1', mode:'code' };
    await service.archiveMessage({ conversationId, role:'user', content:'Lis mes mails Gmail', metadata });
    await service.archiveMessage({ conversationId, role:'assistant', content:'Lecture incomplète', metadata:{ ...metadata, ...extra } });
    const data = await (await request(env,'/api/chat',{method:'POST',body:JSON.stringify({
      conversation_id:conversationId, client_message_id:metadata.client_message_id, text:'Lis mes mails Gmail'
    })})).json();
    assert.equal(data.replayed, true);
    assert.equal(data.outcome, outcome);
    assert.equal(data.ok, false);
    assert.equal(data.mode, 'code');
    assert.equal((await service.getMessages(conversationId)).length, 2);
  }
  assert.equal(calls, 0);
});

test('Resume returns the actual last 80 rows on a long conversation including recent failures',async t=>{
  const env = {DB:sqliteD1(), MELITURGOS_USER:'owner', MELITURGOS_PASSWORD:'fixture-password'};
  t.after(()=>env.DB.close());
  await migrate(env.DB);
  const service=createConversationService(env,{archiveOwner:'owner'});
  const conversationId='long-chat';
  for(let n=1;n<=1120;n++)await service.archiveMessage({conversationId,role:n%2?'user':'assistant',
    content:'Turn '+n,timestamp:1000+n,metadata:n===1120?{outcome:'PARTIAL_ERROR',mode:'code'}:{}});
  const byId=await (await get(env,conversationId)).json();
  const last=await (await request(env,'/api/mel/conversations/latest')).json();
  assert.equal(last.conversation.id,conversationId);
  assert.equal(last.messages.length,80);
  assert.equal(last.messages[0].content,'Turn 1041');
  assert.equal(last.messages.at(-1).content,'Turn 1120');
  assert.equal(last.messages.at(-1).metadata.outcome,'PARTIAL_ERROR');
  assert.deepEqual(last.messages,byId.messages);
});
