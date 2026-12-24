param(
  [Parameter(Mandatory=$true)][string]$FixtureRoot,
  [switch]$DisposableVmConfirmed
)
$ErrorActionPreference = 'Stop'
if (-not $DisposableVmConfirmed) { throw 'LAB_DISPOSABLE_VM_CONFIRMATION_REQUIRED' }
if ($env:OS -ne 'Windows_NT') { throw 'LAB_WINDOWS_REQUIRED' }
. (Join-Path $PSScriptRoot 'companion-isolation-lab-common.ps1')
$root = Get-FixtureRoot $FixtureRoot
foreach ($name in @('allowed.txt', 'denied.txt', 'revoked.txt', 'marker.json')) {
  $path = Join-Path $root $name
  if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force -ErrorAction Stop }
}
Remove-Item -LiteralPath $root -ErrorAction Stop
Write-Output 'LAB_CLEANUP_PASS'
