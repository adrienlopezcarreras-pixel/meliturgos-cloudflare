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
  const again = await svc.request({ question: 'autre texte', requestKey: 'turn-1' });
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
