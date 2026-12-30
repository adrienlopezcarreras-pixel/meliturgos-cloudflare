#!/usr/bin/env node
// Run offline in the independent reviewer's environment. No network, key
// generation or Worker credentials. Only the issuer of the trusted key signs.
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { constants, openSync, fstatSync, readFileSync, closeSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const digest = value => 'sha256:' + createHash('sha256').update(value).digest('hex');
const hash = /^sha256:[0-9a-f]{64}$/;
const id = /^[A-Za-z0-9_.:@/-]{1,200}$/;
const feedbackId = /^mimo-feedback:[0-9a-f]{64}$/;
const secret = /(bearer\s+[a-z0-9._~+/=-]{8,}|\bsk-[a-z0-9_-]{8,}|\bgh[pousr]_[a-z0-9]{12,}|(?:api[_ -]?key|token|password|secret|cookie|otp)\s*[:=]\s*[^\s,;]{6,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i;
const owner = process.env.MELITURGOS_USER;
const need = (condition, code) => { if (!condition) throw new Error('MIMO_TEACHER_' + code); };
const matches = (value, pattern) => typeof value === 'string' && pattern.test(value);
const object = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (!value || typeof value !== 'object') return JSON.stringify(value);
  return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
}
function read(path, max) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    need(stat.isFile() && stat.size > 0 && stat.size <= max, 'FILE_INVALID');
    const data = readFileSync(fd);
    need(data.length === stat.size, 'FILE_CHANGED');
    return data;
  } finally { closeSync(fd); }
}
const decode = raw => new TextDecoder('utf-8', { fatal: true }).decode(raw);
const json = (file, max = 65536) => JSON.parse(decode(read(file, max)));
const save = (path, text) => writeFileSync(path, text, { flag: 'wx', mode: 0o600 });
function selectRecord(queue, fid, evidence) {
  need(queue.status === 'MIMO_FEEDBACK_QUEUE' && queue.activation_authorized === false
    && Array.isArray(queue.records) && queue.records.length <= 100, 'QUEUE_REQUIRED');
  const records = queue.records.filter(r => r?.id === fid);
  need(matches(fid, feedbackId) && matches(evidence, hash) && records.length === 1
    && records[0].training_authorized === false && records[0].evidence_sha256 === evidence
    && ['CHAT','GPT_ADVICE','MAX3','MAX3_CORRECTION_CANDIDATE'].includes(records[0].source), 'SOURCE_MISMATCH');
  return records[0];
}
function buildPayload(queue, draft, proofDigest) {
  need(matches(owner, id) && object(draft, ['feedback_id','evidence_sha256','review_id','domain','messages'])
    && matches(draft.review_id, id) && matches(draft.domain, id)
    && !secret.test(draft.review_id) && !secret.test(draft.domain), 'DRAFT_INVALID');
  const row = selectRecord(queue, draft.feedback_id, draft.evidence_sha256);
  need(Array.isArray(draft.messages) && draft.messages.length === 3 && draft.messages.every((message, i) =>
    object(message, ['role','content']) && message.role === ['system','user','assistant'][i]
    && typeof message.content === 'string' && message.content.trim() && message.content.length <= 8000
    && message.content.isWellFormed() && !secret.test(message.content)), 'SYNTHETIC_TURN_INVALID');
  const source = row.source === 'MAX3_CORRECTION_CANDIDATE' ? row.source_ref?.commit_sha : row.evidence_sha256;
  if (row.source === 'MAX3_CORRECTION_CANDIDATE') need(matches(source, /^[0-9a-f]{40}$/), 'COMMIT_REQUIRED');
  const payload = canonical({
    schema: 'mel.mimo-feedback-review/v1', owner, feedback_id: row.id, evidence_sha256: row.evidence_sha256,
    scope: { proof_reviewed: true, synthetic_privacy_reviewed: true, license_reviewed: true, private_corpus_only: true },
    lesson: { schema: 'mel.mimo-synthetic-feedback-lesson/v1', feedback_id: row.id, source_sha: source,
      review_id: draft.review_id, proof_sha256: proofDigest, synthetic: true, domain: draft.domain, messages: draft.messages },
  });
  need(payload.length <= 40000 && Buffer.byteLength(JSON.stringify({ payload, signature_b64: 'x'.repeat(88) })) <= 65536,
    'ENVELOPE_TOO_LARGE');
  return payload;
}
function pinnedKey() {
  const text = process.env.MEL_MIMO_FEEDBACK_REVIEW_PUBLIC_KEY_B64;
  const pin = process.env.MEL_MIMO_FEEDBACK_REVIEW_PUBLIC_KEY_SHA256;
  need(text && text.length <= 1000 && matches(pin, hash), 'PIN_REQUIRED');
  const der = Buffer.from(text, 'base64');
  need(der.toString('base64') === text && digest(der) === pin, 'PIN_MISMATCH');
  const key = createPublicKey({ format: 'der', type: 'spki', key: der });
  need(key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails.namedCurve === 'prime256v1'
    && key.export({ format: 'der', type: 'spki' }).equals(der), 'P256_REQUIRED');
  return key;
}
async function signApproved(payload, key) {
  // A pipe keeps the private key out of command lines, environment and files.
  need(!process.stdin.isTTY, 'PRIVATE_KEY_PIPE_REQUIRED');
  const chunks = [];
  let length = 0;
  try {
    for await (const chunk of process.stdin) {
      chunks.push(chunk);
      length += chunk.length;
      need(length <= 16384, 'PRIVATE_KEY_INVALID');
    }
    const pem = Buffer.concat(chunks);
    let privateKey;
    try { privateKey = createPrivateKey(pem); } finally { pem.fill(0); }
    need(privateKey.asymmetricKeyType === 'ec' && createPublicKey(privateKey).equals(key), 'SIGNER_MISMATCH');
    return sign('sha256', Buffer.from(payload), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64');
  } finally { for (const chunk of chunks) chunk.fill(0); }
}
async function main() {
  const [mode, ...args] = process.argv.slice(2);
  need(['prepare','sign','attach','verify'].includes(mode), 'MODE_REQUIRED');
  const fields = ['queue', 'proof', ...(mode === 'prepare' ? ['draft','out'] :
    mode === 'sign' ? ['request','approve-private-draft','out'] :
    mode === 'attach' ? ['request','signature','out'] : ['envelope'])];
  const { values, tokens } = parseArgs({ args, tokens: true,
    options: Object.fromEntries(fields.map(k => [k, { type: 'string' }])) });
  need(tokens.length === fields.length && fields.every(k => values[k]), 'ARGUMENTS_INVALID');
  const queue = json(values.queue, 2_000_000);
  const proof = digest(read(values.proof, 20_000_000));
  if (mode === 'prepare') {
    const payload = buildPayload(queue, json(values.draft, 150000), proof);
    save(values.out, payload);
    return { status: 'UNSIGNED_REVIEW_REQUEST', request_sha256: digest(payload), proof_sha256: proof };
  }
  const key = pinnedKey();
  const envelope = mode === 'verify' ? json(values.envelope) : { payload: decode(read(values.request, 65536)) };
  if (mode === 'verify') need(object(envelope, ['payload','signature_b64']), 'ENVELOPE_INVALID');
  const { payload } = envelope;
  need(typeof payload === 'string', 'PAYLOAD_INVALID');
  const { feedback_id, evidence_sha256, lesson } = JSON.parse(payload);
  const { review_id, domain, messages } = lesson;
  const exact = buildPayload(queue, { feedback_id, evidence_sha256, review_id, domain, messages }, proof);
  need(exact === payload, 'REVIEW_BINDING_MISMATCH');
  if (mode === 'sign') {
    need(values['approve-private-draft'] === digest(payload), 'APPROVED_DIGEST_REQUIRED');
    envelope.signature_b64 = await signApproved(payload, key);
  }
  if (mode === 'attach') envelope.signature_b64 = read(values.signature, 64).toString('base64');
  const sig = Buffer.from(envelope.signature_b64, 'base64');
  need(sig.length === 64 && sig.toString('base64') === envelope.signature_b64
    && verify('sha256', Buffer.from(payload), { key, dsaEncoding: 'ieee-p1363' }, sig), 'SIGNATURE_INVALID');
  if (mode !== 'verify') save(values.out, JSON.stringify(envelope));
  return { status: mode === 'sign' ? 'PRIVATE_DRAFT_SIGNED' : 'PRIVATE_DRAFT_SIGNATURE_VERIFIED',
    request_sha256: digest(payload), proof_sha256: proof };
}
try {
  const result = await main();
  console.log(JSON.stringify({ ...result, training_authorized: false, activation_authorized: false }));
} catch (error) {
  // Do not log paths, supplied JSON, proof contents, credentials or OpenSSL errors.
  console.error(/^MIMO_TEACHER_[A-Z_]+$/.test(error.message) ? error.message : 'MIMO_TEACHER_INPUT_OR_IO_FAILURE');
  process.exitCode = 1;
}
