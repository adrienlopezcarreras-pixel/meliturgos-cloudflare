param(
  [Parameter(Mandatory=$true)][string]$Version,
  [Parameter(Mandatory=$true)][string]$SourceSha,
  [string]$OutputDir = "artifacts/windows",
  [switch]$Sign,
  [switch]$PrepareForExternalSigning,
  [switch]$FinalizeExternalSigning,
  [switch]$PackagePreparedUnsigned,
  [string]$ExpectedSignerThumbprint = ""
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

if (($PrepareForExternalSigning -and $FinalizeExternalSigning) -or
    ($Sign -and ($PrepareForExternalSigning -or $FinalizeExternalSigning))) {
  throw "WINDOWS_EXTERNAL_SIGN_MODE_CONFLICT"
}

# This mode can only package the untouched unsigned stage in the same checkout.
if ($PackagePreparedUnsigned -and ($Sign -or $PrepareForExternalSigning -or $FinalizeExternalSigning -or $ExpectedSignerThumbprint)) {
  throw "WINDOWS_EXTERNAL_SIGN_MODE_CONFLICT"
}

if ($Version -notmatch '^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$') {
  throw "WINDOWS_RELEASE_VERSION_INVALID"
}
if ($SourceSha -notmatch '^[0-9a-fA-F]{40}$') {
  throw "WINDOWS_RELEASE_SHA_INVALID"
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$assetDir = Join-Path $repoRoot "assets"
$stageRoot = Join-Path $repoRoot ".windows-release"
$stage = Join-Path $stageRoot "MEL-Windows-$Version"
$packageDir = Join-Path $repoRoot $OutputDir

if ($PackagePreparedUnsigned) {
  $head = (& git -C $repoRoot rev-parse HEAD)
  if ($LASTEXITCODE -ne 0 -or $head -cne $SourceSha.ToLowerInvariant()) { throw "WINDOWS_UNSIGNED_STAGE_SHA_MISMATCH" }
  if (-not (Test-Path -LiteralPath $stage -PathType Container)) { throw "WINDOWS_UNSIGNED_STAGE_MISSING" }
  $proofPath = Join-Path $stageRoot 'external-signing-stage.json'
  if (-not (Test-Path -LiteralPath $proofPath -PathType Leaf)) { throw "WINDOWS_UNSIGNED_STAGE_PROVENANCE_MISSING" }
  $proof = Get-Content -Raw -LiteralPath $proofPath | ConvertFrom-Json
  if ($proof.version -cne $Version -or $proof.source_sha -cne $SourceSha.ToLowerInvariant()) { throw "WINDOWS_UNSIGNED_STAGE_PROVENANCE_MISMATCH" }
  $actual = @(Get-ChildItem -LiteralPath $stage -Force | Sort-Object Name)
  $recorded = @($proof.files)
  if ($actual.Count -ne $recorded.Count -or $actual.Count -eq 0) { throw "WINDOWS_UNSIGNED_STAGE_INVENTORY_MISMATCH" }
  for ($i = 0; $i -lt $actual.Count; $i++) {
    $file = $actual[$i]
    if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $file.Name -cne $recorded[$i].name) { throw "WINDOWS_UNSIGNED_STAGE_INVENTORY_MISMATCH" }
    $digest = (Get-FileHash -Algorithm SHA256 -LiteralPath $file.FullName).Hash.ToLowerInvariant()
    if ($recorded[$i].sha256 -cne $digest) { throw "WINDOWS_UNSIGNED_STAGE_HASH_MISMATCH:$($file.Name)" }
  }
  if (-not (Test-Path -LiteralPath (Join-Path $stage 'MEL-Companion.exe') -PathType Leaf)) { throw "WINDOWS_UNSIGNED_STAGE_EXE_MISSING" }
  # The separately exported signing stage remains untouched. Consume the local
  # receipt so this unsigned archive cannot be mistaken for a signable stage.
  New-Item -ItemType Directory -Force -Path $packageDir | Out-Null
  Remove-Item -LiteralPath $proofPath -Force
  Write-Output 'WINDOWS_UNSIGNED_STAGE_REUSED_WITHOUT_RECOMPILE'
} elseif ($FinalizeExternalSigning) {
  if ([string]::IsNullOrWhiteSpace($ExpectedSignerThumbprint)) {
    throw "WINDOWS_EXTERNAL_SIGN_EXPECTED_SIGNER_REQUIRED"
  }
  if ($ExpectedSignerThumbprint.Length -ne 40 -or $ExpectedSignerThumbprint -match '[^0-9a-fA-F]') {
    throw "WINDOWS_EXTERNAL_SIGN_EXPECTED_SIGNER_REQUIRED"
  }
  $expectedSigner = $ExpectedSignerThumbprint.ToUpperInvariant()
  if (-not (Test-Path -LiteralPath $stage -PathType Container)) {
    throw "WINDOWS_EXTERNAL_SIGN_STAGE_MISSING"
  }
  $proofPath = Join-Path $stageRoot 'external-signing-stage.json'
  if (-not (Test-Path -LiteralPath $proofPath -PathType Leaf)) { throw "WINDOWS_EXTERNAL_SIGN_PROVENANCE_MISSING" }
  $proof = Get-Content -Raw -LiteralPath $proofPath | ConvertFrom-Json
  if ($proof.version -cne $Version -or $proof.source_sha -cne $SourceSha.ToLowerInvariant()) { throw "WINDOWS_EXTERNAL_SIGN_PROVENANCE_MISMATCH" }
  # The external signer may modify EXE/PS1 bytes only. Pin the full staged
  # file inventory and all non-signable file hashes to the preparation record.
  # Preparation and local finalization can run under different PowerShell
  # versions/cultures. Compare the exact inventory, not its sorting order.
  $actualFiles = @(Get-ChildItem -LiteralPath $stage -Force)
  $recordedFiles = @($proof.files)
  if ($recordedFiles.Count -ne $actualFiles.Count -or $actualFiles.Count -eq 0) { throw "WINDOWS_EXTERNAL_SIGN_INVENTORY_MISMATCH" }
  $recordsByName = [System.Collections.Generic.Dictionary[string,object]]::new([StringComparer]::Ordinal)
  $caseAliases = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  foreach ($record in $recordedFiles) {
    if ($null -eq $record -or $record.name -isnot [string] -or
        [string]::IsNullOrWhiteSpace($record.name) -or
        $record.name -cne [IO.Path]::GetFileName($record.name) -or
        $record.sha256 -isnot [string] -or $record.sha256 -cnotmatch '^[0-9a-f]{64}
    if ($file.Extension -notin @('.ps1', '.exe')) {
      $digest = (Get-FileHash -Algorithm SHA256 -LiteralPath $file.FullName).Hash.ToLowerInvariant()
      if ($record.sha256 -cne $digest) { throw "WINDOWS_EXTERNAL_SIGN_ASSET_CHANGED:$($file.Name)" }
    }
  }
  if ($recordsByName.Count -ne 0) { throw "WINDOWS_EXTERNAL_SIGN_INVENTORY_MISMATCH" }
  $filesToVerify = @(
    Get-ChildItem -LiteralPath $stage -Filter '*.ps1' -File
    Get-ChildItem -LiteralPath $stage -Filter '*.exe' -File
  )
  if (-not ($filesToVerify | Where-Object { $_.Name -ceq 'MEL-Companion.exe' })) { throw "WINDOWS_EXTERNAL_SIGN_COMPANION_EXE_MISSING" }
  if (-not ($filesToVerify | Where-Object { $_.Extension -eq '.ps1' })) { throw "WINDOWS_EXTERNAL_SIGN_PS1_MISSING" }
  # A valid signature alone is insufficient if an external signer accidentally
  # mixes certificates across the release. All signed assets must have the
  # same nonempty signer thumbprint; trust/identity still require release review.
  $releaseSignerThumbprint = $null
  foreach ($file in $filesToVerify) {
    $sig = Get-AuthenticodeSignature -FilePath $file.FullName
    if ($sig.Status -ne 'Valid') { throw "WINDOWS_EXTERNAL_SIGN_INVALID:$($file.Name):$($sig.Status)" }
    if ($null -eq $sig.SignerCertificate -or [string]::IsNullOrWhiteSpace($sig.SignerCertificate.Thumbprint)) {
      throw "WINDOWS_EXTERNAL_SIGN_SIGNER_MISSING:$($file.Name)"
    }
    $thumbprint = $sig.SignerCertificate.Thumbprint.ToUpperInvariant()
    if ($thumbprint -cne $expectedSigner) { throw "WINDOWS_EXTERNAL_SIGN_UNEXPECTED_SIGNER:$($file.Name)" }
    if ($null -eq $releaseSignerThumbprint) { $releaseSignerThumbprint = $thumbprint }
    elseif ($releaseSignerThumbprint -cne $thumbprint) {
      throw "WINDOWS_EXTERNAL_SIGN_SIGNER_MISMATCH:$($file.Name)"
    }
  }
} else {
if (Test-Path $stageRoot) { Remove-Item -Recurse -Force $stageRoot }
New-Item -ItemType Directory -Force -Path $stage | Out-Null
New-Item -ItemType Directory -Force -Path $packageDir | Out-Null

$files = @(
  "MEL-Computer-Setup.ps1",
  "MEL-Computer-Companion.ps1"
)

$updater = Join-Path $repoRoot 'windows-companion\\Update-MEL-Computer-Companion.ps1'
if (!(Test-Path -LiteralPath $updater -PathType Leaf)) { throw 'COMPANION_UPDATER_SOURCE_MISSING' }
Copy-Item -LiteralPath $updater -Destination (Join-Path $stage 'Update-MEL-Computer-Companion.ps1')
$updateLauncher = Join-Path $repoRoot 'windows-companion\\Mettre-a-jour-MEL.cmd'
if (!(Test-Path -LiteralPath $updateLauncher -PathType Leaf)) { throw 'COMPANION_UPDATE_LAUNCHER_MISSING' }
Copy-Item -LiteralPath $updateLauncher -Destination (Join-Path $stage 'Mettre-a-jour-MEL.cmd')

foreach ($name in $files) {
  $src = Join-Path $assetDir $name
  if (-not (Test-Path -LiteralPath $src -PathType Leaf)) { throw "WINDOWS_RELEASE_SOURCE_MISSING:$name" }
  Copy-Item -LiteralPath $src -Destination (Join-Path $stage $name)
}

# Package the bounded, local-only PowerShell diagnostic engine.
# It is copied by the desktop installer only when the complete pair is present.
$powerShellEngineFiles = @('MEL-PowerShell-Engine.psm1','MEL-PowerShell-Worker.ps1','Test-MEL-PowerShell-Engine.ps1')
foreach ($name in $powerShellEngineFiles) {
  $src = Join-Path $repoRoot (Join-Path 'windows-companion' $name)
  if (-not (Test-Path -LiteralPath $src -PathType Leaf)) { throw "POWERSHELL_ENGINE_SOURCE_MISSING:$name" }
  Copy-Item -LiteralPath $src -Destination (Join-Path $stage $name)
}

# Package the local interactive Wi-Fi pairing wizard (never invoked by a cloud job).
$androidPairSource = Join-Path $repoRoot "tools\android-companion\MEL-Android-WiFi-Pairing.ps1"
if (-not (Test-Path -LiteralPath $androidPairSource -PathType Leaf)) { throw "ANDROID_WIFI_PAIRING_HELPER_MISSING" }
Copy-Item -LiteralPath $androidPairSource -Destination (Join-Path $stage "MEL-Android-WiFi-Pairing.ps1")

# Package the owner-attended MINI read-only USB inspector and its offline parsers.
# Never invoked by the setup script, cloud relay or Windows boot.
$miniInspectorFiles = @(
  'local_readonly_preflight.py',
  'inspect_partitions.py',
  'inspect_ota_state.py',
  'inspect_image.py'
)
foreach ($name in $miniInspectorFiles) {
  $src = Join-Path $repoRoot (Join-Path 'tools\mini-updater' $name)
  if (!(Test-Path -LiteralPath $src -PathType Leaf)) { throw "MINI_USB_INSPECTOR_SOURCE_MISSING:$name" }
  Copy-Item -LiteralPath $src -Destination (Join-Path $stage $name)
}
$miniHelper = Join-Path $repoRoot 'windows-companion\MEL-MINI-USB-Preflight.ps1'
if (!(Test-Path -LiteralPath $miniHelper -PathType Leaf)) { throw 'MINI_USB_HELPER_SOURCE_MISSING' }
Copy-Item -LiteralPath $miniHelper -Destination (Join-Path $stage 'MEL-MINI-USB-Preflight.ps1')
$miniBackup = Join-Path $repoRoot 'windows-companion\MEL-MINI-USB-Backup.ps1'
if (!(Test-Path -LiteralPath $miniBackup -PathType Leaf)) { throw 'MINI_USB_BACKUP_SOURCE_MISSING' }
Copy-Item -LiteralPath $miniBackup -Destination (Join-Path $stage 'MEL-MINI-USB-Backup.ps1')
$miniInstaller = Join-Path $repoRoot 'dist\MEL-Waveshare-Flash.ps1'
if (!(Test-Path -LiteralPath $miniInstaller -PathType Leaf)) { throw 'MINI_FIRST_INSTALL_SOURCE_MISSING' }
Copy-Item -LiteralPath $miniInstaller -Destination (Join-Path $stage 'MEL-Waveshare-Flash.ps1')

# Ship the read-only owner-launched MCP bridge alongside the Companion.
# Do not start the bridge during installation or any background service.
foreach ($entry in @(@{ source='windows-companion\\Start-MEL-Companion-MCP.ps1'; name='Start-MEL-Companion-MCP.ps1' },@{ source='tools\\mel-companion-mcp.mjs'; name='mel-companion-mcp.mjs' })) {
  $src=Join-Path $repoRoot $entry.source
  if (-not (Test-Path -LiteralPath $src -PathType Leaf)) { throw "WINDOWS_MCP_SOURCE_MISSING:$($entry.name)" }
  Copy-Item -LiteralPath $src -Destination (Join-Path $stage $entry.name)
}

# Include owner-facing MCP setup instructions in the release ZIP.
$mcpGuide = Join-Path $repoRoot 'docs\\MEL-COMPANION-MCP-WINDOWS-LAUNCH.md'
if (!(Test-Path -LiteralPath $mcpGuide -PathType Leaf)) { throw 'WINDOWS_MCP_GUIDE_MISSING' }
Copy-Item -LiteralPath $mcpGuide -Destination (Join-Path $stage 'MEL-Companion-MCP-README.md')

# Packaged but never executed during installation or build.
$benchmarkSource = Join-Path $repoRoot "scripts\companion-local-ai-benchmark.ps1"
if (-not (Test-Path -LiteralPath $benchmarkSource -PathType Leaf)) { throw "WINDOWS_LOCAL_AI_BENCHMARK_MISSING" }
Copy-Item -LiteralPath $benchmarkSource -Destination (Join-Path $stage "MEL-Local-AI-Benchmark.ps1")

# Owner-run cleanup, started only from the Companion button.
foreach ($cleanupName in @("MEL-Grand-Nettoyage.ps1","MEL-Nettoyage-GitHub.ps1","MEL-Restaurer-Branches.ps1","MEL-Sauvegarde-Locale-D1.ps1")) {
  $cleanupSource = Join-Path $repoRoot ("windows-companion\" + $cleanupName)
  if (-not (Test-Path -LiteralPath $cleanupSource -PathType Leaf)) { throw "WINDOWS_CLEANUP_SCRIPT_MISSING" }
  Copy-Item -LiteralPath $cleanupSource -Destination (Join-Path $stage $cleanupName)
}

$desktopSource = Join-Path $repoRoot "windows-companion\MEL-Companion.cs"
if (-not (Test-Path -LiteralPath $desktopSource -PathType Leaf)) { throw "WINDOWS_DESKTOP_SOURCE_MISSING" }
$portraitSource = Join-Path $repoRoot "windows-companion\MEL-portrait.png"
if (-not (Test-Path -LiteralPath $portraitSource -PathType Leaf)) { throw "WINDOWS_PORTRAIT_MISSING" }
Copy-Item -LiteralPath $portraitSource -Destination (Join-Path $stage "MEL-portrait.png")
$companionSource = Join-Path $assetDir "MEL-Computer-Companion.ps1"
$desktopText = [IO.File]::ReadAllText($desktopSource,[Text.Encoding]::UTF8)
$versionMatch = [regex]::Match($desktopText, 'public const string Version = "([0-9]+\.[0-9]+\.[0-9]+)";')
if (!$versionMatch.Success -or $versionMatch.Groups[1].Value -cne $Version) { throw "WINDOWS_NATIVE_RELEASE_VERSION_MISMATCH" }
if ($desktopText -notmatch "__COMPANION_B64__") { throw "WINDOWS_DESKTOP_EMBED_PLACEHOLDER_MISSING" }
$companionB64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($companionSource))
$adbWifiSource = Join-Path $repoRoot "windows-companion\MEL-ADB-WiFi.ps1"
if (-not (Test-Path -LiteralPath $adbWifiSource -PathType Leaf)) { throw "WINDOWS_ADB_WIFI_SOURCE_MISSING" }
$adbWifiB64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($adbWifiSource))
$desktopBuildSource = Join-Path $stage "MEL-Companion.build.cs"
$desktopExe = Join-Path $stage "MEL-Companion.exe"
$unicodeEscape = [Text.RegularExpressions.MatchEvaluator]{
  param($match)
  return ('\u{0:X4}' -f [int][char]$match.Value[0])
}
$asciiDesktop = [Text.RegularExpressions.Regex]::Replace($desktopText,'[^\x00-\x7F]',$unicodeEscape)
$expandedSource = $asciiDesktop.Replace("__COMPANION_B64__",$companionB64).Replace("__ADB_WIFI_B64__",$adbWifiB64)
[IO.File]::WriteAllText($desktopBuildSource,$expandedSource,[Text.Encoding]::ASCII)
$cscCandidates = @(
  (Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"),
  (Join-Path $env:WINDIR "Microsoft.NET\Framework\v4.0.30319\csc.exe")
)
$csc = $cscCandidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
if (-not $csc) { throw "WINDOWS_CSC_COMPILER_MISSING" }
# Include the qualified native receipt components in every actual EXE build.
# This links storage/codec only; it creates no listener, key or execution grant.
$receiptCodecSource = Join-Path $repoRoot "windows-companion\ViaLocalActionReceiptContract.cs"
$receiptJournalSource = Join-Path $repoRoot "windows-companion\ViaLocalActionJournal.cs"
foreach ($source in @($receiptCodecSource,$receiptJournalSource)) {
  if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw "WINDOWS_NATIVE_RECEIPT_SOURCE_MISSING" }
}
$compileArgs = @(
  "/nologo",
  "/target:winexe",
  "/optimize+",
  "/out:$desktopExe",
  "/reference:System.Windows.Forms.dll",
  "/reference:System.Drawing.dll",
  "/reference:System.Web.Extensions.dll",
  "/reference:System.Security.dll",
  $desktopBuildSource,
  $receiptCodecSource,
  $receiptJournalSource
)
& $csc @compileArgs
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $desktopExe -PathType Leaf)) { throw "WINDOWS_DESKTOP_COMPILE_FAILED" }
Remove-Item -LiteralPath $desktopBuildSource -Force

$launcher = @(
  '@echo off',
  'start "" "%~dp0MEL-Companion.exe"'
) -join [Environment]::NewLine
Set-Content -LiteralPath (Join-Path $stage "Install-MEL.cmd") -Value $launcher -Encoding ASCII

if ($Sign) {
  $pfx = [string]$env:MEL_WINDOWS_SIGNING_PFX_BASE64
  $password = [string]$env:MEL_WINDOWS_SIGNING_PFX_PASSWORD
  if ([string]::IsNullOrWhiteSpace($pfx)) { throw "WINDOWS_SIGN_PFX_MISSING" }
  if ([string]::IsNullOrWhiteSpace($password)) { throw "WINDOWS_SIGN_PASSWORD_MISSING" }
  & (Join-Path $PSScriptRoot "sign-windows-release.ps1") -StageDir $stage -PfxBase64 $pfx -PfxPassword $password
}

if ($PrepareForExternalSigning) {
  $proofPath = Join-Path $stageRoot 'external-signing-stage.json'
  $inventory = @(
    Get-ChildItem -LiteralPath $stage -File | Sort-Object Name | ForEach-Object {
      [ordered]@{
        name = $_.Name
        sha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName).Hash.ToLowerInvariant()
      }
    }
  )
  [ordered]@{ version = $Version; source_sha = $SourceSha.ToLowerInvariant(); files = $inventory } |
    ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $proofPath -Encoding UTF8
  Write-Output 'WINDOWS_EXTERNAL_SIGN_STAGE_READY'
  return
}
} # End build/staging path; external finalization reuses staged files after verification.

$manifestFiles = @()
foreach ($file in Get-ChildItem -LiteralPath $stage -File | Sort-Object Name) {
  $hash = Get-FileHash -Algorithm SHA256 -LiteralPath $file.FullName
  $manifestFiles += [ordered]@{
    name = $file.Name
    bytes = [int64]$file.Length
    sha256 = $hash.Hash.ToLowerInvariant()
  }
}

$manifestCore = [ordered]@{
  schema = "mel.windows-release-manifest.v1"
  version = $Version
  source_sha = $SourceSha.ToLowerInvariant()
  platform = "windows"
  architecture = "any"
  source = "assets"
  files = $manifestFiles
}
$manifestJson = $manifestCore | ConvertTo-Json -Depth 8
$manifestPath = Join-Path $stage "release-manifest.json"
Set-Content -LiteralPath $manifestPath -Value $manifestJson -Encoding UTF8

$manifestHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $manifestPath).Hash.ToLowerInvariant()

$packageBase = "MEL-Windows-$Version"
$zipPath = Join-Path $packageDir "$packageBase.zip"
if (Test-Path $zipPath) { Remove-Item -Force $zipPath }

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zipStream = [IO.File]::Open($zipPath, [IO.FileMode]::CreateNew)
try {
  $archive = New-Object IO.Compression.ZipArchive($zipStream, [IO.Compression.ZipArchiveMode]::Create, $false)
  try {
    $epoch = [DateTimeOffset]::Parse("1980-01-01T00:00:00Z")
    foreach ($file in Get-ChildItem -LiteralPath $stage -File | Sort-Object Name) {
      $entry = $archive.CreateEntry($file.Name, [IO.Compression.CompressionLevel]::Optimal)
      $entry.LastWriteTime = $epoch
      $entryStream = $entry.Open()
      try {
        $input = [IO.File]::OpenRead($file.FullName)
        try { $input.CopyTo($entryStream) } finally { $input.Dispose() }
      } finally { $entryStream.Dispose() }
    }
  } finally { $archive.Dispose() }
} finally { $zipStream.Dispose() }

$zipHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $zipPath).Hash.ToLowerInvariant()
$releaseMeta = [ordered]@{
  schema = "mel.windows-release.v1"
  version = $Version
  source_sha = $SourceSha.ToLowerInvariant()
  manifest_sha256 = $manifestHash
  package = [IO.Path]::GetFileName($zipPath)
  package_sha256 = $zipHash
  signed = [bool]($Sign -or $FinalizeExternalSigning)
}
$releaseMetaPath = Join-Path $packageDir "$packageBase.release.json"
$releaseMeta | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $releaseMetaPath -Encoding UTF8

Write-Output ($releaseMeta | ConvertTo-Json -Compress)
 -or
        -not $caseAliases.Add($record.name)) {
      throw "WINDOWS_EXTERNAL_SIGN_INVENTORY_MISMATCH"
    }
    $recordsByName.Add($record.name, $record)
  }
  foreach ($file in $actualFiles) {
    if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        -not $recordsByName.ContainsKey($file.Name)) {
      throw "WINDOWS_EXTERNAL_SIGN_INVENTORY_MISMATCH"
    }
    $record = $recordsByName[$file.Name]
    [void]$recordsByName.Remove($file.Name)
    if ($file.Extension -notin @('.ps1', '.exe')) {
      $digest = (Get-FileHash -Algorithm SHA256 -LiteralPath $file.FullName).Hash.ToLowerInvariant()
      if ($record.sha256 -cne $digest) { throw "WINDOWS_EXTERNAL_SIGN_ASSET_CHANGED:$($file.Name)" }
    }
  }
  $filesToVerify = @(
    Get-ChildItem -LiteralPath $stage -Filter '*.ps1' -File
    Get-ChildItem -LiteralPath $stage -Filter '*.exe' -File
  )
  if (-not ($filesToVerify | Where-Object { $_.Name -ceq 'MEL-Companion.exe' })) { throw "WINDOWS_EXTERNAL_SIGN_COMPANION_EXE_MISSING" }
  if (-not ($filesToVerify | Where-Object { $_.Extension -eq '.ps1' })) { throw "WINDOWS_EXTERNAL_SIGN_PS1_MISSING" }
  # A valid signature alone is insufficient if an external signer accidentally
  # mixes certificates across the release. All signed assets must have the
  # same nonempty signer thumbprint; trust/identity still require release review.
  $releaseSignerThumbprint = $null
  foreach ($file in $filesToVerify) {
    $sig = Get-AuthenticodeSignature -FilePath $file.FullName
    if ($sig.Status -ne 'Valid') { throw "WINDOWS_EXTERNAL_SIGN_INVALID:$($file.Name):$($sig.Status)" }
    if ($null -eq $sig.SignerCertificate -or [string]::IsNullOrWhiteSpace($sig.SignerCertificate.Thumbprint)) {
      throw "WINDOWS_EXTERNAL_SIGN_SIGNER_MISSING:$($file.Name)"
    }
    $thumbprint = $sig.SignerCertificate.Thumbprint.ToUpperInvariant()
    if ($thumbprint -cne $expectedSigner) { throw "WINDOWS_EXTERNAL_SIGN_UNEXPECTED_SIGNER:$($file.Name)" }
    if ($null -eq $releaseSignerThumbprint) { $releaseSignerThumbprint = $thumbprint }
    elseif ($releaseSignerThumbprint -cne $thumbprint) {
      throw "WINDOWS_EXTERNAL_SIGN_SIGNER_MISMATCH:$($file.Name)"
    }
  }
} else {
if (Test-Path $stageRoot) { Remove-Item -Recurse -Force $stageRoot }
New-Item -ItemType Directory -Force -Path $stage | Out-Null
New-Item -ItemType Directory -Force -Path $packageDir | Out-Null

$files = @(
  "MEL-Computer-Setup.ps1",
  "MEL-Computer-Companion.ps1"
)

$updater = Join-Path $repoRoot 'windows-companion\\Update-MEL-Computer-Companion.ps1'
if (!(Test-Path -LiteralPath $updater -PathType Leaf)) { throw 'COMPANION_UPDATER_SOURCE_MISSING' }
Copy-Item -LiteralPath $updater -Destination (Join-Path $stage 'Update-MEL-Computer-Companion.ps1')
$updateLauncher = Join-Path $repoRoot 'windows-companion\\Mettre-a-jour-MEL.cmd'
if (!(Test-Path -LiteralPath $updateLauncher -PathType Leaf)) { throw 'COMPANION_UPDATE_LAUNCHER_MISSING' }
Copy-Item -LiteralPath $updateLauncher -Destination (Join-Path $stage 'Mettre-a-jour-MEL.cmd')

foreach ($name in $files) {
  $src = Join-Path $assetDir $name
  if (-not (Test-Path -LiteralPath $src -PathType Leaf)) { throw "WINDOWS_RELEASE_SOURCE_MISSING:$name" }
  Copy-Item -LiteralPath $src -Destination (Join-Path $stage $name)
}

# Package the bounded, local-only PowerShell diagnostic engine.
# It is copied by the desktop installer only when the complete pair is present.
$powerShellEngineFiles = @('MEL-PowerShell-Engine.psm1','MEL-PowerShell-Worker.ps1','Test-MEL-PowerShell-Engine.ps1')
foreach ($name in $powerShellEngineFiles) {
  $src = Join-Path $repoRoot (Join-Path 'windows-companion' $name)
  if (-not (Test-Path -LiteralPath $src -PathType Leaf)) { throw "POWERSHELL_ENGINE_SOURCE_MISSING:$name" }
  Copy-Item -LiteralPath $src -Destination (Join-Path $stage $name)
}

# Package the local interactive Wi-Fi pairing wizard (never invoked by a cloud job).
$androidPairSource = Join-Path $repoRoot "tools\android-companion\MEL-Android-WiFi-Pairing.ps1"
if (-not (Test-Path -LiteralPath $androidPairSource -PathType Leaf)) { throw "ANDROID_WIFI_PAIRING_HELPER_MISSING" }
Copy-Item -LiteralPath $androidPairSource -Destination (Join-Path $stage "MEL-Android-WiFi-Pairing.ps1")

# Package the owner-attended MINI read-only USB inspector and its offline parsers.
# Never invoked by the setup script, cloud relay or Windows boot.
$miniInspectorFiles = @(
  'local_readonly_preflight.py',
  'inspect_partitions.py',
  'inspect_ota_state.py',
  'inspect_image.py'
)
foreach ($name in $miniInspectorFiles) {
  $src = Join-Path $repoRoot (Join-Path 'tools\mini-updater' $name)
  if (!(Test-Path -LiteralPath $src -PathType Leaf)) { throw "MINI_USB_INSPECTOR_SOURCE_MISSING:$name" }
  Copy-Item -LiteralPath $src -Destination (Join-Path $stage $name)
}
$miniHelper = Join-Path $repoRoot 'windows-companion\MEL-MINI-USB-Preflight.ps1'
if (!(Test-Path -LiteralPath $miniHelper -PathType Leaf)) { throw 'MINI_USB_HELPER_SOURCE_MISSING' }
Copy-Item -LiteralPath $miniHelper -Destination (Join-Path $stage 'MEL-MINI-USB-Preflight.ps1')
$miniBackup = Join-Path $repoRoot 'windows-companion\MEL-MINI-USB-Backup.ps1'
if (!(Test-Path -LiteralPath $miniBackup -PathType Leaf)) { throw 'MINI_USB_BACKUP_SOURCE_MISSING' }
Copy-Item -LiteralPath $miniBackup -Destination (Join-Path $stage 'MEL-MINI-USB-Backup.ps1')
$miniInstaller = Join-Path $repoRoot 'dist\MEL-Waveshare-Flash.ps1'
if (!(Test-Path -LiteralPath $miniInstaller -PathType Leaf)) { throw 'MINI_FIRST_INSTALL_SOURCE_MISSING' }
Copy-Item -LiteralPath $miniInstaller -Destination (Join-Path $stage 'MEL-Waveshare-Flash.ps1')

# Ship the read-only owner-launched MCP bridge alongside the Companion.
# Do not start the bridge during installation or any background service.
foreach ($entry in @(@{ source='windows-companion\\Start-MEL-Companion-MCP.ps1'; name='Start-MEL-Companion-MCP.ps1' },@{ source='tools\\mel-companion-mcp.mjs'; name='mel-companion-mcp.mjs' })) {
  $src=Join-Path $repoRoot $entry.source
  if (-not (Test-Path -LiteralPath $src -PathType Leaf)) { throw "WINDOWS_MCP_SOURCE_MISSING:$($entry.name)" }
  Copy-Item -LiteralPath $src -Destination (Join-Path $stage $entry.name)
}

# Include owner-facing MCP setup instructions in the release ZIP.
$mcpGuide = Join-Path $repoRoot 'docs\\MEL-COMPANION-MCP-WINDOWS-LAUNCH.md'
if (!(Test-Path -LiteralPath $mcpGuide -PathType Leaf)) { throw 'WINDOWS_MCP_GUIDE_MISSING' }
Copy-Item -LiteralPath $mcpGuide -Destination (Join-Path $stage 'MEL-Companion-MCP-README.md')

# Packaged but never executed during installation or build.
$benchmarkSource = Join-Path $repoRoot "scripts\companion-local-ai-benchmark.ps1"
if (-not (Test-Path -LiteralPath $benchmarkSource -PathType Leaf)) { throw "WINDOWS_LOCAL_AI_BENCHMARK_MISSING" }
Copy-Item -LiteralPath $benchmarkSource -Destination (Join-Path $stage "MEL-Local-AI-Benchmark.ps1")

# Owner-run cleanup, started only from the Companion button.
foreach ($cleanupName in @("MEL-Grand-Nettoyage.ps1","MEL-Nettoyage-GitHub.ps1","MEL-Restaurer-Branches.ps1","MEL-Sauvegarde-Locale-D1.ps1")) {
  $cleanupSource = Join-Path $repoRoot ("windows-companion\" + $cleanupName)
  if (-not (Test-Path -LiteralPath $cleanupSource -PathType Leaf)) { throw "WINDOWS_CLEANUP_SCRIPT_MISSING" }
  Copy-Item -LiteralPath $cleanupSource -Destination (Join-Path $stage $cleanupName)
}

$desktopSource = Join-Path $repoRoot "windows-companion\MEL-Companion.cs"
if (-not (Test-Path -LiteralPath $desktopSource -PathType Leaf)) { throw "WINDOWS_DESKTOP_SOURCE_MISSING" }
$portraitSource = Join-Path $repoRoot "windows-companion\MEL-portrait.png"
if (-not (Test-Path -LiteralPath $portraitSource -PathType Leaf)) { throw "WINDOWS_PORTRAIT_MISSING" }
Copy-Item -LiteralPath $portraitSource -Destination (Join-Path $stage "MEL-portrait.png")
$companionSource = Join-Path $assetDir "MEL-Computer-Companion.ps1"
$desktopText = [IO.File]::ReadAllText($desktopSource,[Text.Encoding]::UTF8)
$versionMatch = [regex]::Match($desktopText, 'public const string Version = "([0-9]+\.[0-9]+\.[0-9]+)";')
if (!$versionMatch.Success -or $versionMatch.Groups[1].Value -cne $Version) { throw "WINDOWS_NATIVE_RELEASE_VERSION_MISMATCH" }
if ($desktopText -notmatch "__COMPANION_B64__") { throw "WINDOWS_DESKTOP_EMBED_PLACEHOLDER_MISSING" }
$companionB64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($companionSource))
$adbWifiSource = Join-Path $repoRoot "windows-companion\MEL-ADB-WiFi.ps1"
if (-not (Test-Path -LiteralPath $adbWifiSource -PathType Leaf)) { throw "WINDOWS_ADB_WIFI_SOURCE_MISSING" }
$adbWifiB64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($adbWifiSource))
$desktopBuildSource = Join-Path $stage "MEL-Companion.build.cs"
$desktopExe = Join-Path $stage "MEL-Companion.exe"
$unicodeEscape = [Text.RegularExpressions.MatchEvaluator]{
  param($match)
  return ('\u{0:X4}' -f [int][char]$match.Value[0])
}
$asciiDesktop = [Text.RegularExpressions.Regex]::Replace($desktopText,'[^\x00-\x7F]',$unicodeEscape)
$expandedSource = $asciiDesktop.Replace("__COMPANION_B64__",$companionB64).Replace("__ADB_WIFI_B64__",$adbWifiB64)
[IO.File]::WriteAllText($desktopBuildSource,$expandedSource,[Text.Encoding]::ASCII)
$cscCandidates = @(
  (Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"),
  (Join-Path $env:WINDIR "Microsoft.NET\Framework\v4.0.30319\csc.exe")
)
$csc = $cscCandidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
if (-not $csc) { throw "WINDOWS_CSC_COMPILER_MISSING" }
# Include the qualified native receipt components in every actual EXE build.
# This links storage/codec only; it creates no listener, key or execution grant.
$receiptCodecSource = Join-Path $repoRoot "windows-companion\ViaLocalActionReceiptContract.cs"
$receiptJournalSource = Join-Path $repoRoot "windows-companion\ViaLocalActionJournal.cs"
foreach ($source in @($receiptCodecSource,$receiptJournalSource)) {
  if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw "WINDOWS_NATIVE_RECEIPT_SOURCE_MISSING" }
}
$compileArgs = @(
  "/nologo",
  "/target:winexe",
  "/optimize+",
  "/out:$desktopExe",
  "/reference:System.Windows.Forms.dll",
  "/reference:System.Drawing.dll",
  "/reference:System.Web.Extensions.dll",
  "/reference:System.Security.dll",
  $desktopBuildSource,
  $receiptCodecSource,
  $receiptJournalSource
)
& $csc @compileArgs
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $desktopExe -PathType Leaf)) { throw "WINDOWS_DESKTOP_COMPILE_FAILED" }
Remove-Item -LiteralPath $desktopBuildSource -Force

$launcher = @(
  '@echo off',
  'start "" "%~dp0MEL-Companion.exe"'
) -join [Environment]::NewLine
Set-Content -LiteralPath (Join-Path $stage "Install-MEL.cmd") -Value $launcher -Encoding ASCII

if ($Sign) {
  $pfx = [string]$env:MEL_WINDOWS_SIGNING_PFX_BASE64
  $password = [string]$env:MEL_WINDOWS_SIGNING_PFX_PASSWORD
  if ([string]::IsNullOrWhiteSpace($pfx)) { throw "WINDOWS_SIGN_PFX_MISSING" }
  if ([string]::IsNullOrWhiteSpace($password)) { throw "WINDOWS_SIGN_PASSWORD_MISSING" }
  & (Join-Path $PSScriptRoot "sign-windows-release.ps1") -StageDir $stage -PfxBase64 $pfx -PfxPassword $password
}

if ($PrepareForExternalSigning) {
  $proofPath = Join-Path $stageRoot 'external-signing-stage.json'
  $inventory = @(
    Get-ChildItem -LiteralPath $stage -File | Sort-Object Name | ForEach-Object {
      [ordered]@{
        name = $_.Name
        sha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName).Hash.ToLowerInvariant()
      }
    }
  )
  [ordered]@{ version = $Version; source_sha = $SourceSha.ToLowerInvariant(); files = $inventory } |
    ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $proofPath -Encoding UTF8
  Write-Output 'WINDOWS_EXTERNAL_SIGN_STAGE_READY'
  return
}
} # End build/staging path; external finalization reuses staged files after verification.

$manifestFiles = @()
foreach ($file in Get-ChildItem -LiteralPath $stage -File | Sort-Object Name) {
  $hash = Get-FileHash -Algorithm SHA256 -LiteralPath $file.FullName
  $manifestFiles += [ordered]@{
    name = $file.Name
    bytes = [int64]$file.Length
    sha256 = $hash.Hash.ToLowerInvariant()
  }
}

$manifestCore = [ordered]@{
  schema = "mel.windows-release-manifest.v1"
  version = $Version
  source_sha = $SourceSha.ToLowerInvariant()
  platform = "windows"
  architecture = "any"
  source = "assets"
  files = $manifestFiles
}
$manifestJson = $manifestCore | ConvertTo-Json -Depth 8
$manifestPath = Join-Path $stage "release-manifest.json"
Set-Content -LiteralPath $manifestPath -Value $manifestJson -Encoding UTF8

$manifestHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $manifestPath).Hash.ToLowerInvariant()

$packageBase = "MEL-Windows-$Version"
$zipPath = Join-Path $packageDir "$packageBase.zip"
if (Test-Path $zipPath) { Remove-Item -Force $zipPath }

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zipStream = [IO.File]::Open($zipPath, [IO.FileMode]::CreateNew)
try {
  $archive = New-Object IO.Compression.ZipArchive($zipStream, [IO.Compression.ZipArchiveMode]::Create, $false)
  try {
    $epoch = [DateTimeOffset]::Parse("1980-01-01T00:00:00Z")
    foreach ($file in Get-ChildItem -LiteralPath $stage -File | Sort-Object Name) {
      $entry = $archive.CreateEntry($file.Name, [IO.Compression.CompressionLevel]::Optimal)
      $entry.LastWriteTime = $epoch
      $entryStream = $entry.Open()
      try {
        $input = [IO.File]::OpenRead($file.FullName)
        try { $input.CopyTo($entryStream) } finally { $input.Dispose() }
      } finally { $entryStream.Dispose() }
    }
  } finally { $archive.Dispose() }
} finally { $zipStream.Dispose() }

$zipHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $zipPath).Hash.ToLowerInvariant()
$releaseMeta = [ordered]@{
  schema = "mel.windows-release.v1"
  version = $Version
  source_sha = $SourceSha.ToLowerInvariant()
  manifest_sha256 = $manifestHash
  package = [IO.Path]::GetFileName($zipPath)
  package_sha256 = $zipHash
  signed = [bool]($Sign -or $FinalizeExternalSigning)
}
$releaseMetaPath = Join-Path $packageDir "$packageBase.release.json"
$releaseMeta | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $releaseMetaPath -Encoding UTF8

Write-Output ($releaseMeta | ConvertTo-Json -Compress)
