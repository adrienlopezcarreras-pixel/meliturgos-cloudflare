# Isolated Windows fixture only; no installed Companion or production store.
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '../../scripts/companion-historical-evidence-copy.ps1')
$root=Join-Path ([IO.Path]::GetTempPath()) ('via-historical-fixture-'+[Guid]::NewGuid().ToString('N'))
$dest=Join-Path $root 'historical-reconciliation-evidence'
$source=Join-Path $root 'result-fixture.bin.quarantine-00000000000000000000000000000001'
$bytes=[byte[]](0..255)
$command='00000000-0000-0000-0000-000000000001'
function Assert-True([bool]$Value,[string]$Name) {
  if (-not $Value) { throw "FAILED:$Name" }
  Write-Host "PASS $Name"
}
function Expect-Failure([scriptblock]$Operation,[string]$Name) {
  $failed=$false
  try { & $Operation | Out-Null } catch { $failed=$true }
  Assert-True $failed $Name
}
try {
  [void][IO.Directory]::CreateDirectory($dest)
  [IO.File]::WriteAllBytes($source,$bytes)
  $hash=(Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant()
  $argsMap=@{Source=$source;EvidenceDirectory=$dest;ComputerId='fixture';CommandId=$command;ExpectedSha256=$hash;ExpectedLength=256}
  $bad=$argsMap.Clone(); $bad.ExpectedSha256=('f'*64)
  Expect-Failure { Copy-ViaHistoricalQuarantineEvidence @bad } 'wrong digest refused'
  Assert-True (@(Get-ChildItem -LiteralPath $dest -Force).Count -eq 0) 'no destination on bad digest'
  $bad=$argsMap.Clone(); $bad.ExpectedLength=255
  Expect-Failure { Copy-ViaHistoricalQuarantineEvidence @bad } 'wrong length refused'
  $bad=$argsMap.Clone(); $bad.ComputerId='other'
  Expect-Failure { Copy-ViaHistoricalQuarantineEvidence @bad } 'wrong device refused'
  $result=Copy-ViaHistoricalQuarantineEvidence @argsMap
  $copied=Join-Path $dest ($command+'.'+$hash+'.ciphertext')
  Assert-True ($result.state -ceq 'COPY_VERIFIED_ORIGINAL_RETAINED') 'verified copy'
  Assert-True (-not $result.reconciliation_authorized -and -not $result.replay_fence_installed) 'no authority'
  Assert-True ([IO.File]::Exists($source)) 'original retained'
  Assert-True ((Get-FileHash -LiteralPath $copied).Hash.ToLowerInvariant() -ceq $hash) 'copied hash'
  Expect-Failure { Copy-ViaHistoricalQuarantineEvidence @argsMap } 'existing destination refused'
  Assert-True ((Get-FileHash -LiteralPath $source).Hash.ToLowerInvariant() -ceq $hash) 'source unchanged'
  Assert-True ((Get-FileHash -LiteralPath $copied).Hash.ToLowerInvariant() -ceq $hash) 'destination unchanged'
} finally {
  # Only this random synthetic fixture directory is removed.
  if ([IO.Directory]::Exists($root)) { Remove-Item -LiteralPath $root -Recurse -Force }
}
