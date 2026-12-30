import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { createChatGPTConsultationService, shouldRequestChatGPTConsultation } from '../src/capabilities/chatgpt-consultation.js';

async function archiveFixture(db, ids=['c1']) {
  await db.prepare("CREATE TABLE conversations (id TEXT PRIMARY KEY, owner TEXT NOT NULL)").run();
  await db.prepare(`CREATE TABLE archive_messages (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL,
    role TEXT NOT NULL, content TEXT NOT NULL, timestamp INTEGER NOT NULL, provenance TEXT NOT NULL, metadata TEXT NOT NULL)`).run();
  for (const id of ids) await db.prepare("INSERT INTO conversations VALUES (?,?)").bind(id,'owner').run();
}

function fixture(t) {
  const DB = sqliteD1({ maintenanceFence: true });
  t.after(() => DB.close());
  let clock = 1_000;
  return { DB, clock: () => clock, advance: ms => { clock += ms; }, svc: () => createChatGPTConsultationService({ db: DB, owner: 'owner', now: () => clock }) };
}

test('a question is redacted, idempotent and answered exactly once', async t => {
  const f = fixture(t);
  const svc = f.svc();
  const first = await svc.request({ question: 'Comment corriger ceci ? password=hunter2 sk-abcdefghijklmnopqrstuv', requestKey: 'turn-1', conversationId: 'c1' });
  assert.equal(first.status, 'PENDING');
  assert.doesNotMatch(first.question, /hunter2|sk-abcdef/);
  const again = await svc.request({ question: 'Comment corriger ceci ? password=hunter2 sk-abcdefghijklmnopqrstuv', requestKey: 'turn-1', conversationId: 'c1' });
  assert.equal(again.id, first.id);
  assert.equal(again.reused, true);
  assert.equal((await svc.list()).consultations.length, 1);

  const answered = await svc.answer({ id: first.id, answer: '<p>Utilise <b>X</b></p><script>evil()</script>' });
  assert.equal(answered.status, 'ANSWERED');
  assert.doesNotMatch(answered.answer, /<|evil/);
  assert.equal(answered.answer_is_advisory, true);
  await assert.rejects(svc.answer({ id: first.id, answer: 'second' }), { code: 'CONSULTATION_ALREADY_ANSWERED' });
  assert.equal((await svc.list()).consultations.length, 0);
});

test('an answer is archived and consumed atomically only in its exact conversation', async t => {
  const f = fixture(t);
  await archiveFixture(f.DB,['c1','other']);
  const q = await f.svc().request({ question: 'Que faire ?', requestKey: 'k', conversationId: 'c1' });
  await f.svc().answer({ id: q.id, answer: 'Fais Y.' });
  assert.deepEqual(await f.svc().archiveAnswered({ conversationId: 'other' }), []);
  const taken = await f.svc().archiveAnswered({ conversationId: 'c1' });
  assert.equal(taken.length, 1);
  assert.equal(taken[0].answer, 'Fais Y.');
  const saved = await f.DB.prepare('SELECT * FROM archive_messages').first();
  assert.equal(saved.id, 'chatgpt-consultation:'+q.id);
  assert.equal(saved.content, taken[0].text);
  assert.equal(saved.conversation_id, 'c1');
  assert.equal(saved.provenance, 'chatgpt-consultation:advisory');
  assert.equal(JSON.parse(saved.metadata).answer_is_advisory,true);
  assert.deepEqual(await f.svc().archiveAnswered({ conversationId: 'c1' }), []);
  assert.equal((await f.DB.prepare('SELECT delivered_at FROM chatgpt_consultations WHERE id=?').bind(q.id).first()).delivered_at,1002);
});

test('an expired question cannot be answered and other owners cannot see it', async t => {
  const f = fixture(t);
  const q = await f.svc().request({ question: 'Q ?', requestKey: 'k' });
  f.advance(8 * 24 * 60 * 60 * 1000);
  await assert.rejects(f.svc().answer({ id: q.id, answer: 'tard' }), { code: 'CONSULTATION_EXPIRED' });
  assert.equal((await f.svc().get({ id: q.id })).status, 'EXPIRED');
  const stranger = createChatGPTConsultationService({ db: f.DB, owner: 'someone-else' });
  await assert.rejects(stranger.get({ id: q.id }), { code: 'CONSULTATION_NOT_FOUND' });
});

test('explicit request key refuses a different full question or conversation without disclosing the first receipt', async t => {
  const f = fixture(t);
  const svc = f.svc();
  const first = await svc.request({question:'question A',conversationId:'conv-A',requestKey:'shared'});
  await assert.rejects(svc.request({question:'question A',conversationId:'conv-B',requestKey:'shared'}), {code:'CONSULTATION_REQUEST_KEY_CONFLICT'});
  await assert.rejects(svc.request({question:'question B',conversationId:'conv-A',requestKey:'shared'}), {code:'CONSULTATION_REQUEST_KEY_CONFLICT'});
  await assert.rejects(svc.request({question:'question A',conversationId:'conv-A',requestKey:'x'.repeat(201)}), {code:'CONSULTATION_IDENTITY_INVALID'});
  await assert.rejects(svc.request({question:'question A',conversationId:'x'.repeat(201),requestKey:'shared'}), {code:'CONSULTATION_IDENTITY_INVALID'});
  assert.deepEqual((await svc.list()).consultations.map(row=>row.id),[first.id]);
});

test('fallback identity covers the full redacted question and exact conversation; legacy identical rows are reused', async t => {
  const f = fixture(t);
  const svc = f.svc();
  const prefix = 'a'.repeat(120);
  const old = await svc.request({question:prefix+'A', conversationId:'old',requestKey:'q:'+prefix});
  const resumed = await svc.request({question:prefix+'A',conversationId:'old'});
  assert.equal(resumed.id,old.id);
  assert.equal(resumed.reused,true);
  const otherQuestion = await svc.request({question:prefix+'B',conversationId:'old'});
  const otherConversation = await svc.request({question:prefix+'A',conversationId:'new'});
  assert.equal(new Set([old.id,otherQuestion.id,otherConversation.id]).size,3);
  assert.equal((await svc.request({question:prefix+'B',conversationId:'old'})).id,otherQuestion.id);
  assert.equal((await svc.list()).consultations.length,3);
});

test('simultaneous conflicting submissions admit only the winning exact identity', async t => {
  const f = fixture(t);
  const svc = f.svc();
  const settlements = await Promise.allSettled([
    svc.request({question:'a',conversationId:'c1',requestKey:'race'}),
    svc.request({question:'b',conversationId:'c2',requestKey:'race'}),
  ]);
  assert.equal(settlements.filter(row=>row.status==='fulfilled').length,1);
  assert.equal(settlements.find(row=>row.status==='rejected').reason.code,'CONSULTATION_REQUEST_KEY_CONFLICT');
  assert.equal((await svc.list()).consultations.length,1);
});

test('expiration is classified before list limit; expired rows do not hide new pending questions', async t => {
  const f = fixture(t);
  const svc = f.svc();
  const old = await svc.request({question:'old',conversationId:'c1',requestKey:'old'});
  f.advance(8*24*60*60*1000);
  const fresh = await svc.request({question:'fresh',conversationId:'c1',requestKey:'fresh'});
  assert.deepEqual((await svc.list({status:'PENDING',limit:1})).consultations.map(row=>row.id),[fresh.id]);
  const expired = (await svc.list({status:'EXPIRED',limit:1})).consultations;
  assert.equal(expired[0].id,old.id);
  assert.equal(expired[0].status,'EXPIRED');
  assert.equal((await svc.get({id:old.id})).status,'EXPIRED');
});

test('unscoped answer cannot be consumed by an unrelated conversation, but remains available by id', async t => {
  const f = fixture(t);
  const svc = f.svc();
  await archiveFixture(f.DB,['different']);
  const request = await svc.request({question:'unscoped',requestKey:'unscoped'});
  await svc.answer({id:request.id,answer:'avis privé'});
  assert.deepEqual(await svc.archiveAnswered({conversationId:'different'}),[]);
  assert.equal((await svc.get({id:request.id})).answer,'avis privé');
  assert.deepEqual(await svc.archiveAnswered({conversationId:''}),[]);
  assert.equal((await f.DB.prepare('SELECT delivered_at FROM chatgpt_consultations').first()).delivered_at,null);
});


test('archive and delivery roll back together on an interrupted transaction; retry is safe', async t => {
  const f=fixture(t);
  await archiveFixture(f.DB);
  const svc=f.svc();
  const q=await svc.request({question:'Q',conversationId:'c1'});
  await svc.answer({id:q.id,answer:'A'});
  await f.DB.prepare(`CREATE TRIGGER abort_delivery BEFORE UPDATE OF delivered_at ON chatgpt_consultations
    BEGIN SELECT RAISE(ABORT,'interrupted'); END`).run();
  await assert.rejects(svc.archiveAnswered({conversationId:'c1'}),/interrupted/);
  assert.equal((await f.DB.prepare('SELECT COUNT(*) AS n FROM archive_messages').first()).n,0);
  assert.equal((await f.DB.prepare('SELECT delivered_at FROM chatgpt_consultations').first()).delivered_at,null);
  await f.DB.prepare('DROP TRIGGER abort_delivery').run();
  assert.equal((await f.svc().archiveAnswered({conversationId:'c1'})).length,1);
  assert.equal((await f.DB.prepare('SELECT COUNT(*) AS n FROM archive_messages').first()).n,1);
});

test('two simultaneous renderers produce one advisory archive and one delivery receipt', async t => {
  const f=fixture(t);
  await archiveFixture(f.DB);
  const q=await f.svc().request({question:'Q',conversationId:'c1'});
  await f.svc().answer({id:q.id,answer:'A'});
  const results=await Promise.all([f.svc().archiveAnswered({conversationId:'c1'}),f.svc().archiveAnswered({conversationId:'c1'})]);
  assert.equal(results.flat().length,1);
  assert.equal((await f.DB.prepare('SELECT COUNT(*) AS n FROM archive_messages').first()).n,1);
});

test('a foreign conversation, conflicting archive id or absent atomic batch cannot consume advice', async t => {
  const f=fixture(t);
  await archiveFixture(f.DB);
  const svc=f.svc();
  const q=await svc.request({question:'Q',conversationId:'c1'});
  await svc.answer({id:q.id,answer:'A'});
  await f.DB.prepare("UPDATE conversations SET owner='other' WHERE id='c1'").run();
  assert.deepEqual(await svc.archiveAnswered({conversationId:'c1'}),[]);
  await f.DB.prepare("UPDATE conversations SET owner='owner' WHERE id='c1'").run();
  const unavailable=createChatGPTConsultationService({db:{prepare:f.DB.prepare},owner:'owner'});
  await assert.rejects(unavailable.archiveAnswered({conversationId:'c1'}),{code:'CONSULTATION_ATOMIC_ARCHIVE_REQUIRED'});
  await f.DB.prepare("INSERT INTO archive_messages VALUES (?, 'c1','assistant','other',1,'other','{}')").bind('chatgpt-consultation:'+q.id).run();
  assert.deepEqual(await svc.archiveAnswered({conversationId:'c1'}),[]);
  assert.equal((await f.DB.prepare('SELECT delivered_at FROM chatgpt_consultations').first()).delivered_at,null);
  assert.equal((await f.DB.prepare('SELECT content FROM archive_messages').first()).content,'other');
});

test('advisory consultation is independent of Council and fails closed for private or local-only requests', () => {
  const ordinary={localOnly:false,privateData:false,excludedScope:false,executionForbidden:false};
  assert.equal(shouldRequestChatGPTConsultation(),false);
  assert.equal(shouldRequestChatGPTConsultation(ordinary),false);
  for(const signal of ['explicit','unusableAnswer','failedTool','uncertain','actionWithoutAnswer']) {
    assert.equal(shouldRequestChatGPTConsultation({...ordinary,[signal]:true}),true,signal);
    for(const veto of [
      {localOnly:true}, {localOnly:null}, {privateData:true}, {privateData:null},
      {developmentQueued:{job_id:'fixture'}}, {excludedScope:true}, {excludedScope:null},
    ]) assert.equal(shouldRequestChatGPTConsultation({...ordinary,[signal]:true,...veto}),false,signal+JSON.stringify(veto));
  }
  assert.equal(shouldRequestChatGPTConsultation({...ordinary,uncertain:true,executionForbidden:true}),false);
  assert.equal(shouldRequestChatGPTConsultation({...ordinary,explicit:true,executionForbidden:true}),true);
  assert.equal(shouldRequestChatGPTConsultation({...ordinary,uncertain:'yes'}),false);
});

test('opaque Companion bearer tokens are fully redacted from consultation question, context, answer and archive',async t=>{
  const f=fixture(t);
  await archiveFixture(f.DB);
  const svc=f.svc();
  const synthetic=['github%3A123456789:fixture-grant:fixture-secret','abcdefghijklmnop:fixture-grant:fixture-secret'];
  const sample=synthetic.map(token=>'Bearer '+token).join(' ; ');
  const q=await svc.request({question:'question '+sample,context:'context '+sample,conversationId:'c1'});
  await svc.answer({id:q.id,answer:'answer '+sample});
  await svc.archiveAnswered({conversationId:'c1'});
  const row=await f.DB.prepare('SELECT question,context,answer FROM chatgpt_consultations WHERE id=?').bind(q.id).first();
  const archived=await f.DB.prepare('SELECT content FROM archive_messages').first();
  for(const field of [...Object.values(row),archived.content]){
    assert.doesNotMatch(field,/fixture-grant|fixture-secret|github%3A123456789|abcdefghijklmnop/);
    assert.match(field,/\[REDACTED\]/);
  }
});


test('provider-specific veto overrides every automatic advisory trigger and contradictory explicit flag', () => {
  const ordinary={localOnly:false,privateData:false,excludedScope:false,executionForbidden:false};
  for(const question of [
    'Ne demande surtout pas à ChatGPT.',
    'Ne consulte absolument jamais ChatGPT.',
    'N’interroge vraiment plus ChatGPT.',
    'Je ne veux pas que tu demandes à ChatGPT.',
    'Je ne souhaite vraiment pas que tu consultes ChatGPT.',
    'Ne demande à ChatGPT aucun avis.',
    'Sans consulter ChatGPT, réponds seul.',
  ]) {
    for(const trigger of ['explicit','uncertain','failedTool','unusableAnswer','actionWithoutAnswer'])
      assert.equal(shouldRequestChatGPTConsultation({...ordinary,question,[trigger]:true}),false,question+' '+trigger);
  }
  assert.equal(shouldRequestChatGPTConsultation({...ordinary,question:'Demande à ChatGPT son avis.',explicit:true}),true);
  assert.equal(shouldRequestChatGPTConsultation({...ordinary,question:'Je ne comprends pas le résultat.',uncertain:true}),true);
});

import {inferNegativeFeedbackCouncilRecovery} from '../src/api/negative-feedback-recovery.js';
import {isExplicitChatGPTConsultRequest} from '../src/evolution/turn-intent.js';

test('a current feedback veto prevents consultation of a previous task, including explicit requests', async t=>{
  const f=fixture(t), svc=f.svc();
  const ordinary={localOnly:false,privateData:false,excludedScope:false,executionForbidden:false};
  for(const original of ['Demande à ChatGPT son avis.', 'Explique le résultat.']){
    for(const text of ['Ça ne marche pas. Ne demande surtout pas à ChatGPT.',
      'Réessaie, sans consulter ChatGPT.',
      'Corrige, je ne veux pas que tu demandes à ChatGPT.']){
      const recovery=inferNegativeFeedbackCouncilRecovery(text,[
        {role:'user',content:original},{role:'assistant',content:'Résultat incertain.'}
      ]);
      assert.equal(recovery?.original_request,original);
      const activeTaskText=recovery.original_request||text;
      const decision=shouldRequestChatGPTConsultation({...ordinary,question:activeTaskText,ownerTurn:text,
        explicit:isExplicitChatGPTConsultRequest(activeTaskText),uncertain:true});
      if(decision) await svc.request({question:activeTaskText,conversationId:'c1'});
      assert.equal(decision,false,text);
    }
  }
  assert.equal((await svc.list()).consultations.length,0);
  assert.equal((await f.DB.prepare('SELECT COUNT(*) AS n FROM chatgpt_consultations').first()).n,0);
  assert.equal(shouldRequestChatGPTConsultation({...ordinary,question:'Demande à ChatGPT son avis.',ownerTurn:'Réessaie.',explicit:true}),true);
  assert.equal(shouldRequestChatGPTConsultation({...ordinary,question:'Ne demande surtout pas à ChatGPT.',ownerTurn:'Réessaie.',uncertain:true}),false);
});
