$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'RESTRICTED_TOKEN_WINDOWS_REQUIRED' }
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).ProviderPath
$source = [IO.File]::ReadAllText((Join-Path $root 'windows-companion\ViaRestrictedIdentity.cs'))
$launcher = [IO.File]::ReadAllText((Join-Path $root 'windows-companion\ViaIsolatedProcess.cs'))
$launcher = [regex]::Replace($launcher, '(?m)^using [^\r\n]+;\r?\n', '')
. (Join-Path $PSScriptRoot 'companion-restricted-identity-fixture.ps1')
Add-Type -TypeDefinition ("using System.IO;`nusing System.Text;`n" + $source + [Environment]::NewLine + $launcher + [Environment]::NewLine + $script:ViaRestrictedIdentityFixtureSource) -Language CSharp -ErrorAction Stop
$fixtureRoot = & (Join-Path $PSScriptRoot 'companion-isolation-lab-prepare.ps1') -DisposableVmConfirmed
try {
  Set-RestrictedFixtureAcl $fixtureRoot ([Security.Principal.WindowsIdentity]::GetCurrent().User)
  [ViaRestrictedIdentityFixture]::TestCurrentIdentity($fixtureRoot)
  [ViaRestrictedIdentityFixture]::DiagnoseLauncherInitialization()
  [ViaRestrictedIdentityFixture]::TestLauncherLifecycle()
} finally {
  & (Join-Path $PSScriptRoot 'companion-isolation-lab-cleanup.ps1') -FixtureRoot $fixtureRoot -DisposableVmConfirmed
}
Write-Output 'RESTRICTED_TOKEN_NATIVE_NEGATIVE_AND_FIXTURE_PASS'
