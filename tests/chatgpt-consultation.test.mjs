import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { createChatGPTConsultationService } from '../src/capabilities/chatgpt-consultation.js';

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

test('an answer is delivered once to its conversation and survives an interruption', async t => {
  const f = fixture(t);
  const q = await f.svc().request({ question: 'Que faire ?', requestKey: 'k', conversationId: 'c1' });
  await f.svc().answer({ id: q.id, answer: 'Fais Y.' });
  assert.deepEqual(await f.svc().takeAnswered({ conversationId: 'other' }), []);
  const taken = await f.svc().takeAnswered({ conversationId: 'c1' });
  assert.equal(taken.length, 1);
  assert.equal(taken[0].answer, 'Fais Y.');
  assert.deepEqual(await f.svc().takeAnswered({ conversationId: 'c1' }), []);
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
  const request = await svc.request({question:'unscoped',requestKey:'unscoped'});
  await svc.answer({id:request.id,answer:'avis privé'});
  assert.deepEqual(await svc.takeAnswered({conversationId:'different'}),[]);
  assert.equal((await svc.get({id:request.id})).answer,'avis privé');
  assert.equal((await svc.takeAnswered({conversationId:''})).length,1);
  assert.deepEqual(await svc.takeAnswered({conversationId:''}),[]);
});
