# Functions only. Disposable hosted CI, never a user's signing identity.
# Only public certificate bytes and, optionally, a public approval cross the fixture account boundary.
function Test-HostedSigningKeyIsolation([Security.Cryptography.X509Certificates.X509Certificate2]$Certificate,
    [string]$ProofHash='', [string]$EngineHash='', [string]$ExpectedKeyName='') {
  $ErrorActionPreference='Stop'
  if ($env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:RUNNER_OS -cne 'Windows') {
    throw 'WINDOWS_SIGNING_ISOLATION_HOSTED_CI_REQUIRED'
  }
  if ($Certificate.Subject -notmatch '^CN=MEL isolated CI fixture [a-f0-9]{32}$') {
    throw 'WINDOWS_SIGNING_ISOLATION_FIXTURE_CERT_REQUIRED'
  }
  $issue= -not [string]::IsNullOrEmpty($ProofHash) -or -not [string]::IsNullOrEmpty($EngineHash)
  if ($issue -and ($ProofHash -cnotmatch '\A[0-9a-f]{64}\z' -or $EngineHash -cnotmatch '\A[0-9a-f]{64}\z')) {
    throw 'WINDOWS_SIGNING_OWNER_FIXTURE_SCOPE_INVALID'
  }
  # Authenticode can attach a cached key handle to a certificate context;
  # the post-signing RSACng wrapper need not retain its persisted key name.
  # Capture the name before signing and reopen that exact named CNG key.
  if (-not $issue) {
    $rsa=[Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($Certificate)
    try {
      if ($rsa -isnot [Security.Cryptography.RSACng] -or [string]::IsNullOrWhiteSpace($rsa.Key.KeyName)) {
        throw 'WINDOWS_SIGNING_ISOLATION_CNG_REQUIRED'
      }
      $keyName=$rsa.Key.KeyName
    } finally { if ($null -ne $rsa) { $rsa.Dispose() } }
  } else {
    if ([string]::IsNullOrWhiteSpace($ExpectedKeyName)) { throw 'WINDOWS_SIGNING_ISOLATION_ORIGINAL_KEY_REQUIRED' }
    $keyName=$ExpectedKeyName
  }
  $provider=[Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider
  $named=[Security.Cryptography.CngKey]::Open($keyName,$provider,[Security.Cryptography.CngKeyOpenOptions]::None)
  try {
    if ($named.IsMachineKey -or $named.ExportPolicy -ne [Security.Cryptography.CngExportPolicies]::None -or
        $named.Provider.Provider -cne 'Microsoft Software Key Storage Provider' -or $named.KeyName -cne $keyName) {
      throw 'WINDOWS_SIGNING_ISOLATION_CNG_POLICY_INVALID'
    }
    $namedRsa=[Security.Cryptography.RSACng]::new($named)
    $publicRsa=[Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPublicKey($Certificate)
    try {
      $expected=$publicRsa.ExportParameters($false)
      $actual=$namedRsa.ExportParameters($false)
      if ([Convert]::ToBase64String($expected.Modulus) -cne [Convert]::ToBase64String($actual.Modulus) -or
          [Convert]::ToBase64String($expected.Exponent) -cne [Convert]::ToBase64String($actual.Exponent)) {
        throw 'WINDOWS_SIGNING_ISOLATION_KEY_CERT_MISMATCH'
      }
    } finally { $namedRsa.Dispose();$publicRsa.Dispose() }
    $public=[Convert]::ToBase64String($Certificate.Export([Security.Cryptography.X509Certificates.X509ContentType]::Cert))
    $thumb=$Certificate.Thumbprint
  } finally { $named.Dispose() }
  $name='melsfx'+[Guid]::NewGuid().ToString('N').Substring(0,10)
  $password=ConvertTo-SecureString ('Fx9!'+[Guid]::NewGuid().ToString('N')+[Guid]::NewGuid().ToString('N')) -AsPlainText -Force
  $base=Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::CommonApplicationData)) ('mel-sign-isolation-'+[Guid]::NewGuid().ToString('N'))
  $childFile=Join-Path $base 'sign-key-isolation-child.ps1'
  $created=$null;$process=$null
  try {
    $created=New-LocalUser -Name $name -Password $password -Description 'Disposable hosted signing key isolation fixture' -ErrorAction Stop
    $other=$created.SID
    $identity=[Security.Principal.WindowsIdentity]::GetCurrent()
    try { $primary=$identity.User } finally { $identity.Dispose() }
    if ($primary.Equals($other)) { throw 'WINDOWS_SIGNING_ISOLATION_SID_COLLISION' }
    $system=[Security.Principal.SecurityIdentifier]::new([Security.Principal.WellKnownSidType]::LocalSystemSid,$null)
    $acl=[Security.AccessControl.DirectorySecurity]::new()
    $acl.SetOwner($primary);$acl.SetAccessRuleProtection($true,$false)
    $inherit=[Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit
    foreach($sid in @($primary,$system)) {
      $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::FullControl,
        $inherit,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow))
    }
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($other,[Security.AccessControl.FileSystemRights]::ReadAndExecute,
      $inherit,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow))
    $null=[IO.Directory]::CreateDirectory($base,$acl)
    $node64=''
    if ($issue) {
      $node=(Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
      $node64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($node))
      $repo=Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
      Copy-Item -LiteralPath (Join-Path $repo 'scripts/ci/windows-signing-approval.mjs') -Destination (Join-Path $base 'windows-signing-approval.mjs')
      # This exact issuer runs only under the verified second SID. Its
      # private Ed25519 key remains process-local; only signed public data
      # is written back. The code directory is read-only for that SID.
      $issuer=@"
import {generateKeyPairSync,randomBytes} from 'node:crypto';
import {issueOwnerApproval,publicKeyFingerprint} from './windows-signing-approval.mjs';
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const approval=issueOwnerApproval({artifactSha256:'$ProofHash',signerThumbprint:'$thumb',
  sourceSha:'$('c'*40)',nonce:randomBytes(16).toString('hex'),operation:'PRESERVE_SIGNED_ENGINE',
  signedEngineSha256:'$EngineHash'},privateKey);
console.log(JSON.stringify({approval,publicKey:publicKey.export({type:'spki',format:'pem'}),pin:publicKeyFingerprint(publicKey)}));
"@
      [IO.File]::WriteAllText((Join-Path $base 'owner-issuer.mjs'),$issuer,[Text.UTF8Encoding]::new($false))
    }
    $key64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($keyName))
    $child=@'
$ErrorActionPreference='Stop'
$id=[Security.Principal.WindowsIdentity]::GetCurrent()
try {
  if ($id.User.Value -cne '__SID__') { throw 'SIGN_ISOLATION_WRONG_SID' }
  if (([Security.Principal.WindowsPrincipal]::new($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'SIGN_ISOLATION_ADMIN_REFUSED'
  }
} finally { $id.Dispose() }
$cert=[Security.Cryptography.X509Certificates.X509Certificate2]::new([Convert]::FromBase64String('__PUBLIC__'))
try {
  if ($cert.Thumbprint -cne '__THUMB__' -or $cert.HasPrivateKey) { throw 'SIGN_ISOLATION_PUBLIC_CERT_INVALID' }
  $private=[Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($cert)
  if ($null -ne $private) { $private.Dispose();throw 'SIGN_ISOLATION_PUBLIC_CERT_PRIVATE_KEY_PRESENT' }
  $store=[Security.Cryptography.X509Certificates.X509Store]::new('My','CurrentUser')
  try {
    $store.Open([Security.Cryptography.X509Certificates.OpenFlags]::ReadOnly)
    if (@($store.Certificates | Where-Object { $_.Thumbprint -ceq '__THUMB__' }).Count -ne 0) { throw 'SIGN_ISOLATION_FOREIGN_CERT_IN_USER_STORE' }
  } finally { $store.Close() }
  $provider=[Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider
  $probeName='mel-sign-isolation-positive-'+[Guid]::NewGuid().ToString('N')
  $params=[Security.Cryptography.CngKeyCreationParameters]::new()
  $params.Provider=$provider;$params.ExportPolicy=[Security.Cryptography.CngExportPolicies]::None
  $probe=[Security.Cryptography.CngKey]::Create([Security.Cryptography.CngAlgorithm]::Rsa,$probeName,$params)
  try {
    $reopened=[Security.Cryptography.CngKey]::Open($probeName,$provider,[Security.Cryptography.CngKeyOpenOptions]::None)
    try { if ($reopened.UniqueName -cne $probe.UniqueName) { throw 'SIGN_ISOLATION_OWN_KEY_CONTROL_FAILED' } } finally { $reopened.Dispose() }
    $foreignName=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__KEY__'))
    $blocked=$false
    try {
      $foreign=[Security.Cryptography.CngKey]::Open($foreignName,$provider,[Security.Cryptography.CngKeyOpenOptions]::None)
      $foreign.Dispose()
    } catch {
      if ($_.Exception.GetBaseException() -is [Security.Cryptography.CryptographicException]) { $blocked=$true } else { throw }
    }
    if (-not $blocked) { throw 'SIGN_ISOLATION_FOREIGN_KEY_OPENED' }
  } finally { $probe.Delete();$probe.Dispose() }
} finally { $cert.Dispose() }
if ('__ISSUE__' -ceq 'true') {
  $node=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__NODE__'))
  $issuerStart=[Diagnostics.ProcessStartInfo]::new()
  $issuerStart.FileName=$node
  $issuerStart.Arguments=('"{0}"' -f (Join-Path $PSScriptRoot 'owner-issuer.mjs'))
  $issuerStart.UseShellExecute=$false;$issuerStart.CreateNoWindow=$true
  $issuerStart.WorkingDirectory=$PSScriptRoot
  $issuerStart.RedirectStandardOutput=$true;$issuerStart.RedirectStandardError=$true
  # The Node issuer does not inherit loader flags, repository tokens or
  # the surrounding PowerShell environment, even on a hosted runner.
  $issuerStart.EnvironmentVariables.Clear()
  $issuerStart.EnvironmentVariables['SystemRoot']=[Environment]::GetFolderPath([Environment+SpecialFolder]::Windows)
  $issuerStart.EnvironmentVariables['TEMP']=[IO.Path]::GetTempPath()
  $issuerStart.EnvironmentVariables['TMP']=[IO.Path]::GetTempPath()
  $issuerProcess=[Diagnostics.Process]::Start($issuerStart)
  try {
    $issuerOut=$issuerProcess.StandardOutput.ReadToEndAsync()
    $issuerErr=$issuerProcess.StandardError.ReadToEndAsync()
    if (-not $issuerProcess.WaitForExit(10000)) { $issuerProcess.Kill();$issuerProcess.WaitForExit();throw 'SIGN_ISOLATION_OWNER_ISSUER_TIMEOUT' }
    $json=$issuerOut.GetAwaiter().GetResult().Trim()
    $issuerError=$issuerErr.GetAwaiter().GetResult()
    if ($issuerProcess.ExitCode -ne 0 -or $json.Length -gt 4096 -or $json.Length -lt 1 -or $issuerError.Length -gt 0) {
      throw 'SIGN_ISOLATION_OWNER_ISSUER_FAILED'
    }
    Write-Output ('WINDOWS_SIGNING_OWNER_ISSUED ' + $json)
  } finally { $issuerProcess.Dispose() }
}
Write-Output 'WINDOWS_SIGNING_ISOLATION_CHILD_OK'
'@
    $child=$child.Replace('__SID__',$other.Value).Replace('__PUBLIC__',$public).Replace('__THUMB__',$thumb).Replace('__KEY__',$key64).Replace('__ISSUE__',$issue.ToString().ToLowerInvariant()).Replace('__NODE__',$node64)
    [IO.File]::WriteAllText($childFile,$child,[Text.UTF8Encoding]::new($true))
    $psi=[Diagnostics.ProcessStartInfo]::new()
    $psi.FileName=Join-Path $PSHOME 'powershell.exe'
    $psi.Arguments=('-NoProfile -NonInteractive -File "{0}"' -f $childFile)
    if ($psi.Arguments.Length -gt 700) { throw 'WINDOWS_SIGNING_ISOLATION_ARGUMENTS_TOO_LONG' }
    $psi.UserName=$name;$psi.Domain=$env:COMPUTERNAME;$psi.Password=$password;$psi.LoadUserProfile=$true
    $psi.WorkingDirectory=[Environment]::GetFolderPath([Environment+SpecialFolder]::CommonApplicationData)
    $psi.UseShellExecute=$false;$psi.CreateNoWindow=$true;$psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true
    $process=[Diagnostics.Process]::Start($psi)
    $outTask=$process.StandardOutput.ReadToEndAsync();$errTask=$process.StandardError.ReadToEndAsync()
    if (-not $process.WaitForExit(30000)) { $process.Kill();$process.WaitForExit();throw 'WINDOWS_SIGNING_ISOLATION_TIMEOUT' }
    $stdout=$outTask.GetAwaiter().GetResult();$stderr=$errTask.GetAwaiter().GetResult()
    if ($process.ExitCode -ne 0 -or $stdout -notmatch '(?m)^WINDOWS_SIGNING_ISOLATION_CHILD_OK\s*$') {
      throw ('WINDOWS_SIGNING_ISOLATION_CHILD_FAILED '+$stderr.Substring(0,[Math]::Min(1500,$stderr.Length)))
    }
    # The original account can still open the very same non-exportable key.
    $again=[Security.Cryptography.CngKey]::Open($keyName,$provider,[Security.Cryptography.CngKeyOpenOptions]::None)
    try {
      if ($again.KeyName -cne $keyName -or $again.ExportPolicy -ne [Security.Cryptography.CngExportPolicies]::None) { throw 'WINDOWS_SIGNING_ISOLATION_PRIMARY_KEY_CHANGED' }
    } finally { if ($null -ne $again) { $again.Dispose() } }
    Write-Host 'WINDOWS_SIGNING_CNG_CROSS_ACCOUNT_ISOLATION=PASS'
    if ($issue) {
      $lines=@($stdout -split '\r?\n' | Where-Object { $_ -clike 'WINDOWS_SIGNING_OWNER_ISSUED *' })
      if ($lines.Count -ne 1) { throw 'WINDOWS_SIGNING_OWNER_FIXTURE_OUTPUT_INVALID' }
      $issued=$lines[0].Substring('WINDOWS_SIGNING_OWNER_ISSUED '.Length) | ConvertFrom-Json
      if (@($issued.PSObject.Properties).Count -ne 3 -or $issued.pin -cnotmatch '\A[0-9a-f]{64}\z' -or
          $issued.publicKey -cnotmatch '\A-----BEGIN PUBLIC KEY-----' -or
          $issued.approval.owner_public_key_sha256 -cne $issued.pin -or
          $issued.approval.artifact_sha256 -cne $ProofHash -or $issued.approval.signed_engine_sha256 -cne $EngineHash -or
          $issued.approval.signer_thumbprint -cne $thumb -or $issued.approval.operation -cne 'PRESERVE_SIGNED_ENGINE') {
        throw 'WINDOWS_SIGNING_OWNER_FIXTURE_OUTPUT_INVALID'
      }
      return $issued
    }
    return $keyName
  } finally {
    if ($null -ne $process) {
      if (-not $process.HasExited) { $process.Kill();$process.WaitForExit() }
      $process.Dispose()
    }
    try { if ($null -ne $created) { Remove-LocalUser -SID $created.SID -ErrorAction Stop } }
    finally {
      if ([IO.Directory]::Exists($base)) { Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction Stop }
      $password.Dispose()
    }
  }
}
