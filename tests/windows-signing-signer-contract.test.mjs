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

test('VIA host rejects missing review input or malformed digest before reading the stage', () => {
  const start = signer.indexOf('if ($ViaHostOnly) {');
  const stop = signer.indexOf("throw 'WINDOWS_SIGN_VIA_HOST_MODE_CONFLICT'", start);
  const read = signer.indexOf('Get-ViaHostEvidence $false');
  assert.ok(start >= 0 && start < stop && stop < read);
  const guard = signer.slice(start, stop).replace(/^\s*#.*$/gm, '');
  assert.match(guard, /-not\s+\$ViaIndependentApproval\s+-or\b/);
  assert.ok(guard.includes("$ExpectedViaApprovalSha256 -cnotmatch '\\A[0-9a-f]{64}\\z'"));
});

test('VIA host uses the original gate and one target, with machine policy before and after the operation',()=>{
  const early=signer.indexOf('$viaHostInput = Get-ViaHostEvidence $false');
  const key=signer.indexOf('Cert:\\CurrentUser\\My');
  const gate=signer.indexOf('$gateReceipt = & node');
  const recheck=signer.indexOf('if ((Get-ViaHostEvidence $false)');
  const sign=signer.indexOf('Set-AuthenticodeSignature');
  const verified=signer.indexOf('$viaHostOutput = Get-ViaHostEvidence $true');
  assert.ok(early>0 && early<key && key<gate && gate<recheck && recheck<sign && sign<verified);
  assert.match(signer,/\$required = if \(\$ViaHostOnly\) \{ @\(\$viaHostName\) \}/);
  assert.match(signer,/\$operation = if \(\$ViaHostOnly\) \{ 'VIA_HOST_ONLY' \}/);
  assert.match(signer,/if \(\$ViaHostOnly\) \{\s+\$gateScope .*'--signed-engine-sha256'.*'--review-approval-sha256'[\s\S]*?'--via-host-review'/);
  const policy=signer.slice(signer.indexOf('function Assert-ViaHostPolicy'),early);
  for(const name of ['OwnerPublicKeySha256','LedgerDirectory'])
    assert.ok(policy.includes("[Microsoft.Win32.Registry]::GetValue($policy,'"+name+"'"));
  assert.doesNotMatch(policy,/\$env:|::SetValue|Set-ItemProperty|Start-Process|Invoke-Expression/);
  assert.match(policy,/Assert-ViaHostPolicy\s+\$items/);
  assert.match(policy,/\$items.Count -ne 1/);
  assert.match(policy,/\$proof.resources.Count -ne 33/);
  assert.match(policy,/Assert-ViaHostPublisher \$engineSignature.SignerCertificate/);
  assert.match(policy,/Assert-ViaHostPublisher \$hostSignature.SignerCertificate/);
  assert.match(signer.slice(verified),/release_approved=\$false; activation_approved=\$false/);
});

test('VIA host inventory and engine pins agree in the PS and isolated Node components',async()=>{
  const {VIA_HOST_STAGE_SHA256}=await import('../scripts/ci/windows-signing-approval.mjs');
  const {createHash}=await import('node:crypto');
  const bytes=readFileSync(new URL('../tools/via-one/evidence/via-host-6.0.13-stage.json',import.meta.url));
  const manifest=JSON.parse(bytes);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),VIA_HOST_STAGE_SHA256);
  assert.ok(signer.includes("$ExpectedStageProofSha256 -cne '"+VIA_HOST_STAGE_SHA256+"'"));
  assert.ok(signer.includes("$viaHostName = '"+manifest.files[0].name+"'"));
  assert.equal(manifest.files[0].bytes,17150464);
  let end=0;
  for(const row of manifest.resources){
    assert.ok(row.offset>=end && row.bytes>0);
    end=row.offset+row.bytes;
    assert.ok(end<=manifest.files[0].bytes);
    assert.match(row.sha256,/^[a-f0-9]{64}$/);
  }
  assert.equal(manifest.resources.length,33);
});
