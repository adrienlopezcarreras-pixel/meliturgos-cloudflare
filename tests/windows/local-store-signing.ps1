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
# Disposable fixture approvals: the signer refuses local key use without one single-use approval.
$approvalRoot = Join-Path $env:RUNNER_TEMP ('local-sign-approval-' + [Guid]::NewGuid().ToString('N'))
function New-FixtureApproval([string]$Proof,[string]$Pin,[string]$Mode,[string]$EngineHash='', [string]$SourceSha=('c'*40),[int]$TtlMs=600000,[string]$ReviewHash='') {
  $repo = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
  New-Item -ItemType Directory -Path $approvalRoot -Force | Out-Null
  $id = [Guid]::NewGuid().ToString('N')
  $keyFile = Join-Path $approvalRoot "$id.public.pem"; $approvalFile = Join-Path $approvalRoot "$id.json"
  $mod = ([Uri](Join-Path $repo 'scripts/ci/windows-signing-approval.mjs')).AbsoluteUri
  # The disposable approver's private key exists only in this short-lived Node
  # process. Neither the key file nor the returned JSON contains it.
  $code = "import {generateKeyPairSync} from 'node:crypto';import {issueOwnerApproval,publicKeyFingerprint} from '$mod';const {privateKey,publicKey}=generateKeyPairSync('ed25519');console.log(JSON.stringify({approval:issueOwnerApproval({artifactSha256:'$Proof',signerThumbprint:'$Pin',sourceSha:'$SourceSha',nonce:'$id',operation:'$Mode',signedEngineSha256:'$EngineHash',reviewApprovalSha256:'$ReviewHash',ttlMs:$TtlMs},privateKey),publicKey:publicKey.export({type:'spki',format:'pem'}),pin:publicKeyFingerprint(publicKey)}))"
  $json = & node --input-type=module -e $code
  if ($LASTEXITCODE -ne 0) { throw 'WINDOWS_LOCAL_SIGN_FIXTURE_APPROVAL_FAILED' }
  $issued = $json | ConvertFrom-Json
  Set-Content -LiteralPath $keyFile -Value $issued.publicKey -Encoding ASCII
  $issued.approval | ConvertTo-Json -Compress -Depth 4 | Set-Content -LiteralPath $approvalFile -Encoding ASCII
  return @{ OperationApprovalFile = $approvalFile; OperationApprovalKeyFile = $keyFile; OperationApprovalOwnerPublicKeySha256 = $issued.pin; OperationApprovalLedgerDir = (Join-Path $approvalRoot 'ledger'); OperationSourceSha = $SourceSha }
}
$cert = $null
$rotationCert = $null
$trust = @()
try {
  New-Item -ItemType Directory -Path $stage -Force | Out-Null
  # Real Windows argument binding and inventory guards. The inert file is
  # deliberately not a PE. No VIA binary, certificate or decision is supplied.
  $repoRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
  $manifest = Join-Path $repoRoot 'tools/via-one/evidence/via-host-6.0.13-stage.json'
  $viaProof = Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json
  $viaName = $viaProof.files[0].name
  $viaFile = Join-Path $stage $viaName
  Copy-Item -LiteralPath $manifest -Destination $proofPath
  Set-Content -LiteralPath $viaFile -Value 'inert rejection fixture' -Encoding ASCII
  $viaBefore = (Get-FileHash -LiteralPath $viaFile).Hash
  $viaOptions = @{
    StageDir=$stage; UseCurrentUserCertificate=$true; ViaHostOnly=$true
    ViaIndependentApproval=(Join-Path $root 'absent-decision.json'); ExpectedViaApprovalSha256=('0'*64)
    ViaHostEngineFile=(Join-Path $root 'absent-engine.ps1'); OperationSourceSha=$viaProof.source_sha
    ExpectedStageProofSha256=(Get-FileHash -LiteralPath $manifest).Hash.ToLowerInvariant()
    ExpectedSignerThumbprint=$viaProof.signer_thumbprint; ExpectedSignedEngineSha256=$viaProof.signed_engine_sha256
  }
  $viaCases = @(
    @{field='UseCurrentUserCertificate';value=$false;error='WINDOWS_SIGN_VIA_HOST_MODE_CONFLICT'}
    @{field='EngineOnly';value=$true;error='WINDOWS_SIGN_VIA_HOST_MODE_CONFLICT'}
    @{field='PreserveSignedEngine';value=$true;error='WINDOWS_SIGN_VIA_HOST_MODE_CONFLICT'}
    @{field='ViaInitialPackageEngine';value=$true;error='WINDOWS_SIGN_VIA_HOST_MODE_CONFLICT'}
    @{field='RotatePublisher';value=$true;error='WINDOWS_SIGN_VIA_HOST_MODE_CONFLICT'}
    @{field='PfxBase64';value='fixture-only';error='WINDOWS_SIGN_VIA_HOST_MODE_CONFLICT'}
    @{field='ViaIndependentApproval';value='';error='WINDOWS_SIGN_VIA_HOST_MODE_CONFLICT'}
    @{field='ExpectedStageProofSha256';value=('1'*64);error='WINDOWS_SIGN_VIA_HOST_STAGE_NOT_PINNED'}
    @{field='OperationSourceSha';value=('a'*40);error='WINDOWS_SIGN_VIA_HOST_SCOPE_INVALID'}
    @{field='ExpectedSignedEngineSha256';value=('1'*64);error='WINDOWS_SIGN_VIA_HOST_SCOPE_INVALID'}
    @{field='ExpectedSignerThumbprint';value=('C'*40);error='WINDOWS_SIGN_VIA_HOST_SCOPE_INVALID'}
    @{field='OperationSourceSha';value=$viaProof.source_sha;error=("WINDOWS_SIGN_LOCAL_INPUT_CHANGED:"+$viaName)}
  )
  foreach ($viaCase in $viaCases) {
    $viaBad = $viaOptions.Clone()
    $viaBad[$viaCase.field] = $viaCase.value
    $failure = $null
    try { & $signer @viaBad } catch { $failure = $_.Exception.Message }
    if ($failure -cne $viaCase.error -or (Get-FileHash -LiteralPath $viaFile).Hash -cne $viaBefore) {
      throw "VIA_HOST_ONLY_TEST_FAILED:$($viaCase.field):$failure"
    }
  }
  Remove-Item -LiteralPath $viaFile,$proofPath -Force
  Write-Host "VIA_HOST_ONLY_NEGATIVE_CASES=$($viaCases.Count) PASS"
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
  @{ files = $inventory; source_sha = ('c'*40) } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $proofPath -Encoding UTF8
  $proofHash = (Get-FileHash -LiteralPath $proofPath -Algorithm SHA256).Hash.ToLowerInvariant()
  $dataHash = (Get-FileHash -LiteralPath $data -Algorithm SHA256).Hash
  $cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject ('CN=MEL isolated CI fixture ' + [Guid]::NewGuid().ToString('N')) -CertStoreLocation 'Cert:\CurrentUser\My' -Provider 'Microsoft Software Key Storage Provider' -KeyAlgorithm RSA -KeyExportPolicy NonExportable -HashAlgorithm SHA256 -NotAfter ([DateTime]::Now.AddHours(2))
  $pin = $cert.Thumbprint.ToUpperInvariant()
  Write-Host 'WINDOWS_LOCAL_SIGN_FIXTURE_CERT_CREATED'
  . (Join-Path $PSScriptRoot 'local-signing-key-isolation.ps1')
  $isolatedKeyName=Test-HostedSigningKeyIsolation $cert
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
  # The independently approved signed-engine hash cannot be replaced by an
  # observed valid signature. Reject an incorrect pin without signing the rest.
  $beforeWrongPin = @($engine,$updater,$exe,$data,$proofPath | ForEach-Object {
    (Get-FileHash -LiteralPath $_ -Algorithm SHA256).Hash
  }) -join ';'
  $caught = $null
  try {
    & $signer -StageDir $stage -UseCurrentUserCertificate -PreserveSignedEngine -ExpectedSignerThumbprint $pin -ExpectedStageProofSha256 $proofHash -ExpectedSignedEngineSha256 ('0'*64)
  } catch { $caught=$_.Exception.Message }
  $afterWrongPin = @($engine,$updater,$exe,$data,$proofPath | ForEach-Object {
    (Get-FileHash -LiteralPath $_ -Algorithm SHA256).Hash
  }) -join ';'
  if ($caught -cne 'WINDOWS_SIGN_LOCAL_INPUT_CHANGED:MEL-Computer-Companion.ps1' -or $beforeWrongPin -cne $afterWrongPin) {
    throw "WINDOWS_LOCAL_SIGN_PRESERVE_WRONG_PIN_ACCEPTED:$caught"
  }
  Write-Host 'WINDOWS_LOCAL_SIGN_PRESERVE_WRONG_PIN_REFUSED=PASS'
  Write-Host 'WINDOWS_LOCAL_SIGN_FIXTURE_PACKAGE_SIGNING'
  $wrongOperation = New-FixtureApproval $proofHash $pin 'ENGINE_ONLY'
  $beforeWrongOperation = @($engine,$updater,$exe,$data,$proofPath | ForEach-Object {
    (Get-FileHash -LiteralPath $_ -Algorithm SHA256).Hash
  }) -join ';'
  $wrongSource = $wrongOperation.Clone()
  $wrongSource.OperationSourceSha = ('b'*40)
  $caught = $null
  try { & $signer -StageDir $stage -UseCurrentUserCertificate -PreserveSignedEngine -ExpectedSignerThumbprint $pin -ExpectedStageProofSha256 $proofHash -ExpectedSignedEngineSha256 $engineHash @wrongSource } catch { $caught=$_.Exception.Message }
  if ($caught -cne 'WINDOWS_SIGN_OPERATION_APPROVAL_SOURCE_MISMATCH') { throw 'WINDOWS_LOCAL_SIGN_OWNER_SOURCE_NOT_REFUSED' }
  $caught = $null
  try { & $signer -StageDir $stage -UseCurrentUserCertificate -PreserveSignedEngine -ExpectedSignerThumbprint $pin -ExpectedStageProofSha256 $proofHash -ExpectedSignedEngineSha256 $engineHash @wrongOperation } catch { $caught=$_.Exception.Message }
  $afterWrongOperation = @($engine,$updater,$exe,$data,$proofPath | ForEach-Object {
    (Get-FileHash -LiteralPath $_ -Algorithm SHA256).Hash
  }) -join ';'
  if ($caught -cne 'WINDOWS_SIGN_OPERATION_APPROVAL_REFUSED' -or $beforeWrongOperation -cne $afterWrongOperation -or
      (Test-Path -LiteralPath $wrongOperation.OperationApprovalLedgerDir)) {
    throw 'WINDOWS_LOCAL_SIGN_OWNER_OPERATION_NOT_REFUSED'
  }
  Write-Host 'WINDOWS_LOCAL_SIGN_OWNER_OPERATION_REFUSED=PASS'
  # Native expiry regression: the real gate consumes a real signed fixture
  # approval. Delay ONLY its return to the real signer until the signed
  # deadline passes. No signature command or clock is mocked.
  $expiring = New-FixtureApproval $proofHash $pin 'PRESERVE_SIGNED_ENGINE' $engineHash ('c'*40) 30000
  $expiringRecord = Get-Content -LiteralPath $expiring.OperationApprovalFile -Raw | ConvertFrom-Json
  $expiryMs = ([DateTimeOffset]::Parse($expiringRecord.expires_at)).ToUnixTimeMilliseconds()
  $consumedPath = Join-Path (Join-Path $expiring.OperationApprovalLedgerDir 'consumed') $expiringRecord.nonce
  $nativeNode = (Get-Command node -CommandType Application | Select-Object -First 1).Source
  $caught = $null
  try {
    & {
      function node {
        $gateResult = & $nativeNode @args
        $nodeExit = $LASTEXITCODE
        if ($nodeExit -eq 0) {
          if (-not (Test-Path -LiteralPath $consumedPath -PathType Leaf)) { throw 'WINDOWS_LOCAL_SIGN_EXPIRY_NOT_CONSUMED' }
          $remaining = $expiryMs - ([DateTimeOffset]::UtcNow).ToUnixTimeMilliseconds()
          if ($remaining -le 0 -or $remaining -gt 30000) { throw 'WINDOWS_LOCAL_SIGN_EXPIRY_FIXTURE_TIMING' }
          Start-Sleep -Milliseconds ([int]($remaining + 200))
        }
        $global:LASTEXITCODE = $nodeExit
        $gateResult
      }
      & $signer -StageDir $stage -UseCurrentUserCertificate -PreserveSignedEngine -ExpectedSignerThumbprint $pin -ExpectedStageProofSha256 $proofHash -ExpectedSignedEngineSha256 $engineHash @expiring
    }
  } catch { $caught=$_.Exception.Message }
  $afterExpiry = @($engine,$updater,$exe,$data,$proofPath | ForEach-Object {
    (Get-FileHash -LiteralPath $_ -Algorithm SHA256).Hash
  }) -join ';'
  if ($caught -cne 'WINDOWS_SIGN_OPERATION_APPROVAL_EXPIRED' -or
      $beforeWrongOperation -cne $afterExpiry -or -not (Test-Path -LiteralPath $consumedPath -PathType Leaf) -or
      ([DateTimeOffset]::UtcNow).ToUnixTimeMilliseconds() -lt $expiryMs) {
    throw "WINDOWS_LOCAL_SIGN_EXPIRED_CONSUMED_APPROVAL_ACCEPTED:$caught"
  }
  Write-Host 'WINDOWS_LOCAL_SIGN_EXPIRED_CONSUMED_APPROVAL_REFUSED=PASS'
  # The positive full-package operation must use approval issued under
  # the distinct non-admin SID that was denied the exact CNG key.
  $issuedByOther=Test-HostedSigningKeyIsolation $cert $proofHash $engineHash $isolatedKeyName
  $id=[Guid]::NewGuid().ToString('N')
  $keyFile=Join-Path $approvalRoot "$id.public.pem";$approvalFile=Join-Path $approvalRoot "$id.json"
  Set-Content -LiteralPath $keyFile -Value $issuedByOther.publicKey -Encoding ASCII
  $issuedByOther.approval | ConvertTo-Json -Compress -Depth 4 | Set-Content -LiteralPath $approvalFile -Encoding ASCII
  $approval=@{OperationApprovalFile=$approvalFile;OperationApprovalKeyFile=$keyFile;
    OperationApprovalOwnerPublicKeySha256=$issuedByOther.pin;OperationApprovalLedgerDir=(Join-Path $approvalRoot 'ledger');OperationSourceSha=('c'*40)}
  & $signer -StageDir $stage -UseCurrentUserCertificate -PreserveSignedEngine -ExpectedSignerThumbprint $pin -ExpectedStageProofSha256 $proofHash -ExpectedSignedEngineSha256 $engineHash @approval
  foreach ($target in @($engine,$updater,$exe)) {
    $sig = Get-AuthenticodeSignature -LiteralPath $target
    if ($sig.Status -ne 'Valid' -or $null -eq $sig.SignerCertificate -or $sig.SignerCertificate.Thumbprint -cne $pin) {
      throw 'WINDOWS_LOCAL_SIGN_POSITIVE_INVALID'
    }
  }
  if ((Get-FileHash -LiteralPath $engine -Algorithm SHA256).Hash.ToLowerInvariant() -cne $engineHash) { throw 'WINDOWS_LOCAL_SIGN_POSITIVE_ENGINE_CHANGED' }
  if ((Get-FileHash -LiteralPath $data -Algorithm SHA256).Hash -cne $dataHash) { throw 'WINDOWS_LOCAL_SIGN_POSITIVE_DATA_CHANGED' }
  if ((Get-FileHash -LiteralPath $proofPath -Algorithm SHA256).Hash.ToLowerInvariant() -cne $proofHash) { throw 'WINDOWS_LOCAL_SIGN_POSITIVE_PROOF_CHANGED' }
  Write-Host 'WINDOWS_SIGNING_OWNER_DISTINCT_SID_APPROVAL_USED=PASS'
  Write-Host 'WINDOWS_LOCAL_SIGN_POSITIVE=PASS'

  # Read the actual signature and CurrentUser certificate through the production
  # preflight, not a synthetic classification. The disposable fixture is the
  # only certificate used; no inspected payload is executed.
  $preflight = Join-Path (Split-Path $signer -Parent) 'inspect-windows-release-signing.ps1'
  $unsignedCandidate = Join-Path $root 'unsigned-candidate.ps1'
  Set-Content -LiteralPath $unsignedCandidate -Value "# unsigned CI fixture" -Encoding UTF8
  # Alter only one known source byte of a copy; retain its signature block.
  $tamperedCandidate = Join-Path $root 'tampered-candidate.ps1'
  $tamperedBytes = [IO.File]::ReadAllBytes($engine)
  $sourceOffset = -1
  for ($i=0; $i -lt [Math]::Min(16,$tamperedBytes.Length); $i++) {
    if ($tamperedBytes[$i] -eq [byte]0x57) { $sourceOffset=$i; break }
  }
  if ($sourceOffset -lt 0) { throw 'WINDOWS_SIGNING_PREFLIGHT_NATIVE_TAMPER_FIXTURE_INVALID' }
  $tamperedBytes[$sourceOffset]=[byte]0x58
  [IO.File]::WriteAllBytes($tamperedCandidate,$tamperedBytes)
  if ((Get-AuthenticodeSignature -LiteralPath $tamperedCandidate).Status -ne 'HashMismatch') {
    throw 'WINDOWS_SIGNING_PREFLIGHT_NATIVE_TAMPER_NOT_PROVEN'
  }
  $beforePreflight = @($exe,$engine,$unsignedCandidate,$tamperedCandidate | ForEach-Object {
    (Get-FileHash -LiteralPath $_ -Algorithm SHA256).Hash
  }) -join ';'
  $receipt = & $preflight -InstalledExe $exe -CandidateEngine $engine | ConvertFrom-Json
  if ($receipt.schema -cne 'mel.windows-release-signing-preflight.v1' -or
      $receipt.state -cne 'installed_publisher_verified' -or
      $receipt.observed_installed_publisher -cne $pin -or
      $receipt.observed_installed_sha256 -cne (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant() -or
      $receipt.observed_candidate_sha256 -cne $engineHash -or
      $receipt.candidate_signature -cne 'same_publisher_verified' -or
      $receipt.current_user_signing_key -cne 'matching_key_present_not_exercised' -or
      $receipt.signing_attempted -ne $false -or $receipt.approval_granted -ne $false -or
      $receipt.trust_changed -ne $false -or $receipt.installation_attempted -ne $false) {
    throw 'WINDOWS_SIGNING_PREFLIGHT_NATIVE_POSITIVE_FAILED'
  }
  $receipt = & $preflight -InstalledExe $exe -CandidateEngine $unsignedCandidate | ConvertFrom-Json
  if ($receipt.state -cne 'installed_publisher_verified' -or
      $receipt.candidate_signature -cne 'signature_unverified' -or
      $receipt.observed_candidate_sha256 -cne (Get-FileHash -LiteralPath $unsignedCandidate -Algorithm SHA256).Hash.ToLowerInvariant() -or
      $receipt.signing_attempted -ne $false) {
    throw 'WINDOWS_SIGNING_PREFLIGHT_NATIVE_UNSIGNED_ACCEPTED'
  }
  $receipt = & $preflight -InstalledExe $exe | ConvertFrom-Json
  if ($receipt.candidate_signature -cne 'not_requested' -or
      $null -ne $receipt.observed_candidate_sha256 -or
      $receipt.current_user_signing_key -cne 'matching_key_present_not_exercised') {
    throw 'WINDOWS_SIGNING_PREFLIGHT_NATIVE_NO_CANDIDATE_FAILED'
  }
  $receipt = & $preflight -InstalledExe $exe -CandidateEngine $tamperedCandidate | ConvertFrom-Json
  if ($receipt.state -cne 'installed_publisher_verified' -or
      $receipt.candidate_signature -cne 'signature_unverified' -or
      $receipt.observed_candidate_sha256 -cne (Get-FileHash -LiteralPath $tamperedCandidate -Algorithm SHA256).Hash.ToLowerInvariant() -or
      $receipt.signing_attempted -isnot [bool] -or $receipt.signing_attempted -or
      $receipt.approval_granted -isnot [bool] -or $receipt.approval_granted -or
      $receipt.trust_changed -isnot [bool] -or $receipt.trust_changed -or
      $receipt.installation_attempted -isnot [bool] -or $receipt.installation_attempted) {
    throw 'WINDOWS_SIGNING_PREFLIGHT_NATIVE_TAMPER_ACCEPTED'
  }
  # Identical bytes behind a junction must not count as local path evidence.
  $preflightJunction = Join-Path $root 'preflight-stage-junction'
  New-Item -ItemType Junction -Path $preflightJunction -Target $stage | Out-Null
  try {
    foreach ($case in @(
      @{installed=(Join-Path $preflightJunction 'MEL-Companion.exe');candidate=$engine},
      @{installed=$exe;candidate=(Join-Path $preflightJunction 'MEL-Computer-Companion.ps1')}
    )) {
      $caught = $null
      try { & $preflight -InstalledExe $case.installed -CandidateEngine $case.candidate | Out-Null } catch { $caught=$_.Exception.Message }
      if ($caught -cne 'SIGNING_PREFLIGHT_INVALID_FILE') { throw "WINDOWS_SIGNING_PREFLIGHT_NATIVE_JUNCTION_ACCEPTED:$caught" }
    }
  } finally { [IO.Directory]::Delete($preflightJunction) }
  $afterPreflight = @($exe,$engine,$unsignedCandidate,$tamperedCandidate | ForEach-Object {
    (Get-FileHash -LiteralPath $_ -Algorithm SHA256).Hash
  }) -join ';'
  if ($beforePreflight -cne $afterPreflight) { throw 'WINDOWS_SIGNING_PREFLIGHT_NATIVE_INPUT_CHANGED' }
  Write-Host 'WINDOWS_SIGNING_PREFLIGHT_NATIVE=PASS'


  # Exercise the actual delivery chain in a separate disposable workspace.
  # Neither the original CI staging directory nor its uploaded artefact is changed.
  $originalStage = (Get-Item -LiteralPath $FixtureExe).Directory
  $originalProof = Join-Path $originalStage.Parent.FullName 'external-signing-stage.json'
  $releaseProof = Get-Content -Raw -LiteralPath $originalProof | ConvertFrom-Json
  $releaseVersion = [string]$releaseProof.version
  $releaseSha = [string]$releaseProof.source_sha
  if ($releaseVersion -cnotmatch '^[0-9]+\.[0-9]+\.[0-9]+$' -or $releaseSha -cnotmatch '^[0-9a-f]{40}$') {
    throw 'WINDOWS_LOCAL_SIGN_CHAIN_PROVENANCE_INVALID'
  }
  $chainRoot = Join-Path $root 'chain'
  $chainScripts = Join-Path $chainRoot 'scripts'
  $chainStageRoot = Join-Path $chainRoot '.windows-release'
  $chainStage = Join-Path $chainStageRoot "MEL-Windows-$releaseVersion"
  $chainProof = Join-Path $chainStageRoot 'external-signing-stage.json'
  New-Item -ItemType Directory -Path $chainScripts,$chainStage -Force | Out-Null
  $originalFiles = @(Get-ChildItem -LiteralPath $originalStage.FullName -Force)
  if ($originalFiles.Count -ne @($releaseProof.files).Count) { throw 'WINDOWS_LOCAL_SIGN_CHAIN_INVENTORY_INVALID' }
  foreach ($file in $originalFiles) {
    if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      throw 'WINDOWS_LOCAL_SIGN_CHAIN_INVENTORY_INVALID'
    }
    Copy-Item -LiteralPath $file.FullName -Destination $chainStage
  }
  Copy-Item -LiteralPath $originalProof -Destination $chainProof
  $chainProofHash = (Get-FileHash -LiteralPath $originalProof -Algorithm SHA256).Hash.ToLowerInvariant()
  foreach ($name in @('build-windows-release.ps1','verify-windows-release.ps1')) {
    Copy-Item -LiteralPath (Join-Path (Split-Path $signer -Parent) $name) -Destination $chainScripts
  }
  $chainEngine = Join-Path $chainStage 'MEL-Computer-Companion.ps1'
  $unsignedBytes = [IO.File]::ReadAllBytes($chainEngine)
  $unsignedHash = (Get-FileHash -LiteralPath $chainEngine -Algorithm SHA256).Hash.ToLowerInvariant()
  # A junction in a staging ancestor must be rejected before the signing key
  # is used, even if the redirected files and approved hashes are identical.
  $junction = Join-Path $root 'chain-junction'
  New-Item -ItemType Junction -Path $junction -Target $chainRoot | Out-Null
  try {
    $aliasedStage = Join-Path (Join-Path $junction '.windows-release') "MEL-Windows-$releaseVersion"
    $caught = $null
    try { & $signer -StageDir $aliasedStage -UseCurrentUserCertificate -EngineOnly -InstalledExe $exe -ExpectedSignerThumbprint $pin -ExpectedStageProofSha256 $chainProofHash } catch { $caught=$_.Exception.Message }
    if ($caught -cne 'WINDOWS_SIGN_LOCAL_PATH_INVALID' -or
        (Get-FileHash -LiteralPath $chainEngine -Algorithm SHA256).Hash.ToLowerInvariant() -cne $unsignedHash) {
      throw "WINDOWS_LOCAL_SIGN_ENGINE_JUNCTION_ACCEPTED:$caught"
    }
  } finally { [IO.Directory]::Delete($junction) }
  # A hard link can share an external file's bytes without a reparse point.
  # The exact approved engine hash is insufficient to permit in-place signing.
  $externalEngine = Join-Path $root 'external-engine-hardlink-fixture.ps1'
  Copy-Item -LiteralPath $chainEngine -Destination $externalEngine
  Remove-Item -LiteralPath $chainEngine -ErrorAction Stop
  try {
    New-Item -ItemType HardLink -Path $chainEngine -Target $externalEngine -ErrorAction Stop | Out-Null
    $caught = $null
    try { & $signer -StageDir $chainStage -UseCurrentUserCertificate -EngineOnly -InstalledExe $exe -ExpectedSignerThumbprint $pin -ExpectedStageProofSha256 $chainProofHash } catch { $caught=$_.Exception.Message }
    if ($caught -cne 'WINDOWS_SIGN_LOCAL_TARGET_LINK_UNSAFE' -or
        (Get-FileHash -LiteralPath $externalEngine -Algorithm SHA256).Hash.ToLowerInvariant() -cne $unsignedHash -or
        (Get-AuthenticodeSignature -LiteralPath $externalEngine).Status -ne 'NotSigned') {
      throw "WINDOWS_LOCAL_SIGN_ENGINE_HARDLINK_ACCEPTED:$caught"
    }
  } finally {
    if (Test-Path -LiteralPath $chainEngine) { Remove-Item -LiteralPath $chainEngine -ErrorAction Stop }
    Copy-Item -LiteralPath $externalEngine -Destination $chainEngine
  }
  Write-Host 'WINDOWS_LOCAL_SIGN_ENGINE_HARDLINK_REFUSED=PASS'
  # Inventory mismatch must fail before invoking the signing key.
  $otherRecord = @($releaseProof.files | Where-Object { $_.name -ceq 'Update-MEL-Computer-Companion.ps1' })[0]
  $otherFile = Join-Path $chainStage $otherRecord.name
  $otherBytes = [IO.File]::ReadAllBytes($otherFile)
  try {
    [IO.File]::AppendAllText($otherFile, [Environment]::NewLine + '# CI inventory mismatch')
    $caught = $null
    try { & $signer -StageDir $chainStage -UseCurrentUserCertificate -EngineOnly -InstalledExe $exe -ExpectedSignerThumbprint $pin -ExpectedStageProofSha256 $chainProofHash } catch { $caught=$_.Exception.Message }
    if ($caught -cne ('WINDOWS_SIGN_LOCAL_INPUT_CHANGED:' + $otherRecord.name) -or
        (Get-FileHash -LiteralPath $chainEngine -Algorithm SHA256).Hash.ToLowerInvariant() -cne $unsignedHash) {
      throw "WINDOWS_LOCAL_SIGN_ENGINE_OTHER_FILE_MISMATCH_ACCEPTED:$caught"
    }
  } finally { [IO.File]::WriteAllBytes($otherFile,$otherBytes) }
  $unexpected = Join-Path $chainStage 'unexpected-ci-file.txt'
  try {
    [IO.File]::WriteAllText($unexpected,'unexpected inventory entry')
    $caught = $null
    try { & $signer -StageDir $chainStage -UseCurrentUserCertificate -EngineOnly -InstalledExe $exe -ExpectedSignerThumbprint $pin -ExpectedStageProofSha256 $chainProofHash } catch { $caught=$_.Exception.Message }
    if ($caught -cne 'WINDOWS_SIGN_LOCAL_INVENTORY_INVALID' -or
        (Get-FileHash -LiteralPath $chainEngine -Algorithm SHA256).Hash.ToLowerInvariant() -cne $unsignedHash) {
      throw "WINDOWS_LOCAL_SIGN_ENGINE_EXTRA_FILE_ACCEPTED:$caught"
    }
  } finally { Remove-Item -LiteralPath $unexpected -ErrorAction Stop }
  # Exercise the actual first-signature mode instead of signing directly.
  foreach ($case in @(
    @{pin=('0' * 40);proof=$chainProofHash;error='WINDOWS_SIGN_LOCAL_INSTALLED_PUBLISHER_MISMATCH'},
    @{pin=$pin;proof=('0' * 64);error='WINDOWS_SIGN_LOCAL_PROOF_MISMATCH'},
    @{pin=$pin;proof=($chainProofHash + [char]10);error='WINDOWS_SIGN_LOCAL_DIGESTS_REQUIRED'},
    @{pin=($pin + [char]10);proof=$chainProofHash;error='WINDOWS_SIGN_EXPECTED_SIGNER_REQUIRED'}
  )) {
    $caught = $null
    try { & $signer -StageDir $chainStage -UseCurrentUserCertificate -EngineOnly -InstalledExe $exe -ExpectedSignerThumbprint $case.pin -ExpectedStageProofSha256 $case.proof } catch { $caught=$_.Exception.Message }
    if ($caught -cne $case.error -or (Get-FileHash -LiteralPath $chainEngine -Algorithm SHA256).Hash.ToLowerInvariant() -cne $unsignedHash) {
      throw "WINDOWS_LOCAL_SIGN_ENGINE_FIRST_NEGATIVE_FAILED:$caught"
    }
  }
  $approval = New-FixtureApproval $chainProofHash $pin 'ENGINE_ONLY' '' $releaseSha
  & $signer -StageDir $chainStage -UseCurrentUserCertificate -EngineOnly -InstalledExe $exe -ExpectedSignerThumbprint $pin -ExpectedStageProofSha256 $chainProofHash @approval
  $sig = Get-AuthenticodeSignature -LiteralPath $chainEngine
  if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Thumbprint -cne $pin) { throw 'WINDOWS_LOCAL_SIGN_CHAIN_ENGINE_INVALID' }
  foreach ($record in @($releaseProof.files)) {
    if ($record.name -ceq 'MEL-Computer-Companion.ps1') { continue }
    if ((Get-FileHash -LiteralPath (Join-Path $chainStage $record.name) -Algorithm SHA256).Hash.ToLowerInvariant() -cne $record.sha256) {
      throw 'WINDOWS_LOCAL_SIGN_ENGINE_FIRST_OTHER_FILE_CHANGED'
    }
  }
  # A second first-sign request must refuse the already signed engine without
  # changing the signed bytes or the approved external manifest.
  $firstSignedHash = (Get-FileHash -LiteralPath $chainEngine -Algorithm SHA256).Hash
  $caught = $null
  try { & $signer -StageDir $chainStage -UseCurrentUserCertificate -EngineOnly -InstalledExe $exe -ExpectedSignerThumbprint $pin -ExpectedStageProofSha256 $chainProofHash } catch { $caught=$_.Exception.Message }
  if ($caught -cne 'WINDOWS_SIGN_LOCAL_INPUT_CHANGED:MEL-Computer-Companion.ps1' -or
      (Get-FileHash -LiteralPath $chainEngine -Algorithm SHA256).Hash -cne $firstSignedHash -or
      (Get-FileHash -LiteralPath $chainProof -Algorithm SHA256).Hash.ToLowerInvariant() -cne $chainProofHash) {
    throw 'WINDOWS_LOCAL_SIGN_ENGINE_FIRST_RETRY_NOT_REFUSED'
  }
  Write-Host 'WINDOWS_LOCAL_SIGN_ENGINE_FIRST=PASS'
  $signedBytes = [IO.File]::ReadAllBytes($chainEngine)
  $sha256 = [Security.Cryptography.SHA256]::Create()
  try {
    if ($signedBytes.Length -le $unsignedBytes.Length -or
        [BitConverter]::ToString($sha256.ComputeHash($signedBytes,0,$unsignedBytes.Length)).Replace('-','').ToLowerInvariant() -cne $unsignedHash) {
      throw 'WINDOWS_LOCAL_SIGN_CHAIN_ENGINE_PREFIX_CHANGED'
    }
  } finally { $sha256.Dispose() }
  $chainEngineHash = (Get-FileHash -LiteralPath $chainEngine -Algorithm SHA256).Hash.ToLowerInvariant()
  $approval = New-FixtureApproval $chainProofHash $pin 'PRESERVE_SIGNED_ENGINE' $chainEngineHash $releaseSha
  & $signer -StageDir $chainStage -UseCurrentUserCertificate -PreserveSignedEngine -ExpectedSignerThumbprint $pin -ExpectedStageProofSha256 $chainProofHash -ExpectedSignedEngineSha256 $chainEngineHash @approval
  $chainOutput = Join-Path $chainRoot 'artifacts/windows'
  if (Test-Path -LiteralPath $chainOutput) { throw 'WINDOWS_LOCAL_SIGN_CHAIN_OUTPUT_ALREADY_EXISTS' }
  & (Join-Path $chainScripts 'build-windows-release.ps1') -Version $releaseVersion -SourceSha $releaseSha -FinalizeExternalSigning -ExpectedSignerThumbprint $pin
  $verifier = Join-Path $chainScripts 'verify-windows-release.ps1'
  $verified = @(& $verifier -PackageDir $chainOutput -Version $releaseVersion -SourceSha $releaseSha -ExpectedSignerThumbprint $pin -ExpectedSignedEngineSha256 $chainEngineHash)
  if ($verified -notcontains 'WINDOWS_RELEASE_SIGNED_READBACK_VERIFIED') { throw 'WINDOWS_LOCAL_SIGN_CHAIN_READBACK_MISSING' }
  foreach ($case in @(
    @{publisher=('0' * 40);engine=$chainEngineHash;error='WINDOWS_RELEASE_SIGNED_READBACK_SIGNATURE_INVALID:*'},
    @{publisher=$pin;engine=('0' * 64);error='WINDOWS_RELEASE_SIGNED_READBACK_ENGINE_MISMATCH'}
  )) {
    $caught = $null
    try { & $verifier -PackageDir $chainOutput -Version $releaseVersion -SourceSha $releaseSha -ExpectedSignerThumbprint $case.publisher -ExpectedSignedEngineSha256 $case.engine } catch { $caught = $_.Exception.Message }
    if ($caught -notlike $case.error) { throw "WINDOWS_LOCAL_SIGN_CHAIN_NEGATIVE_FAILED:$caught" }
  }
  foreach ($record in @($releaseProof.files)) {
    $original = Join-Path $originalStage.FullName $record.name
    if ((Get-FileHash -LiteralPath $original -Algorithm SHA256).Hash.ToLowerInvariant() -cne $record.sha256) {
      throw 'WINDOWS_LOCAL_SIGN_CHAIN_ORIGINAL_CHANGED'
    }
  }
  if ((Get-FileHash -LiteralPath $originalProof -Algorithm SHA256).Hash.ToLowerInvariant() -cne $chainProofHash) { throw 'WINDOWS_LOCAL_SIGN_CHAIN_ORIGINAL_PROOF_CHANGED' }
  Write-Host 'WINDOWS_LOCAL_SIGN_FULL_CHAIN=PASS'
  # Exercise the separate rotation mode on another disposable copy, using an
  # old valid signed host and a distinct new fixture certificate.
  $rotationRoot=Join-Path $root 'rotation'
  $rotationStage=Join-Path $rotationRoot 'stage'
  New-Item -ItemType Directory -Path $rotationStage -Force | Out-Null
  foreach ($file in $originalFiles) { Copy-Item -LiteralPath $file.FullName -Destination $rotationStage }
  Copy-Item -LiteralPath $originalProof -Destination (Join-Path $rotationRoot 'external-signing-stage.json')
  $rotationEngine=Join-Path $rotationStage 'MEL-Computer-Companion.ps1'
  $rotationBefore=(Get-FileHash -LiteralPath $rotationEngine).Hash
  $rotationCert=New-SelfSignedCertificate -Type CodeSigningCert -Subject ('CN=MEL rotation fixture '+[Guid]::NewGuid().ToString('N')) -CertStoreLocation 'Cert:\CurrentUser\My' -Provider 'Microsoft Software Key Storage Provider' -KeyAlgorithm RSA -KeyExportPolicy NonExportable -HashAlgorithm SHA256 -NotAfter ([DateTime]::Now.AddHours(2))
  foreach ($store in $trust) { $store.Add($rotationCert) }
  $newPin=$rotationCert.Thumbprint.ToUpperInvariant()
  $oldHash=(Get-FileHash -LiteralPath $exe).Hash.ToLowerInvariant()
  $mod=([Uri](Join-Path (Split-Path $signer -Parent) 'ci/windows-signing-approval.mjs')).AbsoluteUri
  $reviewHash=& node --input-type=module -e "import {publisherRotationFingerprint} from '$mod';console.log(publisherRotationFingerprint({previousSignerThumbprint:'$pin',previousHostSha256:'$oldHash',signerThumbprint:'$newPin',artifactSha256:'$chainProofHash',sourceSha:'$releaseSha'}))"
  if ($LASTEXITCODE -ne 0 -or $reviewHash -cnotmatch '\A[0-9a-f]{64}\z') { throw 'WINDOWS_SIGN_ROTATION_FIXTURE_DIGEST_FAILED' }
  $rotArgs=@{StageDir=$rotationStage;UseCurrentUserCertificate=$true;EngineOnly=$true;RotatePublisher=$true;InstalledExe=$exe;ExpectedSignerThumbprint=$newPin;ExpectedStageProofSha256=$chainProofHash;PreviousSignerThumbprint=$pin;ExpectedPreviousHostSha256=$oldHash}
  foreach ($case in @(
    @{field='PreviousSignerThumbprint';value=('0'*40);error='WINDOWS_SIGN_ROTATION_PREVIOUS_PUBLISHER_MISMATCH'},
    @{field='ExpectedPreviousHostSha256';value=('0'*64);error='WINDOWS_SIGN_ROTATION_PREVIOUS_HASH_MISMATCH'}
  )) {
    $bad=$rotArgs.Clone();$bad[$case.field]=$case.value
    $caught=$null;try { & $signer @bad } catch { $caught=$_.Exception.Message }
    if ($caught -cne $case.error -or (Get-FileHash -LiteralPath $rotationEngine).Hash -cne $rotationBefore) { throw "WINDOWS_SIGN_ROTATION_NEGATIVE_FAILED:$caught" }
  }
  $normalApproval=New-FixtureApproval $chainProofHash $newPin 'ENGINE_ONLY' '' $releaseSha
  $caught=$null;try { & $signer @rotArgs @normalApproval } catch { $caught=$_.Exception.Message }
  if ($caught -cne 'WINDOWS_SIGN_OPERATION_APPROVAL_REFUSED' -or (Get-FileHash -LiteralPath $rotationEngine).Hash -cne $rotationBefore) { throw "WINDOWS_SIGN_ROTATION_NORMAL_APPROVAL_ACCEPTED:$caught" }
  $rotApproval=New-FixtureApproval $chainProofHash $newPin 'ROTATE_ENGINE_ONLY' '' $releaseSha 600000 $reviewHash
  & $signer @rotArgs @rotApproval
  $rotSig=Get-AuthenticodeSignature -LiteralPath $rotationEngine
  if ($rotSig.Status -ne 'Valid' -or $rotSig.SignerCertificate.Thumbprint -cne $newPin -or (Get-FileHash -LiteralPath $exe).Hash.ToLowerInvariant() -cne $oldHash) { throw 'WINDOWS_SIGN_ROTATION_ENGINE_INVALID' }
  Write-Host 'WINDOWS_SIGN_ROTATION_ENGINE_ONLY=PASS'


} finally {
  foreach ($store in $trust) {
    try { if ($null -ne $rotationCert) { $store.Remove($rotationCert) }; if ($null -ne $cert) { $store.Remove($cert) } } finally { $store.Close() }
  }
  if ($null -ne $rotationCert) {
    $rotationPin=$rotationCert.Thumbprint
    $rotationCert.Dispose()
    Remove-Item -LiteralPath "Cert:\CurrentUser\My\$rotationPin" -DeleteKey -ErrorAction Stop
  }
  if ($null -ne $cert) {
    $pin = $cert.Thumbprint
    $cert.Dispose()
    Remove-Item -LiteralPath "Cert:\CurrentUser\My\$pin" -DeleteKey -ErrorAction Stop
  }
  if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
  if (Test-Path -LiteralPath $approvalRoot) { Remove-Item -LiteralPath $approvalRoot -Recurse -Force }
}
