$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'RESTRICTED_TOKEN_WINDOWS_REQUIRED' }
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).ProviderPath
$source = [IO.File]::ReadAllText((Join-Path $root 'windows-companion\ViaRestrictedIdentity.cs'))
. (Join-Path $PSScriptRoot 'companion-restricted-identity-fixture.ps1')
Add-Type -TypeDefinition ($source + [Environment]::NewLine + $script:ViaRestrictedIdentityFixtureSource) -Language CSharp -ErrorAction Stop
[ViaRestrictedIdentityFixture]::TestCurrentIdentity()
Write-Output 'RESTRICTED_TOKEN_NATIVE_NEGATIVE_AND_FIXTURE_PASS'
