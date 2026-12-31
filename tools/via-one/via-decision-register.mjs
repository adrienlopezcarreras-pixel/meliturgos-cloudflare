// Operator-side register. The authenticated directory and the protected store
// are host dependencies. Neither comes from the evidence, GPT or an event.
import { createHash, KeyObject, verify } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { closeSync, lstatSync, openSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';

const hash = text => createHash('sha256').update(text).digest('hex');
const digest = data => hash(JSON.stringify(data));
const hex = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const label = value => typeof value === 'string' && /^[A-Z0-9][A-Z0-9_.-]{0,62}$/.test(value);
const validTime = n => Number.isSafeInteger(n) && n > 0;
const scope = 'VIA_ONE_6013_HOST_REVIEW';
const verdicts = new Set(['FAVOURABLE', 'DECLINED', 'DEFERRED']);

function need(value, error) {
  if (!value) throw new Error('VIA_AUTHORITY_' + error);
}

function publicIdentity(identity) {
  const { key, id, fingerprint } = identity || {};
  need(label(id) && key instanceof KeyObject && key.type === 'public' &&
    key.asymmetricKeyType === 'ed25519' && hex(fingerprint) &&
    hash(key.export({ type: 'spki', format: 'der' })) === fingerprint, 'IDENTITY');
  return { id, fingerprint };
}

// Only the independently administered directory may make these assertions.
// Different identifiers are necessary but do not prove physical separation.
function trust(policy) {
  const { issuer, reviewer, preparerId, signerId, ownerId, ownerKeySha256,
    validFrom, validUntil, revision } = policy;
  need(policy.scope === scope && policy.separationVerified === true &&
    policy.revoked === false && validTime(validFrom) && validTime(validUntil) &&
    validFrom < validUntil && validTime(revision), 'POLICY');
  const grantor = publicIdentity(issuer);
  const delegate = publicIdentity(reviewer);
  const protectedIds = [preparerId, signerId, ownerId, policy.documentaryWorkerId];
  need(['HUMAN', 'GPT_SERVICE'].includes(reviewer.kind), 'REVIEWER_TYPE');
  need(protectedIds.every(label) && hex(ownerKeySha256) &&
    !protectedIds.includes(grantor.id) && !protectedIds.includes(delegate.id) &&
    grantor.id !== delegate.id &&
    new Set([grantor.fingerprint, delegate.fingerprint, ownerKeySha256]).size === 3, 'SEPARATION');
  const binding = { scope, revision, grantor, delegate, preparerId, signerId,
    ownerId, ownerKeySha256, documentaryWorkerId: policy.documentaryWorkerId,
    reviewerKind: reviewer.kind, validFrom, validUntil };
  return { fingerprint: digest(binding), validFrom, validUntil, issuer: issuer.key, reviewer: reviewer.key };
}

function decode(line) {
  need(typeof line === 'string' && Buffer.byteLength(line) <= 2048, 'FORMAT');
  let value;
  try { value = JSON.parse(line); } catch { need(false, 'FORMAT'); }
  const fields = ['schema','case_sha256','policy_sha256','previous_sha256','action',
    'reference','record_sha256','issued_ms','expires_ms','signature'];
  need(value && JSON.stringify(value) === line && JSON.stringify(Object.keys(value)) === JSON.stringify(fields) &&
    value.schema === 'via.authority.event.v1' && label(value.reference) &&
    hex(value.record_sha256) && value.record_sha256 !== '0'.repeat(64) &&
    validTime(value.issued_ms) && validTime(value.expires_ms) &&
    typeof value.signature === 'string' && /^[a-f0-9]{128}$/.test(value.signature), 'FORMAT');
  return value;
}

function apply(state, line, policy, received) {
  const { signature, ...body } = decode(line);
  const { action, reference, issued_ms: issued, expires_ms: until } = body;
  need(body.case_sha256 === state.caseHash && body.policy_sha256 === policy.fingerprint &&
    body.previous_sha256 === state.head, 'BINDING');
  need(issued >= policy.validFrom && issued >= state.last &&
    issued <= received && received < until && until <= policy.validUntil, 'WINDOW');
  const mandate = action === 'MANDATE';
  const revoke = action === 'REVOKE';
  if (mandate) need(state.phase === 'PENDING', 'ORDER');
  else if (revoke) need(state.phase !== 'PENDING' && state.phase !== 'REVOKED', 'ORDER');
  else need(verdicts.has(action) && state.phase === 'MANDATED' && until <= state.expires, 'ORDER');
  const key = mandate || revoke ? policy.issuer : policy.reviewer;
  need(verify(null, Buffer.from(JSON.stringify(body)), key, Buffer.from(signature, 'hex')), 'SIGNATURE');
  return { caseHash: state.caseHash, phase: mandate ? 'MANDATED' : revoke ? 'REVOKED' : action,
    last: received, expires: until, head: hash(line), reference, record: body.record_sha256 };
}

function openStore(path, create, binding) {
  need(typeof path === 'string' && isAbsolute(path) && resolve(path) === path &&
    realpathSync.native(dirname(path)) === dirname(path), 'PATH');
  if (create) closeSync(openSync(path, 'wx', 0o600));
  const file = lstatSync(path);
  need(file.isFile() && file.nlink === 1 && (create || file.size > 0), 'STORE');
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000;');
    if (create) {
      db.exec('BEGIN IMMEDIATE; CREATE TABLE dossier (id INTEGER PRIMARY KEY CHECK(id=1), binding TEXT NOT NULL) STRICT;'+
        'CREATE TABLE decisions (seq INTEGER PRIMARY KEY CHECK(seq BETWEEN 1 AND 3), received INTEGER NOT NULL, line TEXT UNIQUE NOT NULL) STRICT;');
      db.prepare('INSERT INTO dossier VALUES(1,?)').run(binding);
      db.exec('COMMIT');
    }
    need(db.prepare('SELECT binding FROM dossier WHERE id=1').get()?.binding === binding, 'CASE');
    return db;
  } catch (e) { db.close(); throw e; }
}

// One journal per case. A removed or rolled-back journal must be rejected by
// the operator's external storage controls. No automatic recreation on open.
export function openRegister({ path, create = false, readBinding, currentPolicy = () => null }) {
  const binding = readBinding();
  need(hex(binding), 'CASE');
  const db = openStore(path, create, binding);
  function transaction(line, write) {
    db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      need(readBinding() === binding && db.prepare('SELECT binding FROM dossier WHERE id=1').get()?.binding === binding, 'CASE');
      const p = currentPolicy();
      const policy = p == null ? null : trust(p);
      const rows = db.prepare('SELECT seq,received,line FROM decisions ORDER BY seq').all();
      const now = Date.now();
      let state = { caseHash: binding, head: binding, phase: 'PENDING', last: 0 };
      if (!policy) {
        need(!write, 'NOT_ENROLLED');
        state.phase = 'AWAITING_AUTHORITY';
      } else {
        need(policy.validFrom <= now && now < policy.validUntil, 'EXPIRED');
        for (const [i, row] of rows.entries()) {
          need(row.seq === i+1 && row.received <= now, 'HISTORY');
          state = apply(state, row.line, policy, row.received);
        }
        if (write) {
          state = apply(state, line, policy, now);
          need(readBinding() === binding, 'CASE');
          db.prepare('INSERT INTO decisions VALUES(?,?,?)').run(rows.length+1, now, line);
        }
        const again = currentPolicy();
        need(again && trust(again).fingerprint === policy.fingerprint, 'POLICY_CHANGED');
        const confirmed = Date.now();
        need(confirmed >= now && confirmed < policy.validUntil, 'EXPIRED');
        if (state.phase !== 'REVOKED' && state.expires <= confirmed) {
          need(!write, 'WINDOW');
          state.phase = 'EXPIRED';
        }
      }
      const result = {
        schema: 'via.authority.state.v1', scope, case_sha256: binding,
        policy_sha256: policy?.fingerprint ?? null, last_sha256: policy ? state.head : null,
        state: state.phase, events: rows.length + Number(write), reference: state.reference ?? null,
        record_sha256: state.record ?? null, expires_ms: state.expires ?? null,
        signing_authorized: false, release_authorized: false, activation_authorized: false
      };
      db.exec('COMMIT');
      return result;
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  return Object.freeze({ status: () => transaction(null, false),
    accept: line => transaction(line, true), close: () => db.close() });
}
