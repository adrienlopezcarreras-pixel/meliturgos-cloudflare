param(
  [Parameter(Mandatory=$true)][System.Management.Automation.PSCredential]$Credential,
  [switch]$DisposableVmConfirmed
)
$ErrorActionPreference = 'Stop'
if (-not $DisposableVmConfirmed) { throw 'LAB_DISPOSABLE_VM_CONFIRMATION_REQUIRED' }
if ($env:OS -ne 'Windows_NT') { throw 'RESTRICTED_TOKEN_WINDOWS_REQUIRED' }
if ($Credential.UserName -cnotmatch '^\.\\(mel-lab-[0-9a-f]{8})$') {
  throw 'LAB_FIXTURE_ACCOUNT_NAME_REQUIRED'
}
$user = $Matches[1]
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).ProviderPath
$source = [IO.File]::ReadAllText((Join-Path $root 'windows-companion\ViaRestrictedIdentity.cs'))
$launcher = [IO.File]::ReadAllText((Join-Path $root 'windows-companion\ViaIsolatedProcess.cs'))
$launcher = [regex]::Replace($launcher, '(?m)^using [^\r\n]+;\r?\n', '')
$fence = [IO.File]::ReadAllText((Join-Path $root 'windows-companion\ViaLocalRevocationFence.cs'))
$fence = [regex]::Replace($fence, '(?m)^using [^\r\n]+;\r?\n', '')
. (Join-Path $PSScriptRoot 'companion-restricted-identity-fixture.ps1')
Add-Type -TypeDefinition ("using System.IO;`nusing System.Text;`nusing System.Collections.Generic;`n" + $source + [Environment]::NewLine + $launcher + [Environment]::NewLine + $fence + [Environment]::NewLine + $script:ViaRestrictedIdentityFixtureSource) -Language CSharp -ErrorAction Stop
$sid = ([Security.Principal.NTAccount]::new($env:COMPUTERNAME, $user)).Translate([Security.Principal.SecurityIdentifier])
$fixtureRoot = & (Join-Path $PSScriptRoot 'companion-isolation-lab-prepare.ps1') -DisposableVmConfirmed
try {
  Set-RestrictedFixtureAcl $fixtureRoot $sid
  [ViaRestrictedIdentityFixture]::TestDistinctFixture($user, $Credential.Password, $sid.Value, $fixtureRoot)
} finally {
  & (Join-Path $PSScriptRoot 'companion-isolation-lab-cleanup.ps1') -FixtureRoot $fixtureRoot -DisposableVmConfirmed
}
Write-Output 'LAB_DISTINCT_RESTRICTED_TOKEN_PASS'
Write-Output 'LAB_DISTINCT_RESTRICTED_TOKEN_ACL_PASS'
Write-Output 'LAB_NOT_PROOF_OF_EXECUTION_OR_ISOLATION'
