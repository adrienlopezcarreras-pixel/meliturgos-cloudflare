# Isolated Windows PowerShell 5.1 qualification of owner updater preflight.
# Fake executable bytes and identity; no real user config or process operations.
$ErrorActionPreference = 'Stop'
$root = Join-Path ([IO.Path]::GetTempPath()) ('mel-updater-preflight-' + [Guid]::NewGuid().ToString('N'))
$oldLocal = $env:LOCALAPPDATA
$source = Join-Path $PSScriptRoot '../../windows-companion/Update-MEL-Computer-Companion.ps1'
$required = @('MEL-PowerShell-Engine.psm1','MEL-PowerShell-Worker.ps1','Test-MEL-PowerShell-Engine.ps1')
function Read-Host { throw 'UNEXPECTED_OWNER_PROMPT' }
function Start-Process { throw 'UNEXPECTED_PROCESS_START' }
function Stop-Process { throw 'UNEXPECTED_PROCESS_STOP' }
function Get-CimInstance { throw 'UNEXPECTED_PROCESS_ENUMERATION' }
function Snapshot([string]$path) {
  return ((Get-ChildItem -LiteralPath $path -File -Recurse | Sort-Object FullName | ForEach-Object {
    $_.FullName + '|' + (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash
  }) -join "`n")
}
function Run-Case([string]$label,[string]$missing,[bool]$malformed,[string]$expected) {
  $caseRoot = Join-Path $root $label
  $env:LOCALAPPDATA = Join-Path $caseRoot 'local'
  $mel = Join-Path $env:LOCALAPPDATA 'MEL'
  $package = Join-Path $caseRoot 'package'
  New-Item -ItemType Directory -Path $mel,$package -Force | Out-Null
  $updater = Join-Path $package 'Update-MEL-Computer-Companion.ps1'
  Copy-Item -LiteralPath $source -Destination $updater
  Set-Content -LiteralPath (Join-Path $mel 'computer.json') -Value '{"computer_id":"fixture-only","token_protected":"fixture-not-a-token"}' -Encoding ASCII
  foreach ($dir in @($mel,$package)) {
    Set-Content -LiteralPath (Join-Path $dir 'MEL-Companion.exe') -Value 'not an executable' -Encoding ASCII
    Set-Content -LiteralPath (Join-Path $dir 'MEL-Computer-Companion.ps1') -Value '$Version = "1.5.32"' -Encoding ASCII
    foreach ($name in $required) {
      Set-Content -LiteralPath (Join-Path $dir $name) -Value '# fixture script' -Encoding ASCII
    }
  }
  if ($missing) { Remove-Item -LiteralPath (Join-Path $package $missing) }
  if ($malformed) { Set-Content -LiteralPath (Join-Path $package 'MEL-PowerShell-Engine.psm1') -Value 'function broken {' -Encoding ASCII }
  $before = Snapshot $caseRoot
  $failure = $null
  try { & $updater } catch { $failure = $_.Exception.Message }
  if ($expected) {
    if ($failure -ne $expected) { throw "PREFLIGHT_EXPECTED_ERROR:${label}:${failure}" }
  } elseif ($null -ne $failure) { throw "PREFLIGHT_UNEXPECTED_ERROR:${label}:${failure}" }
  if ((Snapshot $caseRoot) -cne $before) { throw "PREFLIGHT_CHANGED_FILES:$label" }
  Write-Host "PASS $label"
}
try {
  foreach ($name in $required) {
    Run-Case ('missing-' + $name) $name $false "COMPANION_PACKAGE_ENGINE_BUNDLE_INCOMPLETE:$name"
  }
  Run-Case 'malformed-module' '' $true 'COMPANION_PACKAGE_SCRIPT_INVALID:MEL-PowerShell-Engine.psm1'
  Run-Case 'identical-complete-bundle' '' $false ''
  Write-Host 'WINDOWS_COMPANION_UPDATER_PREFLIGHT=5/5'
} finally {
  $env:LOCALAPPDATA = $oldLocal
  if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
}
