param(
  [Parameter(Mandatory=$true)][string]$StageDir,
  [Parameter(Mandatory=$true)][string]$MetadataPath,
  [Parameter(Mandatory=$true)][string]$PackagePath,
  [Parameter(Mandatory=$true)][string]$SourceSha,
  [Parameter(Mandatory=$true)][string]$Version,
  [Parameter(Mandatory=$true)][string]$OutputDir
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Assert-PlainFile([string]$Path, [long]$Limit) {
  $item = Get-Item -LiteralPath $Path -Force
  if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or
      $item.Length -le 0 -or $item.Length -gt $Limit) {
    throw 'SIGNED_ENGINE_INPUT_FILE_INVALID'
  }
}
function Hash([string]$Path) {
  return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}
function Signer([string]$Path) {
  $signature = Get-AuthenticodeSignature -LiteralPath $Path
  if ($signature.Status -ne 'Valid' -or $null -eq $signature.SignerCertificate -or
      [string]$signature.SignerCertificate.Thumbprint -notmatch '^[0-9A-Fa-f]{40}$') {
    throw 'SIGNED_ENGINE_AUTHENTICODE_INVALID'
  }
  return $signature.SignerCertificate.Thumbprint.ToUpperInvariant()
}
function Assert-ManifestFile($Manifest, [string]$Name, [string]$Path) {
  $rows = @($Manifest.files | Where-Object { $_.name -ceq $Name })
  if ($rows.Count -ne 1 -or [string]$rows[0].sha256 -notmatch '^[0-9a-f]{64}$' -or
      (Get-Item -LiteralPath $Path).Length -ne $rows[0].bytes -or
      (Hash $Path) -cne $rows[0].sha256) {
    throw 'SIGNED_ENGINE_MANIFEST_ENTRY_MISMATCH'
  }
}
function Assert-ArchiveBinding([string]$Path, $Meta, [string]$ManifestPath, [string]$Engine, [string]$Exe) {
  Assert-PlainFile $Path 256MB
  if ([IO.Path]::GetFileName($Path) -cne $Meta.package) { throw 'SIGNED_ENGINE_PACKAGE_NAME_MISMATCH' }
  Add-Type -AssemblyName System.IO.Compression
  $stream = [IO.File]::Open((Get-Item -LiteralPath $Path).FullName,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
  try {
    $archiveHash = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($archiveHash -cne $Meta.package_sha256) { throw 'SIGNED_ENGINE_PACKAGE_HASH_MISMATCH' }
    $stream.Position = 0
    $archive = [IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Read,$true)
    try {
      if ($archive.Entries.Count -gt 256) { throw 'SIGNED_ENGINE_PACKAGE_ENTRY_LIMIT' }
      foreach ($file in @(
        @{Name='release-manifest.json';Path=$ManifestPath},
        @{Name='MEL-Computer-Companion.ps1';Path=$Engine},
        @{Name='MEL-Companion.exe';Path=$Exe}
      )) {
        $rows = @($archive.Entries | Where-Object { $_.FullName -ieq $file.Name })
        if ($rows.Count -ne 1 -or $rows[0].FullName -cne $file.Name -or
            $rows[0].Length -ne (Get-Item -LiteralPath $file.Path).Length) {
          throw 'SIGNED_ENGINE_PACKAGE_ENTRY_MISMATCH'
        }
        $entryStream = $rows[0].Open()
        try {
          $entryHash = (Get-FileHash -InputStream $entryStream -Algorithm SHA256).Hash.ToLowerInvariant()
        } finally { $entryStream.Dispose() }
        if ($entryHash -cne (Hash $file.Path)) { throw 'SIGNED_ENGINE_PACKAGE_ENTRY_MISMATCH' }
      }
    } finally { $archive.Dispose() }
  } finally { $stream.Dispose() }
}
if ($SourceSha -cnotmatch '^[0-9a-f]{40}$' -or $Version -notmatch '^[0-9]+\.[0-9]+\.[0-9]+$') {
  throw 'SIGNED_ENGINE_RELEASE_ID_INVALID'
}
if (Test-Path -LiteralPath $OutputDir) { throw 'SIGNED_ENGINE_OUTPUT_EXISTS' }
$stage = Get-Item -LiteralPath $StageDir -Force
if (!$stage.PSIsContainer -or ($stage.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
  throw 'SIGNED_ENGINE_STAGE_INVALID'
}
$manifestPath = Join-Path $stage.FullName 'release-manifest.json'
$engine = Join-Path $stage.FullName 'MEL-Computer-Companion.ps1'
$exe = Join-Path $stage.FullName 'MEL-Companion.exe'
Assert-PlainFile $MetadataPath 1MB
Assert-PlainFile $manifestPath 1MB
Assert-PlainFile $engine 4MB
Assert-PlainFile $exe 64MB
$meta = Get-Content -LiteralPath $MetadataPath -Raw -Encoding UTF8 | ConvertFrom-Json
$manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
if ($meta.schema -cne 'mel.windows-release.v1' -or $meta.source_sha -cne $SourceSha -or
    $meta.version -cne $Version -or $meta.signed -isnot [bool] -or !$meta.signed -or
    $meta.package -cne "MEL-Windows-$Version.zip" -or $meta.package_sha256 -cnotmatch '^[0-9a-f]{64}$') {
  throw 'SIGNED_ENGINE_RELEASE_METADATA_INVALID'
}
if ($manifest.schema -cne 'mel.windows-release-manifest.v1' -or $manifest.source_sha -cne $SourceSha -or
    $manifest.version -cne $Version -or $manifest.platform -cne 'windows' -or
    (Hash $manifestPath) -cne $meta.manifest_sha256) {
  throw 'SIGNED_ENGINE_MANIFEST_ID_INVALID'
}
Assert-ManifestFile $manifest 'MEL-Computer-Companion.ps1' $engine
Assert-ManifestFile $manifest 'MEL-Companion.exe' $exe
Assert-ArchiveBinding $PackagePath $meta $manifestPath $engine $exe
$publisher = Signer $exe
if ((Signer $engine) -cne $publisher) { throw 'SIGNED_ENGINE_PUBLISHER_MISMATCH' }
$bytes = [IO.File]::ReadAllBytes($engine)
if ($bytes.Length -lt 3 -or $bytes.Length -gt 4MB -or
    $bytes[0] -ne 0xEF -or $bytes[1] -ne 0xBB -or $bytes[2] -ne 0xBF) {
  throw 'SIGNED_ENGINE_ENCODING_INVALID'
}
$text = [Text.UTF8Encoding]::new($false,$true).GetString($bytes,3,$bytes.Length-3)
$matches = [regex]::Matches($text,'(?m)^\s*\$Version\s*=\s*"([0-9]+\.[0-9]+\.[0-9]+)"[ \t]*\r?$')
if ($matches.Count -ne 1) { throw 'SIGNED_ENGINE_VERSION_INVALID' }
$engineVersion = $matches[0].Groups[1].Value
$engineHash = Hash $engine
$exeHash = Hash $exe
# Create only a fresh directory, never overwrite a production asset or a local installation.
$created = $false
$completed = $false
try {
  $out = New-Item -ItemType Directory -Path $OutputDir -ErrorAction Stop
  $created = $true
  $target = Join-Path $out.FullName 'MEL-Computer-Companion.ps1'
  $receipt = Join-Path $out.FullName 'signed-engine-receipt.json'
  $stream = [IO.File]::Open($target,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
  try { $stream.Write($bytes,0,$bytes.Length) } finally { $stream.Dispose() }
  if ((Hash $target) -cne $engineHash -or (Signer $target) -cne $publisher -or
      (Hash $target) -cne $engineHash) { throw 'SIGNED_ENGINE_STAGED_BYTES_INVALID' }
  $tokens = $null; $errors = $null
  [void][Management.Automation.Language.Parser]::ParseFile($target,[ref]$tokens,[ref]$errors)
  if ($errors.Count -ne 0) { throw 'SIGNED_ENGINE_SYNTAX_INVALID' }
  Assert-ManifestFile $manifest 'MEL-Computer-Companion.ps1' $target
  Assert-ManifestFile $manifest 'MEL-Companion.exe' $exe
  if ((Hash $exe) -cne $exeHash -or (Hash $manifestPath) -cne $meta.manifest_sha256) {
    throw 'SIGNED_ENGINE_SOURCE_CHANGED'
  }
  Assert-ArchiveBinding $PackagePath $meta $manifestPath $target $exe
  $proof = [ordered]@{
    schema = 'mel.windows-signed-engine-stage.v1'
    source_sha = $SourceSha
    desktop_version = $Version
    engine_version = $engineVersion
    engine_sha256 = $engineHash
    engine_bytes = $bytes.Length
    package_sha256 = $meta.package_sha256
    archive_entries_verified = $true
    manifest_sha256 = $meta.manifest_sha256
    package_exe_sha256 = $exeHash
    package_signer_thumbprint = $publisher
    authenticode_valid = $true
    installed_publisher_verified = $false
    production_deployed = $false
    activation_approved = $false
  }
  $proof | ConvertTo-Json -Compress | Set-Content -LiteralPath $receipt -Encoding UTF8 -NoNewline
  $completed = $true
  Write-Output 'SIGNED_ENGINE_STAGE_READY'
} finally {
  if ($created -and !$completed) {
    foreach ($name in @('MEL-Computer-Companion.ps1','signed-engine-receipt.json')) {
      $file = Join-Path $OutputDir $name
      if (Test-Path -LiteralPath $file -PathType Leaf) { Remove-Item -LiteralPath $file -Force }
    }
    Remove-Item -LiteralPath $OutputDir -ErrorAction SilentlyContinue
  }
}
