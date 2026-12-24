param([switch]$DisposableVmConfirmed)
$ErrorActionPreference = 'Stop'
if (-not $DisposableVmConfirmed) { throw 'LAB_DISPOSABLE_VM_CONFIRMATION_REQUIRED' }
$prepare = Join-Path $PSScriptRoot 'companion-isolation-lab-prepare.ps1'
$qualify = Join-Path $PSScriptRoot 'companion-isolation-lab-qualify.ps1'
$cleanup = Join-Path $PSScriptRoot 'companion-isolation-lab-cleanup.ps1'

$rejected = $false
try { & $prepare | Out-Null } catch { $rejected = $_.Exception.Message -like '*LAB_DISPOSABLE_VM_CONFIRMATION_REQUIRED*' }
if (-not $rejected) { throw 'LAB_TEST_CONFIRMATION_NOT_REQUIRED' }
$root = & $prepare -DisposableVmConfirmed
try {
  & $qualify -FixtureRoot $root -DisposableVmConfirmed
  $markerPath = Join-Path $root 'marker.json'
  $marker = [IO.File]::ReadAllText($markerPath)
  try {
    [IO.File]::WriteAllText($markerPath, '{"version":0}')
    $rejected = $false
    try { & $cleanup -FixtureRoot $root -DisposableVmConfirmed | Out-Null }
    catch { $rejected = $_.Exception.Message -like '*LAB_MARKER_MISMATCH*' }
    if (-not $rejected -or -not (Test-Path -LiteralPath (Join-Path $root 'allowed.txt'))) {
      throw 'LAB_TEST_INVALID_MARKER_NOT_REJECTED'
    }
  } finally {
    [IO.File]::WriteAllText($markerPath, $marker)
  }
  $unexpected = Join-Path $root 'unexpected.txt'
  [IO.File]::WriteAllText($unexpected, 'fixture')
  $rejected = $false
  try { & $cleanup -FixtureRoot $root -DisposableVmConfirmed | Out-Null }
  catch { $rejected = $_.Exception.Message -like '*LAB_UNEXPECTED_ENTRY*' }
  if (-not $rejected -or -not (Test-Path -LiteralPath $unexpected) -or
      -not (Test-Path -LiteralPath (Join-Path $root 'marker.json'))) {
    throw 'LAB_TEST_UNEXPECTED_ENTRY_NOT_PRESERVED'
  }
  Remove-Item -LiteralPath $unexpected -ErrorAction Stop
  & $cleanup -FixtureRoot $root -DisposableVmConfirmed
  if (Test-Path -LiteralPath $root) { throw 'LAB_TEST_CLEANUP_FAILED' }
} finally {
  if (Test-Path -LiteralPath $root) {
    & $cleanup -FixtureRoot $root -DisposableVmConfirmed
  }
}
$rejected = $false
try { & $cleanup -FixtureRoot ([IO.Path]::GetTempPath()) -DisposableVmConfirmed | Out-Null }
catch { $rejected = $_.Exception.Message -like '*LAB_ROOT_OUTSIDE_TEMP*' }
if (-not $rejected) { throw 'LAB_TEST_OUTSIDE_ROOT_NOT_REJECTED' }
Write-Output 'LAB_TESTS_PASS'
