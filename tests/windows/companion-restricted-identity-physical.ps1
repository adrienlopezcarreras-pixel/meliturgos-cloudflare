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
. (Join-Path $PSScriptRoot 'companion-restricted-identity-fixture.ps1')
Add-Type -TypeDefinition ($source + [Environment]::NewLine + $script:ViaRestrictedIdentityFixtureSource) -Language CSharp -ErrorAction Stop
[ViaRestrictedIdentityFixture]::TestDistinctFixture($user, $Credential.Password)
Write-Output 'LAB_DISTINCT_RESTRICTED_TOKEN_PASS'
Write-Output 'LAB_NOT_PROOF_OF_EXECUTION_OR_ISOLATION'
