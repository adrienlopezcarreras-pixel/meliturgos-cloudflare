import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { issueApproval } from '../scripts/ci/windows-signing-approval.mjs';
import { consumeApprovalPersistent, revokeApproval } from '../scripts/ci/windows-signing-ledger.mjs';

const key = Buffer.alloc(32, 7);
const base = { artifactSha256: 'a'.repeat(64), signerThumbprint: 'C'.repeat(40), sourceSha: 'b'.repeat(40), nonce: 'f'.repeat(32), now: 1_000_000 };
const expected = (ledgerDir, o = {}) => ({ artifactSha256: base.artifactSha256, signerThumbprint: base.signerThumbprint, sourceSha: base.sourceSha, key, ledgerDir, now: 1_000_001, ...o });
const withDir = fn => async () => { const d = mkdtempSync(join(tmpdir(), 'sig-ledger-')); try { await fn(d); } finally { rmSync(d, { recursive: true, force: true }); } };

test('a consumed approval stays consumed across a restart (new process)', withDir(async dir => {
  const approval = issueApproval(base, key);
  assert.match(consumeApprovalPersistent(approval, expected(dir)), /^[0-9a-f]{64}$/);
  const code = `import {consumeApprovalPersistent as c} from ${JSON.stringify(new URL('../scripts/ci/windows-signing-ledger.mjs', import.meta.url).href)};
try{c(${JSON.stringify(approval)},{artifactSha256:${JSON.stringify(base.artifactSha256)},signerThumbprint:${JSON.stringify(base.signerThumbprint)},sourceSha:${JSON.stringify(base.sourceSha)},key:Buffer.alloc(32,7),ledgerDir:${JSON.stringify(dir)},now:1000001})}catch(e){console.log(e.message)}`;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', code]);
  assert.equal(stdout.trim(), 'SIGNING_APPROVAL_REPLAYED');
}));

test('concurrent consumers of one approval: exactly one wins', withDir(async dir => {
  const approval = issueApproval(base, key);
  const results = await Promise.all(Array.from({ length: 12 }, async () => {
    try { consumeApprovalPersistent(approval, expected(dir)); return 'ok'; } catch (e) { return e.message; }
  }));
  assert.equal(results.filter(r => r === 'ok').length, 1);
  assert.ok(results.filter(r => r !== 'ok').every(r => r === 'SIGNING_APPROVAL_REPLAYED'));
}));

test('a revoked approval is refused and a failed validation does not burn the nonce', withDir(async dir => {
  const approval = issueApproval(base, key);
  assert.throws(() => consumeApprovalPersistent(approval, expected(dir, { artifactSha256: 'e'.repeat(64) })), { message: 'SIGNING_APPROVAL_ARTIFACT_MISMATCH' });
  assert.throws(() => consumeApprovalPersistent(approval, expected(dir, { now: 1_000_000 + 11 * 60 * 1000 })), { message: 'SIGNING_APPROVAL_EXPIRED' });
  revokeApproval(approval.nonce, { ledgerDir: dir });
  assert.throws(() => consumeApprovalPersistent(approval, expected(dir)), { message: 'SIGNING_APPROVAL_REVOKED' });
  const second = issueApproval({ ...base, nonce: 'd'.repeat(32) }, key);
  assert.ok(consumeApprovalPersistent(second, expected(dir)));
}));

test('an interrupted claim (empty record) fails closed instead of allowing a second signature', withDir(async dir => {
  const approval = issueApproval(base, key);
  mkdirSync(join(dir, 'consumed'), { recursive: true });
  writeFileSync(join(dir, 'consumed', approval.nonce), '');
  assert.throws(() => consumeApprovalPersistent(approval, expected(dir)), { message: 'SIGNING_APPROVAL_REPLAYED' });
}));
