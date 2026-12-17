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
