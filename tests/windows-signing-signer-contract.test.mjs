import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const signer = readFileSync(new URL('../scripts/sign-windows-release.ps1', import.meta.url), 'utf8');

test('local key use requires the single-use approval gate before any signature, with no skip path', () => {
  const gate = signer.indexOf("throw 'WINDOWS_SIGN_OPERATION_APPROVAL_REQUIRED'");
  const refused = signer.indexOf("throw 'WINDOWS_SIGN_OPERATION_APPROVAL_REFUSED'");
  const sign = signer.indexOf('Set-AuthenticodeSignature');
  assert.ok(gate > 0 && refused > gate && sign > refused, 'gate must precede Set-AuthenticodeSignature');
  assert.equal(signer.split('Set-AuthenticodeSignature').length - 1, 1, 'a single signing call site');
  const block = signer.slice(signer.lastIndexOf('if ($UseCurrentUserCertificate) {', gate), refused);
  assert.match(block, /windows-signing-gate\.mjs/);
  assert.match(block, /\$LASTEXITCODE -ne 0/);
  assert.doesNotMatch(block, /\$env:|-not \$Skip|\$NoApproval|\$Lab/i, 'no environment or lab exemption');
});

test('the approval is bound to the stage proof, the pinned signer and the source SHA', () => {
  assert.match(signer, /--artifact-sha256 \$ExpectedStageProofSha256 --thumbprint \$ExpectedSignerThumbprint --source-sha \$OperationSourceSha/);
});

test('the gate is pinned to the owner public key and binds the exact signing operation',()=>{
  assert.match(signer,/OperationApprovalOwnerPublicKeySha256 -cnotmatch/);
  assert.match(signer,/'--owner-public-key-sha256', \$OperationApprovalOwnerPublicKeySha256, '--operation', \$operation/);
  assert.match(signer,/'--signed-engine-sha256', \$ExpectedSignedEngineSha256/);
  assert.match(signer,/'--review-approval-sha256', \$ExpectedViaApprovalSha256/);
  assert.match(signer,/'VIA_INITIAL_ENGINE'.*'ENGINE_ONLY'.*'PRESERVE_SIGNED_ENGINE'/);
});

test('each local signature checks the authenticated approval window immediately before the key is used',()=>{
  assert.match(signer,/'--receipt-format', 'validity-v1'/);
  assert.match(signer,/\$gateReceipt = & node \$gate/);
  const sign=signer.indexOf('Set-AuthenticodeSignature');
  const fence=signer.lastIndexOf('WINDOWS_SIGN_OPERATION_APPROVAL_EXPIRED',sign);
  assert.ok(fence>signer.indexOf('foreach ($file in $targets)',signer.indexOf('windows-signing-gate.mjs')));
  assert.match(signer.slice(fence,sign),/\}\s*\}\s*\$sig = $/);
  assert.match(signer.slice(fence-500,sign),/\$signingNow -lt \$approvalIssuedMs -or \$signingNow -ge \$approvalExpiresMs/);
});

test('rotation checks the old signed host and exact hash, then binds both to the dedicated gate before use',()=>{
  assert.match(signer,/\$RotatePublisher[\s\S]*WINDOWS_SIGN_ROTATION_SCOPE_INVALID/);
  assert.match(signer,/\$PreviousSignerThumbprint -ceq \$ExpectedSignerThumbprint/);
  assert.match(signer,/WINDOWS_SIGN_ROTATION_PREVIOUS_HASH_MISMATCH/);
  assert.match(signer,/\$oldSignature\.Status -ne 'Valid'[\s\S]*WINDOWS_SIGN_ROTATION_PREVIOUS_PUBLISHER_MISMATCH/);
  assert.match(signer,/'ROTATE_ENGINE_ONLY'/);
  assert.match(signer,/'--previous-signer-thumbprint', \$PreviousSignerThumbprint, '--previous-host-sha256', \$ExpectedPreviousHostSha256/);
  const sign=signer.indexOf('Set-AuthenticodeSignature');
  assert.ok(signer.lastIndexOf('Assert-RotationPreviousHost',sign)>signer.indexOf('windows-signing-gate.mjs'));
  assert.match(signer,/WINDOWS_SIGN_LOCAL_INSTALLED_PUBLISHER_MISMATCH/);
});
