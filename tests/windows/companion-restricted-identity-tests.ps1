param([switch]$DiagnoseInitialization)
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'RESTRICTED_TOKEN_WINDOWS_REQUIRED' }
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).ProviderPath
$source = [IO.File]::ReadAllText((Join-Path $root 'windows-companion\ViaRestrictedIdentity.cs'))
$launcher = [IO.File]::ReadAllText((Join-Path $root 'windows-companion\ViaIsolatedProcess.cs'))
$launcher = [regex]::Replace($launcher, '(?m)^using [^\r\n]+;\r?\n', '')
$fence = [IO.File]::ReadAllText((Join-Path $root 'windows-companion\ViaLocalRevocationFence.cs'))
$fence = [regex]::Replace($fence, '(?m)^using [^\r\n]+;\r?\n', '')
. (Join-Path $PSScriptRoot 'companion-restricted-identity-fixture.ps1')
Add-Type -TypeDefinition ("using System.IO;`nusing System.Text;`nusing System.Collections.Generic;`n" + $source + [Environment]::NewLine + $launcher + [Environment]::NewLine + $fence + [Environment]::NewLine + $script:ViaRestrictedIdentityFixtureSource) -Language CSharp -ErrorAction Stop
$fixtureRoot = & (Join-Path $PSScriptRoot 'companion-isolation-lab-prepare.ps1') -DisposableVmConfirmed
try {
  Set-RestrictedFixtureAcl $fixtureRoot ([Security.Principal.WindowsIdentity]::GetCurrent().User)
  [ViaRestrictedIdentityFixture]::TestCurrentIdentity($fixtureRoot)
  [ViaRestrictedIdentityFixture]::TestLocalRevocationFence()
  if ($DiagnoseInitialization) { [ViaRestrictedIdentityFixture]::DiagnoseLauncherInitialization() }
  [ViaRestrictedIdentityFixture]::TestLauncherLifecycle()
} finally {
  & (Join-Path $PSScriptRoot 'companion-isolation-lab-cleanup.ps1') -FixtureRoot $fixtureRoot -DisposableVmConfirmed
}
Write-Output 'RESTRICTED_TOKEN_NATIVE_NEGATIVE_AND_FIXTURE_PASS'
