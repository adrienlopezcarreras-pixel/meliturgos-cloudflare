param(
  [Parameter(Mandatory=$true)][string]$PackageDir,
  [Parameter(Mandatory=$true)][string]$Version,
  [Parameter(Mandatory=$true)][string]$SourceSha,
  [string]$ExpectedSignerThumbprint = "",
  [string]$ExpectedSignedEngineSha256 = ""
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$repoRoot = Split-Path -Parent $PSScriptRoot
$resolvedPackageDir = if ([IO.Path]::IsPathRooted($PackageDir)) { $PackageDir } else { Join-Path $repoRoot $PackageDir }
if ($Version -notmatch '^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$') { throw 'WINDOWS_RELEASE_VERSION_INVALID' }
if ($SourceSha -notmatch '^[0-9a-fA-F]{40}$') { throw 'WINDOWS_RELEASE_SHA_INVALID' }
$packageBase = "MEL-Windows-$Version"
$zip = Join-Path $resolvedPackageDir "$packageBase.zip"
$metaPath = Join-Path $resolvedPackageDir "$packageBase.release.json"
if (-not (Test-Path -LiteralPath $zip -PathType Leaf)) { throw "WINDOWS_PACKAGE_MISSING" }
if (-not (Test-Path -LiteralPath $metaPath -PathType Leaf)) { throw "WINDOWS_RELEASE_METADATA_MISSING" }

$meta = Get-Content -Raw -Encoding UTF8 $metaPath | ConvertFrom-Json
if ($meta.schema -ne "mel.windows-release.v1") { throw "WINDOWS_RELEASE_SCHEMA_MISMATCH" }
if ($meta.version -ne $Version) { throw "WINDOWS_RELEASE_VERSION_MISMATCH" }
if ($meta.source_sha -ne $SourceSha.ToLowerInvariant()) { throw "WINDOWS_RELEASE_SHA_MISMATCH" }

if ($meta.package -cne [IO.Path]::GetFileName($zip)) { throw "WINDOWS_RELEASE_PACKAGE_NAME_MISMATCH" }

# Explicit local signed-package readback: both independent pins are mandatory.
$verifySigned = [bool]($ExpectedSignerThumbprint -or $ExpectedSignedEngineSha256)
if ($verifySigned) {
  if ($ExpectedSignerThumbprint -cnotmatch '^[0-9A-F]{40}

$actualZipHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $zip).Hash.ToLowerInvariant()
if ($actualZipHash -ne [string]$meta.package_sha256) { throw "WINDOWS_PACKAGE_CHECKSUM_MISMATCH" }

$tempRoot = if ([string]::IsNullOrWhiteSpace([string]$env:RUNNER_TEMP)) { [IO.Path]::GetTempPath() } else { [string]$env:RUNNER_TEMP }
$temp = Join-Path $tempRoot ("mel-windows-verify-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $temp | Out-Null
try {
  Expand-Archive -LiteralPath $zip -DestinationPath $temp -Force
  $manifestPath = Join-Path $temp "release-manifest.json"
  if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) { throw "WINDOWS_MANIFEST_MISSING" }
  $manifestHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $manifestPath).Hash.ToLowerInvariant()
  if ($manifestHash -cne [string]$meta.manifest_sha256) { throw "WINDOWS_MANIFEST_CHECKSUM_MISMATCH" }
  if (-not (Test-Path -LiteralPath (Join-Path $temp 'MEL-Waveshare-Flash.ps1') -PathType Leaf)) { throw 'WINDOWS_MINI_INSTALLER_MISSING' }
  $androidPair = Join-Path $temp "MEL-Android-WiFi-Pairing.ps1"
  if (-not (Test-Path -LiteralPath $androidPair -PathType Leaf)) { throw "WINDOWS_ANDROID_WIFI_PAIRING_HELPER_MISSING" }
  foreach ($name in @('MEL-MINI-USB-Preflight.ps1','local_readonly_preflight.py',
      'inspect_partitions.py','inspect_ota_state.py','inspect_image.py','MEL-MINI-USB-Backup.ps1')) {
    if (!(Test-Path -LiteralPath (Join-Path $temp $name) -PathType Leaf)) {
      throw "WINDOWS_MINI_USB_PREFLIGHT_FILE_MISSING:$name"
    }
  }
  # The updater and native UI require this complete PowerShell and portrait bundle.
  foreach ($name in @('MEL-PowerShell-Engine.psm1','MEL-PowerShell-Worker.ps1','Test-MEL-PowerShell-Engine.ps1','MEL-portrait.png')) {
    if (!(Test-Path -LiteralPath (Join-Path $temp $name) -PathType Leaf)) {
      throw "WINDOWS_COMPANION_RUNTIME_FILE_MISSING:$name"
    }
  }
  # The owner-consented MCP launcher and runtime must be delivered together.
  foreach ($name in @('Start-MEL-Companion-MCP.ps1','mel-companion-mcp.mjs','MEL-Companion-MCP-README.md')) {
    if (!(Test-Path -LiteralPath (Join-Path $temp $name) -PathType Leaf)) {
      throw "WINDOWS_MCP_FILE_MISSING:$name"
    }
  }
  # The owner-facing updater and its double-click entry point must both be in the ZIP.
  foreach ($name in @('Update-MEL-Computer-Companion.ps1','Mettre-a-jour-MEL.cmd','MEL-Computer-Companion.ps1','MEL-Companion.exe')) {
    if (!(Test-Path -LiteralPath (Join-Path $temp $name) -PathType Leaf)) {
      throw "WINDOWS_COMPANION_UPDATE_FILE_MISSING:$name"
    }
  }
  $updateLauncher = Get-Content -LiteralPath (Join-Path $temp 'Mettre-a-jour-MEL.cmd') -Raw
  if ($updateLauncher -notmatch 'Update-MEL-Computer-Companion\.ps1') {
    throw 'WINDOWS_COMPANION_UPDATE_LAUNCHER_TARGET_MISMATCH'
  }
  $benchmark = Join-Path $temp "MEL-Local-AI-Benchmark.ps1"
  if (-not (Test-Path -LiteralPath $benchmark -PathType Leaf)) { throw "WINDOWS_LOCAL_AI_BENCHMARK_MISSING" }
  $desktopExe = Join-Path $temp "MEL-Companion.exe"
  if (-not (Test-Path -LiteralPath $desktopExe -PathType Leaf)) { throw "WINDOWS_DESKTOP_EXE_MISSING" }
  if ((Get-Item -LiteralPath $desktopExe).Length -lt 50000) { throw "WINDOWS_DESKTOP_EXE_INVALID" }
  $manifest = Get-Content -Raw -Encoding UTF8 $manifestPath | ConvertFrom-Json
  if ($manifest.schema -ne "mel.windows-release-manifest.v1") { throw "WINDOWS_MANIFEST_SCHEMA_MISMATCH" }
  if ($manifest.version -ne $Version) { throw "WINDOWS_MANIFEST_VERSION_MISMATCH" }
  if ($manifest.source_sha -ne $SourceSha.ToLowerInvariant()) { throw "WINDOWS_MANIFEST_SHA_MISMATCH" }
  # The builder produces a flat archive and lists every payload file exactly once.
  $listed = @{}
  foreach ($row in @($manifest.files)) {
    $name = [string]$row.name
    if ([string]::IsNullOrWhiteSpace($name) -or $name -in @('.','..','release-manifest.json') -or $name -match '[\\/:]' -or [IO.Path]::GetFileName($name) -cne $name) {
      throw "WINDOWS_MANIFEST_FILE_NAME_INVALID:$name"
    }
    if ($listed.ContainsKey($name)) { throw "WINDOWS_MANIFEST_FILE_DUPLICATE:$name" }
    $listed[$name] = $true
    $path = Join-Path $temp $name
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "WINDOWS_MANIFEST_FILE_MISSING:$name" }
    if ((Get-Item -LiteralPath $path).Length -ne [int64]$row.bytes) { throw "WINDOWS_MANIFEST_FILE_SIZE_MISMATCH:$name" }
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash.ToLowerInvariant()
    if ($hash -cne [string]$row.sha256) { throw "WINDOWS_MANIFEST_FILE_HASH_MISMATCH:$name" }
  }
  foreach ($entry in Get-ChildItem -LiteralPath $temp -Force) {
    if ($entry.PSIsContainer) { throw "WINDOWS_PACKAGE_UNEXPECTED_DIRECTORY:$($entry.Name)" }
    if ($entry.Name -cne 'release-manifest.json' -and !$listed.ContainsKey($entry.Name)) {
      throw "WINDOWS_MANIFEST_UNLISTED_FILE:$($entry.Name)"
    }
  }
  # Check the final archive, not the pre-archive staging directory.
  if ($verifySigned) {
    $engine = Join-Path $temp 'MEL-Computer-Companion.ps1'
    if ((Get-FileHash -LiteralPath $engine -Algorithm SHA256).Hash.ToLowerInvariant() -cne $ExpectedSignedEngineSha256) {
      throw 'WINDOWS_RELEASE_SIGNED_READBACK_ENGINE_MISMATCH'
    }
    $targets = @(Get-ChildItem -LiteralPath $temp -File | Where-Object { $_.Extension -in @('.ps1','.exe') })
    foreach ($file in $targets) {
      $sig = Get-AuthenticodeSignature -LiteralPath $file.FullName
      if ($sig.Status -ne 'Valid' -or $null -eq $sig.SignerCertificate -or
          $sig.SignerCertificate.Thumbprint.ToUpperInvariant() -cne $ExpectedSignerThumbprint) {
        throw "WINDOWS_RELEASE_SIGNED_READBACK_SIGNATURE_INVALID:$($file.Name)"
      }
    }
    Write-Output 'WINDOWS_RELEASE_SIGNED_READBACK_VERIFIED'
  }
}
finally {
  if (Test-Path -LiteralPath $temp) { Remove-Item -Recurse -Force $temp }
}

Write-Output "WINDOWS_RELEASE_VERIFIED"
 -or
      $ExpectedSignedEngineSha256 -cnotmatch '^[0-9a-f]{64}

$actualZipHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $zip).Hash.ToLowerInvariant()
if ($actualZipHash -ne [string]$meta.package_sha256) { throw "WINDOWS_PACKAGE_CHECKSUM_MISMATCH" }

$tempRoot = if ([string]::IsNullOrWhiteSpace([string]$env:RUNNER_TEMP)) { [IO.Path]::GetTempPath() } else { [string]$env:RUNNER_TEMP }
$temp = Join-Path $tempRoot ("mel-windows-verify-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $temp | Out-Null
try {
  Expand-Archive -LiteralPath $zip -DestinationPath $temp -Force
  $manifestPath = Join-Path $temp "release-manifest.json"
  if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) { throw "WINDOWS_MANIFEST_MISSING" }
  $manifestHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $manifestPath).Hash.ToLowerInvariant()
  if ($manifestHash -cne [string]$meta.manifest_sha256) { throw "WINDOWS_MANIFEST_CHECKSUM_MISMATCH" }
  if (-not (Test-Path -LiteralPath (Join-Path $temp 'MEL-Waveshare-Flash.ps1') -PathType Leaf)) { throw 'WINDOWS_MINI_INSTALLER_MISSING' }
  $androidPair = Join-Path $temp "MEL-Android-WiFi-Pairing.ps1"
  if (-not (Test-Path -LiteralPath $androidPair -PathType Leaf)) { throw "WINDOWS_ANDROID_WIFI_PAIRING_HELPER_MISSING" }
  foreach ($name in @('MEL-MINI-USB-Preflight.ps1','local_readonly_preflight.py',
      'inspect_partitions.py','inspect_ota_state.py','inspect_image.py','MEL-MINI-USB-Backup.ps1')) {
    if (!(Test-Path -LiteralPath (Join-Path $temp $name) -PathType Leaf)) {
      throw "WINDOWS_MINI_USB_PREFLIGHT_FILE_MISSING:$name"
    }
  }
  # The updater and native UI require this complete PowerShell and portrait bundle.
  foreach ($name in @('MEL-PowerShell-Engine.psm1','MEL-PowerShell-Worker.ps1','Test-MEL-PowerShell-Engine.ps1','MEL-portrait.png')) {
    if (!(Test-Path -LiteralPath (Join-Path $temp $name) -PathType Leaf)) {
      throw "WINDOWS_COMPANION_RUNTIME_FILE_MISSING:$name"
    }
  }
  # The owner-consented MCP launcher and runtime must be delivered together.
  foreach ($name in @('Start-MEL-Companion-MCP.ps1','mel-companion-mcp.mjs','MEL-Companion-MCP-README.md')) {
    if (!(Test-Path -LiteralPath (Join-Path $temp $name) -PathType Leaf)) {
      throw "WINDOWS_MCP_FILE_MISSING:$name"
    }
  }
  # The owner-facing updater and its double-click entry point must both be in the ZIP.
  foreach ($name in @('Update-MEL-Computer-Companion.ps1','Mettre-a-jour-MEL.cmd','MEL-Computer-Companion.ps1','MEL-Companion.exe')) {
    if (!(Test-Path -LiteralPath (Join-Path $temp $name) -PathType Leaf)) {
      throw "WINDOWS_COMPANION_UPDATE_FILE_MISSING:$name"
    }
  }
  $updateLauncher = Get-Content -LiteralPath (Join-Path $temp 'Mettre-a-jour-MEL.cmd') -Raw
  if ($updateLauncher -notmatch 'Update-MEL-Computer-Companion\.ps1') {
    throw 'WINDOWS_COMPANION_UPDATE_LAUNCHER_TARGET_MISMATCH'
  }
  $benchmark = Join-Path $temp "MEL-Local-AI-Benchmark.ps1"
  if (-not (Test-Path -LiteralPath $benchmark -PathType Leaf)) { throw "WINDOWS_LOCAL_AI_BENCHMARK_MISSING" }
  $desktopExe = Join-Path $temp "MEL-Companion.exe"
  if (-not (Test-Path -LiteralPath $desktopExe -PathType Leaf)) { throw "WINDOWS_DESKTOP_EXE_MISSING" }
  if ((Get-Item -LiteralPath $desktopExe).Length -lt 50000) { throw "WINDOWS_DESKTOP_EXE_INVALID" }
  $manifest = Get-Content -Raw -Encoding UTF8 $manifestPath | ConvertFrom-Json
  if ($manifest.schema -ne "mel.windows-release-manifest.v1") { throw "WINDOWS_MANIFEST_SCHEMA_MISMATCH" }
  if ($manifest.version -ne $Version) { throw "WINDOWS_MANIFEST_VERSION_MISMATCH" }
  if ($manifest.source_sha -ne $SourceSha.ToLowerInvariant()) { throw "WINDOWS_MANIFEST_SHA_MISMATCH" }
  # The builder produces a flat archive and lists every payload file exactly once.
  $listed = @{}
  foreach ($row in @($manifest.files)) {
    $name = [string]$row.name
    if ([string]::IsNullOrWhiteSpace($name) -or $name -in @('.','..','release-manifest.json') -or $name -match '[\\/:]' -or [IO.Path]::GetFileName($name) -cne $name) {
      throw "WINDOWS_MANIFEST_FILE_NAME_INVALID:$name"
    }
    if ($listed.ContainsKey($name)) { throw "WINDOWS_MANIFEST_FILE_DUPLICATE:$name" }
    $listed[$name] = $true
    $path = Join-Path $temp $name
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "WINDOWS_MANIFEST_FILE_MISSING:$name" }
    if ((Get-Item -LiteralPath $path).Length -ne [int64]$row.bytes) { throw "WINDOWS_MANIFEST_FILE_SIZE_MISMATCH:$name" }
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash.ToLowerInvariant()
    if ($hash -cne [string]$row.sha256) { throw "WINDOWS_MANIFEST_FILE_HASH_MISMATCH:$name" }
  }
  foreach ($entry in Get-ChildItem -LiteralPath $temp -Force) {
    if ($entry.PSIsContainer) { throw "WINDOWS_PACKAGE_UNEXPECTED_DIRECTORY:$($entry.Name)" }
    if ($entry.Name -cne 'release-manifest.json' -and !$listed.ContainsKey($entry.Name)) {
      throw "WINDOWS_MANIFEST_UNLISTED_FILE:$($entry.Name)"
    }
  }
}
finally {
  if (Test-Path -LiteralPath $temp) { Remove-Item -Recurse -Force $temp }
}

Write-Output "WINDOWS_RELEASE_VERIFIED"
) {
    throw 'WINDOWS_RELEASE_SIGNED_READBACK_PINS_REQUIRED'
  }
  if ($meta.signed -isnot [bool] -or !$meta.signed) { throw 'WINDOWS_RELEASE_SIGNED_READBACK_UNSIGNED' }
}

$actualZipHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $zip).Hash.ToLowerInvariant()
if ($actualZipHash -ne [string]$meta.package_sha256) { throw "WINDOWS_PACKAGE_CHECKSUM_MISMATCH" }

$tempRoot = if ([string]::IsNullOrWhiteSpace([string]$env:RUNNER_TEMP)) { [IO.Path]::GetTempPath() } else { [string]$env:RUNNER_TEMP }
$temp = Join-Path $tempRoot ("mel-windows-verify-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $temp | Out-Null
try {
  Expand-Archive -LiteralPath $zip -DestinationPath $temp -Force
  $manifestPath = Join-Path $temp "release-manifest.json"
  if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) { throw "WINDOWS_MANIFEST_MISSING" }
  $manifestHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $manifestPath).Hash.ToLowerInvariant()
  if ($manifestHash -cne [string]$meta.manifest_sha256) { throw "WINDOWS_MANIFEST_CHECKSUM_MISMATCH" }
  if (-not (Test-Path -LiteralPath (Join-Path $temp 'MEL-Waveshare-Flash.ps1') -PathType Leaf)) { throw 'WINDOWS_MINI_INSTALLER_MISSING' }
  $androidPair = Join-Path $temp "MEL-Android-WiFi-Pairing.ps1"
  if (-not (Test-Path -LiteralPath $androidPair -PathType Leaf)) { throw "WINDOWS_ANDROID_WIFI_PAIRING_HELPER_MISSING" }
  foreach ($name in @('MEL-MINI-USB-Preflight.ps1','local_readonly_preflight.py',
      'inspect_partitions.py','inspect_ota_state.py','inspect_image.py','MEL-MINI-USB-Backup.ps1')) {
    if (!(Test-Path -LiteralPath (Join-Path $temp $name) -PathType Leaf)) {
      throw "WINDOWS_MINI_USB_PREFLIGHT_FILE_MISSING:$name"
    }
  }
  # The updater and native UI require this complete PowerShell and portrait bundle.
  foreach ($name in @('MEL-PowerShell-Engine.psm1','MEL-PowerShell-Worker.ps1','Test-MEL-PowerShell-Engine.ps1','MEL-portrait.png')) {
    if (!(Test-Path -LiteralPath (Join-Path $temp $name) -PathType Leaf)) {
      throw "WINDOWS_COMPANION_RUNTIME_FILE_MISSING:$name"
    }
  }
  # The owner-consented MCP launcher and runtime must be delivered together.
  foreach ($name in @('Start-MEL-Companion-MCP.ps1','mel-companion-mcp.mjs','MEL-Companion-MCP-README.md')) {
    if (!(Test-Path -LiteralPath (Join-Path $temp $name) -PathType Leaf)) {
      throw "WINDOWS_MCP_FILE_MISSING:$name"
    }
  }
  # The owner-facing updater and its double-click entry point must both be in the ZIP.
  foreach ($name in @('Update-MEL-Computer-Companion.ps1','Mettre-a-jour-MEL.cmd','MEL-Computer-Companion.ps1','MEL-Companion.exe')) {
    if (!(Test-Path -LiteralPath (Join-Path $temp $name) -PathType Leaf)) {
      throw "WINDOWS_COMPANION_UPDATE_FILE_MISSING:$name"
    }
  }
  $updateLauncher = Get-Content -LiteralPath (Join-Path $temp 'Mettre-a-jour-MEL.cmd') -Raw
  if ($updateLauncher -notmatch 'Update-MEL-Computer-Companion\.ps1') {
    throw 'WINDOWS_COMPANION_UPDATE_LAUNCHER_TARGET_MISMATCH'
  }
  $benchmark = Join-Path $temp "MEL-Local-AI-Benchmark.ps1"
  if (-not (Test-Path -LiteralPath $benchmark -PathType Leaf)) { throw "WINDOWS_LOCAL_AI_BENCHMARK_MISSING" }
  $desktopExe = Join-Path $temp "MEL-Companion.exe"
  if (-not (Test-Path -LiteralPath $desktopExe -PathType Leaf)) { throw "WINDOWS_DESKTOP_EXE_MISSING" }
  if ((Get-Item -LiteralPath $desktopExe).Length -lt 50000) { throw "WINDOWS_DESKTOP_EXE_INVALID" }
  $manifest = Get-Content -Raw -Encoding UTF8 $manifestPath | ConvertFrom-Json
  if ($manifest.schema -ne "mel.windows-release-manifest.v1") { throw "WINDOWS_MANIFEST_SCHEMA_MISMATCH" }
  if ($manifest.version -ne $Version) { throw "WINDOWS_MANIFEST_VERSION_MISMATCH" }
  if ($manifest.source_sha -ne $SourceSha.ToLowerInvariant()) { throw "WINDOWS_MANIFEST_SHA_MISMATCH" }
  # The builder produces a flat archive and lists every payload file exactly once.
  $listed = @{}
  foreach ($row in @($manifest.files)) {
    $name = [string]$row.name
    if ([string]::IsNullOrWhiteSpace($name) -or $name -in @('.','..','release-manifest.json') -or $name -match '[\\/:]' -or [IO.Path]::GetFileName($name) -cne $name) {
      throw "WINDOWS_MANIFEST_FILE_NAME_INVALID:$name"
    }
    if ($listed.ContainsKey($name)) { throw "WINDOWS_MANIFEST_FILE_DUPLICATE:$name" }
    $listed[$name] = $true
    $path = Join-Path $temp $name
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "WINDOWS_MANIFEST_FILE_MISSING:$name" }
    if ((Get-Item -LiteralPath $path).Length -ne [int64]$row.bytes) { throw "WINDOWS_MANIFEST_FILE_SIZE_MISMATCH:$name" }
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash.ToLowerInvariant()
    if ($hash -cne [string]$row.sha256) { throw "WINDOWS_MANIFEST_FILE_HASH_MISMATCH:$name" }
  }
  foreach ($entry in Get-ChildItem -LiteralPath $temp -Force) {
    if ($entry.PSIsContainer) { throw "WINDOWS_PACKAGE_UNEXPECTED_DIRECTORY:$($entry.Name)" }
    if ($entry.Name -cne 'release-manifest.json' -and !$listed.ContainsKey($entry.Name)) {
      throw "WINDOWS_MANIFEST_UNLISTED_FILE:$($entry.Name)"
    }
  }
}
finally {
  if (Test-Path -LiteralPath $temp) { Remove-Item -Recurse -Force $temp }
}

Write-Output "WINDOWS_RELEASE_VERIFIED"
