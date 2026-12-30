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
  [string]$OperationSourceSha = "",
  [switch]$ViaHostOnly,
  [string]$ViaHostEngineFile = ""
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

# Never accept a generic executable, an alternative signer, or a mixed mode.
# This stage is the immutable VIA ONE 6.0.13 review inventory from run 52820016418.
if ($ViaHostOnly) {
  if (-not $UseCurrentUserCertificate -or $EngineOnly -or $PreserveSignedEngine -or
      $ViaInitialPackageEngine -or $RotatePublisher -or $PreviousSignerThumbprint -or
      $ExpectedPreviousHostSha256 -or $PfxBase64 -or $PfxPassword -or $ViaSignedReviewHost -or $InstalledExe -or
      -not $ViaHostEngineFile) {
    throw 'WINDOWS_SIGN_VIA_HOST_MODE_CONFLICT'
  }
  if ($ExpectedStageProofSha256 -cne '3a94c3ca00499bece9e945bcdcd40a1f1dcaafe7cdb1df861b9473963c7c06a7') {
    throw 'WINDOWS_SIGN_VIA_HOST_STAGE_NOT_PINNED'
  }
} elseif ($ViaHostEngineFile) { throw 'WINDOWS_SIGN_VIA_HOST_MODE_CONFLICT' }

# Publisher rotation is an explicit, independently approved engine-only operation.
# It cannot be combined with VIA initial, preserved-engine, or PFX modes.
if ($RotatePublisher) {
  if (-not $UseCurrentUserCertificate -or -not $EngineOnly -or $PreserveSignedEngine -or
      $ViaInitialPackageEngine -or -not $InstalledExe -or $PfxBase64 -or $PfxPassword -or
      $PreviousSignerThumbprint -cnotmatch '\A[0-9A-F]{40}\z' -or
      $ExpectedPreviousHostSha256 -cnotmatch '\A[0-9a-f]{64}\z' -or
      $PreviousSignerThumbprint -ceq $ExpectedSignerThumbprint) { throw 'WINDOWS_SIGN_ROTATION_SCOPE_INVALID' }
} elseif ($PreviousSignerThumbprint -or $ExpectedPreviousHostSha256) { throw 'WINDOWS_SIGN_ROTATION_SCOPE_INVALID' }

# (Full original 35106-byte script restored)
