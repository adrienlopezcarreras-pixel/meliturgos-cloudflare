# File.Replace requires a genuine CLR null backup path on Windows PowerShell 5.1.
# Explicit backups are already made before replacement; NullString avoids empty-path coercion.
# Owner-attended native Companion upgrade. The native executable embeds and supervises
# the PowerShell engine; updating only the .ps1 is not a complete upgrade.
param([string]$ExpectedSignerThumbprint = '', [string]$ExpectedManifestSha256 = '')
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
# MEL-portrait.png is required by the WinForms face panel and is installed with this transaction.
# The native diagnostic engine is a mandatory, complete package bundle.
$requiredEngineFiles = @(
  'MEL-PowerShell-Engine.psm1',
  'MEL-PowerShell-Worker.ps1',
  'Test-MEL-PowerShell-Engine.ps1'
)
foreach ($name in $requiredEngineFiles) {
  if (!(Test-Path -LiteralPath (Join-Path $PSScriptRoot $name) -PathType Leaf)) {
    throw "COMPANION_PACKAGE_ENGINE_BUNDLE_INCOMPLETE:$name"
  }
}
$supportFiles = $requiredEngineFiles + @(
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
  'MEL-Companion-MCP-README.md',
  'MEL-portrait.png'
)
$supportUpdates = @()
foreach ($name in $supportFiles) {
  $from = Join-Path $PSScriptRoot $name
  $to = Join-Path $melDir $name
  if (!(Test-Path -LiteralPath $from -PathType Leaf)) { continue }
  if ([IO.Path]::GetExtension($name) -in @('.ps1','.psm1')) {
    $parseErrors = $null
    [void][System.Management.Automation.Language.Parser]::ParseFile($from,[ref]$null,[ref]$parseErrors)
    if ($parseErrors.Count) { throw "COMPANION_PACKAGE_SCRIPT_INVALID:$name" }
  }
  if (!(Test-Path -LiteralPath $to -PathType Leaf) -or
      (Get-FileHash -LiteralPath $to -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $from -Algorithm SHA256).Hash) {
    $supportUpdates += $name
  }
}
# Support files include executable scripts and must not be trusted merely
# because the native EXE is unchanged or their syntax parses. The manifest
# pin must be supplied through an independently trusted release channel.
$supportPins = @{}
if ($supportUpdates.Count -gt 0) {
  if ($ExpectedManifestSha256 -notmatch '^[0-9A-Fa-f]{64}
  $changed = New-Object System.Collections.Generic.List[object]
  try {
    foreach ($name in $names) {
      $from = Join-Path $PSScriptRoot $name
      $to = Join-Path $melDir $name
      $staged = $to + '.new'
      $backup = $to + '.previous'
      Assert-SupportBytes $from $name
      $hadOriginal = Test-Path -LiteralPath $to -PathType Leaf
      if ($hadOriginal) { Copy-Item -LiteralPath $to -Destination $backup -Force }
      Copy-Item -LiteralPath $from -Destination $staged -Force
      Assert-SupportBytes $staged $name
      if ($hadOriginal) { [System.IO.File]::Replace($staged,$to,[NullString]::Value) }
      else { Move-Item -LiteralPath $staged -Destination $to -Force }
      $changed.Add([pscustomobject]@{Path=$to;Backup=$backup;HadOriginal=$hadOriginal})
    }
  } catch {
    $supportError = $_
    for ($i=$changed.Count-1; $i -ge 0; $i--) {
      $entry = $changed[$i]
      try {
        if ($entry.HadOriginal -and (Test-Path -LiteralPath $entry.Backup -PathType Leaf)) {
          Copy-Item -LiteralPath $entry.Backup -Destination $entry.Path -Force
        } elseif (Test-Path -LiteralPath $entry.Path -PathType Leaf) {
          Remove-Item -LiteralPath $entry.Path -Force
        }
      } catch { Write-Warning "COMPANION_SUPPORT_ROLLBACK_FAILED:$($entry.Path)" }
    }
    foreach ($name in $names) {
      $staged = (Join-Path $melDir $name) + '.new'
      if (Test-Path -LiteralPath $staged) { Remove-Item -LiteralPath $staged -Force -ErrorAction SilentlyContinue }
    }
    throw $supportError
  }
  foreach ($entry in $changed) {
    if (Test-Path -LiteralPath $entry.Backup) { Remove-Item -LiteralPath $entry.Backup -Force -ErrorAction SilentlyContinue }
  }
  return $changed.Count
}

function Get-ValidPublisher([string]$Path) {
  $signature = Get-AuthenticodeSignature -LiteralPath $Path
  if ($signature.Status -ne 'Valid' -or $null -eq $signature.SignerCertificate -or
      [string]$signature.SignerCertificate.Thumbprint -notmatch '^[0-9A-Fa-f]{40}$') {
    throw 'COMPANION_NATIVE_PACKAGE_SIGNATURE_INVALID'
  }
  return $signature.SignerCertificate.Thumbprint.ToUpperInvariant()
}
function Assert-PinnedPackageFile([string]$Path,[string]$Hash,[string]$Publisher) {
  if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -cne $Hash) {
    throw 'COMPANION_NATIVE_PACKAGE_BYTES_CHANGED'
  }
  if ((Get-ValidPublisher $Path) -cne $Publisher) {
    throw 'COMPANION_NATIVE_PACKAGE_SIGNER_MISMATCH'
  }
  if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -cne $Hash) {
    throw 'COMPANION_NATIVE_PACKAGE_BYTES_CHANGED'
  }
}
$nativeUpdateNeeded = ($previousHash -ne $newHash -or !$engineCurrent)
if ($nativeUpdateNeeded) {
  $packageSigner = $null
  foreach ($signedPath in @($PSCommandPath,$packageExe,$packageEngine)) {
    $thumbprint = Get-ValidPublisher $signedPath
    if ($null -eq $packageSigner) { $packageSigner = $thumbprint }
    elseif ($packageSigner -cne $thumbprint) { throw 'COMPANION_NATIVE_PACKAGE_SIGNER_MISMATCH' }
  }
  # Unsigned legacy installations or certificate rotations require an
  # independently approved publisher pin, never one derived from the candidate.
  if ($ExpectedSignerThumbprint) {
    if ($ExpectedSignerThumbprint -notmatch '^[0-9A-Fa-f]{40}$') { throw 'COMPANION_NATIVE_PUBLISHER_PIN_INVALID' }
    $approvedPublisher = $ExpectedSignerThumbprint.ToUpperInvariant()
  } else {
    try { $approvedPublisher = Get-ValidPublisher $installedExe }
    catch { throw 'COMPANION_NATIVE_PUBLISHER_PIN_REQUIRED' }
  }
  if ($packageSigner -cne $approvedPublisher) { throw 'COMPANION_NATIVE_PACKAGE_SIGNER_MISMATCH' }
  Assert-PinnedPackageFile $packageExe $newHash $approvedPublisher
  Assert-PinnedPackageFile $packageEngine $expectedEngineHash $approvedPublisher
}
if (!$nativeUpdateNeeded -and $supportUpdates.Count -eq 0) {
  Write-Host 'Application native, moteur et scripts deja a jour. Appairage conserve.'
  return
}
Write-Host "PC existant : $($config.computer_id)"
Write-Host 'Cette operation conserve computer.json et ne modifie aucun fichier avant confirmation.'
$approval = Read-Host 'Confirmer la mise a jour native et des scripts ? Tapez METTRE_A_JOUR'
if ($approval -cne 'METTRE_A_JOUR') { throw 'COMPANION_UPDATE_NOT_APPROVED' }
foreach ($name in $supportUpdates) { Assert-SupportBytes (Join-Path $PSScriptRoot $name) $name }
if (!$nativeUpdateNeeded) {
  $supportUpdated = Install-SupportUpdates -names $supportUpdates
  if ($supportUpdated) { Write-Host "Ressources locales mises a jour : $supportUpdated." }
  Write-Host 'Ressources mises a jour. Application native, moteur et appairage conserves.'
  return
}
Assert-PinnedPackageFile $packageExe $newHash $approvedPublisher
Assert-PinnedPackageFile $packageEngine $expectedEngineHash $approvedPublisher
if ((Get-FileHash -LiteralPath $installedExe -Algorithm SHA256).Hash -cne $previousHash) {
  throw 'COMPANION_NATIVE_INSTALLED_BYTES_CHANGED'
}
Write-Host 'La mise a jour native redemarre MEL Companion.'
$backupExe = Join-Path $melDir 'MEL-Companion.exe.previous'
$backupEngine = Join-Path $melDir 'MEL-Computer-Companion.ps1.previous'
$hadBackupEngine = Test-Path -LiteralPath $installedEngine -PathType Leaf
Copy-Item -LiteralPath $installedExe -Destination $backupExe -Force
if (Test-Path -LiteralPath $installedEngine) {
  Copy-Item -LiteralPath $installedEngine -Destination $backupEngine -Force
}
# Stop and replace only the local installed Companion and its supervised engine.
# Keep the whole shutdown/replacement/startup sequence inside the rollback boundary.
# Never stop arbitrary user PowerShell or other desktop applications.
$exePath = [IO.Path]::GetFullPath($installedExe)
$started = $null
$stagedExe = $installedExe + '.new.exe'
$stagedEngine = $installedEngine + '.new.ps1'
$nativeReplaced = $false
$portraitReplaced = $false
$hadBackupPortrait = $false
$installedPortrait = Join-Path $melDir 'MEL-portrait.png'
$backupPortrait = $installedPortrait + '.previous'
$stagedPortrait = $installedPortrait + '.new'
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
  Assert-PinnedPackageFile $stagedExe $newHash $approvedPublisher
  [System.IO.File]::Replace($stagedExe,$installedExe,[NullString]::Value)
  $nativeReplaced = $true
  # Install the portrait before process startup: the tray icon and initial forms
  # load it synchronously from the executable directory.
  if ($supportUpdates -contains 'MEL-portrait.png') {
    $installedPortrait = Join-Path $melDir 'MEL-portrait.png'
    $packagePortrait = Join-Path $PSScriptRoot 'MEL-portrait.png'
    $backupPortrait = $installedPortrait + '.previous'
    $stagedPortrait = $installedPortrait + '.new'
    $hadBackupPortrait = Test-Path -LiteralPath $installedPortrait -PathType Leaf
    if (!(Test-Path -LiteralPath $packagePortrait -PathType Leaf)) { throw 'COMPANION_PORTRAIT_PACKAGE_MISSING' }
    Assert-SupportBytes $packagePortrait 'MEL-portrait.png'
    if ($hadBackupPortrait) { Copy-Item -LiteralPath $installedPortrait -Destination $backupPortrait -Force }
    Copy-Item -LiteralPath $packagePortrait -Destination $stagedPortrait -Force
    Assert-SupportBytes $stagedPortrait 'MEL-portrait.png'
    if ($hadBackupPortrait) { [System.IO.File]::Replace($stagedPortrait,$installedPortrait,[NullString]::Value) }
    else { Move-Item -LiteralPath $stagedPortrait -Destination $installedPortrait -Force }
    $portraitReplaced = $true
    $supportUpdates = @($supportUpdates | Where-Object { $_ -ne 'MEL-portrait.png' })
  }
  # The signed standalone script contains an Authenticode block added after
  # the unsigned engine bytes were embedded in the EXE. Install the exact
  # validated package engine before startup; version-only embedding cannot
  # install a same-version signed release and must not overwrite this copy.
  Copy-Item -LiteralPath $packageEngine -Destination $stagedEngine -Force
  if ((Get-FileHash -LiteralPath $stagedEngine -Algorithm SHA256).Hash -ne $expectedEngineHash) {
    throw 'COMPANION_ENGINE_STAGING_HASH_MISMATCH'
  }
  Assert-PinnedPackageFile $stagedEngine $expectedEngineHash $approvedPublisher
  if (Test-Path -LiteralPath $installedEngine -PathType Leaf) {
    [System.IO.File]::Replace($stagedEngine,$installedEngine,[NullString]::Value)
  } else { Move-Item -LiteralPath $stagedEngine -Destination $installedEngine -Force }
  # Start the installed copy with the exact signed package engine already present.
  Assert-PinnedPackageFile $installedExe $newHash $approvedPublisher
  Assert-PinnedPackageFile $installedEngine $expectedEngineHash $approvedPublisher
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
  if (!(Test-Path -LiteralPath $installedEngine -PathType Leaf) -or
      (Get-FileHash -LiteralPath $installedEngine -Algorithm SHA256).Hash -ne $expectedEngineHash) {
    throw 'COMPANION_EMBEDDED_ENGINE_INSTALL_HASH_MISMATCH'
  }
  if (Test-Path -LiteralPath $stagedExe) { Remove-Item -LiteralPath $stagedExe -Force }
  # Only update adjacent MCP/support files after the installed EXE and its
  # embedded engine have both started and passed path/hash verification.
  $supportUpdated = Install-SupportUpdates -names $supportUpdates
  if ($supportUpdated) { Write-Host "Ressources locales mises a jour : $supportUpdated." }
  if (Test-Path -LiteralPath $backupPortrait) { Remove-Item -LiteralPath $backupPortrait -Force -ErrorAction SilentlyContinue }
  Write-Host 'Companion natif mis a jour dans le dossier MEL installe et demarre depuis cet emplacement.'
} catch {
  $upgradeError = $_
  # Stop the new process only if this updater actually replaced the installed EXE.
  if ($nativeReplaced) {
    try {
      if ($null -ne $started -and -not $started.HasExited) {
        Stop-Process -Id $started.Id -Force -ErrorAction Stop
        $started.WaitForExit(5000) | Out-Null
      }
      $newInstalled = @(Get-CimInstance Win32_Process -Filter "Name = 'MEL-Companion.exe'" |
        Where-Object { $_.ExecutablePath -and [string]::Equals([string]$_.ExecutablePath,$exePath,[StringComparison]::OrdinalIgnoreCase) })
      foreach ($process in $newInstalled) { Stop-Process -Id $process.ProcessId -Force -ErrorAction Stop }
    } catch { Write-Warning "COMPANION_ROLLBACK_PROCESS_STOP_FAILED:$($_.Exception.Message)" }
    # The installed binary was replaced, so restore both native and embedded engine.
    Copy-Item -LiteralPath $backupExe -Destination $installedExe -Force
    if ($hadBackupEngine -and (Test-Path -LiteralPath $backupEngine -PathType Leaf)) {
      Copy-Item -LiteralPath $backupEngine -Destination $installedEngine -Force
    } elseif (!$hadBackupEngine -and (Test-Path -LiteralPath $installedEngine -PathType Leaf)) {
      Remove-Item -LiteralPath $installedEngine -Force
    }
    if ($portraitReplaced) {
      if ($hadBackupPortrait -and (Test-Path -LiteralPath $backupPortrait -PathType Leaf)) {
        Copy-Item -LiteralPath $backupPortrait -Destination $installedPortrait -Force
      } elseif (!$hadBackupPortrait -and (Test-Path -LiteralPath $installedPortrait -PathType Leaf)) {
        Remove-Item -LiteralPath $installedPortrait -Force
      }
    }
  }
  if (Test-Path -LiteralPath $stagedPortrait) { Remove-Item -LiteralPath $stagedPortrait -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $backupPortrait) { Remove-Item -LiteralPath $backupPortrait -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $stagedExe) { Remove-Item -LiteralPath $stagedExe -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $stagedEngine) { Remove-Item -LiteralPath $stagedEngine -Force -ErrorAction SilentlyContinue }
  # If failure happened before replacement, the previous installed binary is
  # untouched. Restart it only when the old process was stopped successfully.
  $currentNative = @(Get-CimInstance Win32_Process -Filter "Name = 'MEL-Companion.exe'" |
    Where-Object { $_.ExecutablePath -and [string]::Equals([string]$_.ExecutablePath,$exePath,[StringComparison]::OrdinalIgnoreCase) })
  if (!$currentNative.Count) { Start-Process -FilePath $installedExe | Out-Null }
  throw $upgradeError
}) {
    throw 'COMPANION_SUPPORT_MANIFEST_PIN_REQUIRED'
  }
  $manifestPath = Join-Path $PSScriptRoot 'release-manifest.json'
  $manifestItem = Get-Item -LiteralPath $manifestPath -Force
  if ($manifestItem.PSIsContainer -or $manifestItem.Length -gt 1MB -or
      ($manifestItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'COMPANION_SUPPORT_MANIFEST_INVALID'
  }
  $manifestBytes = [IO.File]::ReadAllBytes($manifestPath)
  $sha = [Security.Cryptography.SHA256]::Create()
  try { $manifestDigest = [BitConverter]::ToString($sha.ComputeHash($manifestBytes)).Replace('-','') }
  finally { $sha.Dispose() }
  if ($manifestDigest -ine $ExpectedManifestSha256) { throw 'COMPANION_SUPPORT_MANIFEST_HASH_MISMATCH' }
  $manifest = [Text.Encoding]::UTF8.GetString($manifestBytes).TrimStart([char]0xFEFF) | ConvertFrom-Json
  if ($manifest.schema -cne 'mel.windows-release-manifest.v1' -or
      $manifest.platform -cne 'windows' -or $manifest.source_sha -cnotmatch '^[0-9a-f]{40}
  $changed = New-Object System.Collections.Generic.List[object]
  try {
    foreach ($name in $names) {
      $from = Join-Path $PSScriptRoot $name
      $to = Join-Path $melDir $name
      $staged = $to + '.new'
      $backup = $to + '.previous'
      $hadOriginal = Test-Path -LiteralPath $to -PathType Leaf
      if ($hadOriginal) { Copy-Item -LiteralPath $to -Destination $backup -Force }
      Copy-Item -LiteralPath $from -Destination $staged -Force
      if ((Get-FileHash -LiteralPath $staged -Algorithm SHA256).Hash -ne
          (Get-FileHash -LiteralPath $from -Algorithm SHA256).Hash) {
        throw "COMPANION_SUPPORT_STAGING_HASH_MISMATCH:$name"
      }
      if ($hadOriginal) { [System.IO.File]::Replace($staged,$to,[NullString]::Value) }
      else { Move-Item -LiteralPath $staged -Destination $to -Force }
      $changed.Add([pscustomobject]@{Path=$to;Backup=$backup;HadOriginal=$hadOriginal})
    }
  } catch {
    $supportError = $_
    for ($i=$changed.Count-1; $i -ge 0; $i--) {
      $entry = $changed[$i]
      try {
        if ($entry.HadOriginal -and (Test-Path -LiteralPath $entry.Backup -PathType Leaf)) {
          Copy-Item -LiteralPath $entry.Backup -Destination $entry.Path -Force
        } elseif (Test-Path -LiteralPath $entry.Path -PathType Leaf) {
          Remove-Item -LiteralPath $entry.Path -Force
        }
      } catch { Write-Warning "COMPANION_SUPPORT_ROLLBACK_FAILED:$($entry.Path)" }
    }
    foreach ($name in $names) {
      $staged = (Join-Path $melDir $name) + '.new'
      if (Test-Path -LiteralPath $staged) { Remove-Item -LiteralPath $staged -Force -ErrorAction SilentlyContinue }
    }
    throw $supportError
  }
  foreach ($entry in $changed) {
    if (Test-Path -LiteralPath $entry.Backup) { Remove-Item -LiteralPath $entry.Backup -Force -ErrorAction SilentlyContinue }
  }
  return $changed.Count
}

function Get-ValidPublisher([string]$Path) {
  $signature = Get-AuthenticodeSignature -LiteralPath $Path
  if ($signature.Status -ne 'Valid' -or $null -eq $signature.SignerCertificate -or
      [string]$signature.SignerCertificate.Thumbprint -notmatch '^[0-9A-Fa-f]{40}$') {
    throw 'COMPANION_NATIVE_PACKAGE_SIGNATURE_INVALID'
  }
  return $signature.SignerCertificate.Thumbprint.ToUpperInvariant()
}
function Assert-PinnedPackageFile([string]$Path,[string]$Hash,[string]$Publisher) {
  if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -cne $Hash) {
    throw 'COMPANION_NATIVE_PACKAGE_BYTES_CHANGED'
  }
  if ((Get-ValidPublisher $Path) -cne $Publisher) {
    throw 'COMPANION_NATIVE_PACKAGE_SIGNER_MISMATCH'
  }
  if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -cne $Hash) {
    throw 'COMPANION_NATIVE_PACKAGE_BYTES_CHANGED'
  }
}
$nativeUpdateNeeded = ($previousHash -ne $newHash -or !$engineCurrent)
if ($nativeUpdateNeeded) {
  $packageSigner = $null
  foreach ($signedPath in @($PSCommandPath,$packageExe,$packageEngine)) {
    $thumbprint = Get-ValidPublisher $signedPath
    if ($null -eq $packageSigner) { $packageSigner = $thumbprint }
    elseif ($packageSigner -cne $thumbprint) { throw 'COMPANION_NATIVE_PACKAGE_SIGNER_MISMATCH' }
  }
  # Unsigned legacy installations or certificate rotations require an
  # independently approved publisher pin, never one derived from the candidate.
  if ($ExpectedSignerThumbprint) {
    if ($ExpectedSignerThumbprint -notmatch '^[0-9A-Fa-f]{40}$') { throw 'COMPANION_NATIVE_PUBLISHER_PIN_INVALID' }
    $approvedPublisher = $ExpectedSignerThumbprint.ToUpperInvariant()
  } else {
    try { $approvedPublisher = Get-ValidPublisher $installedExe }
    catch { throw 'COMPANION_NATIVE_PUBLISHER_PIN_REQUIRED' }
  }
  if ($packageSigner -cne $approvedPublisher) { throw 'COMPANION_NATIVE_PACKAGE_SIGNER_MISMATCH' }
  Assert-PinnedPackageFile $packageExe $newHash $approvedPublisher
  Assert-PinnedPackageFile $packageEngine $expectedEngineHash $approvedPublisher
}
if (!$nativeUpdateNeeded -and $supportUpdates.Count -eq 0) {
  Write-Host 'Application native, moteur et scripts deja a jour. Appairage conserve.'
  return
}
Write-Host "PC existant : $($config.computer_id)"
Write-Host 'Cette operation conserve computer.json et ne modifie aucun fichier avant confirmation.'
$approval = Read-Host 'Confirmer la mise a jour native et des scripts ? Tapez METTRE_A_JOUR'
if ($approval -cne 'METTRE_A_JOUR') { throw 'COMPANION_UPDATE_NOT_APPROVED' }
if (!$nativeUpdateNeeded) {
  $supportUpdated = Install-SupportUpdates -names $supportUpdates
  if ($supportUpdated) { Write-Host "Ressources locales mises a jour : $supportUpdated." }
  Write-Host 'Ressources mises a jour. Application native, moteur et appairage conserves.'
  return
}
Assert-PinnedPackageFile $packageExe $newHash $approvedPublisher
Assert-PinnedPackageFile $packageEngine $expectedEngineHash $approvedPublisher
if ((Get-FileHash -LiteralPath $installedExe -Algorithm SHA256).Hash -cne $previousHash) {
  throw 'COMPANION_NATIVE_INSTALLED_BYTES_CHANGED'
}
Write-Host 'La mise a jour native redemarre MEL Companion.'
$backupExe = Join-Path $melDir 'MEL-Companion.exe.previous'
$backupEngine = Join-Path $melDir 'MEL-Computer-Companion.ps1.previous'
$hadBackupEngine = Test-Path -LiteralPath $installedEngine -PathType Leaf
Copy-Item -LiteralPath $installedExe -Destination $backupExe -Force
if (Test-Path -LiteralPath $installedEngine) {
  Copy-Item -LiteralPath $installedEngine -Destination $backupEngine -Force
}
# Stop and replace only the local installed Companion and its supervised engine.
# Keep the whole shutdown/replacement/startup sequence inside the rollback boundary.
# Never stop arbitrary user PowerShell or other desktop applications.
$exePath = [IO.Path]::GetFullPath($installedExe)
$started = $null
$stagedExe = $installedExe + '.new.exe'
$stagedEngine = $installedEngine + '.new.ps1'
$nativeReplaced = $false
$portraitReplaced = $false
$hadBackupPortrait = $false
$installedPortrait = Join-Path $melDir 'MEL-portrait.png'
$backupPortrait = $installedPortrait + '.previous'
$stagedPortrait = $installedPortrait + '.new'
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
  Assert-PinnedPackageFile $stagedExe $newHash $approvedPublisher
  [System.IO.File]::Replace($stagedExe,$installedExe,[NullString]::Value)
  $nativeReplaced = $true
  # Install the portrait before process startup: the tray icon and initial forms
  # load it synchronously from the executable directory.
  if ($supportUpdates -contains 'MEL-portrait.png') {
    $installedPortrait = Join-Path $melDir 'MEL-portrait.png'
    $packagePortrait = Join-Path $PSScriptRoot 'MEL-portrait.png'
    $backupPortrait = $installedPortrait + '.previous'
    $stagedPortrait = $installedPortrait + '.new'
    $hadBackupPortrait = Test-Path -LiteralPath $installedPortrait -PathType Leaf
    if (!(Test-Path -LiteralPath $packagePortrait -PathType Leaf)) { throw 'COMPANION_PORTRAIT_PACKAGE_MISSING' }
    if ($hadBackupPortrait) { Copy-Item -LiteralPath $installedPortrait -Destination $backupPortrait -Force }
    Copy-Item -LiteralPath $packagePortrait -Destination $stagedPortrait -Force
    if ((Get-FileHash -LiteralPath $stagedPortrait -Algorithm SHA256).Hash -ne
        (Get-FileHash -LiteralPath $packagePortrait -Algorithm SHA256).Hash) {
      throw 'COMPANION_PORTRAIT_STAGING_HASH_MISMATCH'
    }
    if ($hadBackupPortrait) { [System.IO.File]::Replace($stagedPortrait,$installedPortrait,[NullString]::Value) }
    else { Move-Item -LiteralPath $stagedPortrait -Destination $installedPortrait -Force }
    $portraitReplaced = $true
    $supportUpdates = @($supportUpdates | Where-Object { $_ -ne 'MEL-portrait.png' })
  }
  # The signed standalone script contains an Authenticode block added after
  # the unsigned engine bytes were embedded in the EXE. Install the exact
  # validated package engine before startup; version-only embedding cannot
  # install a same-version signed release and must not overwrite this copy.
  Copy-Item -LiteralPath $packageEngine -Destination $stagedEngine -Force
  if ((Get-FileHash -LiteralPath $stagedEngine -Algorithm SHA256).Hash -ne $expectedEngineHash) {
    throw 'COMPANION_ENGINE_STAGING_HASH_MISMATCH'
  }
  Assert-PinnedPackageFile $stagedEngine $expectedEngineHash $approvedPublisher
  if (Test-Path -LiteralPath $installedEngine -PathType Leaf) {
    [System.IO.File]::Replace($stagedEngine,$installedEngine,[NullString]::Value)
  } else { Move-Item -LiteralPath $stagedEngine -Destination $installedEngine -Force }
  # Start the installed copy with the exact signed package engine already present.
  Assert-PinnedPackageFile $installedExe $newHash $approvedPublisher
  Assert-PinnedPackageFile $installedEngine $expectedEngineHash $approvedPublisher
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
  if (!(Test-Path -LiteralPath $installedEngine -PathType Leaf) -or
      (Get-FileHash -LiteralPath $installedEngine -Algorithm SHA256).Hash -ne $expectedEngineHash) {
    throw 'COMPANION_EMBEDDED_ENGINE_INSTALL_HASH_MISMATCH'
  }
  if (Test-Path -LiteralPath $stagedExe) { Remove-Item -LiteralPath $stagedExe -Force }
  # Only update adjacent MCP/support files after the installed EXE and its
  # embedded engine have both started and passed path/hash verification.
  $supportUpdated = Install-SupportUpdates -names $supportUpdates
  if ($supportUpdated) { Write-Host "Ressources locales mises a jour : $supportUpdated." }
  if (Test-Path -LiteralPath $backupPortrait) { Remove-Item -LiteralPath $backupPortrait -Force -ErrorAction SilentlyContinue }
  Write-Host 'Companion natif mis a jour dans le dossier MEL installe et demarre depuis cet emplacement.'
} catch {
  $upgradeError = $_
  # Stop the new process only if this updater actually replaced the installed EXE.
  if ($nativeReplaced) {
    try {
      if ($null -ne $started -and -not $started.HasExited) {
        Stop-Process -Id $started.Id -Force -ErrorAction Stop
        $started.WaitForExit(5000) | Out-Null
      }
      $newInstalled = @(Get-CimInstance Win32_Process -Filter "Name = 'MEL-Companion.exe'" |
        Where-Object { $_.ExecutablePath -and [string]::Equals([string]$_.ExecutablePath,$exePath,[StringComparison]::OrdinalIgnoreCase) })
      foreach ($process in $newInstalled) { Stop-Process -Id $process.ProcessId -Force -ErrorAction Stop }
    } catch { Write-Warning "COMPANION_ROLLBACK_PROCESS_STOP_FAILED:$($_.Exception.Message)" }
    # The installed binary was replaced, so restore both native and embedded engine.
    Copy-Item -LiteralPath $backupExe -Destination $installedExe -Force
    if ($hadBackupEngine -and (Test-Path -LiteralPath $backupEngine -PathType Leaf)) {
      Copy-Item -LiteralPath $backupEngine -Destination $installedEngine -Force
    } elseif (!$hadBackupEngine -and (Test-Path -LiteralPath $installedEngine -PathType Leaf)) {
      Remove-Item -LiteralPath $installedEngine -Force
    }
    if ($portraitReplaced) {
      if ($hadBackupPortrait -and (Test-Path -LiteralPath $backupPortrait -PathType Leaf)) {
        Copy-Item -LiteralPath $backupPortrait -Destination $installedPortrait -Force
      } elseif (!$hadBackupPortrait -and (Test-Path -LiteralPath $installedPortrait -PathType Leaf)) {
        Remove-Item -LiteralPath $installedPortrait -Force
      }
    }
  }
  if (Test-Path -LiteralPath $stagedPortrait) { Remove-Item -LiteralPath $stagedPortrait -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $backupPortrait) { Remove-Item -LiteralPath $backupPortrait -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $stagedExe) { Remove-Item -LiteralPath $stagedExe -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $stagedEngine) { Remove-Item -LiteralPath $stagedEngine -Force -ErrorAction SilentlyContinue }
  # If failure happened before replacement, the previous installed binary is
  # untouched. Restart it only when the old process was stopped successfully.
  $currentNative = @(Get-CimInstance Win32_Process -Filter "Name = 'MEL-Companion.exe'" |
    Where-Object { $_.ExecutablePath -and [string]::Equals([string]$_.ExecutablePath,$exePath,[StringComparison]::OrdinalIgnoreCase) })
  if (!$currentNative.Count) { Start-Process -FilePath $installedExe | Out-Null }
  throw $upgradeError
}) {
    throw 'COMPANION_SUPPORT_MANIFEST_INVALID'
  }
  foreach ($record in @($manifest.files)) {
    $name = [string]$record.name
    if ($name -notmatch '^[A-Za-z0-9_.-]+
  $changed = New-Object System.Collections.Generic.List[object]
  try {
    foreach ($name in $names) {
      $from = Join-Path $PSScriptRoot $name
      $to = Join-Path $melDir $name
      $staged = $to + '.new'
      $backup = $to + '.previous'
      $hadOriginal = Test-Path -LiteralPath $to -PathType Leaf
      if ($hadOriginal) { Copy-Item -LiteralPath $to -Destination $backup -Force }
      Copy-Item -LiteralPath $from -Destination $staged -Force
      if ((Get-FileHash -LiteralPath $staged -Algorithm SHA256).Hash -ne
          (Get-FileHash -LiteralPath $from -Algorithm SHA256).Hash) {
        throw "COMPANION_SUPPORT_STAGING_HASH_MISMATCH:$name"
      }
      if ($hadOriginal) { [System.IO.File]::Replace($staged,$to,[NullString]::Value) }
      else { Move-Item -LiteralPath $staged -Destination $to -Force }
      $changed.Add([pscustomobject]@{Path=$to;Backup=$backup;HadOriginal=$hadOriginal})
    }
  } catch {
    $supportError = $_
    for ($i=$changed.Count-1; $i -ge 0; $i--) {
      $entry = $changed[$i]
      try {
        if ($entry.HadOriginal -and (Test-Path -LiteralPath $entry.Backup -PathType Leaf)) {
          Copy-Item -LiteralPath $entry.Backup -Destination $entry.Path -Force
        } elseif (Test-Path -LiteralPath $entry.Path -PathType Leaf) {
          Remove-Item -LiteralPath $entry.Path -Force
        }
      } catch { Write-Warning "COMPANION_SUPPORT_ROLLBACK_FAILED:$($entry.Path)" }
    }
    foreach ($name in $names) {
      $staged = (Join-Path $melDir $name) + '.new'
      if (Test-Path -LiteralPath $staged) { Remove-Item -LiteralPath $staged -Force -ErrorAction SilentlyContinue }
    }
    throw $supportError
  }
  foreach ($entry in $changed) {
    if (Test-Path -LiteralPath $entry.Backup) { Remove-Item -LiteralPath $entry.Backup -Force -ErrorAction SilentlyContinue }
  }
  return $changed.Count
}

function Get-ValidPublisher([string]$Path) {
  $signature = Get-AuthenticodeSignature -LiteralPath $Path
  if ($signature.Status -ne 'Valid' -or $null -eq $signature.SignerCertificate -or
      [string]$signature.SignerCertificate.Thumbprint -notmatch '^[0-9A-Fa-f]{40}$') {
    throw 'COMPANION_NATIVE_PACKAGE_SIGNATURE_INVALID'
  }
  return $signature.SignerCertificate.Thumbprint.ToUpperInvariant()
}
function Assert-PinnedPackageFile([string]$Path,[string]$Hash,[string]$Publisher) {
  if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -cne $Hash) {
    throw 'COMPANION_NATIVE_PACKAGE_BYTES_CHANGED'
  }
  if ((Get-ValidPublisher $Path) -cne $Publisher) {
    throw 'COMPANION_NATIVE_PACKAGE_SIGNER_MISMATCH'
  }
  if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -cne $Hash) {
    throw 'COMPANION_NATIVE_PACKAGE_BYTES_CHANGED'
  }
}
$nativeUpdateNeeded = ($previousHash -ne $newHash -or !$engineCurrent)
if ($nativeUpdateNeeded) {
  $packageSigner = $null
  foreach ($signedPath in @($PSCommandPath,$packageExe,$packageEngine)) {
    $thumbprint = Get-ValidPublisher $signedPath
    if ($null -eq $packageSigner) { $packageSigner = $thumbprint }
    elseif ($packageSigner -cne $thumbprint) { throw 'COMPANION_NATIVE_PACKAGE_SIGNER_MISMATCH' }
  }
  # Unsigned legacy installations or certificate rotations require an
  # independently approved publisher pin, never one derived from the candidate.
  if ($ExpectedSignerThumbprint) {
    if ($ExpectedSignerThumbprint -notmatch '^[0-9A-Fa-f]{40}$') { throw 'COMPANION_NATIVE_PUBLISHER_PIN_INVALID' }
    $approvedPublisher = $ExpectedSignerThumbprint.ToUpperInvariant()
  } else {
    try { $approvedPublisher = Get-ValidPublisher $installedExe }
    catch { throw 'COMPANION_NATIVE_PUBLISHER_PIN_REQUIRED' }
  }
  if ($packageSigner -cne $approvedPublisher) { throw 'COMPANION_NATIVE_PACKAGE_SIGNER_MISMATCH' }
  Assert-PinnedPackageFile $packageExe $newHash $approvedPublisher
  Assert-PinnedPackageFile $packageEngine $expectedEngineHash $approvedPublisher
}
if (!$nativeUpdateNeeded -and $supportUpdates.Count -eq 0) {
  Write-Host 'Application native, moteur et scripts deja a jour. Appairage conserve.'
  return
}
Write-Host "PC existant : $($config.computer_id)"
Write-Host 'Cette operation conserve computer.json et ne modifie aucun fichier avant confirmation.'
$approval = Read-Host 'Confirmer la mise a jour native et des scripts ? Tapez METTRE_A_JOUR'
if ($approval -cne 'METTRE_A_JOUR') { throw 'COMPANION_UPDATE_NOT_APPROVED' }
if (!$nativeUpdateNeeded) {
  $supportUpdated = Install-SupportUpdates -names $supportUpdates
  if ($supportUpdated) { Write-Host "Ressources locales mises a jour : $supportUpdated." }
  Write-Host 'Ressources mises a jour. Application native, moteur et appairage conserves.'
  return
}
Assert-PinnedPackageFile $packageExe $newHash $approvedPublisher
Assert-PinnedPackageFile $packageEngine $expectedEngineHash $approvedPublisher
if ((Get-FileHash -LiteralPath $installedExe -Algorithm SHA256).Hash -cne $previousHash) {
  throw 'COMPANION_NATIVE_INSTALLED_BYTES_CHANGED'
}
Write-Host 'La mise a jour native redemarre MEL Companion.'
$backupExe = Join-Path $melDir 'MEL-Companion.exe.previous'
$backupEngine = Join-Path $melDir 'MEL-Computer-Companion.ps1.previous'
$hadBackupEngine = Test-Path -LiteralPath $installedEngine -PathType Leaf
Copy-Item -LiteralPath $installedExe -Destination $backupExe -Force
if (Test-Path -LiteralPath $installedEngine) {
  Copy-Item -LiteralPath $installedEngine -Destination $backupEngine -Force
}
# Stop and replace only the local installed Companion and its supervised engine.
# Keep the whole shutdown/replacement/startup sequence inside the rollback boundary.
# Never stop arbitrary user PowerShell or other desktop applications.
$exePath = [IO.Path]::GetFullPath($installedExe)
$started = $null
$stagedExe = $installedExe + '.new.exe'
$stagedEngine = $installedEngine + '.new.ps1'
$nativeReplaced = $false
$portraitReplaced = $false
$hadBackupPortrait = $false
$installedPortrait = Join-Path $melDir 'MEL-portrait.png'
$backupPortrait = $installedPortrait + '.previous'
$stagedPortrait = $installedPortrait + '.new'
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
  Assert-PinnedPackageFile $stagedExe $newHash $approvedPublisher
  [System.IO.File]::Replace($stagedExe,$installedExe,[NullString]::Value)
  $nativeReplaced = $true
  # Install the portrait before process startup: the tray icon and initial forms
  # load it synchronously from the executable directory.
  if ($supportUpdates -contains 'MEL-portrait.png') {
    $installedPortrait = Join-Path $melDir 'MEL-portrait.png'
    $packagePortrait = Join-Path $PSScriptRoot 'MEL-portrait.png'
    $backupPortrait = $installedPortrait + '.previous'
    $stagedPortrait = $installedPortrait + '.new'
    $hadBackupPortrait = Test-Path -LiteralPath $installedPortrait -PathType Leaf
    if (!(Test-Path -LiteralPath $packagePortrait -PathType Leaf)) { throw 'COMPANION_PORTRAIT_PACKAGE_MISSING' }
    if ($hadBackupPortrait) { Copy-Item -LiteralPath $installedPortrait -Destination $backupPortrait -Force }
    Copy-Item -LiteralPath $packagePortrait -Destination $stagedPortrait -Force
    if ((Get-FileHash -LiteralPath $stagedPortrait -Algorithm SHA256).Hash -ne
        (Get-FileHash -LiteralPath $packagePortrait -Algorithm SHA256).Hash) {
      throw 'COMPANION_PORTRAIT_STAGING_HASH_MISMATCH'
    }
    if ($hadBackupPortrait) { [System.IO.File]::Replace($stagedPortrait,$installedPortrait,[NullString]::Value) }
    else { Move-Item -LiteralPath $stagedPortrait -Destination $installedPortrait -Force }
    $portraitReplaced = $true
    $supportUpdates = @($supportUpdates | Where-Object { $_ -ne 'MEL-portrait.png' })
  }
  # The signed standalone script contains an Authenticode block added after
  # the unsigned engine bytes were embedded in the EXE. Install the exact
  # validated package engine before startup; version-only embedding cannot
  # install a same-version signed release and must not overwrite this copy.
  Copy-Item -LiteralPath $packageEngine -Destination $stagedEngine -Force
  if ((Get-FileHash -LiteralPath $stagedEngine -Algorithm SHA256).Hash -ne $expectedEngineHash) {
    throw 'COMPANION_ENGINE_STAGING_HASH_MISMATCH'
  }
  Assert-PinnedPackageFile $stagedEngine $expectedEngineHash $approvedPublisher
  if (Test-Path -LiteralPath $installedEngine -PathType Leaf) {
    [System.IO.File]::Replace($stagedEngine,$installedEngine,[NullString]::Value)
  } else { Move-Item -LiteralPath $stagedEngine -Destination $installedEngine -Force }
  # Start the installed copy with the exact signed package engine already present.
  Assert-PinnedPackageFile $installedExe $newHash $approvedPublisher
  Assert-PinnedPackageFile $installedEngine $expectedEngineHash $approvedPublisher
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
  if (!(Test-Path -LiteralPath $installedEngine -PathType Leaf) -or
      (Get-FileHash -LiteralPath $installedEngine -Algorithm SHA256).Hash -ne $expectedEngineHash) {
    throw 'COMPANION_EMBEDDED_ENGINE_INSTALL_HASH_MISMATCH'
  }
  if (Test-Path -LiteralPath $stagedExe) { Remove-Item -LiteralPath $stagedExe -Force }
  # Only update adjacent MCP/support files after the installed EXE and its
  # embedded engine have both started and passed path/hash verification.
  $supportUpdated = Install-SupportUpdates -names $supportUpdates
  if ($supportUpdated) { Write-Host "Ressources locales mises a jour : $supportUpdated." }
  if (Test-Path -LiteralPath $backupPortrait) { Remove-Item -LiteralPath $backupPortrait -Force -ErrorAction SilentlyContinue }
  Write-Host 'Companion natif mis a jour dans le dossier MEL installe et demarre depuis cet emplacement.'
} catch {
  $upgradeError = $_
  # Stop the new process only if this updater actually replaced the installed EXE.
  if ($nativeReplaced) {
    try {
      if ($null -ne $started -and -not $started.HasExited) {
        Stop-Process -Id $started.Id -Force -ErrorAction Stop
        $started.WaitForExit(5000) | Out-Null
      }
      $newInstalled = @(Get-CimInstance Win32_Process -Filter "Name = 'MEL-Companion.exe'" |
        Where-Object { $_.ExecutablePath -and [string]::Equals([string]$_.ExecutablePath,$exePath,[StringComparison]::OrdinalIgnoreCase) })
      foreach ($process in $newInstalled) { Stop-Process -Id $process.ProcessId -Force -ErrorAction Stop }
    } catch { Write-Warning "COMPANION_ROLLBACK_PROCESS_STOP_FAILED:$($_.Exception.Message)" }
    # The installed binary was replaced, so restore both native and embedded engine.
    Copy-Item -LiteralPath $backupExe -Destination $installedExe -Force
    if ($hadBackupEngine -and (Test-Path -LiteralPath $backupEngine -PathType Leaf)) {
      Copy-Item -LiteralPath $backupEngine -Destination $installedEngine -Force
    } elseif (!$hadBackupEngine -and (Test-Path -LiteralPath $installedEngine -PathType Leaf)) {
      Remove-Item -LiteralPath $installedEngine -Force
    }
    if ($portraitReplaced) {
      if ($hadBackupPortrait -and (Test-Path -LiteralPath $backupPortrait -PathType Leaf)) {
        Copy-Item -LiteralPath $backupPortrait -Destination $installedPortrait -Force
      } elseif (!$hadBackupPortrait -and (Test-Path -LiteralPath $installedPortrait -PathType Leaf)) {
        Remove-Item -LiteralPath $installedPortrait -Force
      }
    }
  }
  if (Test-Path -LiteralPath $stagedPortrait) { Remove-Item -LiteralPath $stagedPortrait -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $backupPortrait) { Remove-Item -LiteralPath $backupPortrait -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $stagedExe) { Remove-Item -LiteralPath $stagedExe -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $stagedEngine) { Remove-Item -LiteralPath $stagedEngine -Force -ErrorAction SilentlyContinue }
  # If failure happened before replacement, the previous installed binary is
  # untouched. Restart it only when the old process was stopped successfully.
  $currentNative = @(Get-CimInstance Win32_Process -Filter "Name = 'MEL-Companion.exe'" |
    Where-Object { $_.ExecutablePath -and [string]::Equals([string]$_.ExecutablePath,$exePath,[StringComparison]::OrdinalIgnoreCase) })
  if (!$currentNative.Count) { Start-Process -FilePath $installedExe | Out-Null }
  throw $upgradeError
} -or $supportPins.ContainsKey($name) -or
        [string]$record.sha256 -cnotmatch '^[0-9a-f]{64}
  $changed = New-Object System.Collections.Generic.List[object]
  try {
    foreach ($name in $names) {
      $from = Join-Path $PSScriptRoot $name
      $to = Join-Path $melDir $name
      $staged = $to + '.new'
      $backup = $to + '.previous'
      $hadOriginal = Test-Path -LiteralPath $to -PathType Leaf
      if ($hadOriginal) { Copy-Item -LiteralPath $to -Destination $backup -Force }
      Copy-Item -LiteralPath $from -Destination $staged -Force
      if ((Get-FileHash -LiteralPath $staged -Algorithm SHA256).Hash -ne
          (Get-FileHash -LiteralPath $from -Algorithm SHA256).Hash) {
        throw "COMPANION_SUPPORT_STAGING_HASH_MISMATCH:$name"
      }
      if ($hadOriginal) { [System.IO.File]::Replace($staged,$to,[NullString]::Value) }
      else { Move-Item -LiteralPath $staged -Destination $to -Force }
      $changed.Add([pscustomobject]@{Path=$to;Backup=$backup;HadOriginal=$hadOriginal})
    }
  } catch {
    $supportError = $_
    for ($i=$changed.Count-1; $i -ge 0; $i--) {
      $entry = $changed[$i]
      try {
        if ($entry.HadOriginal -and (Test-Path -LiteralPath $entry.Backup -PathType Leaf)) {
          Copy-Item -LiteralPath $entry.Backup -Destination $entry.Path -Force
        } elseif (Test-Path -LiteralPath $entry.Path -PathType Leaf) {
          Remove-Item -LiteralPath $entry.Path -Force
        }
      } catch { Write-Warning "COMPANION_SUPPORT_ROLLBACK_FAILED:$($entry.Path)" }
    }
    foreach ($name in $names) {
      $staged = (Join-Path $melDir $name) + '.new'
      if (Test-Path -LiteralPath $staged) { Remove-Item -LiteralPath $staged -Force -ErrorAction SilentlyContinue }
    }
    throw $supportError
  }
  foreach ($entry in $changed) {
    if (Test-Path -LiteralPath $entry.Backup) { Remove-Item -LiteralPath $entry.Backup -Force -ErrorAction SilentlyContinue }
  }
  return $changed.Count
}

function Get-ValidPublisher([string]$Path) {
  $signature = Get-AuthenticodeSignature -LiteralPath $Path
  if ($signature.Status -ne 'Valid' -or $null -eq $signature.SignerCertificate -or
      [string]$signature.SignerCertificate.Thumbprint -notmatch '^[0-9A-Fa-f]{40}$') {
    throw 'COMPANION_NATIVE_PACKAGE_SIGNATURE_INVALID'
  }
  return $signature.SignerCertificate.Thumbprint.ToUpperInvariant()
}
function Assert-PinnedPackageFile([string]$Path,[string]$Hash,[string]$Publisher) {
  if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -cne $Hash) {
    throw 'COMPANION_NATIVE_PACKAGE_BYTES_CHANGED'
  }
  if ((Get-ValidPublisher $Path) -cne $Publisher) {
    throw 'COMPANION_NATIVE_PACKAGE_SIGNER_MISMATCH'
  }
  if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -cne $Hash) {
    throw 'COMPANION_NATIVE_PACKAGE_BYTES_CHANGED'
  }
}
$nativeUpdateNeeded = ($previousHash -ne $newHash -or !$engineCurrent)
if ($nativeUpdateNeeded) {
  $packageSigner = $null
  foreach ($signedPath in @($PSCommandPath,$packageExe,$packageEngine)) {
    $thumbprint = Get-ValidPublisher $signedPath
    if ($null -eq $packageSigner) { $packageSigner = $thumbprint }
    elseif ($packageSigner -cne $thumbprint) { throw 'COMPANION_NATIVE_PACKAGE_SIGNER_MISMATCH' }
  }
  # Unsigned legacy installations or certificate rotations require an
  # independently approved publisher pin, never one derived from the candidate.
  if ($ExpectedSignerThumbprint) {
    if ($ExpectedSignerThumbprint -notmatch '^[0-9A-Fa-f]{40}$') { throw 'COMPANION_NATIVE_PUBLISHER_PIN_INVALID' }
    $approvedPublisher = $ExpectedSignerThumbprint.ToUpperInvariant()
  } else {
    try { $approvedPublisher = Get-ValidPublisher $installedExe }
    catch { throw 'COMPANION_NATIVE_PUBLISHER_PIN_REQUIRED' }
  }
  if ($packageSigner -cne $approvedPublisher) { throw 'COMPANION_NATIVE_PACKAGE_SIGNER_MISMATCH' }
  Assert-PinnedPackageFile $packageExe $newHash $approvedPublisher
  Assert-PinnedPackageFile $packageEngine $expectedEngineHash $approvedPublisher
}
if (!$nativeUpdateNeeded -and $supportUpdates.Count -eq 0) {
  Write-Host 'Application native, moteur et scripts deja a jour. Appairage conserve.'
  return
}
Write-Host "PC existant : $($config.computer_id)"
Write-Host 'Cette operation conserve computer.json et ne modifie aucun fichier avant confirmation.'
$approval = Read-Host 'Confirmer la mise a jour native et des scripts ? Tapez METTRE_A_JOUR'
if ($approval -cne 'METTRE_A_JOUR') { throw 'COMPANION_UPDATE_NOT_APPROVED' }
if (!$nativeUpdateNeeded) {
  $supportUpdated = Install-SupportUpdates -names $supportUpdates
  if ($supportUpdated) { Write-Host "Ressources locales mises a jour : $supportUpdated." }
  Write-Host 'Ressources mises a jour. Application native, moteur et appairage conserves.'
  return
}
Assert-PinnedPackageFile $packageExe $newHash $approvedPublisher
Assert-PinnedPackageFile $packageEngine $expectedEngineHash $approvedPublisher
if ((Get-FileHash -LiteralPath $installedExe -Algorithm SHA256).Hash -cne $previousHash) {
  throw 'COMPANION_NATIVE_INSTALLED_BYTES_CHANGED'
}
Write-Host 'La mise a jour native redemarre MEL Companion.'
$backupExe = Join-Path $melDir 'MEL-Companion.exe.previous'
$backupEngine = Join-Path $melDir 'MEL-Computer-Companion.ps1.previous'
$hadBackupEngine = Test-Path -LiteralPath $installedEngine -PathType Leaf
Copy-Item -LiteralPath $installedExe -Destination $backupExe -Force
if (Test-Path -LiteralPath $installedEngine) {
  Copy-Item -LiteralPath $installedEngine -Destination $backupEngine -Force
}
# Stop and replace only the local installed Companion and its supervised engine.
# Keep the whole shutdown/replacement/startup sequence inside the rollback boundary.
# Never stop arbitrary user PowerShell or other desktop applications.
$exePath = [IO.Path]::GetFullPath($installedExe)
$started = $null
$stagedExe = $installedExe + '.new.exe'
$stagedEngine = $installedEngine + '.new.ps1'
$nativeReplaced = $false
$portraitReplaced = $false
$hadBackupPortrait = $false
$installedPortrait = Join-Path $melDir 'MEL-portrait.png'
$backupPortrait = $installedPortrait + '.previous'
$stagedPortrait = $installedPortrait + '.new'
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
  Assert-PinnedPackageFile $stagedExe $newHash $approvedPublisher
  [System.IO.File]::Replace($stagedExe,$installedExe,[NullString]::Value)
  $nativeReplaced = $true
  # Install the portrait before process startup: the tray icon and initial forms
  # load it synchronously from the executable directory.
  if ($supportUpdates -contains 'MEL-portrait.png') {
    $installedPortrait = Join-Path $melDir 'MEL-portrait.png'
    $packagePortrait = Join-Path $PSScriptRoot 'MEL-portrait.png'
    $backupPortrait = $installedPortrait + '.previous'
    $stagedPortrait = $installedPortrait + '.new'
    $hadBackupPortrait = Test-Path -LiteralPath $installedPortrait -PathType Leaf
    if (!(Test-Path -LiteralPath $packagePortrait -PathType Leaf)) { throw 'COMPANION_PORTRAIT_PACKAGE_MISSING' }
    if ($hadBackupPortrait) { Copy-Item -LiteralPath $installedPortrait -Destination $backupPortrait -Force }
    Copy-Item -LiteralPath $packagePortrait -Destination $stagedPortrait -Force
    if ((Get-FileHash -LiteralPath $stagedPortrait -Algorithm SHA256).Hash -ne
        (Get-FileHash -LiteralPath $packagePortrait -Algorithm SHA256).Hash) {
      throw 'COMPANION_PORTRAIT_STAGING_HASH_MISMATCH'
    }
    if ($hadBackupPortrait) { [System.IO.File]::Replace($stagedPortrait,$installedPortrait,[NullString]::Value) }
    else { Move-Item -LiteralPath $stagedPortrait -Destination $installedPortrait -Force }
    $portraitReplaced = $true
    $supportUpdates = @($supportUpdates | Where-Object { $_ -ne 'MEL-portrait.png' })
  }
  # The signed standalone script contains an Authenticode block added after
  # the unsigned engine bytes were embedded in the EXE. Install the exact
  # validated package engine before startup; version-only embedding cannot
  # install a same-version signed release and must not overwrite this copy.
  Copy-Item -LiteralPath $packageEngine -Destination $stagedEngine -Force
  if ((Get-FileHash -LiteralPath $stagedEngine -Algorithm SHA256).Hash -ne $expectedEngineHash) {
    throw 'COMPANION_ENGINE_STAGING_HASH_MISMATCH'
  }
  Assert-PinnedPackageFile $stagedEngine $expectedEngineHash $approvedPublisher
  if (Test-Path -LiteralPath $installedEngine -PathType Leaf) {
    [System.IO.File]::Replace($stagedEngine,$installedEngine,[NullString]::Value)
  } else { Move-Item -LiteralPath $stagedEngine -Destination $installedEngine -Force }
  # Start the installed copy with the exact signed package engine already present.
  Assert-PinnedPackageFile $installedExe $newHash $approvedPublisher
  Assert-PinnedPackageFile $installedEngine $expectedEngineHash $approvedPublisher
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
  if (!(Test-Path -LiteralPath $installedEngine -PathType Leaf) -or
      (Get-FileHash -LiteralPath $installedEngine -Algorithm SHA256).Hash -ne $expectedEngineHash) {
    throw 'COMPANION_EMBEDDED_ENGINE_INSTALL_HASH_MISMATCH'
  }
  if (Test-Path -LiteralPath $stagedExe) { Remove-Item -LiteralPath $stagedExe -Force }
  # Only update adjacent MCP/support files after the installed EXE and its
  # embedded engine have both started and passed path/hash verification.
  $supportUpdated = Install-SupportUpdates -names $supportUpdates
  if ($supportUpdated) { Write-Host "Ressources locales mises a jour : $supportUpdated." }
  if (Test-Path -LiteralPath $backupPortrait) { Remove-Item -LiteralPath $backupPortrait -Force -ErrorAction SilentlyContinue }
  Write-Host 'Companion natif mis a jour dans le dossier MEL installe et demarre depuis cet emplacement.'
} catch {
  $upgradeError = $_
  # Stop the new process only if this updater actually replaced the installed EXE.
  if ($nativeReplaced) {
    try {
      if ($null -ne $started -and -not $started.HasExited) {
        Stop-Process -Id $started.Id -Force -ErrorAction Stop
        $started.WaitForExit(5000) | Out-Null
      }
      $newInstalled = @(Get-CimInstance Win32_Process -Filter "Name = 'MEL-Companion.exe'" |
        Where-Object { $_.ExecutablePath -and [string]::Equals([string]$_.ExecutablePath,$exePath,[StringComparison]::OrdinalIgnoreCase) })
      foreach ($process in $newInstalled) { Stop-Process -Id $process.ProcessId -Force -ErrorAction Stop }
    } catch { Write-Warning "COMPANION_ROLLBACK_PROCESS_STOP_FAILED:$($_.Exception.Message)" }
    # The installed binary was replaced, so restore both native and embedded engine.
    Copy-Item -LiteralPath $backupExe -Destination $installedExe -Force
    if ($hadBackupEngine -and (Test-Path -LiteralPath $backupEngine -PathType Leaf)) {
      Copy-Item -LiteralPath $backupEngine -Destination $installedEngine -Force
    } elseif (!$hadBackupEngine -and (Test-Path -LiteralPath $installedEngine -PathType Leaf)) {
      Remove-Item -LiteralPath $installedEngine -Force
    }
    if ($portraitReplaced) {
      if ($hadBackupPortrait -and (Test-Path -LiteralPath $backupPortrait -PathType Leaf)) {
        Copy-Item -LiteralPath $backupPortrait -Destination $installedPortrait -Force
      } elseif (!$hadBackupPortrait -and (Test-Path -LiteralPath $installedPortrait -PathType Leaf)) {
        Remove-Item -LiteralPath $installedPortrait -Force
      }
    }
  }
  if (Test-Path -LiteralPath $stagedPortrait) { Remove-Item -LiteralPath $stagedPortrait -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $backupPortrait) { Remove-Item -LiteralPath $backupPortrait -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $stagedExe) { Remove-Item -LiteralPath $stagedExe -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $stagedEngine) { Remove-Item -LiteralPath $stagedEngine -Force -ErrorAction SilentlyContinue }
  # If failure happened before replacement, the previous installed binary is
  # untouched. Restart it only when the old process was stopped successfully.
  $currentNative = @(Get-CimInstance Win32_Process -Filter "Name = 'MEL-Companion.exe'" |
    Where-Object { $_.ExecutablePath -and [string]::Equals([string]$_.ExecutablePath,$exePath,[StringComparison]::OrdinalIgnoreCase) })
  if (!$currentNative.Count) { Start-Process -FilePath $installedExe | Out-Null }
  throw $upgradeError
}) { throw 'COMPANION_SUPPORT_MANIFEST_INVALID' }
    $supportPins[$name] = [string]$record.sha256
  }
  foreach ($name in $supportUpdates) {
    if (!$supportPins.ContainsKey($name)) { throw "COMPANION_SUPPORT_MANIFEST_ENTRY_MISSING:$name" }
  }
}
function Assert-SupportBytes([string]$Path,[string]$Name) {
  $item = Get-Item -LiteralPath $Path -Force
  if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      !$supportPins.ContainsKey($Name) -or
      (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ine $supportPins[$Name]) {
    throw "COMPANION_SUPPORT_PACKAGE_BYTES_CHANGED:$Name"
  }
}
foreach ($name in $supportUpdates) {
  Assert-SupportBytes (Join-Path $PSScriptRoot $name) $name
}
function Install-SupportUpdates([string[]]$names) {
  $changed = New-Object System.Collections.Generic.List[object]
  try {
    foreach ($name in $names) {
      $from = Join-Path $PSScriptRoot $name
      $to = Join-Path $melDir $name
      $staged = $to + '.new'
      $backup = $to + '.previous'
      $hadOriginal = Test-Path -LiteralPath $to -PathType Leaf
      if ($hadOriginal) { Copy-Item -LiteralPath $to -Destination $backup -Force }
      Copy-Item -LiteralPath $from -Destination $staged -Force
      if ((Get-FileHash -LiteralPath $staged -Algorithm SHA256).Hash -ne
          (Get-FileHash -LiteralPath $from -Algorithm SHA256).Hash) {
        throw "COMPANION_SUPPORT_STAGING_HASH_MISMATCH:$name"
      }
      if ($hadOriginal) { [System.IO.File]::Replace($staged,$to,[NullString]::Value) }
      else { Move-Item -LiteralPath $staged -Destination $to -Force }
      $changed.Add([pscustomobject]@{Path=$to;Backup=$backup;HadOriginal=$hadOriginal})
    }
  } catch {
    $supportError = $_
    for ($i=$changed.Count-1; $i -ge 0; $i--) {
      $entry = $changed[$i]
      try {
        if ($entry.HadOriginal -and (Test-Path -LiteralPath $entry.Backup -PathType Leaf)) {
          Copy-Item -LiteralPath $entry.Backup -Destination $entry.Path -Force
        } elseif (Test-Path -LiteralPath $entry.Path -PathType Leaf) {
          Remove-Item -LiteralPath $entry.Path -Force
        }
      } catch { Write-Warning "COMPANION_SUPPORT_ROLLBACK_FAILED:$($entry.Path)" }
    }
    foreach ($name in $names) {
      $staged = (Join-Path $melDir $name) + '.new'
      if (Test-Path -LiteralPath $staged) { Remove-Item -LiteralPath $staged -Force -ErrorAction SilentlyContinue }
    }
    throw $supportError
  }
  foreach ($entry in $changed) {
    if (Test-Path -LiteralPath $entry.Backup) { Remove-Item -LiteralPath $entry.Backup -Force -ErrorAction SilentlyContinue }
  }
  return $changed.Count
}

function Get-ValidPublisher([string]$Path) {
  $signature = Get-AuthenticodeSignature -LiteralPath $Path
  if ($signature.Status -ne 'Valid' -or $null -eq $signature.SignerCertificate -or
      [string]$signature.SignerCertificate.Thumbprint -notmatch '^[0-9A-Fa-f]{40}$') {
    throw 'COMPANION_NATIVE_PACKAGE_SIGNATURE_INVALID'
  }
  return $signature.SignerCertificate.Thumbprint.ToUpperInvariant()
}
function Assert-PinnedPackageFile([string]$Path,[string]$Hash,[string]$Publisher) {
  if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -cne $Hash) {
    throw 'COMPANION_NATIVE_PACKAGE_BYTES_CHANGED'
  }
  if ((Get-ValidPublisher $Path) -cne $Publisher) {
    throw 'COMPANION_NATIVE_PACKAGE_SIGNER_MISMATCH'
  }
  if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -cne $Hash) {
    throw 'COMPANION_NATIVE_PACKAGE_BYTES_CHANGED'
  }
}
$nativeUpdateNeeded = ($previousHash -ne $newHash -or !$engineCurrent)
if ($nativeUpdateNeeded) {
  $packageSigner = $null
  foreach ($signedPath in @($PSCommandPath,$packageExe,$packageEngine)) {
    $thumbprint = Get-ValidPublisher $signedPath
    if ($null -eq $packageSigner) { $packageSigner = $thumbprint }
    elseif ($packageSigner -cne $thumbprint) { throw 'COMPANION_NATIVE_PACKAGE_SIGNER_MISMATCH' }
  }
  # Unsigned legacy installations or certificate rotations require an
  # independently approved publisher pin, never one derived from the candidate.
  if ($ExpectedSignerThumbprint) {
    if ($ExpectedSignerThumbprint -notmatch '^[0-9A-Fa-f]{40}$') { throw 'COMPANION_NATIVE_PUBLISHER_PIN_INVALID' }
    $approvedPublisher = $ExpectedSignerThumbprint.ToUpperInvariant()
  } else {
    try { $approvedPublisher = Get-ValidPublisher $installedExe }
    catch { throw 'COMPANION_NATIVE_PUBLISHER_PIN_REQUIRED' }
  }
  if ($packageSigner -cne $approvedPublisher) { throw 'COMPANION_NATIVE_PACKAGE_SIGNER_MISMATCH' }
  Assert-PinnedPackageFile $packageExe $newHash $approvedPublisher
  Assert-PinnedPackageFile $packageEngine $expectedEngineHash $approvedPublisher
}
if (!$nativeUpdateNeeded -and $supportUpdates.Count -eq 0) {
  Write-Host 'Application native, moteur et scripts deja a jour. Appairage conserve.'
  return
}
Write-Host "PC existant : $($config.computer_id)"
Write-Host 'Cette operation conserve computer.json et ne modifie aucun fichier avant confirmation.'
$approval = Read-Host 'Confirmer la mise a jour native et des scripts ? Tapez METTRE_A_JOUR'
if ($approval -cne 'METTRE_A_JOUR') { throw 'COMPANION_UPDATE_NOT_APPROVED' }
if (!$nativeUpdateNeeded) {
  $supportUpdated = Install-SupportUpdates -names $supportUpdates
  if ($supportUpdated) { Write-Host "Ressources locales mises a jour : $supportUpdated." }
  Write-Host 'Ressources mises a jour. Application native, moteur et appairage conserves.'
  return
}
Assert-PinnedPackageFile $packageExe $newHash $approvedPublisher
Assert-PinnedPackageFile $packageEngine $expectedEngineHash $approvedPublisher
if ((Get-FileHash -LiteralPath $installedExe -Algorithm SHA256).Hash -cne $previousHash) {
  throw 'COMPANION_NATIVE_INSTALLED_BYTES_CHANGED'
}
Write-Host 'La mise a jour native redemarre MEL Companion.'
$backupExe = Join-Path $melDir 'MEL-Companion.exe.previous'
$backupEngine = Join-Path $melDir 'MEL-Computer-Companion.ps1.previous'
$hadBackupEngine = Test-Path -LiteralPath $installedEngine -PathType Leaf
Copy-Item -LiteralPath $installedExe -Destination $backupExe -Force
if (Test-Path -LiteralPath $installedEngine) {
  Copy-Item -LiteralPath $installedEngine -Destination $backupEngine -Force
}
# Stop and replace only the local installed Companion and its supervised engine.
# Keep the whole shutdown/replacement/startup sequence inside the rollback boundary.
# Never stop arbitrary user PowerShell or other desktop applications.
$exePath = [IO.Path]::GetFullPath($installedExe)
$started = $null
$stagedExe = $installedExe + '.new.exe'
$stagedEngine = $installedEngine + '.new.ps1'
$nativeReplaced = $false
$portraitReplaced = $false
$hadBackupPortrait = $false
$installedPortrait = Join-Path $melDir 'MEL-portrait.png'
$backupPortrait = $installedPortrait + '.previous'
$stagedPortrait = $installedPortrait + '.new'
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
  Assert-PinnedPackageFile $stagedExe $newHash $approvedPublisher
  [System.IO.File]::Replace($stagedExe,$installedExe,[NullString]::Value)
  $nativeReplaced = $true
  # Install the portrait before process startup: the tray icon and initial forms
  # load it synchronously from the executable directory.
  if ($supportUpdates -contains 'MEL-portrait.png') {
    $installedPortrait = Join-Path $melDir 'MEL-portrait.png'
    $packagePortrait = Join-Path $PSScriptRoot 'MEL-portrait.png'
    $backupPortrait = $installedPortrait + '.previous'
    $stagedPortrait = $installedPortrait + '.new'
    $hadBackupPortrait = Test-Path -LiteralPath $installedPortrait -PathType Leaf
    if (!(Test-Path -LiteralPath $packagePortrait -PathType Leaf)) { throw 'COMPANION_PORTRAIT_PACKAGE_MISSING' }
    if ($hadBackupPortrait) { Copy-Item -LiteralPath $installedPortrait -Destination $backupPortrait -Force }
    Copy-Item -LiteralPath $packagePortrait -Destination $stagedPortrait -Force
    if ((Get-FileHash -LiteralPath $stagedPortrait -Algorithm SHA256).Hash -ne
        (Get-FileHash -LiteralPath $packagePortrait -Algorithm SHA256).Hash) {
      throw 'COMPANION_PORTRAIT_STAGING_HASH_MISMATCH'
    }
    if ($hadBackupPortrait) { [System.IO.File]::Replace($stagedPortrait,$installedPortrait,[NullString]::Value) }
    else { Move-Item -LiteralPath $stagedPortrait -Destination $installedPortrait -Force }
    $portraitReplaced = $true
    $supportUpdates = @($supportUpdates | Where-Object { $_ -ne 'MEL-portrait.png' })
  }
  # The signed standalone script contains an Authenticode block added after
  # the unsigned engine bytes were embedded in the EXE. Install the exact
  # validated package engine before startup; version-only embedding cannot
  # install a same-version signed release and must not overwrite this copy.
  Copy-Item -LiteralPath $packageEngine -Destination $stagedEngine -Force
  if ((Get-FileHash -LiteralPath $stagedEngine -Algorithm SHA256).Hash -ne $expectedEngineHash) {
    throw 'COMPANION_ENGINE_STAGING_HASH_MISMATCH'
  }
  Assert-PinnedPackageFile $stagedEngine $expectedEngineHash $approvedPublisher
  if (Test-Path -LiteralPath $installedEngine -PathType Leaf) {
    [System.IO.File]::Replace($stagedEngine,$installedEngine,[NullString]::Value)
  } else { Move-Item -LiteralPath $stagedEngine -Destination $installedEngine -Force }
  # Start the installed copy with the exact signed package engine already present.
  Assert-PinnedPackageFile $installedExe $newHash $approvedPublisher
  Assert-PinnedPackageFile $installedEngine $expectedEngineHash $approvedPublisher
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
  if (!(Test-Path -LiteralPath $installedEngine -PathType Leaf) -or
      (Get-FileHash -LiteralPath $installedEngine -Algorithm SHA256).Hash -ne $expectedEngineHash) {
    throw 'COMPANION_EMBEDDED_ENGINE_INSTALL_HASH_MISMATCH'
  }
  if (Test-Path -LiteralPath $stagedExe) { Remove-Item -LiteralPath $stagedExe -Force }
  # Only update adjacent MCP/support files after the installed EXE and its
  # embedded engine have both started and passed path/hash verification.
  $supportUpdated = Install-SupportUpdates -names $supportUpdates
  if ($supportUpdated) { Write-Host "Ressources locales mises a jour : $supportUpdated." }
  if (Test-Path -LiteralPath $backupPortrait) { Remove-Item -LiteralPath $backupPortrait -Force -ErrorAction SilentlyContinue }
  Write-Host 'Companion natif mis a jour dans le dossier MEL installe et demarre depuis cet emplacement.'
} catch {
  $upgradeError = $_
  # Stop the new process only if this updater actually replaced the installed EXE.
  if ($nativeReplaced) {
    try {
      if ($null -ne $started -and -not $started.HasExited) {
        Stop-Process -Id $started.Id -Force -ErrorAction Stop
        $started.WaitForExit(5000) | Out-Null
      }
      $newInstalled = @(Get-CimInstance Win32_Process -Filter "Name = 'MEL-Companion.exe'" |
        Where-Object { $_.ExecutablePath -and [string]::Equals([string]$_.ExecutablePath,$exePath,[StringComparison]::OrdinalIgnoreCase) })
      foreach ($process in $newInstalled) { Stop-Process -Id $process.ProcessId -Force -ErrorAction Stop }
    } catch { Write-Warning "COMPANION_ROLLBACK_PROCESS_STOP_FAILED:$($_.Exception.Message)" }
    # The installed binary was replaced, so restore both native and embedded engine.
    Copy-Item -LiteralPath $backupExe -Destination $installedExe -Force
    if ($hadBackupEngine -and (Test-Path -LiteralPath $backupEngine -PathType Leaf)) {
      Copy-Item -LiteralPath $backupEngine -Destination $installedEngine -Force
    } elseif (!$hadBackupEngine -and (Test-Path -LiteralPath $installedEngine -PathType Leaf)) {
      Remove-Item -LiteralPath $installedEngine -Force
    }
    if ($portraitReplaced) {
      if ($hadBackupPortrait -and (Test-Path -LiteralPath $backupPortrait -PathType Leaf)) {
        Copy-Item -LiteralPath $backupPortrait -Destination $installedPortrait -Force
      } elseif (!$hadBackupPortrait -and (Test-Path -LiteralPath $installedPortrait -PathType Leaf)) {
        Remove-Item -LiteralPath $installedPortrait -Force
      }
    }
  }
  if (Test-Path -LiteralPath $stagedPortrait) { Remove-Item -LiteralPath $stagedPortrait -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $backupPortrait) { Remove-Item -LiteralPath $backupPortrait -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $stagedExe) { Remove-Item -LiteralPath $stagedExe -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $stagedEngine) { Remove-Item -LiteralPath $stagedEngine -Force -ErrorAction SilentlyContinue }
  # If failure happened before replacement, the previous installed binary is
  # untouched. Restart it only when the old process was stopped successfully.
  $currentNative = @(Get-CimInstance Win32_Process -Filter "Name = 'MEL-Companion.exe'" |
    Where-Object { $_.ExecutablePath -and [string]::Equals([string]$_.ExecutablePath,$exePath,[StringComparison]::OrdinalIgnoreCase) })
  if (!$currentNative.Count) { Start-Process -FilePath $installedExe | Out-Null }
  throw $upgradeError
}