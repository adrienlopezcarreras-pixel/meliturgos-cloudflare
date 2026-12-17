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
