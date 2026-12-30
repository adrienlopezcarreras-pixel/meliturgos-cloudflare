import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createHash, sign } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beginReview, collectReview } from '../tools/via-one/via-review-session.mjs';
import { inspectEvidence } from '../tools/via-one/via-review-evidence.mjs';

const root = new URL('../tools/via-one/', import.meta.url);
const cli = fileURLToPath(new URL('via-review.mjs', root));
const sha = data => createHash('sha256').update(data).digest('hex');
const digest = value => sha(JSON.stringify(value));
const dummy = () => ({ example: 'synthetic', host_bytes_checked: true });
function observation(session, changes = {}) {
  return JSON.stringify({ schema: 'via.gpt.observations.v1', case_id: session.task.case_id,
    facts_sha256: session.task.facts_sha256, priorities: ['WINDOWS_TRUST'], ...changes });
}
function assertClosed(report) {
  assert.equal(report.status, 'HOLD');
  for (const key of ['signing_authorized','release_authorized','activation_authorized']) {
    assert.equal(report[key], false);
  }
  assert.equal(report.windows_stop, 'NOT_OBSERVED');
  assert.equal(report.schema, 'via.documentary.report.v1');
  assert.ok(report.checks.some(c => c.code === 'INDEPENDENT_REVIEW'));
  assert.ok(report.checks.some(c => c.code === 'DEFENDER_SCOPE'));
}

// Only disposable keys and synthetic review-status notices. No Windows operation or owner key.
function fixture() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const issuer = { key: publicKey, fingerprint: sha(publicKey.export({ type: 'spki', format: 'der' })),
    scope: 'VIA_ONE_6013_REVIEW_STATUS', revoked: false,
    validFrom: Date.now() - 60000, validUntil: Date.now() + 600000 };
  const session = beginReview(dummy, () => issuer);
  const output = session.submitWorker(observation(session));
  const { challenge } = output;
  const notice = (status, changes = {}, request = challenge) => {
    const body = { schema: 'via.external.review-status.v1', challenge_sha256: digest(request),
      reference: 'LAB-ONLY', status, issued_ms: request.created_ms,
      expires_ms: request.created_ms + 90000, ...changes };
    return JSON.stringify({ ...body, signature: sign(null, Buffer.from(JSON.stringify(body)), privateKey).toString('hex') });
  };
  return { session, notice, issuer, ...output };
}

test('standalone mode provides useful results without a worker, with no executable implied', () => {
  const s = beginReview(() => ({ host_bytes_checked: false }));
  const r = s.snapshot();
  assertClosed(r);
  assert.equal(r.review_progress, 'EVIDENCE_CHECKED');
  assert.ok(r.checks.some(x => x.code === 'VERIFY_HOST'));
  assert.equal(r.authority_record, null);
});
test('task copies and response ordering cannot suppress the mandatory checks', () => {
  const s = beginReview(dummy);
  s.task.topics.length = 0;
  s.task.facts.host_bytes_checked = false;
  const { review, challenge } = s.submitWorker(observation(s));
  assertClosed(review);
  assert.equal(review.review_progress, 'WORKER_RESPONSE_RECEIVED');
  assert.equal(review.facts.host_bytes_checked, true);
  assert.equal(challenge, null);
  assert.throws(() => s.submitNotice('{}'), /SESSION_CLOSED/);
  assert.throws(() => s.submitWorker(observation(s)), /SESSION_CLOSED/);
});
test('case-specific exchange resists confusion between identical dossiers', () => {
  const a = beginReview(dummy), b = beginReview(dummy);
  assert.equal(a.task.facts_sha256, b.task.facts_sha256);
  assert.notEqual(a.task.case_id, b.task.case_id);
  assert.throws(() => b.submitWorker(observation(a)), /WORKER_SCOPE/);
});
for (const [label, change] of Object.entries({
  'approval field': { security_approved: true }, 'issuer substitution': { issuer: 'owner' },
  'different digest': { facts_sha256: '1'.repeat(64) }, 'other schema': { schema: 'via.one.host-only-review.v1' },
  'empty priorities': { priorities: [] }, 'invalid action': { priorities: ['SIGN'] },
  'duplicate topics': { priorities: ['SERVER_SCOPE', 'SERVER_SCOPE'] },
  'inapplicable action': { priorities: ['VERIFY_HOST'] }, 'wrong type': { priorities: [true] },
  'unbounded comment': { note: 'x'.repeat(2150) },
})) {
  test('worker refuses ' + label + ' and consumes the exchange', () => {
    const s = beginReview(dummy);
    assert.throws(() => s.submitWorker(observation(s, change)), /VIA_/);
    assert.throws(() => s.submitWorker(observation(s)), /SESSION_CLOSED/);
  });
}
test('duplicate JSON keys, BOM, second message, prototype and text are refused', () => {
  for (const mutate of [s => s.replace('{','{"case_id":"x",'), s => '\uFEFF' + s, s => s + s,
    s => s.replace('{','{"__proto__":{},'), () => 'OK', () => 'null']) {
    const x = beginReview(dummy);
    assert.throws(() => x.submitWorker(mutate(observation(x))), /INVALID_MESSAGE/);
  }
});
test('evidence is recomputed before each exchange', () => {
  for (const changeAt of [2, 3]) {
    let count = 0;
    const { issuer } = fixture();
    const s = beginReview(() => ({ rev: ++count >= changeAt ? 2 : 1 }), () => issuer);
    assert.throws(() => { s.submitWorker(observation(s)); s.submitNotice('{}'); }, /EVIDENCE_CHANGED/);
  }
});
for (const status of ['DEFERRED','DECLINED','REVOKED','REVIEW_ON_FILE']) {
  test('signed external status ' + status + ' is recorded once and never permits signing', () => {
    const f = fixture();
    assert.equal(f.challenge.report_sha256, digest(f.review));
    const message = f.notice(status);
    const r = f.session.submitNotice(message);
    assertClosed(r);
    assert.equal(r.review_progress, 'EXTERNAL_STATUS_VERIFIED');
    assert.equal(r.authority_record.status, status);
    assert.equal(r.authority_record.notice_sha256, sha(message));
    r.authority_record.status = 'other';
    assert.equal(f.session.snapshot().authority_record.status, status);
    assert.throws(() => f.session.submitNotice(message), /SESSION_CLOSED/);
  });
}
test('signed status is not transferable to a new request with the same operator', () => {
  const f = fixture();
  const next = beginReview(dummy, () => f.issuer);
  next.submitWorker(observation(next));
  assert.throws(() => next.submitNotice(f.notice('DECLINED')), /INVALID_MESSAGE/);
});
test('withdrawn identity, rotated key, mismatched key, wrong scope and elapsed mandate', () => {
  for (const update of [{ revoked: true }, { fingerprint: 'f'.repeat(64) }, { key: fixture().issuer.key },
    { scope: 'OTHER' }, { validUntil: 5 }]) {
    const f = fixture();
    Object.assign(f.issuer, update);
    assert.throws(() => f.session.submitNotice(f.notice('DECLINED')), /AUTHORITY_UNAVAILABLE|NOTICE_TIME/);
  }
});
test('invalid status, future, expired, overlong or tampered notice is rejected', () => {
  for (const update of [{ status: 'APPROVED' }, { issued_ms: Date.now() + 30000 },
    { expires_ms: 0 }, { expires_ms: Date.now() + 1200000 }, { reference: 'invalid\n' }]) {
    const f = fixture();
    assert.throws(() => f.session.submitNotice(f.notice('DEFERRED', update)), /INVALID_MESSAGE|NOTICE_TIME/);
  }
  const f = fixture();
  assert.throws(() => f.session.submitNotice(f.notice('DECLINED').replace('DECLINED', 'REVIEW_ON_FILE')), /SIGNATURE/);
});
test('a dossier cannot choose a trust key, add local switches, or leak a raw path', t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'via-test-'));
  t.after(() => rmSync(rootDir, { recursive: true, force: true }));
  writeFileSync(join(rootDir, 'SHA256SUMS'), 'self-assigned');
  assert.throws(() => inspectEvidence(rootDir), /EVIDENCE_INVALID/);
  for (const args of [[], [rootDir], ['--worker', rootDir], ['--key', rootDir], [rootDir, '--allow']]) {
    const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 10000 });
    assert.equal(r.status, 2);
    assert.equal(r.stderr, '');
    assert.equal(r.stdout.includes(rootDir), false);
    assert.equal(JSON.parse(r.stdout).signing_authorized, false);
  }
});
test('read-only entry points stay detached from runtime, credential and signing services', () => {
  for (const file of ['via-review.mjs','via-review-session.mjs','via-review-evidence.mjs']) {
    const source = readFileSync(new URL(file, root), 'utf8');
    assert.doesNotMatch(source, /child_process|fetch\(|process\.env|windows-signing-|createPrivateKey|writeFile|set-AuthenticodeSignature/i);
  }
});
test('separate operator receives full report, worker receives no trusted identity', async () => {
  const f = fixture();
  const report = await collectReview(dummy, async task => {
    assert.equal(JSON.stringify(task).includes(f.issuer.fingerprint), false);
    return observation({ task });
  }, {
    currentIdentity: () => f.issuer,
    requestStatus: async ({ challenge, review }) => {
      assertClosed(review);
      assert.equal(challenge.report_sha256, digest(review));
      return f.notice('DEFERRED', {}, challenge);
    },
  });
  assertClosed(report);
  assert.equal(report.authority_record.status, 'DEFERRED');
});
test('session deadline and backwards clock cannot be ignored', t => {
  const start = Date.now();
  const now = t.mock.method(Date, 'now', () => start);
  const first = beginReview(dummy);
  const second = beginReview(dummy);
  now.mock.mockImplementation(() => start - 1);
  assert.throws(() => first.submitWorker(observation(first)), /EXPIRED/);
  now.mock.mockImplementation(() => start + 900000);
  assert.throws(() => second.submitWorker(observation(second)), /EXPIRED/);
});
test('missing issuer cannot trigger independent receipt, unavailable worker cannot be replaced', async () => {
  const report = await collectReview(dummy, task => observation({ task }), {
    currentIdentity: () => null,
    requestStatus: () => assert.fail('unexpected call'),
  });
  assertClosed(report);
  assert.equal(report.authority_record, null);
  await assert.rejects(collectReview(dummy, async () => { throw new Error('OFFLINE'); }), /OFFLINE/);
});
