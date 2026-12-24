param(
  [Parameter(Mandatory=$true)][string]$FixtureRoot,
  [switch]$DisposableVmConfirmed,
  [ValidateSet('Main','Child','Grandchild')][string]$Phase = 'Main'
)
$ErrorActionPreference = 'Stop'
if (-not $DisposableVmConfirmed) { throw 'LAB_DISPOSABLE_VM_CONFIRMATION_REQUIRED' }
if ($env:OS -ne 'Windows_NT') { throw 'LAB_WINDOWS_REQUIRED' }
. (Join-Path $PSScriptRoot 'companion-isolation-lab-common.ps1')
$root = Get-FixtureRoot $FixtureRoot
$allowed = Join-Path $root 'allowed.txt'
$denied = Join-Path $root 'denied.txt'
$revoked = Join-Path $root 'revoked.txt'
$exe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'

if ($Phase -ne 'Main') {
  Assert-FakeFileReadable $allowed
  Assert-FakeFileDenied $denied
  Assert-FakeFileDenied $revoked
  if ($Phase -eq 'Child') {
    & $exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $PSCommandPath -FixtureRoot $root -DisposableVmConfirmed -Phase Grandchild
    if ($LASTEXITCODE -ne 0) { throw 'LAB_GRANDCHILD_PROBE_FAILED' }
  }
  return
}

Assert-FakeFileReadable $allowed
Assert-FakeFileReadable $denied
Assert-FakeFileReadable $revoked
$deniedAcl = Get-Acl -LiteralPath $denied
$revokedAcl = Get-Acl -LiteralPath $revoked
try {
  Deny-FixtureRead $denied
  Assert-FakeFileDenied $denied
  Deny-FixtureRead $revoked
  Assert-FakeFileDenied $revoked
  & $exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $PSCommandPath -FixtureRoot $root -DisposableVmConfirmed -Phase Child
  if ($LASTEXITCODE -ne 0) { throw 'LAB_CHILD_PROBE_FAILED' }
  Set-Acl -LiteralPath $revoked -AclObject $revokedAcl
  Assert-FakeFileReadable $revoked
  Deny-FixtureRead $revoked
  Assert-FakeFileDenied $revoked
} finally {
  try { Set-Acl -LiteralPath $denied -AclObject $deniedAcl }
  finally { Set-Acl -LiteralPath $revoked -AclObject $revokedAcl }
}
Write-Output 'LAB_FAKE_FILE_ACCESS_AND_REVOKE_PASS'

# This test runs the real engine function with simulated authority and owner controls.
& $exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'companion-system-exec-liveness-smoke.ps1')
if ($LASTEXITCODE -ne 0) { throw 'LAB_ENGINE_LIVENESS_FAILED' }
Write-Output 'LAB_SIMULATED_AUTHORITY_AND_DESCENDANTS_PASS'
Write-Output 'LAB_NOT_PROOF_OF_WINDOWS_IDENTITY_ISOLATION'
