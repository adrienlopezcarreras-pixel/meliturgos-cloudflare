import { test } from 'node:test';
import assert from 'node:assert/strict';
import { issueApproval, consumeApproval } from '../scripts/ci/windows-signing-approval.mjs';

const key = Buffer.alloc(32, 7);
const base = { artifactSha256: 'a'.repeat(64), signerThumbprint: 'C'.repeat(40), sourceSha: 'b'.repeat(40), nonce: 'f'.repeat(32), now: 1_000_000 };
const ctx = (o = {}) => ({ artifactSha256: base.artifactSha256, signerThumbprint: base.signerThumbprint, sourceSha: base.sourceSha, key, consumed: new Set(), now: 1_000_001, ...o });

test('an approval authorizes exactly one operation for one artifact, signer and source', () => {
  const approval = issueApproval(base, key);
  const consumed = new Set();
  assert.match(consumeApproval(approval, ctx({ consumed })), /^[0-9a-f]{64}$/);
  assert.throws(() => consumeApproval(approval, ctx({ consumed })), { message: 'SIGNING_APPROVAL_REPLAYED' });
});

test('forged, mismatched, expired or over-long approvals are refused', () => {
  const approval = issueApproval(base, key);
  assert.throws(() => consumeApproval({ ...approval, artifact_sha256: 'e'.repeat(64) }, ctx({ artifactSha256: 'e'.repeat(64) })), { message: 'SIGNING_APPROVAL_MAC_INVALID' });
  assert.throws(() => consumeApproval(approval, ctx({ artifactSha256: 'e'.repeat(64) })), { message: 'SIGNING_APPROVAL_ARTIFACT_MISMATCH' });
  assert.throws(() => consumeApproval(approval, ctx({ signerThumbprint: 'D'.repeat(40) })), { message: 'SIGNING_APPROVAL_SIGNER_MISMATCH' });
  assert.throws(() => consumeApproval(approval, ctx({ now: 1_000_000 + 11 * 60 * 1000 })), { message: 'SIGNING_APPROVAL_EXPIRED' });
  assert.throws(() => consumeApproval(approval, ctx({ key: Buffer.alloc(32, 9) })), { message: 'SIGNING_APPROVAL_MAC_INVALID' });
  assert.throws(() => issueApproval({ ...base, ttlMs: 3_600_000 }, key), { message: 'SIGNING_APPROVAL_TTL_INVALID' });
});
