# Inactive historical reconciliation preparation only.
# Requires trusted caller, existing shared lane lease, private ACLs and
# handle-bound directories. The checks here do not prove those properties.
# No runtime admission, original retirement, execution or replay authority.
function Write-ViaHistoricalPreparationRecord {
  param([string]$Path,[System.Collections.IDictionary]$Record)
  $plain=$null; $encrypted=$null; $readback=$null; $decoded=$null; $stream=$null
  try {
    $text=ConvertTo-Json -InputObject $Record -Depth 4 -Compress
    $plain=[Text.Encoding]::UTF8.GetBytes($text)
    $encrypted=[Security.Cryptography.ProtectedData]::Protect($plain,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
    $stream=[IO.FileStream]::new($Path,[IO.FileMode]::CreateNew,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None,4096,[IO.FileOptions]::WriteThrough)
    $stream.Write($encrypted,0,$encrypted.Length)
    $stream.Flush($true)
    if ($stream.Length -ne $encrypted.Length) { throw 'VIA_HISTORICAL_RECORD_LENGTH' }
    $stream.Position=0
    $readback=[byte[]]::new($encrypted.Length)
    $offset=0
    while($offset -lt $readback.Length) {
      $n=$stream.Read($readback,$offset,$readback.Length-$offset)
      if ($n -le 0) { throw 'VIA_HISTORICAL_RECORD_READBACK' }
      $offset+=$n
    }
    $decoded=[Security.Cryptography.ProtectedData]::Unprotect($readback,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
    if ([Text.Encoding]::UTF8.GetString($decoded) -cne $text) { throw 'VIA_HISTORICAL_RECORD_MISMATCH' }
  } finally {
    if ($null -ne $stream) { $stream.Dispose() }
    foreach($bytes in @($plain,$encrypted,$readback,$decoded)) {
      if ($bytes -is [byte[]]) { [Array]::Clear($bytes,0,$bytes.Length) }
    }
  }
}

function Initialize-ViaHistoricalReconciliationPreparation {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory=$true)][IO.FileStream]$Lease,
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
    throw 'VIA_HISTORICAL_PREPARATION_INPUT'
  }
  $sourcePath=[IO.Path]::GetFullPath($Source)
  $root=[IO.Path]::GetFullPath($EvidenceDirectory)
  $parent=[IO.Path]::GetDirectoryName($sourcePath)
  $leaf=[IO.Path]::GetFileName($sourcePath)
  $base='result-'+$ComputerId+'.bin'
  $prefix=$base+'.quarantine-'
  if (-not $leaf.StartsWith($prefix,[StringComparison]::Ordinal) -or
      $leaf.Substring($prefix.Length) -cnotmatch '^[a-f0-9]{32}$' -or
      -not [string]::Equals([IO.Path]::GetDirectoryName($root),$parent,[StringComparison]::OrdinalIgnoreCase) -or
      [IO.Path]::GetFileName($root) -cne 'historical-reconciliation-evidence') {
    throw 'VIA_HISTORICAL_PREPARATION_PATH'
  }
  $lane=[IO.Path]::Combine($parent,$base+'.lane-lock')
  if (-not $Lease.CanRead -or -not $Lease.CanWrite -or $Lease.SafeFileHandle.IsClosed -or
      $Lease.SafeFileHandle.IsInvalid -or
      -not [string]::Equals([IO.Path]::GetFullPath($Lease.Name),$lane,[StringComparison]::OrdinalIgnoreCase)) {
    throw 'VIA_HISTORICAL_PREPARATION_LEASE'
  }
  foreach($start in @($parent,$root)) {
    $dir=[IO.DirectoryInfo]::new($start)
    while($null -ne $dir) {
      if (-not $dir.Exists -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'VIA_HISTORICAL_PREPARATION_DIRECTORY'
      }
      $dir=$dir.Parent
    }
  }
  if ([IO.File]::GetAttributes($sourcePath) -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) {
    throw 'VIA_HISTORICAL_PREPARATION_SOURCE'
  }
  $inputStream=$null; $cipher=$null; $plain=$null; $sha=$null; $receipt=$null
  try {
    $inputStream=[IO.FileStream]::new($sourcePath,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
    if ($inputStream.Length -ne $ExpectedLength) { throw 'VIA_HISTORICAL_PREPARATION_LENGTH' }
    $cipher=[byte[]]::new([int]$ExpectedLength)
    $offset=0
    while($offset -lt $cipher.Length) {
      $n=$inputStream.Read($cipher,$offset,$cipher.Length-$offset)
      if ($n -le 0) { throw 'VIA_HISTORICAL_PREPARATION_READ' }
      $offset+=$n
    }
    $sha=[Security.Cryptography.SHA256]::Create()
    $actual=[BitConverter]::ToString($sha.ComputeHash($cipher)).Replace('-','').ToLowerInvariant()
    if ($actual -cne $ExpectedSha256) { throw 'VIA_HISTORICAL_PREPARATION_DIGEST' }
    try {
      $plain=[Security.Cryptography.ProtectedData]::Unprotect($cipher,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
      $receipt=ConvertFrom-Json -InputObject ([Text.Encoding]::UTF8.GetString($plain)) -ErrorAction Stop
    } catch { throw 'VIA_HISTORICAL_PREPARATION_RECEIPT_UNREADABLE' }
    if ($receipt.command_id -cne $CommandId -or $receipt.ok -isnot [bool] -or @($receipt.result.outputs).Count -ne 1) {
      throw 'VIA_HISTORICAL_PREPARATION_RECEIPT_IDENTITY'
    }
    $output=@($receipt.result.outputs)[0]
    if ($output.action -cne 'system.exec' -or
        ($output.exit_code -isnot [int] -and $output.exit_code -isnot [long]) -or
        ($output.duration_ms -isnot [int] -and $output.duration_ms -isnot [long]) -or
        $output.duration_ms -lt 1 -or
        $output.stdout_truncated -isnot [bool] -or $output.stderr_truncated -isnot [bool]) {
      throw 'VIA_HISTORICAL_PREPARATION_RECEIPT_FIELDS'
    }
    $record=[ordered]@{
      schema='via.companion.historical-preparation.v1'
      phase='INTENT'
      computer_id=$ComputerId; command_id=$CommandId
      archive_sha256=$ExpectedSha256; archive_length=$ExpectedLength
      receipt_ok=[bool]$receipt.ok; action='system.exec'; exit_code=[long]$output.exit_code
      duration_ms=[long]$output.duration_ms
      stdout_truncated=[bool]$output.stdout_truncated; stderr_truncated=[bool]$output.stderr_truncated
      reconciliation_authorized=$false; replay_fence_installed=$false
    }
    # Create-only intent before copy. Any failure leaves the evidence intact.
    # An existing record, even if partial, never authorizes a retry.
    $stem=$CommandId+'.'+$ExpectedSha256
    Write-ViaHistoricalPreparationRecord -Path ([IO.Path]::Combine($root,$stem+'.intent')) -Record $record
    $copy=Copy-ViaHistoricalQuarantineEvidence -Source $sourcePath -EvidenceDirectory $root -ComputerId $ComputerId -CommandId $CommandId -ExpectedSha256 $ExpectedSha256 -ExpectedLength $ExpectedLength
    if ($copy.state -cne 'COPY_VERIFIED_ORIGINAL_RETAINED' -or $copy.sha256 -cne $ExpectedSha256 -or $copy.length -ne $ExpectedLength) {
      throw 'VIA_HISTORICAL_PREPARATION_COPY_UNVERIFIED'
    }
    $record.phase='COPY_VERIFIED_ORIGINAL_RETAINED'
    Write-ViaHistoricalPreparationRecord -Path ([IO.Path]::Combine($root,$stem+'.prepared')) -Record $record
    return [pscustomobject]@{
      schema='via.companion.historical-preparation.v1'
      state='PREPARED_ORIGINAL_RETAINED'
      reconciliation_authorized=$false; replay_fence_installed=$false
    }
  } finally {
    if ($null -ne $inputStream) { $inputStream.Dispose() }
    if ($null -ne $sha) { $sha.Dispose() }
    if ($null -ne $cipher) { [Array]::Clear($cipher,0,$cipher.Length) }
    if ($null -ne $plain) { [Array]::Clear($plain,0,$plain.Length) }
    $receipt=$null
  }
}
