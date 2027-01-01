import test from 'node:test';
import assert from 'node:assert/strict';
import { ConversationService } from '../src/conversations/conversation-service.js';
import { MIGRATIONS } from '../src/persistence/migrations.js';
import { ModelRouter } from '../src/models/ModelRouter.js';
import { raceChatDeadline } from '../src/api/chat-deadline.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';

async function fixture(t) {
  const db=sqliteD1();
  t.after(()=>db.close());
  await MIGRATIONS.find(m=>m.version===2).run(db);
  const service=new ConversationService(db);
  service._migrated=true;
  service.memorySync={sync:async()=>{}};
  const base={conversationId:'conv',metadata:{client_message_id:'turn'}};
  const user={...base,role:'user',content:'question'};
  const answer={...base,role:'assistant',content:'answer'};
  return {db,service,user,answer};
}
test('interruption of second insert rolls back both messages',async t=>{
  const {db,service,user,answer}=await fixture(t);
  await db.prepare("CREATE TRIGGER interrupt BEFORE INSERT ON archive_messages WHEN NEW.role='assistant' BEGIN SELECT RAISE(ABORT,'interrupt'); END").run();
  await assert.rejects(service.archiveTurn(user,answer),/interrupt/);
  assert.equal(await service.getArchivedTurn('conv','turn',{includePartial:true}),null);
});
test('recover a partial turn without replaying conflicting input or duplicating a reply',async t=>{
  const {db,service,user,answer}=await fixture(t);
  await service.archiveMessage(user);
  await assert.rejects(service.archiveTurn({...user,content:'changed'},answer),/CONFLICT/);
  assert.equal(await service.getArchivedTurn('conv','turn'),null);
  await service.archiveTurn(user,answer);
  await service.archiveTurn(user,{...answer,content:'again'});
  assert.equal((await service.getArchivedTurn('conv','turn')).assistant.content,'answer');
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM archive_messages').first('n'),2);
});
test('router and planner signal cancellation and reject late work',async()=>{
  for(const start of [fn=>new ModelRouter({timeoutMs:20}).withinExecutionBudget(fn),fn=>raceChatDeadline(fn,Date.now()+20)]){
    let signal;
    await assert.rejects(start(s=>{signal=s;return new Promise(()=>{});}));
    assert.equal(signal.aborted,true);
  }
  let started=false;
  await assert.rejects(raceChatDeadline(()=>{started=true},Date.now()-1),/CHAT_DEADLINE_EXCEEDED/);
  assert.equal(started,false);
});
