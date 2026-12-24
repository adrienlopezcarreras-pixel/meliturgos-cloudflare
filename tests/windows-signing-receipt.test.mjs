import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateSigningReceipt, classifyArtifact } from '../scripts/ci/windows-signing-receipt.mjs';

const sha = 'a'.repeat(40);
const pin = 'C'.repeat(40);
const now = Date.parse('2026-12-24T12:00:00Z');
const receipt = (over = {}) => ({
  schema: 'mel.windows-signing-qualification.v1', source_sha: sha,
  signer: { thumbprint: pin, self_signed: true, not_before_utc: '2026-01-01T00:00:00Z', not_after_utc: '2027-12-09T00:00:00Z', code_signing_eku: true },
  key: { present: true, algorithm: 'RSA', provider: 'Microsoft Software Key Storage Provider', export_policy: 'None' },
  trust: { chain_valid_local: true, revocation_checked: false },
  host: { elevated: false },
  local_operation_approval: 'NOT_QUALIFIED', account_isolation: 'NOT_QUALIFIED', ...over,
});
const readback = { status: 'Valid', signer_thumbprint: pin, sha256: 'd'.repeat(64) };
const classify = (r, rb = readback) => classifyArtifact({ receipt: r, signedReadback: rb, sourceSha: sha, signerThumbprint: pin, expectedSha256: 'd'.repeat(64), now });

test('the pinned, non-exportable, non-elevated local certificate qualifies as local trust only', () => {
  const verdict = validateSigningReceipt(receipt(), { sourceSha: sha, signerThumbprint: pin, now });
  assert.equal(verdict.trust_level, 'LOCAL_SELF_SIGNED');
  assert.equal(verdict.revocation_checked, false);
  assert.equal(verdict.local_operation_approval, false);
});

test('the receipt is rejected when unbound, exportable, expired, elevated or untrusted', () => {
  const bad = [
    [receipt({ source_sha: 'b'.repeat(40) }), 'SIGNING_RECEIPT_SHA_MISMATCH'],
    [receipt({ signer: { ...receipt().signer, thumbprint: 'D'.repeat(40) } }), 'SIGNING_RECEIPT_SIGNER_MISMATCH'],
    [receipt({ key: { ...receipt().key, export_policy: 'AllowExport' } }), 'SIGNING_KEY_MUST_BE_NON_EXPORTABLE'],
    [receipt({ key: { ...receipt().key, provider: 'Some Software Provider' } }), 'SIGNING_KEY_PROVIDER_UNSECURE'],
    [receipt({ signer: { ...receipt().signer, not_after_utc: '2026-06-01T00:00:00Z' } }), 'SIGNING_CERTIFICATE_TIME_INVALID'],
    [receipt({ host: { elevated: true } }), 'SIGNING_HOST_MUST_NOT_BE_ELEVATED'],
    [receipt({ trust: { chain_valid_local: false } }), 'SIGNING_CHAIN_UNTRUSTED_LOCALLY'],
    [receipt({ signer: { ...receipt().signer, code_signing_eku: false } }), 'SIGNING_CODE_SIGNING_EKU_REQUIRED'],
  ];
  for (const [value, code] of bad) assert.throws(() => validateSigningReceipt(value, { sourceSha: sha, signerThumbprint: pin, now }), { message: code });
});

test('no artifact is presented as signed for distribution without readback, approval and a non self-signed chain', () => {
  assert.equal(classify(receipt(), { ...readback, sha256: 'e'.repeat(64) }).label, 'UNSIGNED_OR_UNQUALIFIED');
  assert.equal(classify(receipt(), { ...readback, status: 'NotSigned' }).distributable_as_signed, false);
  assert.equal(classify(receipt()).label, 'SIGNED_PENDING_APPROVAL_QUALIFICATION');
  const qualified = receipt({ local_operation_approval: 'QUALIFIED', account_isolation: 'QUALIFIED' });
  assert.deepEqual([classify(qualified).label, classify(qualified).distributable_as_signed], ['SIGNED_LOCAL_TRUST_ONLY', false]);
  const publicChain = receipt({ signer: { ...receipt().signer, self_signed: false }, local_operation_approval: 'QUALIFIED', account_isolation: 'QUALIFIED' });
  assert.equal(classify(publicChain).distributable_as_signed, true);
});
