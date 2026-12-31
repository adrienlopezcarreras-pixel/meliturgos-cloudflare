import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openRegister } from '../tools/via-one/via-decision-register.mjs';

// Fictional files and a clock fixed in 2000. All keys are disposable and in memory.
const sha = value => createHash('sha256').update(value).digest('hex');
const epoch = Date.UTC(2000, 0, 1);
const sample = sha('SYNTHETIC paper dossier A');
const other = sha('SYNTHETIC paper dossier B');

function check(state, expected, events) {
  assert.equal(state.schema, 'via.authority.state.v1');
  assert.equal(state.state, expected);
  assert.equal(state.events, events);
  for (const field of ['signing_authorized', 'release_authorized', 'activation_authorized']) {
    assert.equal(state[field], false);
  }
}

function lab(t) {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), 'register-fixture-')));
  const stores = new Set();
  t.after(() => {
    for (const store of stores) store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  let now = epoch;
  t.mock.method(Date, 'now', () => now);
  function identity(id) {
    const { privateKey, publicKey: key } = generateKeyPairSync('ed25519');
    const fingerprint = sha(key.export({ type: 'spki', format: 'der' }));
    return { public: { key, id, fingerprint }, privateKey };
  }
  const issuer = identity('TEST-ISSUER'), reviewer = identity('TEST-REVIEWER');
  const policy = {
    issuer: issuer.public, reviewer: { ...reviewer.public, kind: 'GPT_SERVICE' },
    documentaryWorkerId: 'TEST-DOC-WORKER',
    preparerId: 'TEST-PREPARER', signerId: 'TEST-SIGNER', ownerId: 'TEST-OWNER',
    ownerKeySha256: identity('TEST-OWNER').public.fingerprint,
    validFrom: epoch - 100, validUntil: epoch + 5000, revision: 1,
    scope: 'VIA_ONE_6013_HOST_REVIEW', separationVerified: true, revoked: false,
  };
  const path = join(directory, 'simulation.sqlite');
  function open(options = {}) {
    const store = openRegister({ path, create: true, readBinding: () => sample,
      currentPolicy: () => policy, ...options });
    stores.add(store);
    return store;
  }
  function close(store) {
    store.close();
    stores.delete(store);
  }
  function line(previous, action, byReviewer = false, until = epoch + 2000) {
    const body = {
      schema: 'via.authority.event.v1', case_sha256: previous.case_sha256,
      policy_sha256: previous.policy_sha256, previous_sha256: previous.last_sha256,
      action, reference: 'TEST-' + action, record_sha256: sha('synthetic note ' + action),
      issued_ms: epoch, expires_ms: until,
    };
    const key = byReviewer ? reviewer.privateKey : issuer.privateKey;
    const signature = sign(null, Buffer.from(JSON.stringify(body)), key).toString('hex');
    return JSON.stringify({ ...body, signature });
  }
  return { path, directory, policy, open, close, line, advance: ms => { now += ms; } };
}

test('no independent operator means no enrolment and no events', t => {
  const { open } = lab(t);
  const db = open({ currentPolicy: () => null });
  const status = db.status();
  check(status, 'AWAITING_AUTHORITY', 0);
  assert.equal(status.policy_sha256, null);
  assert.throws(() => db.accept('{}'), /VIA_AUTHORITY_NOT_ENROLLED/);
  assert.deepEqual(db.status(), status);
});

for (const verdict of ['FAVOURABLE', 'DECLINED', 'DEFERRED']) {
  test(verdict + ' survives reopening and remains non-operational before and after revocation', t => {
    const { open, close, line } = lab(t);
    const first = open();
    const initial = first.status();
    check(initial, 'PENDING', 0);
    const mandate = line(initial, 'MANDATE');
    const active = first.accept(mandate);
    check(active, 'MANDATED', 1);
    assert.equal(active.last_sha256, sha(mandate));
    close(first);
    const second = open({ create: false });
    assert.deepEqual(second.status(), active);
    const event = line(active, verdict, true);
    const decision = second.accept(event);
    check(decision, verdict, 2);
    assert.equal(decision.reference, 'TEST-' + verdict);
    assert.equal(decision.record_sha256, sha('synthetic note ' + verdict));
    assert.equal(decision.last_sha256, sha(event));
    close(second);
    const third = open({ create: false });
    assert.deepEqual(third.status(), decision);
    assert.throws(() => third.accept(line(decision, verdict, true)), /VIA_AUTHORITY_ORDER/);
    const revoked = third.accept(line(decision, 'REVOKE'));
    check(revoked, 'REVOKED', 3);
    close(third);
    const last = open({ create: false });
    assert.deepEqual(last.status(), revoked);
    for (const action of ['MANDATE', 'FAVOURABLE', 'REVOKE']) {
      assert.throws(() => last.accept(line(revoked, action, action === 'FAVOURABLE')), /VIA_AUTHORITY_ORDER/);
    }
    assert.deepEqual(last.status(), revoked);
  });
}

test('only the issuer mandates or revokes and only the reviewer records a verdict', t => {
  const { open, line } = lab(t);
  const db = open(), pending = db.status();
  assert.throws(() => db.accept(line(pending, 'MANDATE', true)), /VIA_AUTHORITY_SIGNATURE/);
  assert.throws(() => db.accept(line(pending, 'DECLINED', true)), /VIA_AUTHORITY_ORDER/);
  assert.throws(() => db.accept(line(pending, 'REVOKE')), /VIA_AUTHORITY_ORDER/);
  const active = db.accept(line(pending, 'MANDATE'));
  assert.throws(() => db.accept(line(active, 'MANDATE')), /VIA_AUTHORITY_ORDER/);
  assert.throws(() => db.accept(line(active, 'FAVOURABLE')), /VIA_AUTHORITY_SIGNATURE/);
  assert.throws(() => db.accept(line(active, 'REVOKE', true)), /VIA_AUTHORITY_SIGNATURE/);
  assert.deepEqual(db.status(), active);
  check(db.accept(line(active, 'REVOKE')), 'REVOKED', 2);
});

test('the directory must attest separation, with distinct identities and keys', t => {
  const { open, policy } = lab(t);
  let current = policy;
  const db = open({ currentPolicy: () => current });
  for (const role of ['issuer', 'reviewer']) {
    for (const id of [policy.preparerId, policy.signerId, policy.ownerId, policy.documentaryWorkerId]) {
      current = { ...policy, [role]: { ...policy[role], id } };
      assert.throws(() => db.status(), /VIA_AUTHORITY_SEPARATION/);
    }
    current = { ...policy, ownerKeySha256: policy[role].fingerprint };
    assert.throws(() => db.status(), /VIA_AUTHORITY_SEPARATION/);
  }
  for (const reviewer of [{ ...policy.reviewer, id: policy.issuer.id },
    { ...policy.issuer, kind: policy.reviewer.kind, id: policy.reviewer.id }]) {
    current = { ...policy, reviewer };
    assert.throws(() => db.status(), /VIA_AUTHORITY_SEPARATION/);
  }
  for (const update of [{ separationVerified: false }, { revoked: true }]) {
    current = { ...policy, ...update };
    assert.throws(() => db.status(), /VIA_AUTHORITY_POLICY/);
  }
  current = policy;
  check(db.status(), 'PENDING', 0);
});

test('misdelivered decisions and opening the wrong dossier leave both histories intact', t => {
  const { open, line, directory } = lab(t);
  const a = open(), b = open({ path: join(directory, 'second.sqlite'), readBinding: () => other });
  const first = a.accept(line(a.status(), 'MANDATE'));
  const second = b.accept(line(b.status(), 'MANDATE'));
  const note = line(first, 'DEFERRED', true);
  assert.throws(() => b.accept(note), /VIA_AUTHORITY_BINDING/);
  assert.throws(() => open({ create: false, readBinding: () => other }), /VIA_AUTHORITY_CASE/);
  assert.deepEqual(a.status(), first);
  assert.deepEqual(b.status(), second);
  check(a.accept(note), 'DEFERRED', 2);
});

test('reopening never creates a missing journal or replaces a prior decision', t => {
  const { open, path, line } = lab(t);
  assert.throws(() => open({ create: false }), { code: 'ENOENT' });
  assert.equal(existsSync(path), false);
  const a = open(), b = open({ create: false });
  const pending = a.status();
  const active = a.accept(line(pending, 'MANDATE'));
  assert.throws(() => open(), { code: 'EEXIST' });
  assert.throws(() => b.accept(line(pending, 'MANDATE')), /VIA_AUTHORITY_BINDING/);
  assert.deepEqual(b.status(), active);
});

test('a change of dossier or authority during processing cannot commit an event', t => {
  const { open, policy, line } = lab(t);
  let binding = sample, withdraw = false;
  const db = open({ readBinding: () => binding, currentPolicy: () => {
    if (withdraw) { withdraw = false; return { ...policy, revision: 2 }; }
    return policy;
  } });
  const pending = db.status(), event = line(pending, 'MANDATE');
  binding = other;
  assert.throws(() => db.accept(event), /VIA_AUTHORITY_CASE/);
  binding = sample;
  withdraw = true;
  assert.throws(() => db.accept(event), /VIA_AUTHORITY_BINDING/);
  assert.deepEqual(db.status(), pending);
});

test('a withdrawn operator at the second policy read rolls back the transaction', t => {
  const { open, line, policy } = lab(t);
  let reads = 0;
  const db = open({ currentPolicy: () => ++reads === 4 ? null : policy });
  const pending = db.status();
  assert.throws(() => db.accept(line(pending, 'MANDATE')), /VIA_AUTHORITY_POLICY_CHANGED/);
  assert.deepEqual(db.status(), pending);
});

test('decision validity ends no later than its mandate and remains expired after reopening', t => {
  const { open, close, advance, line } = lab(t);
  const db = open();
  const pending = db.status();
  assert.throws(() => db.accept(line(pending, 'MANDATE', false, epoch)), /VIA_AUTHORITY_WINDOW/);
  const active = db.accept(line(pending, 'MANDATE'));
  assert.throws(() => db.accept(line(active, 'FAVOURABLE', true, epoch + 2001)), /VIA_AUTHORITY_ORDER/);
  check(db.accept(line(active, 'FAVOURABLE', true, epoch + 1000)), 'FAVOURABLE', 2);
  advance(1000);
  check(db.status(), 'EXPIRED', 2);
  close(db);
  const reopened = open({ create: false });
  check(reopened.status(), 'EXPIRED', 2);
  advance(4000);
  assert.throws(() => reopened.status(), /VIA_AUTHORITY_EXPIRED/);
});

test('the documentary worker cannot claim delegation or choose a new operator', t => {
  const { open, policy, line } = lab(t);
  let current = policy;
  const service = open({ currentPolicy: () => current });
  const start = service.status();
  assert.throws(() => service.accept('{"schema":"via.gpt.observations.v1"}'), /AUTHORITY_FORMAT/);
  const mandate = line(start, 'MANDATE');
  current = { ...policy, reviewer: { ...policy.reviewer, kind: 'DOCUMENTARY_WORKER' } };
  assert.throws(() => service.accept(mandate), /AUTHORITY_REVIEWER_TYPE/);
  current = { ...policy, reviewer: { ...policy.reviewer, kind: 'HUMAN' } };
  assert.throws(() => service.accept(mandate), /AUTHORITY_BINDING/);
  current = policy;
  assert.deepEqual(service.status(), start);
});

test('a change in evidence during recording rolls the event back', t => {
  const { open, line } = lab(t);
  let reads = 0;
  const service = open({ readBinding: () => ++reads === 4 ? other : sample });
  const start = service.status();
  assert.throws(() => service.accept(line(start, 'MANDATE')), /AUTHORITY_CASE/);
  assert.deepEqual(service.status(), start);
});
