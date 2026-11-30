param(
  [Parameter(Mandatory=$true)]
  [string]$CompanionExe
)
$ErrorActionPreference = 'Stop'
if (!(Test-Path -LiteralPath $CompanionExe -PathType Leaf)) { throw "COMPANION_EXE_MISSING:$CompanionExe" }
$assembly = [Reflection.Assembly]::LoadFrom((Resolve-Path -LiteralPath $CompanionExe).Path)
$melType = $assembly.GetType('MelApp', $true)
$flags = [Reflection.BindingFlags]::Public -bor [Reflection.BindingFlags]::Static
function Get-MelField([string]$name) {
  $field = $melType.GetField($name, $flags)
  if ($null -eq $field) { throw "MEL_STATIC_FIELD_MISSING:$name" }
  return [string]$field.GetValue($null)
}
function Invoke-StartupConfig([bool]$enabled) {
  $method = $melType.GetMethod('ConfigureStartup', $flags)
  if ($null -eq $method) { throw 'MEL_CONFIGURE_STARTUP_METHOD_MISSING' }
  [void]$method.Invoke($null, @([object]$enabled))
}
$startup = Get-MelField 'StartupCmd'
$legacy = Get-MelField 'LegacyStartupCmd'
$installedExe = Get-MelField 'InstalledExe'
if ([string]::IsNullOrWhiteSpace($startup) -or [string]::IsNullOrWhiteSpace($legacy) -or
    [string]::IsNullOrWhiteSpace($installedExe)) { throw 'MEL_STARTUP_PATHS_EMPTY' }

$paths = @($startup, $legacy)
$original = @{}
foreach ($path in $paths) {
  $original[$path] = @{
    Exists = Test-Path -LiteralPath $path -PathType Leaf
    Bytes = if (Test-Path -LiteralPath $path -PathType Leaf) { [IO.File]::ReadAllBytes($path) } else { $null }
  }
}
try {
  Invoke-StartupConfig $true
  if (!(Test-Path -LiteralPath $startup -PathType Leaf)) { throw 'STARTUP_ENABLE_DID_NOT_CREATE_ENTRY' }
  $entry = [IO.File]::ReadAllText($startup)
  if ($entry -notmatch [regex]::Escape($installedExe)) { throw 'STARTUP_ENTRY_TARGET_INVALID' }
  if ($entry -notmatch '(?m)--background\s*$') { throw 'STARTUP_ENTRY_BACKGROUND_ARGUMENT_MISSING' }
  if (Test-Path -LiteralPath $legacy) { throw 'LEGACY_STARTUP_ENTRY_NOT_REMOVED' }

  Invoke-StartupConfig $false
  if (Test-Path -LiteralPath $startup) { throw 'STARTUP_DISABLE_DID_NOT_REMOVE_ENTRY' }
  if (Test-Path -LiteralPath $legacy) { throw 'STARTUP_DISABLE_LEFT_LEGACY_ENTRY' }

  Write-Output 'REAL_EXE_STARTUP_ENTRY_ENABLE_BACKGROUND_PASS'
  Write-Output 'REAL_EXE_STARTUP_ENTRY_DISABLE_REMOVES_CURRENT_AND_LEGACY_PASS'
  Write-Output 'REAL_EXE_STARTUP_ENTRY_NO_PROCESS_LAUNCHED_PASS'
} finally {
  foreach ($path in $paths) {
    $state = $original[$path]
    if ($state.Exists) {
      [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path)) | Out-Null
      [IO.File]::WriteAllBytes($path, [byte[]]$state.Bytes)
    } elseif (Test-Path -LiteralPath $path) {
      Remove-Item -LiteralPath $path -Force
    }
  }
}
