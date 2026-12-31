import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { operatorPolicyReader, openViaOperator } from '../tools/via-one/via-decision-directory.mjs';
import { openRegister } from '../tools/via-one/via-decision-register.mjs';

const sha = data => createHash('sha256').update(data).digest('hex');
const binding = sha('fictional directory case');
const other = sha('unrelated case');
const now = Date.UTC(2000, 0, 1);
const rejected = /VIA_DIRECTORY_UNAVAILABLE/;
const spki = key => key.export({ type: 'spki', format: 'der' });

// Disposable in-memory keys on fictional cases only. No approval or host data.
function fixture(t) {
  t.mock.method(Date, 'now', () => now);
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'operator-test-')));
  const root = join(base, 'directory');
  mkdirSync(root);
  const current = join(root, 'current.json');
  const save = head => writeFileSync(current, JSON.stringify(head));
  const issuer = generateKeyPairSync('ed25519');
  const reviewer = generateKeyPairSync('ed25519');
  const owner = sha('owner fixture');
  function publish(changes = {}, key = issuer.privateKey) {
    const body = {
      schema: 'via.authority.directory.v1', scope: 'VIA_ONE_6013_HOST_REVIEW',
      case_sha256: binding, revision: 3, validFrom: now - 1000, validUntil: now + 1000,
      issuerId: 'DEMO-ISSUER', issuerSpki: spki(issuer.publicKey).toString('base64'),
      reviewerId: 'DEMO-REVIEWER', reviewerSpki: spki(reviewer.publicKey).toString('base64'),
      reviewerKind: 'GPT_SERVICE', preparerId: 'DEMO-PREPARER', signerId: 'DEMO-SIGNER',
      ownerId: 'DEMO-OWNER', ownerKeySha256: owner, documentaryWorkerId: 'DEMO-WORKER', ...changes,
    };
    const signature = sign(null, Buffer.from(JSON.stringify(body)), key).toString('hex');
    const text = JSON.stringify({ ...body, signature });
    const head = { schema: 'via.authority.head.v1', case_sha256: binding, revision: 3,
      document_sha256: sha(text), issuer_sha256: sha(spki(issuer.publicKey)),
      reviewer_sha256: sha(spki(reviewer.publicKey)), owner_sha256: owner,
      separationVerified: true, revoked: false };
    writeFileSync(join(root, head.document_sha256 + '.json'), text);
    save(head);
    return head;
  }
  const reader = operatorPolicyReader(root, binding);
  let onRead = reader;
  const store = openRegister({ path: join(base, 'fixture.sqlite'), create: true,
    readBinding: () => binding, currentPolicy: () => onRead() });
  t.after(() => { store.close(); rmSync(base, { recursive: true, force: true }); });
  return { root, current, store, reader, save, publish, reviewer, hook(fn) { onRead = fn; } };
}

test('absent enrolment and unavailable volume cannot admit an event', t => {
  const { store, save, current } = fixture(t);
  assert.throws(store.status, rejected);
  save(null);
  assert.equal(store.status().state, 'AWAITING_AUTHORITY');
  assert.throws(() => store.accept('{}'), /NOT_ENROLLED/);
  for (const data of ['null\n', '\uFEFFnull', '{}', 'x'.repeat(8193)]) {
    writeFileSync(current, data);
    assert.throws(store.status, rejected);
  }
});

test('enrolled directory is pending only, and removal takes effect on the next read', t => {
  const { store, publish, current, save } = fixture(t);
  const head = publish();
  const status = store.status();
  assert.equal(status.state, 'PENDING');
  assert.equal(status.events, 0);
  for (const flag of ['signing_authorized', 'release_authorized', 'activation_authorized']) {
    assert.equal(status[flag], false);
  }
  save({ ...head, revoked: true });
  assert.throws(store.status, rejected);
  rmSync(current);
  assert.throws(store.status, rejected);
});

test('out-of-band pins and the current revision cannot be chosen by the document', t => {
  const { publish, save, store, root } = fixture(t);
  const head = publish();
  for (const change of [{ issuer_sha256: other }, { reviewer_sha256: other },
    { case_sha256: other }, { revision: 4 }, { owner_sha256: other }, { separationVerified: false },
    { document_sha256: '../incoming' }, { revoked: 'false' }, { allow: true }]) {
    save({ ...head, ...change });
    assert.throws(store.status, rejected);
  }
  save(head);
  assert.throws(operatorPolicyReader(root, other), rejected);
  const doc = join(root, head.document_sha256 + '.json');
  const raw = readFileSync(doc, 'utf8');
  for (const altered of [raw.replace('DEMO-OWNER', 'TEST-OWNER'), raw + '\n',
    raw.replace('{"schema"', '{"revision":1,"schema"')]) {
    writeFileSync(doc, altered);
    assert.throws(store.status, rejected);
  }
});

test('a pinned document still requires the issuer signature and the expected schema', t => {
  const { publish, reviewer, store } = fixture(t);
  publish({}, reviewer.privateKey);
  assert.throws(store.status, rejected);
  for (const change of [{ case_sha256: other }, { revision: 2 }, { scope: 'OTHER' },
    { schema: 'via.authority.event.v1' }, { approve: true }, { reviewerSpki: 'invalid' },
    { reviewerSpki: spki(reviewer.publicKey).toString('base64') + ' ' }]) {
    publish(change);
    assert.throws(store.status, rejected);
  }
});

test('existing register enforces separation and time after directory verification', t => {
  const { store, publish } = fixture(t);
  publish({ signerId: 'DEMO-REVIEWER' });
  assert.throws(store.status, /SEPARATION/);
  publish({ reviewerKind: 'OTHER' });
  assert.throws(store.status, /REVIEWER_TYPE/);
  publish({ validUntil: now });
  assert.throws(store.status, /EXPIRED/);
});

test('revocation during confirmation fails closed', t => {
  const { publish, save, reader, hook, store } = fixture(t);
  const head = publish();
  let reads = 0;
  hook(() => {
    if (++reads === 2) save({ ...head, revoked: true });
    return reader();
  });
  assert.throws(store.status, rejected);
  assert.equal(reads, 2);
});

test('an operator mount cannot overlap a dossier, stage or journal', t => {
  const { root } = fixture(t);
  const child = join(root, 'nested');
  mkdirSync(child);
  const path = join(child, 'unused');
  for (const mount of [root, child, './not-a-mount', undefined]) {
    assert.throws(() => openViaOperator({ directory: root, hostPath: path, reportPath: path,
      path, currentPolicy() { assert.fail(); } }, mount), /VIA_DIRECTORY_INVALID/);
  }
  const code = readFileSync(new URL('../tools/via-one/via-decision-directory.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(code, /process\.|fetch\(|writeFile|createPrivateKey|generateKeyPair|\bsign\(|windows-signing-|HKEY_LOCAL_MACHINE/);
});
