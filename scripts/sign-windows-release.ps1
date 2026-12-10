param(
  [Parameter(Mandatory=$true)][string]$StageDir,
  [Parameter(Mandatory=$true)][string]$PfxBase64,
  [Parameter(Mandatory=$true)][string]$PfxPassword,
  [string]$ExpectedSignerThumbprint = "",
  [switch]$EngineOnly,
  [switch]$PreserveSignedEngine
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

if (-not (Test-Path -LiteralPath $StageDir -PathType Container)) { throw "WINDOWS_SIGN_STAGE_MISSING" }
if ([string]::IsNullOrWhiteSpace($PfxBase64)) { throw "WINDOWS_SIGN_PFX_MISSING" }
if ([string]::IsNullOrWhiteSpace($PfxPassword)) { throw "WINDOWS_SIGN_PASSWORD_MISSING" }
if ($ExpectedSignerThumbprint -cnotmatch '^[0-9A-F]{40}$') { throw 'WINDOWS_SIGN_EXPECTED_SIGNER_REQUIRED' }
$stage = Get-Item -LiteralPath $StageDir -Force
if (($stage.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'WINDOWS_SIGN_STAGE_INVALID' }
if ($EngineOnly -and $PreserveSignedEngine) { throw 'WINDOWS_SIGN_MODE_CONFLICT' }
$engineName = 'MEL-Computer-Companion.ps1'
$targets = @(
  Get-ChildItem -LiteralPath $stage.FullName -Filter *.ps1 -File
  Get-ChildItem -LiteralPath $stage.FullName -Filter *.exe -File
)
$required = if ($EngineOnly) { @($engineName) } else { @('MEL-Companion.exe',$engineName,'Update-MEL-Computer-Companion.ps1') }
if ($EngineOnly) { $targets = @($targets | Where-Object { $_.Name -ceq $engineName }) }
foreach ($name in $required) {
  if (@($targets | Where-Object { $_.Name -ceq $name }).Count -ne 1) { throw 'WINDOWS_SIGN_REQUIRED_TARGET_MISSING' }
}
foreach ($file in $targets) {
  if (($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or $file.Length -le 0) {
    throw 'WINDOWS_SIGN_TARGET_INVALID'
  }
}

$engineHashBefore = $null
if ($PreserveSignedEngine) {
  $engine = @($targets | Where-Object { $_.Name -ceq $engineName })[0]
  $signature = Get-AuthenticodeSignature -LiteralPath $engine.FullName
  if ($signature.Status -ne 'Valid' -or $null -eq $signature.SignerCertificate -or
      $signature.SignerCertificate.Thumbprint.ToUpperInvariant() -cne $ExpectedSignerThumbprint) {
    throw 'WINDOWS_SIGN_EMBEDDED_ENGINE_NOT_SIGNED'
  }
  $engineHashBefore = (Get-FileHash -LiteralPath $engine.FullName -Algorithm SHA256).Hash
}

# No exportable key or PFX file on disk. UserKeySet is needed by Authenticode;
# do not request PersistKeySet. Dispose the certificate even on failure.
$cert = $null
$pfxBytes = $null
try {
  if ($PfxBase64.Length -gt 4MB) { throw 'WINDOWS_SIGN_PFX_LIMIT' }
  try {
    $pfxBytes = [Convert]::FromBase64String($PfxBase64)
    $cert = [Security.Cryptography.X509Certificates.X509Certificate2]::new(
      $pfxBytes, $PfxPassword,
      [Security.Cryptography.X509Certificates.X509KeyStorageFlags]::UserKeySet)
  } catch { throw 'WINDOWS_SIGN_PFX_IMPORT_FAILED' }
  if (-not $cert.HasPrivateKey) { throw "WINDOWS_SIGN_PRIVATE_KEY_MISSING" }
  if ($cert.Thumbprint.ToUpperInvariant() -cne $ExpectedSignerThumbprint) { throw 'WINDOWS_SIGN_UNEXPECTED_SIGNER' }
  $now = [DateTime]::UtcNow
  if ($now -lt $cert.NotBefore.ToUniversalTime() -or $now -ge $cert.NotAfter.ToUniversalTime()) {
    throw 'WINDOWS_SIGN_CERTIFICATE_TIME_INVALID'
  }
  $eku = @($cert.Extensions | Where-Object { $_.Oid.Value -eq '2.5.29.37' })
  if ($eku.Count -ne 1) { throw 'WINDOWS_SIGN_CODE_SIGNING_EKU_REQUIRED' }
  $purposes = @(([Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]$eku[0]).EnhancedKeyUsages |
    ForEach-Object { $_.Value })
  if ($purposes -notcontains '1.3.6.1.5.5.7.3.3') { throw 'WINDOWS_SIGN_CODE_SIGNING_EKU_REQUIRED' }
  foreach ($file in $targets) {
    if ($PreserveSignedEngine -and $file.Name -ceq $engineName) { continue }
    $sig = Set-AuthenticodeSignature -LiteralPath $file.FullName -Certificate $cert -HashAlgorithm SHA256
    if ($sig.Status -ne 'Valid' -or $null -eq $sig.SignerCertificate -or
        $sig.SignerCertificate.Thumbprint.ToUpperInvariant() -cne $ExpectedSignerThumbprint) {
      throw 'WINDOWS_SIGN_FAILED'
    }
  }
  # Re-read all completed signatures before the builder calculates the manifest.
  foreach ($file in $targets) {
    $sig = Get-AuthenticodeSignature -LiteralPath $file.FullName
    if ($sig.Status -ne 'Valid' -or $null -eq $sig.SignerCertificate -or
        $sig.SignerCertificate.Thumbprint.ToUpperInvariant() -cne $ExpectedSignerThumbprint) {
      throw 'WINDOWS_SIGN_POST_VERIFY_FAILED'
    }
  }
  if ($PreserveSignedEngine -and (Get-FileHash -LiteralPath $engine.FullName -Algorithm SHA256).Hash -cne $engineHashBefore) {
    throw 'WINDOWS_SIGN_EMBEDDED_ENGINE_CHANGED'
  }
}
finally {
  if ($null -ne $cert) { $cert.Dispose() }
  if ($null -ne $pfxBytes) { [Array]::Clear($pfxBytes,0,$pfxBytes.Length) }
}
