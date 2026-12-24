$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2

function Get-FixtureRoot([string]$Path) {
  if ([string]::IsNullOrWhiteSpace($Path)) { throw 'LAB_ROOT_REQUIRED' }
  $root = [IO.Path]::GetFullPath($Path).TrimEnd([IO.Path]::DirectorySeparatorChar)
  $temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd([IO.Path]::DirectorySeparatorChar)
  if (-not [string]::Equals([IO.Path]::GetDirectoryName($root), $temp, [StringComparison]::OrdinalIgnoreCase) -or
      [IO.Path]::GetFileName($root) -cnotmatch '^mel-isolation-lab-[0-9a-f]{32}$') {
    throw 'LAB_ROOT_OUTSIDE_TEMP'
  }
  $dir = Get-Item -LiteralPath $root -Force -ErrorAction Stop
  if (-not $dir.PSIsContainer -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'LAB_ROOT_NOT_PLAIN_DIRECTORY'
  }
  $owner = (Get-Acl -LiteralPath $root).GetOwner([Security.Principal.SecurityIdentifier]).Value
  $current = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  if ($owner -cne $current) { throw 'LAB_OWNER_MISMATCH' }
  $allowed = @('marker.json', 'allowed.txt', 'denied.txt', 'revoked.txt')
  foreach ($item in @(Get-ChildItem -LiteralPath $root -Force)) {
    if ($allowed -cnotcontains $item.Name -or $item.PSIsContainer -or
        ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      throw 'LAB_UNEXPECTED_ENTRY'
    }
  }
  $markerPath = Join-Path $root 'marker.json'
  $marker = [IO.File]::ReadAllText($markerPath) | ConvertFrom-Json
  if ($marker.version -ne 1 -or $marker.name -cne [IO.Path]::GetFileName($root) -or
      $marker.owner_sid -cne $current) { throw 'LAB_MARKER_MISMATCH' }
  return $root
}

function Assert-FakeFileReadable([string]$Path) {
  $stream = [IO.File]::OpenRead($Path)
  try {
    if ($stream.Length -ne 14) { throw 'LAB_FAKE_CONTENT_INVALID' }
  } finally { $stream.Dispose() }
}

function Assert-FakeFileDenied([string]$Path) {
  try {
    $stream = [IO.File]::OpenRead($Path)
    try { throw 'LAB_ACCESS_UNEXPECTEDLY_GRANTED' } finally { $stream.Dispose() }
  } catch {
    if ($_.Exception.GetBaseException() -isnot [UnauthorizedAccessException]) { throw }
  }
}

function Deny-FixtureRead([string]$Path) {
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
  $acl = Get-Acl -LiteralPath $Path
  $rule = New-Object Security.AccessControl.FileSystemAccessRule(
    $sid, [Security.AccessControl.FileSystemRights]::ReadData,
    [Security.AccessControl.AccessControlType]::Deny)
  $acl.AddAccessRule($rule)
  Set-Acl -LiteralPath $Path -AclObject $acl
}
