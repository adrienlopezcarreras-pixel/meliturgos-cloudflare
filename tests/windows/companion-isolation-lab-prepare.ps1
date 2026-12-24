param([switch]$DisposableVmConfirmed)
$ErrorActionPreference = 'Stop'
if (-not $DisposableVmConfirmed) { throw 'LAB_DISPOSABLE_VM_CONFIRMATION_REQUIRED' }
if ($env:OS -ne 'Windows_NT') { throw 'LAB_WINDOWS_REQUIRED' }
. (Join-Path $PSScriptRoot 'companion-isolation-lab-common.ps1')

$name = 'mel-isolation-lab-' + [Guid]::NewGuid().ToString('N')
$root = Join-Path ([IO.Path]::GetTempPath()) $name
if (Test-Path -LiteralPath $root) { throw 'LAB_ROOT_ALREADY_EXISTS' }
[void](New-Item -ItemType Directory -Path $root -ErrorAction Stop)
try {
  $rootAcl = Get-Acl -LiteralPath $root
  $rootAcl.SetOwner([Security.Principal.WindowsIdentity]::GetCurrent().User)
  Set-Acl -LiteralPath $root -AclObject $rootAcl
  $marker = @{
    version = 1
    name = $name
    owner_sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  } | ConvertTo-Json -Compress
  [IO.File]::WriteAllText((Join-Path $root 'marker.json'), $marker)
  foreach ($name in @('allowed.txt', 'denied.txt', 'revoked.txt')) {
    [IO.File]::WriteAllText((Join-Path $root $name), 'synthetic-data')
  }
  [void](Get-FixtureRoot $root)
  return $root
} catch {
  throw ("LAB_PREPARATION_FAILED root=$root : " + $_.Exception.Message)
}
