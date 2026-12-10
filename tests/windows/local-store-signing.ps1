param([Parameter(Mandatory=$true)][string]$FixtureExe)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
# Only a disposable GitHub-hosted CI runner may create this temporary trust fixture.
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:RUNNER_OS -cne 'Windows') {
  throw 'WINDOWS_LOCAL_SIGN_TEST_REQUIRES_HOSTED_CI'
}
$root = Join-Path $env:RUNNER_TEMP ('local-sign-fixture-' + [Guid]::NewGuid().ToString('N'))
$stage = Join-Path $root 'stage'
$proofPath = Join-Path $root 'external-signing-stage.json'
$signer = Join-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) 'scripts/sign-windows-release.ps1'
$cert = $null
$trust = @()
try {
  New-Item -ItemType Directory -Path $stage -Force | Out-Null
  $engine = Join-Path $stage 'MEL-Computer-Companion.ps1'
  $updater = Join-Path $stage 'Update-MEL-Computer-Companion.ps1'
  $exe = Join-Path $stage 'MEL-Companion.exe'
  $data = Join-Path $stage 'fixture.txt'
  Set-Content -LiteralPath $engine -Value "Write-Output 'fixture engine'" -Encoding UTF8
  Set-Content -LiteralPath $updater -Value "Write-Output 'fixture updater'" -Encoding UTF8
  Set-Content -LiteralPath $data -Value 'unchanged fixture data' -Encoding UTF8
  Copy-Item -LiteralPath $FixtureExe -Destination $exe
  $inventory = @(Get-ChildItem -LiteralPath $stage -File | ForEach-Object {
    @{ name = $_.Name; sha256 = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant() }
  })
  @{ files = $inventory } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $proofPath -Encoding UTF8
  $proofHash = (Get-FileHash -LiteralPath $proofPath -Algorithm SHA256).Hash.ToLowerInvariant()
  $dataHash = (Get-FileHash -LiteralPath $data -Algorithm SHA256).Hash
  $cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject ('CN=MEL isolated CI fixture ' + [Guid]::NewGuid().ToString('N')) -CertStoreLocation 'Cert:\CurrentUser\My' -KeyExportPolicy NonExportable -HashAlgorithm SHA256 -NotAfter ([DateTime]::Now.AddHours(2))
  $pin = $cert.Thumbprint.ToUpperInvariant()
  Write-Host 'WINDOWS_LOCAL_SIGN_FIXTURE_CERT_CREATED'
  # The CurrentUser Root store may ask for interactive confirmation when adding
  # a self-signed root. Hosted Windows runners are disposable and elevated.
  # Use their machine root store, not the interactive current-user root store.
  foreach ($name in @('Root','TrustedPublisher')) {
    $location = if ($name -eq 'Root') { 'LocalMachine' } else { 'CurrentUser' }
    $store = [Security.Cryptography.X509Certificates.X509Store]::new($name, $location)
    $store.Open([Security.Cryptography.X509Certificates.OpenFlags]::ReadWrite)
    $trust += $store
    $store.Add($cert)
    Write-Host "WINDOWS_LOCAL_SIGN_FIXTURE_TRUST_ADDED:$location/$name"
  }
  Write-Host 'WINDOWS_LOCAL_SIGN_FIXTURE_ENGINE_SIGNING'
  $sig = Set-AuthenticodeSignature -LiteralPath $engine -Certificate $cert -HashAlgorithm SHA256
  if ($sig.Status -ne 'Valid') { throw "WINDOWS_LOCAL_SIGN_FIXTURE_ENGINE_INVALID:$($sig.Status)" }
  $engineHash = (Get-FileHash -LiteralPath $engine -Algorithm SHA256).Hash.ToLowerInvariant()
  Write-Host 'WINDOWS_LOCAL_SIGN_FIXTURE_PACKAGE_SIGNING'
  & $signer -StageDir $stage -UseCurrentUserCertificate -PreserveSignedEngine -ExpectedSignerThumbprint $pin -ExpectedStageProofSha256 $proofHash -ExpectedSignedEngineSha256 $engineHash
  foreach ($target in @($engine,$updater,$exe)) {
    $sig = Get-AuthenticodeSignature -LiteralPath $target
    if ($sig.Status -ne 'Valid' -or $null -eq $sig.SignerCertificate -or $sig.SignerCertificate.Thumbprint -cne $pin) {
      throw 'WINDOWS_LOCAL_SIGN_POSITIVE_INVALID'
    }
  }
  if ((Get-FileHash -LiteralPath $engine -Algorithm SHA256).Hash.ToLowerInvariant() -cne $engineHash) { throw 'WINDOWS_LOCAL_SIGN_POSITIVE_ENGINE_CHANGED' }
  if ((Get-FileHash -LiteralPath $data -Algorithm SHA256).Hash -cne $dataHash) { throw 'WINDOWS_LOCAL_SIGN_POSITIVE_DATA_CHANGED' }
  if ((Get-FileHash -LiteralPath $proofPath -Algorithm SHA256).Hash.ToLowerInvariant() -cne $proofHash) { throw 'WINDOWS_LOCAL_SIGN_POSITIVE_PROOF_CHANGED' }
  Write-Host 'WINDOWS_LOCAL_SIGN_POSITIVE=PASS'
} finally {
  foreach ($store in $trust) {
    try { if ($null -ne $cert) { $store.Remove($cert) } } finally { $store.Close() }
  }
  if ($null -ne $cert) {
    $pin = $cert.Thumbprint
    $cert.Dispose()
    Remove-Item -LiteralPath "Cert:\CurrentUser\My\$pin" -DeleteKey -ErrorAction Stop
  }
  if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
}
