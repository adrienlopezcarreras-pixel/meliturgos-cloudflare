# Owner-attended native Companion upgrade. The native executable embeds and supervises
# the PowerShell engine; updating only the .ps1 is not a complete upgrade.
$ErrorActionPreference = 'Stop'
$melDir = Join-Path $env:LOCALAPPDATA 'MEL'
$configPath = Join-Path $melDir 'computer.json'
$installedExe = Join-Path $melDir 'MEL-Companion.exe'
$installedEngine = Join-Path $melDir 'MEL-Computer-Companion.ps1'
$packageExe = Join-Path $PSScriptRoot 'MEL-Companion.exe'
$packageEngine = Join-Path $PSScriptRoot 'MEL-Computer-Companion.ps1'
if (!(Test-Path -LiteralPath $configPath -PathType Leaf)) { throw 'COMPANION_NOT_PAIRED' }
foreach ($path in @($installedExe,$packageExe,$packageEngine)) {
  if (!(Test-Path -LiteralPath $path -PathType Leaf)) { throw "COMPANION_NATIVE_UPDATE_FILE_MISSING:$path" }
}
$config = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
if ([string]::IsNullOrWhiteSpace([string]$config.computer_id) -or [string]::IsNullOrWhiteSpace([string]$config.token_protected)) {
  throw 'COMPANION_EXISTING_IDENTITY_INVALID'
}
$tokens = $null; $errors = $null
[void][System.Management.Automation.Language.Parser]::ParseFile($packageEngine,[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw 'COMPANION_PACKAGE_POWERSHELL_INVALID' }
$previousHash = (Get-FileHash -LiteralPath $installedExe -Algorithm SHA256).Hash
$newHash = (Get-FileHash -LiteralPath $packageExe -Algorithm SHA256).Hash
$expectedEngineHash = (Get-FileHash -LiteralPath $packageEngine -Algorithm SHA256).Hash
$engineCurrent = (Test-Path -LiteralPath $installedEngine -PathType Leaf) -and
  ((Get-FileHash -LiteralPath $installedEngine -Algorithm SHA256).Hash -eq $expectedEngineHash)
# Validate support files before prompting, but do not modify the PC yet.
# This list includes the local MCP launcher and optional tools that the native
# app expects beside its installed executable. Missing optional files are skipped.
$supportFiles = @(
  'MEL-Android-WiFi-Pairing.ps1',
  'MEL-Local-AI-Benchmark.ps1',
  'MEL-Waveshare-Flash.ps1',
  'MEL-MINI-USB-Preflight.ps1',
  'MEL-MINI-USB-Backup.ps1',
  'local_readonly_preflight.py',
  'inspect_partitions.py',
  'inspect_ota_state.py',
  'inspect_image.py',
  'MEL-Grand-Nettoyage.ps1',
  'MEL-Nettoyage-GitHub.ps1',
  'MEL-Restaurer-Branches.ps1',
  'MEL-Sauvegarde-Locale-D1.ps1',
  'mel-companion-mcp.mjs',
  'Start-MEL-Companion-MCP.ps1',
  'MEL-Companion-MCP-README.md'
)
$supportUpdates = @()
foreach ($name in $supportFiles) {
  $from = Join-Path $PSScriptRoot $name
  $to = Join-Path $melDir $name
  if (!(Test-Path -LiteralPath $from -PathType Leaf)) { continue }
  if ([IO.Path]::GetExtension($name) -eq '.ps1') {
    $parseErrors = $null
    [void][System.Management.Automation.Language.Parser]::ParseFile($from,[ref]$null,[ref]$parseErrors)
    if ($parseErrors.Count) { throw "COMPANION_PACKAGE_SCRIPT_INVALID:$name" }
  }
  if (!(Test-Path -LiteralPath $to -PathType Leaf) -or
      (Get-FileHash -LiteralPath $to -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $from -Algorithm SHA256).Hash) {
    $supportUpdates += $name
  }
}
$nativeUpdateNeeded = ($previousHash -ne $newHash -or !$engineCurrent)
if (!$nativeUpdateNeeded -and $supportUpdates.Count -eq 0) {
  Write-Host 'Application native, moteur et scripts deja a jour. Appairage conserve.'
  return
}
Write-Host "PC existant : $($config.computer_id)"
Write-Host 'Cette operation conserve computer.json et ne modifie aucun fichier avant confirmation.'
$approval = Read-Host 'Confirmer la mise a jour native et des scripts ? Tapez METTRE_A_JOUR'
if ($approval -cne 'METTRE_A_JOUR') { throw 'COMPANION_UPDATE_NOT_APPROVED' }
$supportUpdated = 0
foreach ($name in $supportUpdates) {
  $from = Join-Path $PSScriptRoot $name
  $to = Join-Path $melDir $name
  $stagedSupport = $to + '.new'
  Copy-Item -LiteralPath $from -Destination $stagedSupport -Force
  if ((Get-FileHash -LiteralPath $stagedSupport -Algorithm SHA256).Hash -ne
      (Get-FileHash -LiteralPath $from -Algorithm SHA256).Hash) {
    Remove-Item -LiteralPath $stagedSupport -Force -ErrorAction SilentlyContinue
    throw "COMPANION_SUPPORT_STAGING_HASH_MISMATCH:$name"
  }
  Move-Item -LiteralPath $stagedSupport -Destination $to -Force
  $supportUpdated++
}
if ($supportUpdated) { Write-Host "Ressources locales mises a jour : $supportUpdated." }
if (!$nativeUpdateNeeded) {
  Write-Host 'Ressources mises a jour. Application native, moteur et appairage conserves.'
  return
}
Write-Host 'La mise a jour native redemarre MEL Companion.'
$backupExe = Join-Path $melDir 'MEL-Companion.exe.previous'
$backupEngine = Join-Path $melDir 'MEL-Computer-Companion.ps1.previous'
Copy-Item -LiteralPath $installedExe -Destination $backupExe -Force
if (Test-Path -LiteralPath $installedEngine) {
  Copy-Item -LiteralPath $installedEngine -Destination $backupEngine -Force
}
# Stop and replace only the local installed Companion and its supervised engine.
# Keep the whole shutdown/replacement/startup sequence inside the rollback boundary.
# Never stop arbitrary user PowerShell or other desktop applications.
$exePath = [IO.Path]::GetFullPath($installedExe)
$started = $null
$stagedExe = $installedExe + '.new'
try {
  $native = @(Get-CimInstance Win32_Process -Filter "Name = 'MEL-Companion.exe'" |
    Where-Object { $_.ExecutablePath -and [string]::Equals([string]$_.ExecutablePath,$exePath,[StringComparison]::OrdinalIgnoreCase) })
  foreach ($process in $native) { Stop-Process -Id $process.ProcessId -Force -ErrorAction Stop }
  foreach ($process in $native) { try { Wait-Process -Id $process.ProcessId -Timeout 10 -ErrorAction SilentlyContinue } catch {} }
  $nativeStillRunning = @(Get-CimInstance Win32_Process -Filter "Name = 'MEL-Companion.exe'" |
    Where-Object { $_.ExecutablePath -and [string]::Equals([string]$_.ExecutablePath,$exePath,[StringComparison]::OrdinalIgnoreCase) })
  if ($nativeStillRunning.Count) { throw 'COMPANION_NATIVE_STOP_UNCONFIRMED' }
  $escapedEngine = [regex]::Escape($installedEngine)
  $engines = @(Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" |
    Where-Object { $_.ProcessId -ne $PID -and [string]$_.CommandLine -match $escapedEngine -and [string]$_.CommandLine -match '(?i)(?:^|\s)-Run(?:\s|$)' })
  foreach ($process in $engines) { Stop-Process -Id $process.ProcessId -Force -ErrorAction Stop }
  foreach ($process in $engines) { try { Wait-Process -Id $process.ProcessId -Timeout 10 -ErrorAction SilentlyContinue } catch {} }
  $engineStillRunning = @(Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" |
    Where-Object { $_.ProcessId -ne $PID -and [string]$_.CommandLine -match $escapedEngine -and [string]$_.CommandLine -match '(?i)(?:^|\s)-Run(?:\s|$)' })
  if ($engineStillRunning.Count) { throw 'COMPANION_ENGINE_STOP_UNCONFIRMED' }
  # Stage beside the installed target so replacement stays on the same volume.
  # The package copy is never launched: the running app must live in %LOCALAPPDATA%\\MEL
  # and must keep working after the extracted ZIP folder is deleted.
  Copy-Item -LiteralPath $packageExe -Destination $stagedExe -Force
  if ((Get-FileHash -LiteralPath $stagedExe -Algorithm SHA256).Hash -ne $newHash) {
    throw 'COMPANION_NATIVE_STAGING_HASH_MISMATCH'
  }
  [System.IO.File]::Replace($stagedExe,$installedExe,$null)
  # Start the installed copy, which embeds and installs the matching PowerShell engine.
  $started = Start-Process -FilePath $installedExe -PassThru
  Start-Sleep -Seconds 4
  $started.Refresh()
  if ($started.HasExited) { throw "COMPANION_NATIVE_UPGRADE_EXITED:$($started.ExitCode)" }
  $running = Get-CimInstance Win32_Process -Filter "ProcessId = $($started.Id)"
  if (!$running -or ![string]::Equals([string]$running.ExecutablePath,[IO.Path]::GetFullPath($installedExe),[StringComparison]::OrdinalIgnoreCase)) {
    throw 'COMPANION_NATIVE_RUNNING_FROM_NON_INSTALLED_PATH'
  }
  if (!(Test-Path -LiteralPath $installedExe -PathType Leaf) -or
      (Get-FileHash -LiteralPath $installedExe -Algorithm SHA256).Hash -ne $newHash) {
    throw 'COMPANION_NATIVE_INSTALL_HASH_MISMATCH'
  }
  # F5/F6 require that the installed engine matches the native binary's embedded
  # engine. An EXE-only hash is not proof that the actual command runner upgraded.
  $expectedEngineHash = (Get-FileHash -LiteralPath $packageEngine -Algorithm SHA256).Hash
  if (!(Test-Path -LiteralPath $installedEngine -PathType Leaf) -or
      (Get-FileHash -LiteralPath $installedEngine -Algorithm SHA256).Hash -ne $expectedEngineHash) {
    throw 'COMPANION_EMBEDDED_ENGINE_INSTALL_HASH_MISMATCH'
  }
  if (Test-Path -LiteralPath $stagedExe) { Remove-Item -LiteralPath $stagedExe -Force }
  Write-Host 'Companion natif mis a jour dans le dossier MEL installe et demarre depuis cet emplacement.'
} catch {
  # The new packaged process may still hold the installed EXE open. Stop it
  # before restoring, and retain the original failure even if rollback fails.
  $upgradeError = $_
  try {
    if ($null -ne $started -and -not $started.HasExited) {
      Stop-Process -Id $started.Id -Force -ErrorAction Stop
      $started.WaitForExit(5000) | Out-Null
    }
    $newInstalled = @(Get-CimInstance Win32_Process -Filter "Name = 'MEL-Companion.exe'" |
      Where-Object { $_.ExecutablePath -and [string]::Equals([string]$_.ExecutablePath,$exePath,[StringComparison]::OrdinalIgnoreCase) })
    foreach ($process in $newInstalled) { Stop-Process -Id $process.ProcessId -Force -ErrorAction Stop }
  } catch { Write-Warning "COMPANION_ROLLBACK_PROCESS_STOP_FAILED:$($_.Exception.Message)" }
  # Restore installed native binary and script before restarting the previous UI.
  if (Test-Path -LiteralPath $stagedExe) { Remove-Item -LiteralPath $stagedExe -Force }
  Copy-Item -LiteralPath $backupExe -Destination $installedExe -Force
  if (Test-Path -LiteralPath $backupEngine -PathType Leaf) {
    Copy-Item -LiteralPath $backupEngine -Destination $installedEngine -Force
  }
  Start-Process -FilePath $installedExe | Out-Null
  throw $upgradeError
}
