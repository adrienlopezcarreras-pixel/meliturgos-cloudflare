import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const isolation = read('tests/windows/local-signing-key-isolation.ps1');
const fixture = read('tests/windows/local-store-signing.ps1');
const workflow = read('.github/workflows/windows-release-build.yml');
test('hosted fixture only, non-exportable current-user CNG, no private export or signing', () => {
  for (const guard of ['GITHUB_ACTIONS','RUNNER_ENVIRONMENT','RUNNER_OS','WINDOWS_SIGNING_ISOLATION_FIXTURE_CERT_REQUIRED','CngExportPolicies]::None','IsMachineKey']) {
    assert.ok(isolation.indexOf(guard) >= 0 && isolation.indexOf(guard) < isolation.indexOf('New-LocalUser'), guard);
  }
  assert.match(isolation, /X509ContentType\]::Cert\)/);
  assert.doesNotMatch(isolation, /Set-AuthenticodeSignature|Export-PfxCertificate|ExportPkcs8PrivateKey|X509ContentType\]::Pfx/i);
  assert.match(fixture, /-KeyExportPolicy NonExportable/);
});
test('distinct non-admin actual SID, good own-key control and refused exact foreign key', () => {
  for (const marker of ['SIGN_ISOLATION_WRONG_SID','SIGN_ISOLATION_ADMIN_REFUSED','SIGN_ISOLATION_PUBLIC_CERT_INVALID','SIGN_ISOLATION_FOREIGN_CERT_IN_USER_STORE','SIGN_ISOLATION_OWN_KEY_CONTROL_FAILED','SIGN_ISOLATION_FOREIGN_KEY_OPENED','WINDOWS_SIGNING_ISOLATION_PRIMARY_KEY_CHANGED']) assert.ok(isolation.includes(marker), marker);
  assert.match(isolation, /CngKey\]::Open\(\$probeName,\$provider,\[Security.Cryptography.CngKeyOpenOptions\]::None\)/);
  assert.match(isolation, /CngKey\]::Open\(\$foreignName,\$provider,\[Security.Cryptography.CngKeyOpenOptions\]::None\)/);
  assert.match(isolation, /GetBaseException\(\) -is \[Security.Cryptography.CryptographicException\]/);
  assert.match(isolation, /if \(-not \$blocked\) \{ throw 'SIGN_ISOLATION_FOREIGN_KEY_OPENED'/);
});
test('real credentialed process, quoted script file, bounded wait and cleanup', () => {
  assert.ok(isolation.includes('$psi.Arguments=(\'-NoProfile -NonInteractive -File "{0}"\' -f $childFile)'));
  assert.match(isolation, /\$psi\.UserName=\$name;\$psi\.Domain=\$env:COMPUTERNAME;\$psi\.Password=\$password;\$psi\.LoadUserProfile=\$true/);
  assert.match(isolation, /WaitForExit\(30000\)/);
  assert.match(isolation, /Remove-LocalUser -SID \$created.SID/);
  assert.match(isolation, /\$probe.Delete\(\)/);
  assert.match(isolation, /WINDOWS_SIGNING_CNG_CROSS_ACCOUNT_ISOLATION=PASS/);
});
test('native isolation precedes the existing full chain and is selected on both triggers', () => {
  assert.ok(fixture.indexOf('Test-HostedSigningKeyIsolation $cert') < fixture.indexOf('Set-AuthenticodeSignature'));
  assert.match(fixture, /WINDOWS_LOCAL_SIGN_FULL_CHAIN=PASS/);
  assert.equal(workflow.split("- 'tests/windows/local-signing-key-isolation.ps1'").length-1, 2);
  assert.equal(workflow.split("- 'tests/windows-signing-key-isolation.test.mjs'").length-1, 2);
  assert.match(workflow, /node --test tests\/windows-signing-key-isolation.test.mjs/);
  assert.match(workflow, /-File "tests\/windows\/local-store-signing.ps1"/);
});

test('actual positive signing approval is issued under the distinct native SID, not the signer account',()=>{
  assert.match(isolation,/WINDOWS_SIGNING_OWNER_ISSUED/);
  assert.match(isolation,/owner-issuer\.mjs/);
  assert.match(isolation,/generateKeyPairSync\('ed25519'\)/);
  assert.match(isolation,/publicKey\.export\(/);
  assert.match(isolation,/\$issuerStart\.EnvironmentVariables\.Clear\(\)/);
  assert.match(isolation,/\$issuerProcess\.WaitForExit\(10000\)/);
  assert.doesNotMatch(isolation,/privateKey\.export\(/);
  assert.ok(isolation.indexOf('SIGN_ISOLATION_ADMIN_REFUSED')<isolation.indexOf("Write-Output ('WINDOWS_SIGNING_OWNER_ISSUED "));
  assert.match(fixture,/\$issuedByOther=Test-HostedSigningKeyIsolation \$cert \$proofHash \$engineHash \$isolatedKeyName/);
  assert.match(fixture,/\$issuedByOther\.approval/);
  assert.match(fixture,/\$issuedByOther\.publicKey/);
  assert.match(fixture,/WINDOWS_SIGNING_OWNER_DISTINCT_SID_APPROVAL_USED=PASS/);
});

test('post-Authenticode isolation reopens the original named CNG key and validates its certificate binding',()=>{
  assert.match(fixture,/\$isolatedKeyName=Test-HostedSigningKeyIsolation \$cert/);
  assert.match(isolation,/WINDOWS_SIGNING_ISOLATION_ORIGINAL_KEY_REQUIRED/);
  assert.match(isolation,/\$keyName=\$ExpectedKeyName/);
  assert.match(isolation,/CngKey\]::Open\(\$keyName,\$provider,\[Security.Cryptography.CngKeyOpenOptions\]::None\)/);
  assert.match(isolation,/WINDOWS_SIGNING_ISOLATION_KEY_CERT_MISMATCH/);
  assert.match(isolation,/\$namedRsa.ExportParameters\(\$false\)/);
  assert.doesNotMatch(isolation,/ExportParameters\(\$true\)/);
});
