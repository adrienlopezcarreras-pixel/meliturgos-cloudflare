param(
  [Parameter(Mandatory=$true)][string]$StageDir,
  [string]$PfxBase64,
  [string]$PfxPassword,
  [switch]$UseCurrentUserCertificate,
  [string]$ExpectedStageProofSha256 = "",
  [string]$ExpectedSignedEngineSha256 = "",
  [string]$ExpectedSignerThumbprint = "",
  [string]$InstalledExe = "",
  [switch]$EngineOnly,
  [switch]$PreserveSignedEngine,
  [switch]$ViaInitialPackageEngine,
  [switch]$RotatePublisher,
  [string]$PreviousSignerThumbprint = "",
  [string]$ExpectedPreviousHostSha256 = "",
  [string]$ViaSignedReviewHost = "",
  [string]$ViaIndependentApproval = "",
  [string]$ExpectedViaApprovalSha256 = "",
  [string]$OperationApprovalFile = "",
  [string]$OperationApprovalKeyFile = "",
  [string]$OperationApprovalOwnerPublicKeySha256 = "",
  [string]$OperationApprovalLedgerDir = "",
  [string]$OperationSourceSha = ""
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

# Publisher rotation is an explicit, independently approved engine-only operation.
# It cannot be combined with VIA initial, preserved-engine, or PFX modes.
if ($RotatePublisher) {
  if (-not $UseCurrentUserCertificate -or -not $EngineOnly -or $PreserveSignedEngine -or
      $ViaInitialPackageEngine -or -not $InstalledExe -or $PfxBase64 -or $PfxPassword -or
      $PreviousSignerThumbprint -cnotmatch '\A[0-9A-F]{40}\z' -or
      $ExpectedPreviousHostSha256 -cnotmatch '\A[0-9a-f]{64}\z' -or
      $PreviousSignerThumbprint -ceq $ExpectedSignerThumbprint) { throw 'WINDOWS_SIGN_ROTATION_SCOPE_INVALID' }
} elseif ($PreviousSignerThumbprint -or $ExpectedPreviousHostSha256) { throw 'WINDOWS_SIGN_ROTATION_SCOPE_INVALID' }

# Initial VIA package is a separate, local-key-only contract. Do not treat
# a reviewed candidate as an already installed executable in EngineOnly.
if ($ViaInitialPackageEngine) {
  if (-not $UseCurrentUserCertificate -or -not $EngineOnly -or $PreserveSignedEngine -or
      $InstalledExe -or $PfxBase64 -or $PfxPassword -or
      [string]::IsNullOrWhiteSpace($ViaSignedReviewHost) -or
      [string]::IsNullOrWhiteSpace($ViaIndependentApproval) -or
      $ExpectedViaApprovalSha256 -cnotmatch '\A[0-9a-f]{64}\z') {
    throw 'WINDOWS_SIGN_VIA_INITIAL_MODE_CONFLICT'
  }
} elseif ($ViaSignedReviewHost -or $ViaIndependentApproval -or $ExpectedViaApprovalSha256) {
  throw 'WINDOWS_SIGN_VIA_INITIAL_MODE_CONFLICT'
}
if (-not (Test-Path -LiteralPath $StageDir -PathType Container)) { throw "WINDOWS_SIGN_STAGE_MISSING" }
if ($UseCurrentUserCertificate) {
  if ($PfxBase64 -or $PfxPassword -or ([bool]$PreserveSignedEngine -eq [bool]$EngineOnly)) { throw 'WINDOWS_SIGN_LOCAL_MODE_CONFLICT' }
  if ($ExpectedStageProofSha256 -cnotmatch '\A[0-9a-f]{64}\z') { throw 'WINDOWS_SIGN_LOCAL_DIGESTS_REQUIRED' }
  if ($EngineOnly) {
    if ($ExpectedSignedEngineSha256 -or (-not $ViaInitialPackageEngine -and [string]::IsNullOrWhiteSpace($InstalledExe))) { throw 'WINDOWS_SIGN_LOCAL_ENGINE_INPUT_REQUIRED' }
  } elseif ($ExpectedSignedEngineSha256 -cnotmatch '\A[0-9a-f]{64}\z') {
    throw 'WINDOWS_SIGN_LOCAL_DIGESTS_REQUIRED'
  } elseif ($InstalledExe) { throw 'WINDOWS_SIGN_LOCAL_MODE_CONFLICT' }
} else {
  if ($ExpectedStageProofSha256 -or $ExpectedSignedEngineSha256 -or $InstalledExe) { throw 'WINDOWS_SIGN_LOCAL_MODE_CONFLICT' }
  if ([string]::IsNullOrWhiteSpace($PfxBase64)) { throw "WINDOWS_SIGN_PFX_MISSING" }
  if ([string]::IsNullOrWhiteSpace($PfxPassword)) { throw "WINDOWS_SIGN_PASSWORD_MISSING" }
}
if ($ExpectedSignerThumbprint -cnotmatch '\A[0-9A-F]{40}\z') { throw 'WINDOWS_SIGN_EXPECTED_SIGNER_REQUIRED' }
# Local signing requires fixed-disk paths, not network shares, alternate
# data streams or an ancestor junction which redirects the approved staging.
function Assert-LocalSigningPath([IO.FileSystemInfo]$Item) {
  $full = $Item.FullName
  if ($full -notmatch '\A[A-Za-z]:\\' -or $full.Substring(2).Contains(':')) {
    throw 'WINDOWS_SIGN_LOCAL_PATH_INVALID'
  }
  $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($full))
  if ($drive.DriveType -ne [IO.DriveType]::Fixed) { throw 'WINDOWS_SIGN_LOCAL_PATH_INVALID' }
  $node = $Item
  while ($null -ne $node) {
    if (($node.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'WINDOWS_SIGN_LOCAL_PATH_INVALID' }
    $node = if ($node -is [IO.FileInfo]) { $node.Directory } else { $node.Parent }
  }
}
# A hard link is not a reparse point. Signing such a file in place could
# also modify a file outside the isolated, approved staging directory.
function Assert-LocalSigningTarget([string]$Path) {
  $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
  if ($item -isnot [IO.FileInfo]) { throw 'WINDOWS_SIGN_TARGET_INVALID' }
  Assert-LocalSigningPath $item
  $linkType = $item.PSObject.Properties['LinkType']
  if ($null -eq $linkType -or -not [string]::IsNullOrEmpty([string]$linkType.Value)) {
    throw 'WINDOWS_SIGN_LOCAL_TARGET_LINK_UNSAFE'
  }
}
$stage = Get-Item -LiteralPath $StageDir -Force
if ($UseCurrentUserCertificate) { Assert-LocalSigningPath $stage }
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
  if ($UseCurrentUserCertificate) { Assert-LocalSigningTarget $file.FullName }
  if (($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or $file.Length -le 0) {
    throw 'WINDOWS_SIGN_TARGET_INVALID'
  }
}

# The local key may only sign an independently pinned external preparation.
# Check every input before invoking Authenticode; the preserved engine has its own pin.
if ($UseCurrentUserCertificate) {
  if (($stage.Parent.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'WINDOWS_SIGN_STAGE_INVALID' }
  $proofFile = Get-Item -LiteralPath (Join-Path $stage.Parent.FullName 'external-signing-stage.json') -Force
  if ($proofFile.PSIsContainer -or ($proofFile.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      $proofFile.Length -gt 1MB) { throw 'WINDOWS_SIGN_LOCAL_PROOF_MISMATCH' }
  # Hash and parse the exact same bytes, through one read-only handle which
  # denies write/delete sharing. Never reopen the approved manifest by path.
  $proofStream = [IO.File]::Open($proofFile.FullName,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
  try {
    if ($proofStream.Length -le 0 -or $proofStream.Length -gt 1MB -or
        (Get-FileHash -InputStream $proofStream -Algorithm SHA256).Hash.ToLowerInvariant() -cne $ExpectedStageProofSha256) {
      throw 'WINDOWS_SIGN_LOCAL_PROOF_MISMATCH'
    }
    $proofStream.Position = 0
    $proofReader = [IO.StreamReader]::new($proofStream,[Text.UTF8Encoding]::new($false,$true),$true,4096,$true)
    try { $proof = $proofReader.ReadToEnd() | ConvertFrom-Json }
    finally { $proofReader.Dispose() }
  } finally { $proofStream.Dispose() }
  $records = [System.Collections.Generic.Dictionary[string,string]]::new([StringComparer]::Ordinal)
  $aliases = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  foreach ($record in @($proof.files)) {
    if ($record.name -isnot [string] -or [string]::IsNullOrWhiteSpace($record.name) -or
        $record.name -cne [IO.Path]::GetFileName($record.name) -or
        $record.sha256 -isnot [string] -or $record.sha256 -cnotmatch '\A[0-9a-f]{64}\z' -or
        -not $aliases.Add($record.name)) { throw 'WINDOWS_SIGN_LOCAL_INVENTORY_INVALID' }
    $records.Add($record.name, $record.sha256)
  }
  if (-not $records.ContainsKey($engineName)) { throw 'WINDOWS_SIGN_LOCAL_INVENTORY_INVALID' }
  $originalEngineHash = $records[$engineName]
  # Retain exact approved inventory for first-signature readback.
  $approvedInventory = [System.Collections.Generic.Dictionary[string,string]]::new($records,[StringComparer]::Ordinal)
  $actual = @(Get-ChildItem -LiteralPath $stage.FullName -Force)
  if ($actual.Count -ne $records.Count -or $records.Count -eq 0) { throw 'WINDOWS_SIGN_LOCAL_INVENTORY_INVALID' }
  foreach ($file in $actual) {
    if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        -not $records.ContainsKey($file.Name)) { throw 'WINDOWS_SIGN_LOCAL_INVENTORY_INVALID' }
    $expected = if ($PreserveSignedEngine -and $file.Name -ceq $engineName) { $ExpectedSignedEngineSha256 } else { $records[$file.Name] }
    if ((Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant() -cne $expected) {
      throw "WINDOWS_SIGN_LOCAL_INPUT_CHANGED:$($file.Name)"
    }
    [void]$records.Remove($file.Name)
  }
  if ($records.Count -ne 0) { throw 'WINDOWS_SIGN_LOCAL_INVENTORY_INVALID' }
}

$unsignedEngineBytes = $null
$unsignedEngineHash = $null
if ($UseCurrentUserCertificate -and $EngineOnly) {
  if ($ViaInitialPackageEngine) {
    # Extra, independently pinned approval for the exact staged engine and
    # already signed review host. The manifest generated by a build alone
    # is intentionally insufficient; all review assertions are mandatory.
    if ($proof.schema -cne 'mel.max2.integrated-engine.review.v1' -or
        $proof.variant -cne 'VIA ONE' -or $proof.version -cne '1.5.50' -or
        $proof.max2_contract -cne 'v3' -or $approvedInventory.Count -ne 1) {
      throw 'WINDOWS_SIGN_VIA_INITIAL_WRONG_VARIANT'
    }
    Assert-LocalSigningTarget $ViaIndependentApproval
    $approvalFile = Get-Item -LiteralPath $ViaIndependentApproval -Force
    if ($approvalFile.Directory.FullName -ieq $stage.FullName) { throw 'WINDOWS_SIGN_VIA_APPROVAL_LOCATION' }
    $approvalLock = [IO.File]::Open($approvalFile.FullName,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
    try {
      if ($approvalLock.Length -le 0 -or $approvalLock.Length -gt 1MB -or
          (Get-FileHash -InputStream $approvalLock -Algorithm SHA256).Hash.ToLowerInvariant() -cne $ExpectedViaApprovalSha256) {
        throw 'WINDOWS_SIGN_VIA_APPROVAL_HASH'
      }
      $approvalLock.Position = 0
      $reader = [IO.StreamReader]::new($approvalLock,[Text.UTF8Encoding]::new($false,$true),$true,4096,$true)
      try { $viaApproval = $reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
    } finally { $approvalLock.Dispose() }
    if ($viaApproval.schema -cne 'via.one.initial-package-signing-approval.v1' -or
        $viaApproval.via_version -cne '6.0.12' -or
        $viaApproval.engine_sha256 -cne $originalEngineHash -or
        $viaApproval.stage_manifest_sha256 -cne $ExpectedStageProofSha256 -or
        $viaApproval.signer_thumbprint -cne $ExpectedSignerThumbprint -or
        $viaApproval.signed_review_host_sha256 -cnotmatch '\A[0-9a-f]{64}\z' -or
        $viaApproval.independent_security_approved -isnot [bool] -or -not $viaApproval.independent_security_approved -or
        $viaApproval.source_provenance_approved -isnot [bool] -or -not $viaApproval.source_provenance_approved -or
        $viaApproval.no_replay_approved -isnot [bool] -or -not $viaApproval.no_replay_approved -or
        [string]::IsNullOrWhiteSpace([string]$viaApproval.review_reference)) {
      throw 'WINDOWS_SIGN_VIA_APPROVAL_INCOMPLETE'
    }
    function Assert-ViaInitialReviewHost {
      Assert-LocalSigningTarget $ViaSignedReviewHost
      $reviewHost = Get-Item -LiteralPath $ViaSignedReviewHost -Force
      if ($reviewHost.Extension -ine '.exe' -or $reviewHost.Directory.FullName -ieq $stage.FullName) {
        throw 'WINDOWS_SIGN_VIA_REVIEW_HOST_INVALID'
      }
      $hostLock = [IO.File]::Open($reviewHost.FullName,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
      try {
        if ((Get-FileHash -InputStream $hostLock -Algorithm SHA256).Hash.ToLowerInvariant() -cne $viaApproval.signed_review_host_sha256) {
          throw 'WINDOWS_SIGN_VIA_REVIEW_HOST_HASH'
        }
        $hostSig = Get-AuthenticodeSignature -LiteralPath $reviewHost.FullName
        if ($hostSig.Status -ne 'Valid' -or $null -eq $hostSig.SignerCertificate -or
            $hostSig.SignerCertificate.Thumbprint.ToUpperInvariant() -cne $ExpectedSignerThumbprint) {
          throw 'WINDOWS_SIGN_VIA_REVIEW_HOST_PUBLISHER'
        }
      } finally { $hostLock.Dispose() }
    }
    Assert-ViaInitialReviewHost
  } elseif ($RotatePublisher) {
    function Assert-RotationPreviousHost {
      Assert-LocalSigningTarget $InstalledExe
      $oldHost = Get-Item -LiteralPath $InstalledExe -Force
      if ($oldHost.Extension -ine '.exe' -or $oldHost.Directory.FullName -ieq $stage.FullName) {
        throw 'WINDOWS_SIGN_ROTATION_PREVIOUS_HOST_INVALID'
      }
      $oldLock = [IO.File]::Open($oldHost.FullName,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
      try {
        if ((Get-FileHash -InputStream $oldLock -Algorithm SHA256).Hash.ToLowerInvariant() -cne $ExpectedPreviousHostSha256) {
          throw 'WINDOWS_SIGN_ROTATION_PREVIOUS_HASH_MISMATCH'
        }
        $oldSignature = Get-AuthenticodeSignature -LiteralPath $oldHost.FullName
        if ($oldSignature.Status -ne 'Valid' -or $null -eq $oldSignature.SignerCertificate -or
            $oldSignature.SignerCertificate.Thumbprint.ToUpperInvariant() -cne $PreviousSignerThumbprint) {
          throw 'WINDOWS_SIGN_ROTATION_PREVIOUS_PUBLISHER_MISMATCH'
        }
      } finally { $oldLock.Dispose() }
    }
    Assert-RotationPreviousHost
  } else {
  # Explicit pin supplied independently by the owner; an observed signer
  # alone is never authorization. The current installed publisher must match.
  $installed = Get-Item -LiteralPath $InstalledExe -Force
  if ($installed.PSIsContainer -or $installed.Extension -ine '.exe' -or
      ($installed.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      $installed.Directory.FullName -ieq $stage.FullName) { throw 'WINDOWS_SIGN_LOCAL_INSTALLED_EXE_INVALID' }
  Assert-LocalSigningPath $installed
  $installedSignature = Get-AuthenticodeSignature -LiteralPath $installed.FullName
  if ($installedSignature.Status -ne 'Valid' -or $null -eq $installedSignature.SignerCertificate -or
      $installedSignature.SignerCertificate.Thumbprint.ToUpperInvariant() -cne $ExpectedSignerThumbprint) {
    throw 'WINDOWS_SIGN_LOCAL_INSTALLED_PUBLISHER_MISMATCH'
  }
  }
  $engine = $targets[0]
  if ($engine.Length -gt 4MB -or (Get-AuthenticodeSignature -LiteralPath $engine.FullName).Status -ne 'NotSigned') {
    throw 'WINDOWS_SIGN_LOCAL_ENGINE_NOT_UNSIGNED'
  }
  $sourceStream = [IO.File]::Open($engine.FullName,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
  try {
    if ($sourceStream.Length -le 0 -or $sourceStream.Length -gt 4MB) { throw 'WINDOWS_SIGN_LOCAL_ENGINE_SOURCE_CHANGED' }
    $unsignedEngineBytes = [byte[]]::new([int]$sourceStream.Length)
    $read = 0
    while ($read -lt $unsignedEngineBytes.Length) {
      $count = $sourceStream.Read($unsignedEngineBytes,$read,$unsignedEngineBytes.Length-$read)
      if ($count -le 0) { throw 'WINDOWS_SIGN_LOCAL_ENGINE_SOURCE_CHANGED' }
      $read += $count
    }
    $sourceHash = [Security.Cryptography.SHA256]::Create()
    try { $unsignedEngineHash = [BitConverter]::ToString($sourceHash.ComputeHash($unsignedEngineBytes)).Replace('-','').ToLowerInvariant() }
    finally { $sourceHash.Dispose() }
  } finally { $sourceStream.Dispose() }
  if ($unsignedEngineHash -cne $originalEngineHash) { throw 'WINDOWS_SIGN_LOCAL_ENGINE_SOURCE_CHANGED' }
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
  if ($UseCurrentUserCertificate -and $engineHashBefore.ToLowerInvariant() -cne $ExpectedSignedEngineSha256) {
    throw 'WINDOWS_SIGN_LOCAL_PRESERVED_ENGINE_CHANGED'
  }
}

# No exportable key or PFX file on disk. UserKeySet is needed by Authenticode;
# do not request PersistKeySet. Dispose the certificate even on failure.
$cert = $null
$pfxBytes = $null
try {
  if ($UseCurrentUserCertificate) {
    $cert = Get-Item -LiteralPath "Cert:\CurrentUser\My\$ExpectedSignerThumbprint" -ErrorAction Stop
  } else {
    if ($PfxBase64.Length -gt 4MB) { throw 'WINDOWS_SIGN_PFX_LIMIT' }
    try {
      $pfxBytes = [Convert]::FromBase64String($PfxBase64)
      $cert = [Security.Cryptography.X509Certificates.X509Certificate2]::new(
        $pfxBytes, $PfxPassword,
        [Security.Cryptography.X509Certificates.X509KeyStorageFlags]::UserKeySet)
    } catch { throw 'WINDOWS_SIGN_PFX_IMPORT_FAILED' }
  }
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
  # Local key use requires one single-use approval bound to the stage proof, the
  # pinned signer and the source SHA, consumed atomically before the key is used.
  # There is no mode, switch or environment variable that skips this check.
  if ($UseCurrentUserCertificate) {
    if (-not $OperationApprovalFile -or -not $OperationApprovalKeyFile -or -not $OperationApprovalLedgerDir -or
        $OperationSourceSha -cnotmatch '\A[0-9a-f]{40}\z' -or
        $OperationApprovalOwnerPublicKeySha256 -cnotmatch '\A[0-9a-f]{64}\z') {
      throw 'WINDOWS_SIGN_OPERATION_APPROVAL_REQUIRED'
    }
    # For normal release staging, bind the owner-authorized source to the
    # already hashed manifest, not just another caller-supplied argument.
    if (-not $ViaInitialPackageEngine -and
        ($proof.PSObject.Properties.Name -cnotcontains 'source_sha' -or
         $proof.source_sha -cne $OperationSourceSha)) {
      throw 'WINDOWS_SIGN_OPERATION_APPROVAL_SOURCE_MISMATCH'
    }
    $gate = Join-Path $PSScriptRoot 'ci\windows-signing-gate.mjs'
    $operation = if ($RotatePublisher) { 'ROTATE_ENGINE_ONLY' } elseif ($ViaInitialPackageEngine) { 'VIA_INITIAL_ENGINE' } elseif ($EngineOnly) { 'ENGINE_ONLY' } else { 'PRESERVE_SIGNED_ENGINE' }
    $gateScope = @('--owner-public-key-sha256', $OperationApprovalOwnerPublicKeySha256, '--operation', $operation, '--receipt-format', 'validity-v1')
    if ($PreserveSignedEngine) { $gateScope += @('--signed-engine-sha256', $ExpectedSignedEngineSha256) }
    if ($ViaInitialPackageEngine) { $gateScope += @('--review-approval-sha256', $ExpectedViaApprovalSha256) }
    if ($RotatePublisher) {
      $gateScope += @('--previous-signer-thumbprint', $PreviousSignerThumbprint, '--previous-host-sha256', $ExpectedPreviousHostSha256)
    }
    try {
      $gateReceipt = & node $gate --approval $OperationApprovalFile --key-file $OperationApprovalKeyFile --ledger-dir $OperationApprovalLedgerDir `
        --artifact-sha256 $ExpectedStageProofSha256 --thumbprint $ExpectedSignerThumbprint --source-sha $OperationSourceSha @gateScope
      if ($LASTEXITCODE -ne 0 -or @($gateReceipt).Count -ne 1 -or
          -not ([string]$gateReceipt -cmatch '\A[0-9a-f]{64}\|([0-9]{1,15})\|([0-9]{1,15})\z')) {
        throw 'WINDOWS_SIGN_OPERATION_APPROVAL_REFUSED'
      }
      $approvalIssuedMs = [long]$Matches[1]
      $approvalExpiresMs = [long]$Matches[2]
      if ($approvalExpiresMs -le $approvalIssuedMs -or $approvalExpiresMs - $approvalIssuedMs -gt 600000) {
        throw 'WINDOWS_SIGN_OPERATION_APPROVAL_REFUSED'
      }
    } catch { throw 'WINDOWS_SIGN_OPERATION_APPROVAL_REFUSED' }
  }
  foreach ($file in $targets) {
    if ($PreserveSignedEngine -and $file.Name -ceq $engineName) { continue }
    if ($UseCurrentUserCertificate -and $EngineOnly) {
      # The staging directory must remain isolated; fail closed if the source
      # changes during certificate selection, before invoking the local key.
      if ((Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant() -cne $originalEngineHash -or
          (Get-AuthenticodeSignature -LiteralPath $file.FullName).Status -ne 'NotSigned') {
        throw 'WINDOWS_SIGN_LOCAL_ENGINE_SOURCE_CHANGED'
      }
    }
    if ($UseCurrentUserCertificate) {
      Assert-LocalSigningTarget $file.FullName
      # Check the approved bytes again for every target, not only EngineOnly.
      # This is an isolated staging contract, not a race-free path-based signer.
      if ((Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant() -cne $approvedInventory[$file.Name]) {
        throw "WINDOWS_SIGN_LOCAL_INPUT_CHANGED:$($file.Name)"
      }
      if ($PreserveSignedEngine) {
        Assert-LocalSigningTarget $engine.FullName
        if ((Get-FileHash -LiteralPath $engine.FullName -Algorithm SHA256).Hash.ToLowerInvariant() -cne $ExpectedSignedEngineSha256) {
          throw 'WINDOWS_SIGN_LOCAL_PRESERVED_ENGINE_CHANGED'
        }
      }
    }
    if ($ViaInitialPackageEngine) {
      Assert-ViaInitialReviewHost
      Assert-LocalSigningTarget $ViaIndependentApproval
      if ((Get-FileHash -LiteralPath $ViaIndependentApproval -Algorithm SHA256).Hash.ToLowerInvariant() -cne $ExpectedViaApprovalSha256) {
        throw 'WINDOWS_SIGN_VIA_APPROVAL_CHANGED'
      }
    }
    if ($RotatePublisher) { Assert-RotationPreviousHost }
    if ($UseCurrentUserCertificate) {
      # The gate burns the nonce, but does not extend the owner's deadline.
      # Check at every signature boundary, including after hashing/review.
      $signingNow = ([DateTimeOffset]::UtcNow).ToUnixTimeMilliseconds()
      if ($signingNow -lt $approvalIssuedMs -or $signingNow -ge $approvalExpiresMs) {
        throw 'WINDOWS_SIGN_OPERATION_APPROVAL_EXPIRED'
      }
    }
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
  if ($null -ne $unsignedEngineBytes) {
    $signedBytes = [IO.File]::ReadAllBytes($engine.FullName)
    $sha256 = [Security.Cryptography.SHA256]::Create()
    try {
      if ($signedBytes.Length -le $unsignedEngineBytes.Length -or
          [BitConverter]::ToString($sha256.ComputeHash($signedBytes,0,$unsignedEngineBytes.Length)).Replace('-','').ToLowerInvariant() -cne $unsignedEngineHash) {
        throw 'WINDOWS_SIGN_LOCAL_ENGINE_PREFIX_CHANGED'
      }
    } finally { $sha256.Dispose() }
    # Success also requires the staging inventory and external proof to remain
    # unchanged, apart from the one explicitly signed engine. No repair or
    # automatic retry is attempted on a failed readback.
    Assert-LocalSigningPath (Get-Item -LiteralPath $stage.FullName -Force)
    $readback = @(Get-ChildItem -LiteralPath $stage.FullName -Force)
    if ($readback.Count -ne $approvedInventory.Count) { throw 'WINDOWS_SIGN_LOCAL_POST_INVENTORY_CHANGED' }
    foreach ($item in $readback) {
      if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
          -not $approvedInventory.ContainsKey($item.Name)) { throw 'WINDOWS_SIGN_LOCAL_POST_INVENTORY_CHANGED' }
      if ($item.Name -cne $engineName -and
          (Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash.ToLowerInvariant() -cne $approvedInventory[$item.Name]) {
        throw 'WINDOWS_SIGN_LOCAL_POST_INVENTORY_CHANGED'
      }
    }
    $proofReadback = Get-Item -LiteralPath $proofFile.FullName -Force
    if ($proofReadback.PSIsContainer -or ($proofReadback.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $proofReadback.Length -le 0 -or $proofReadback.Length -gt 1MB -or
        (Get-FileHash -LiteralPath $proofReadback.FullName -Algorithm SHA256).Hash.ToLowerInvariant() -cne $ExpectedStageProofSha256) {
      throw 'WINDOWS_SIGN_LOCAL_POST_PROOF_CHANGED'
    }
  }
  if ($PreserveSignedEngine) {
    if ($UseCurrentUserCertificate) { Assert-LocalSigningTarget $engine.FullName }
    $finalEngineHash = (Get-FileHash -LiteralPath $engine.FullName -Algorithm SHA256).Hash
    if ($finalEngineHash -cne $engineHashBefore -or
        ($UseCurrentUserCertificate -and $finalEngineHash.ToLowerInvariant() -cne $ExpectedSignedEngineSha256)) {
      throw 'WINDOWS_SIGN_EMBEDDED_ENGINE_CHANGED'
    }
  }
}
finally {
  if ($null -ne $cert) { $cert.Dispose() }
  if ($null -ne $pfxBytes) { [Array]::Clear($pfxBytes,0,$pfxBytes.Length) }
}

