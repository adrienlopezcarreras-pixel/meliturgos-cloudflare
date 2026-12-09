# Inactive preparation primitive. A trusted Windows caller must provision
# private ACLs, bind directory/file handles and hold the common execution lane.
# Never use this copy as authority to move, delete or retire active quarantine.
function Copy-ViaHistoricalQuarantineEvidence {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory=$true)][string]$Source,
    [Parameter(Mandatory=$true)][string]$EvidenceDirectory,
    [Parameter(Mandatory=$true)][string]$ComputerId,
    [Parameter(Mandatory=$true)][string]$CommandId,
    [Parameter(Mandatory=$true)][string]$ExpectedSha256,
    [Parameter(Mandatory=$true)][long]$ExpectedLength
  )
  $ErrorActionPreference='Stop'
  if ($ComputerId -cnotmatch '^[A-Za-z0-9_.-]{1,128}$' -or
      $CommandId -cnotmatch '^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$' -or
      $ExpectedSha256 -cnotmatch '^[0-9a-f]{64}$' -or
      $ExpectedLength -lt 1 -or $ExpectedLength -gt 1048576) {
    throw 'VIA_HISTORICAL_COPY_INPUT_INVALID'
  }
  $sourcePath=[IO.Path]::GetFullPath($Source)
  $targetRoot=[IO.Path]::GetFullPath($EvidenceDirectory)
  $sourceLeaf=[IO.Path]::GetFileName($sourcePath)
  $prefix='result-'+$ComputerId+'.bin.quarantine-'
  if (-not $sourceLeaf.StartsWith($prefix,[StringComparison]::Ordinal) -or
      $sourceLeaf.Substring($prefix.Length) -cnotmatch '^[a-f0-9]{32}$') {
    throw 'VIA_HISTORICAL_COPY_SOURCE_NAME'
  }
  $sourceParent=[IO.Path]::GetDirectoryName($sourcePath)
  if (-not [string]::Equals([IO.Path]::GetDirectoryName($targetRoot),$sourceParent,[StringComparison]::OrdinalIgnoreCase) -or
      [IO.Path]::GetFileName($targetRoot) -cne 'historical-reconciliation-evidence') {
    throw 'VIA_HISTORICAL_COPY_DESTINATION'
  }
  # Reject visible reparse points; this is not handle-based ancestor binding.
  foreach($start in @($sourceParent,$targetRoot)) {
    $dir=[IO.DirectoryInfo]::new($start)
    while($null -ne $dir) {
      if (-not $dir.Exists -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'VIA_HISTORICAL_COPY_UNSAFE_DIRECTORY'
      }
      $dir=$dir.Parent
    }
  }
  $attrs=[IO.File]::GetAttributes($sourcePath)
  if ($attrs -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) {
    throw 'VIA_HISTORICAL_COPY_UNSAFE_SOURCE'
  }
  $destination=[IO.Path]::Combine($targetRoot,($CommandId+'.'+$ExpectedSha256+'.ciphertext'))
  $inputStream=$null
  $outputStream=$null
  $sha=$null
  try {
    $inputStream=[IO.FileStream]::new($sourcePath,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
    if ($inputStream.Length -ne $ExpectedLength) { throw 'VIA_HISTORICAL_COPY_LENGTH_MISMATCH' }
    $sha=[Security.Cryptography.SHA256]::Create()
    $actual=[BitConverter]::ToString($sha.ComputeHash($inputStream)).Replace('-','').ToLowerInvariant()
    if ($actual -cne $ExpectedSha256) { throw 'VIA_HISTORICAL_COPY_HASH_MISMATCH' }
    $inputStream.Position=0
    # CreateNew never overwrites an earlier copy or incomplete transaction.
    # An interrupted copy is preserved, not repaired or deleted automatically.
    $outputStream=[IO.FileStream]::new($destination,[IO.FileMode]::CreateNew,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None,4096,[IO.FileOptions]::WriteThrough)
    $inputStream.CopyTo($outputStream)
    $outputStream.Flush($true)
    $outputStream.Position=0
    $copied=[BitConverter]::ToString($sha.ComputeHash($outputStream)).Replace('-','').ToLowerInvariant()
    if ($outputStream.Length -ne $ExpectedLength -or $copied -cne $ExpectedSha256) {
      throw 'VIA_HISTORICAL_COPY_READBACK_MISMATCH'
    }
    $inputStream.Position=0
    $again=[BitConverter]::ToString($sha.ComputeHash($inputStream)).Replace('-','').ToLowerInvariant()
    if ($inputStream.Length -ne $ExpectedLength -or $again -cne $ExpectedSha256) {
      throw 'VIA_HISTORICAL_COPY_SOURCE_CHANGED'
    }
    return [pscustomobject]@{
      schema='via.companion.historical-evidence-copy.v1'
      state='COPY_VERIFIED_ORIGINAL_RETAINED'
      sha256=$ExpectedSha256
      length=$ExpectedLength
      reconciliation_authorized=$false
      replay_fence_installed=$false
    }
  } finally {
    if ($null -ne $outputStream) { $outputStream.Dispose() }
    if ($null -ne $inputStream) { $inputStream.Dispose() }
    if ($null -ne $sha) { $sha.Dispose() }
  }
}
