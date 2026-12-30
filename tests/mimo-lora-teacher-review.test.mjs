import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign as externalSign } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, statSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { buildMimoGptAdviceFeedback, persistMimoFeedback, readMimoFeedbackQueue } from '../src/learning/mimo-feedback-loop.js';
import { ingestMimoFeedbackReview, exportMimoFeedbackReviews } from '../src/learning/mimo-feedback-review.js';

const cli = fileURLToPath(new URL('../scripts/review-mimo-lora-feedback.mjs', import.meta.url));
const sha = data => 'sha256:' + createHash('sha256').update(data).digest('hex');
const keys = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1',
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'der' } });
async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mel-teacher-fixture-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE mentor_lessons(id TEXT PRIMARY KEY,job_id TEXT,goal TEXT,kind TEXT,lesson TEXT,evidence_json TEXT,outcome TEXT,score REAL,tags_json TEXT,created_at INTEGER)');
  const { privateKey, publicKey } = keys();
  const env = { MELITURGOS_USER: 'owner', MEL_MIMO_FEEDBACK_REVIEW_PUBLIC_KEY_B64: publicKey.toString('base64'),
    MEL_MIMO_FEEDBACK_REVIEW_PUBLIC_KEY_SHA256: sha(publicKey) };
  const runtime = { ...env, MEL_LORA_TRAINING_PROFILE:'mimo', DB: { prepare(query) {
    const statement = db.prepare(query);
    return { bind(...args) { return { first: () => statement.get(...args),
      all: () => ({results:statement.all(...args)}), run: () => ({meta:statement.run(...args)}) }; } };
  } } };
  const options = { initialize: async () => {} };
  const feedback = buildMimoGptAdviceFeedback({ conversationId: 'private-conversation', consultationId: 'private-reference',
    answer: 'Private GPT answer must not leave the archive.' });
  assert.equal((await persistMimoFeedback(runtime, feedback, options)).recorded, true);
  const queue = await readMimoFeedbackQueue(runtime, options);
  const draft = { feedback_id: feedback.id, evidence_sha256: queue.records[0].evidence_sha256,
    review_id: 'independent-test-1', domain: 'operations', messages: [
      { role: 'system', content: 'Exercice synthétique.' },
      { role: 'user', content: 'Comment traiter une réponse non vérifiée ?' },
      { role: 'assistant', content: 'Comparer la réponse aux preuves disponibles.' },
    ] };
  const write = (name, value) => writeFileSync(join(dir, name), typeof value === 'string' ? value : JSON.stringify(value));
  const read = name => readFileSync(join(dir, name), 'utf8');
  const proof = 'private synthetic proof bytes';
  write('queue', queue); write('draft', draft); write('proof', proof);
  function run(mode, args, { input = '', overrides = {} } = {}) {
    const result = spawnSync(process.execPath, [cli, mode, '--queue','queue','--proof','proof',...args], {
      env: { ...env, ...overrides }, cwd: dir, input, encoding:'utf8', timeout:5000 });
    assert.ifError(result.error);
    assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE KEY|private-reference|private-conversation|Private GPT answer|private synthetic proof bytes/);
    return result;
  }
  const prepare = () => run('prepare',['--draft','draft','--out','request']);
  const sign = (hash, input = privateKey, overrides = {}) => run('sign',['--request','request','--out','envelope',
    '--approve-private-draft',hash], { input, overrides });
  const verify = () => run('verify',['--envelope','envelope']);
  function attach(payload) {
    const sig = externalSign('sha256',Buffer.from(payload),{ key:privateKey,dsaEncoding:'ieee-p1363' });
    writeFileSync(join(dir,'detached'),sig);
    return run('attach',['--request','request','--signature','detached','--out','envelope']);
  }
  return { runtime, options, dir, read, write, queue, draft, proof, prepare, sign, verify, attach };
}
function succeeds(result) {
  assert.equal(result.status, 0, result.stderr);
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.training_authorized, false);
  assert.equal(receipt.activation_authorized, false);
  return receipt;
}
function rejects(result, code) {
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, code);
}
test('offline reviewer -> P-256 Worker verification -> SQLite staging -> revalidated private JSONL', async t => {
  const f = await fixture(t);
  const request = succeeds(f.prepare());
  assert.equal(request.status, 'UNSIGNED_REVIEW_REQUEST');
  assert.equal(request.request_sha256, sha(f.read('request')));
  assert.equal(request.proof_sha256, sha(f.proof));
  assert.equal(existsSync(join(f.dir,'envelope')), false);
  assert.equal(succeeds(f.sign(request.request_sha256)).status, 'PRIVATE_DRAFT_SIGNED');
  assert.equal(succeeds(f.verify()).status, 'PRIVATE_DRAFT_SIGNATURE_VERIFIED');
  const raw = f.read('envelope');
  assert.doesNotMatch(raw, /private-reference|private-conversation|Private GPT answer|private synthetic proof bytes|PRIVATE KEY/);
  if (process.platform !== 'win32') assert.equal(statSync(join(f.dir, 'envelope')).mode & 0o077, 0);
  const envelope = JSON.parse(raw);
  assert.equal(Buffer.from(envelope.signature_b64,'base64').length, 64);
  const imported = await ingestMimoFeedbackReview(f.runtime, envelope, f.options);
  assert.equal(imported.accepted, true); assert.equal(imported.training_authorized, false);
  const exported = await exportMimoFeedbackReviews(f.runtime, f.options);
  assert.equal(exported.count, 1);
  assert.deepEqual(JSON.parse(exported.lessons_jsonl).messages, f.draft.messages);
  assert.equal(JSON.parse(exported.lessons_jsonl).proof_sha256, sha(f.proof));
  assert.equal((await ingestMimoFeedbackReview(f.runtime, envelope, f.options)).accepted, false);
  rejects(f.sign(request.request_sha256), /INPUT_OR_IO_FAILURE/);
  assert.equal(f.read('envelope'), raw);
});
test('wrong reviewer key, owner, public pin, approval digest or proof fails closed before saving', async t => {
  const f = await fixture(t);
  const {request_sha256: hash} = succeeds(f.prepare());
  rejects(f.sign(hash,keys().privateKey), /SIGNER_MISMATCH/);
  rejects(f.sign(hash,undefined,{ MELITURGOS_USER:'other' }), /REVIEW_BINDING_MISMATCH/);
  rejects(f.sign(hash,undefined,{ MEL_MIMO_FEEDBACK_REVIEW_PUBLIC_KEY_SHA256:sha('other') }), /PIN_MISMATCH/);
  rejects(f.sign(sha('other')), /APPROVED_DIGEST_REQUIRED/);
  f.write('proof','changed');
  rejects(f.sign(hash), /REVIEW_BINDING_MISMATCH/);
  assert.equal(existsSync(join(f.dir,'envelope')), false);
});
test('review queue must bind one exact incident and private synthetic lesson, including byte cap', async t => {
  const f = await fixture(t);
  const row = f.queue.records[0];
  for (const bad of [[row,row], [{...row, evidence_sha256:sha('other')}], [{...row, training_authorized:true}]]) {
    f.write('queue',{...f.queue, records:bad});
    rejects(f.prepare(), /SOURCE_MISMATCH/);
  }
  f.write('queue',f.queue);
  for (const content of ['password: example-invalid','例'.repeat(8000)]) {
    const copy = structuredClone(f.draft);
    for (const m of copy.messages) m.content = content;
    f.write('draft',copy);
    rejects(f.prepare(), /SYNTHETIC_TURN_INVALID|ENVELOPE_TOO_LARGE/);
  }
  assert.equal(existsSync(join(f.dir,'request')), false);
});
test('independent verification rejects drift in the signed bytes, signature or queue', async t => {
  const f = await fixture(t);
  succeeds(f.sign(succeeds(f.prepare()).request_sha256));
  const e = JSON.parse(f.read('envelope'));
  f.write('envelope',{...e,payload:e.payload.replace('exercice','changed').replace('Exercice','Changed')});
  rejects(f.verify(), /SIGNATURE_INVALID/);
  f.write('envelope',{...e,signature_b64:Buffer.alloc(64).toString('base64')});
  rejects(f.verify(), /SIGNATURE_INVALID/);
  f.write('envelope',e);
  f.queue.records[0].evidence_sha256 = sha('changed');
  f.write('queue',f.queue);
  rejects(f.verify(), /SOURCE_MISMATCH/);
});

test('external reviewer can return a detached signature without exposing the private key to the tool', async t => {
  const f = await fixture(t);
  succeeds(f.prepare());
  const raw = f.read('request');
  rejects(f.attach(raw + ' '), /SIGNATURE_INVALID/);
  assert.equal(existsSync(join(f.dir,'envelope')), false);
  assert.equal(succeeds(f.attach(raw)).status, 'PRIVATE_DRAFT_SIGNATURE_VERIFIED');
  const result = await ingestMimoFeedbackReview(f.runtime, JSON.parse(f.read('envelope')), f.options);
  assert.equal(result.accepted, true);
  assert.equal(result.activation_authorized, false);
});
