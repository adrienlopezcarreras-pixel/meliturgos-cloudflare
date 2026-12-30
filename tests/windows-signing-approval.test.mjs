import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { issueOwnerApproval, publicKeyFingerprint, VIA_HOST_STAGE_SHA256 } from '../scripts/ci/windows-signing-approval.mjs';

const ownerKeys = generateKeyPairSync('ed25519');
const ownerPin = publicKeyFingerprint(ownerKeys.publicKey);

test('VIA_HOST_ONLY accepts owner approval without independent review', () => {
  const approval = issueOwnerApproval({
    artifactSha256: VIA_HOST_STAGE_SHA256,
    signerThumbprint: 'A2F7896DFA10AFB78D3AC0854AA25AA80D4EDE00',
    sourceSha: 'fb6f59347b645c5c76ab8aea84071eb6d250ecd1',
    operation: 'VIA_HOST_ONLY',
    signedEngineSha256: '28f3b170acee74c6ba0165a948c98662da98741d73da8ae3b419dcb0c88f413f',
    reviewApprovalSha256: '',
    nonce: '0'.repeat(32),
    now: Date.now(),
  }, ownerKeys.privateKey);
  assert.equal(approval.operation, 'VIA_HOST_ONLY');
  assert.equal(approval.review_approval_sha256, '');
});
