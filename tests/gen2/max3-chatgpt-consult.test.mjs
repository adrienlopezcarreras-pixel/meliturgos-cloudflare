import test from 'node:test';
import assert from 'node:assert/strict';
import { createMax3ChatGPTConsult } from '../../src/max3/chatgpt-consult.js';

const id = 'gptc_' + 'a'.repeat(24);
const key = 'mission-test:2';
const correlation = 'max3:' + key;
const request = { key, question: 'Pourquoi le test échoue ?', context: 'ASSERTION' };
const poll = { id, key, poll: true };
const caps = ['chatgpt.consult.request', 'chatgpt.consult.get'].map(id => ({ id, enabled: true, health: 'HEALTHY' }));
const receipt = extra => ({ id, status: 'PENDING', conversation_id: correlation, answer_is_advisory: true,
  answer: null, provenance: null, ...extra });
function fixture({ rows = [receipt()], capabilities = caps, authority = () => true } = {}) {
  const calls = [];
  let loads = 0;
  const consult = createMax3ChatGPTConsult({ missionId: 'mission-test', owner: 'owner',
    checkAuthority: async () => authority(),
    loadBus: async () => { loads++; return { list: () => capabilities,
      execute: async (...args) => { calls.push(args); return rows.shift(); } }; } });
  return { consult, calls, loads: () => loads };
}

test('MAX3 routes request and resumed poll to canonical queue only; advice stays bounded', async () => {
  const f = fixture({ rows: [receipt(), receipt({ status: 'ANSWERED', provenance: 'chatgpt-companion', answer: 'x'.repeat(2000) })] });
  assert.equal(f.loads(), 0);
  assert.deepEqual(await f.consult(request), { id, status: 'PENDING' });
  assert.deepEqual(await f.consult(poll), { id, status: 'ANSWERED', answer: 'x'.repeat(1500) });
  assert.equal(f.loads(), 1);
  assert.deepEqual(f.calls, [
    ['chatgpt.consult.request', { question: request.question, context: request.context,
      request_key: correlation, conversation_id: correlation }, { owner: 'owner', requestId: correlation }],
    ['chatgpt.consult.get', { id }, { owner: 'owner', requestId: correlation }],
  ]);
});

test('missing, disabled or unavailable canonical capabilities refuse without a queue operation', async () => {
  for (const capabilities of [[], [caps[0]], [caps[0], { ...caps[1], enabled: false }], [caps[0], { ...caps[1], health: 'UNAVAILABLE' }]]) {
    const f = fixture({ capabilities });
    await assert.rejects(f.consult(request), { code: 'MAX3_CHATGPT_TRANSPORT_UNAVAILABLE' });
    assert.equal(f.calls.length, 0);
  }
});

test('revoked owner or device authority stops even if it changes during bus creation', async () => {
  const stopped = fixture({ authority: () => false });
  await assert.rejects(stopped.consult(request), { code: 'MAX3_CHATGPT_AUTHORITY_REVOKED' });
  assert.equal(stopped.loads(), 0);
  let checks = 0;
  const revoked = fixture({ authority: () => ++checks === 1 });
  await assert.rejects(revoked.consult(request), { code: 'MAX3_CHATGPT_AUTHORITY_REVOKED' });
  assert.equal(revoked.calls.length, 0);
});

test('wrong mission, malformed key and poll id cannot reach the queue', async () => {
  const f = fixture();
  for (const invalid of ['other:2', 'mission-test:02', 'mission-test:2:1', 'mission-test:0']) {
    await assert.rejects(f.consult({ ...request, key: invalid }), { code: 'MAX3_CHATGPT_KEY_INVALID' });
  }
  await assert.rejects(f.consult({ ...poll, id: 'fake' }), { code: 'MAX3_CHATGPT_REQUEST_INVALID' });
  assert.equal(f.loads(), 0);
});

test('exchanged, non-advisory, unknown or unproven receipts are rejected', async () => {
  for (const extra of [{ conversation_id: 'max3:mission-test:1' }, { id: 'gptc_' + 'b'.repeat(24) },
    { answer_is_advisory: false }, { status: 'FAILED' }, { status: 'ANSWERED', answer: 'do this', provenance: 'unverified' },
    { status: 'ANSWERED', answer: '   ', provenance: 'chatgpt-companion' }, { answer: 'unexpected' }]) {
    const f = fixture({ rows: [receipt(extra)] });
    await assert.rejects(f.consult(poll), { code: 'MAX3_CHATGPT_RECEIPT_MISMATCH' });
  }
});

test('expired receipt is preserved rather than disguised as an answer', async () => {
  const f = fixture({ rows: [receipt({ status: 'EXPIRED' })] });
  assert.deepEqual(await f.consult(poll), { id, status: 'EXPIRED' });
});

test('MAX3 rejects a non-boolean authority verdict before loading or calling the bus', async () => {
  for (const verdict of [1, 'true', {}, []]) {
    const f = fixture({ authority: () => verdict });
    await assert.rejects(f.consult(request), { code: 'MAX3_CHATGPT_AUTHORITY_REVOKED' });
    assert.equal(f.loads(), 0);
    assert.equal(f.calls.length, 0);
  }
});

test('revocation while a request or poll is in flight refuses its receipt without dispatching again', async () => {
  for (const operation of [request, poll]) {
    let checks = 0;
    const f = fixture({ authority: () => ++checks <= 2,
      rows: [receipt({status:'ANSWERED',provenance:'chatgpt-companion',answer:'late advice'})] });
    await assert.rejects(f.consult(operation), { code: 'MAX3_CHATGPT_AUTHORITY_REVOKED' });
    assert.equal(f.calls.length, 1);
    await assert.rejects(f.consult(operation), { code: 'MAX3_CHATGPT_AUTHORITY_REVOKED' });
    assert.equal(f.calls.length, 1);
  }
});
