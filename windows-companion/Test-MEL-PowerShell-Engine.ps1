[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$module = Join-Path $PSScriptRoot 'MEL-PowerShell-Engine.psm1'
$worker = Join-Path $PSScriptRoot 'MEL-PowerShell-Worker.ps1'
if (!(Test-Path -LiteralPath $module -PathType Leaf) -or !(Test-Path -LiteralPath $worker -PathType Leaf)) {
  [Console]::Error.WriteLine('MEL_POWERSHELL_ENGINE_BUNDLE_INCOMPLETE')
  exit 10
}
try {
  Import-Module -Name $module -Force -ErrorAction Stop
  $probe = Invoke-MelPowerShellTask -Operation version -TimeoutMilliseconds 10000
  if ($probe.status -ne 'SUCCEEDED' -or $probe.result.ok -ne $true) {
    [Console]::Error.WriteLine('MEL_POWERSHELL_ENGINE_PROBE_FAILED:' + $probe.error_code)
    exit 20
  }
  [Console]::Out.WriteLine('MEL_POWERSHELL_ENGINE_OK;VERSION=' + $probe.result.data.powershell_version + ';DURATION_MS=' + $probe.duration_ms)
  exit 0
} catch {
  [Console]::Error.WriteLine('MEL_POWERSHELL_ENGINE_TEST_FAILED:' + $_.Exception.GetType().Name)
  exit 30
}
