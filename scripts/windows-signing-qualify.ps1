param(
  [Parameter(Mandatory=$true)][string]$ExpectedSignerThumbprint,
  [Parameter(Mandatory=$true)][string]$SourceSha,
  [string]$OutFile = ""
)

# Read-only qualification of the existing local code-signing certificate.
# It never signs, exports, imports, creates or modifies a certificate or key,
# never reads key material, and never prints a secret. Its receipt is evidence
# for scripts/sign-windows-release.ps1 (the single signer); it is not a signer.

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if ($ExpectedSignerThumbprint -cnotmatch '\A[0-9A-F]{40}\z') { throw 'WINDOWS_QUALIFY_THUMBPRINT_INVALID' }
if ($SourceSha -cnotmatch '\A[0-9a-f]{40}\z') { throw 'WINDOWS_QUALIFY_SHA_INVALID' }

$cert = Get-Item -LiteralPath "Cert:\CurrentUser\My\$ExpectedSignerThumbprint" -ErrorAction Stop
$now = [DateTime]::UtcNow

# CNG key metadata only (provider and export policy). The key is not used.
$provider = $null; $exportPolicy = $null; $algorithm = $null
if ($cert.HasPrivateKey) {
  $key = [Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($cert)
  try {
    $algorithm = 'RSA'
    if ($key -is [Security.Cryptography.RSACng]) {
      $provider = [string]$key.Key.Provider.Provider
      $exportPolicy = [string]$key.Key.ExportPolicy
    } else { $provider = 'NON_CNG'; $exportPolicy = 'UNKNOWN' }
  } finally { if ($null -ne $key) { $key.Dispose() } }
}

$purposes = @()
foreach ($ext in @($cert.Extensions | Where-Object { $_.Oid.Value -eq '2.5.29.37' })) {
  $purposes += @(([Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]$ext).EnhancedKeyUsages | ForEach-Object { $_.Value })
}

# Local trust only: revocation is deliberately not checked for a local root.
$chain = [Security.Cryptography.X509Certificates.X509Chain]::new()
try {
  $chain.ChainPolicy.RevocationMode = [Security.Cryptography.X509Certificates.X509RevocationMode]::NoCheck
  $chainValid = $chain.Build($cert)
  $chainStatus = @($chain.ChainStatus | ForEach-Object { $_.Status.ToString() })
} finally { $chain.Dispose() }

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$isAdmin = ([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

# SignTool is informational: Set-AuthenticodeSignature is the canonical signer.
$signTool = $null
$cmd = Get-Command signtool.exe -ErrorAction SilentlyContinue
if ($cmd) { $signTool = $cmd.Source }

$receipt = [ordered]@{
  schema = 'mel.windows-signing-qualification.v1'
  source_sha = $SourceSha
  generated_utc = $now.ToString('o')
  signer = [ordered]@{
    thumbprint = $cert.Thumbprint.ToUpperInvariant()
    subject = $cert.Subject
    issuer = $cert.Issuer
    self_signed = ($cert.Subject -ceq $cert.Issuer)
    not_before_utc = $cert.NotBefore.ToUniversalTime().ToString('o')
    not_after_utc = $cert.NotAfter.ToUniversalTime().ToString('o')
    code_signing_eku = ($purposes -contains '1.3.6.1.5.5.7.3.3')
  }
  key = [ordered]@{
    present = [bool]$cert.HasPrivateKey
    algorithm = $algorithm
    provider = $provider
    export_policy = $exportPolicy
  }
  trust = [ordered]@{ chain_valid_local = [bool]$chainValid; chain_status = $chainStatus; revocation_checked = $false }
  host = [ordered]@{
    user = $identity.Name
    elevated = [bool]$isAdmin
    language_mode = [string]$ExecutionContext.SessionState.LanguageMode
    powershell = $PSVersionTable.PSVersion.ToString()
    signtool_path = $signTool
  }
  local_operation_approval = 'NOT_QUALIFIED'
  account_isolation = 'NOT_QUALIFIED'
}
$json = $receipt | ConvertTo-Json -Depth 6
if ($OutFile) { [IO.File]::WriteAllText($OutFile, $json, [Text.UTF8Encoding]::new($false)) }
$json
$cert = $null
