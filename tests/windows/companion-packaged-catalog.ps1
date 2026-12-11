[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '..\..\windows-companion\MEL-Packaged-Catalog.ps1')
$family='Contoso.Paint_abcdefghijklm'
$full='Contoso.Paint_1.2.3.4_x64__abcdefghijklm'
$entry=[pscustomobject]@{Name='Fixture Paint';AppID="$family!Editor"}
$package=[pscustomobject]@{PackageFamilyName=$family;PackageFullName=$full;IsFramework=$false;IsResourcePackage=$false;Status='Ok'}
$manifest={param($pkg) [xml]'<Package xmlns="urn:fixture"><Applications><Application Id="Editor"/><Application Id="Viewer"/></Applications></Package>'}
function Assert-Error([scriptblock]$Operation,[string]$Expected) {
    try { & $Operation | Out-Null } catch {
        if ($_.Exception.Message -ceq $Expected) { return }
        throw
    }
    throw "PACKAGED_FIXTURE_UNEXPECTED_ACCEPT:$Expected"
}
function Resolve-Fixture($entries,$packages,$reader=$manifest,$name='Fixture Paint') {
    Resolve-MelPackagedAppIdentity -Name $name -StartEntries @($entries) -RegisteredPackages @($packages) -ReadManifest $reader
}
$result=Resolve-Fixture @($entry,$entry) @($package)
if ($result.app_user_model_id -cne "$family!Editor" -or $result.package_full_name -cne $full -or
    $result.application_id -cne 'Editor' -or $result.control_authorized -isnot [bool] -or $result.control_authorized) {
    throw 'PACKAGED_FIXTURE_IDENTITY_MISMATCH'
}
$other=[pscustomobject]@{Name='Fixture Paint';AppID="$family!Viewer"}
$blank=[pscustomobject]@{Name='Fixture Paint';AppID=''}
$uri=[pscustomobject]@{Name='Fixture Paint';AppID='shell:AppsFolder\Contoso.Paint_abcdefghijklm!Editor'}
$framework=[pscustomobject]@{PackageFamilyName=$family;PackageFullName=$full;IsFramework=$true;IsResourcePackage=$false;Status='Ok'}
$unhealthy=[pscustomobject]@{PackageFamilyName=$family;PackageFullName=$full;IsFramework=$false;IsResourcePackage=$false;Status='Modified'}
$resource=[pscustomobject]@{PackageFamilyName=$family;PackageFullName=$full;IsFramework=$false;IsResourcePackage=$true;Status='Ok'}
$wrong=[pscustomobject]@{PackageFamilyName='Contoso.Other_abcdefghijklm';PackageFullName=$full;IsFramework=$false;IsResourcePackage=$false;Status='Ok'}
Assert-Error { Resolve-Fixture @($entry,$other) @($package) } 'PACKAGED_APP_NAME_AMBIGUOUS'
Assert-Error { Resolve-Fixture @($entry,$blank) @($package) } 'PACKAGED_APP_NAME_AMBIGUOUS'
Assert-Error { Resolve-Fixture @($entry) @($package) $manifest 'Fixture' } 'PACKAGED_APP_NOT_FOUND'
Assert-Error { Resolve-Fixture @($uri) @($package) } 'PACKAGED_APP_ID_NOT_SUPPORTED'
Assert-Error { Resolve-Fixture @($entry) @() } 'PACKAGED_APP_REGISTRATION_NOT_UNIQUE'
Assert-Error { Resolve-Fixture @($entry) @($wrong) } 'PACKAGED_APP_REGISTRATION_NOT_UNIQUE'
Assert-Error { Resolve-Fixture @($entry) @($package,$package) } 'PACKAGED_APP_REGISTRATION_NOT_UNIQUE'
Assert-Error { Resolve-Fixture @($entry) @($framework) } 'PACKAGED_APP_REGISTRATION_NOT_ELIGIBLE'
Assert-Error { Resolve-Fixture @($entry) @($resource) } 'PACKAGED_APP_REGISTRATION_NOT_ELIGIBLE'
Assert-Error { Resolve-Fixture @($entry) @($unhealthy) } 'PACKAGED_APP_REGISTRATION_NOT_ELIGIBLE'
Assert-Error { Resolve-Fixture @($entry) @($package) {throw 'unavailable'} } 'PACKAGED_APP_MANIFEST_UNAVAILABLE'
Assert-Error { Resolve-Fixture @($entry) @($package) {'not xml'} } 'PACKAGED_APP_MANIFEST_UNAVAILABLE'
Assert-Error { Resolve-Fixture @($entry) @($package) {[xml]'<Package><Applications><Application Id="editor"/></Applications></Package>'} } 'PACKAGED_APP_MANIFEST_ID_NOT_UNIQUE'
Assert-Error { Resolve-Fixture @($entry) @($package) {[xml]'<Package><Applications><Application Id="Editor"/><Application Id="Editor"/></Applications></Package>'} } 'PACKAGED_APP_MANIFEST_ID_NOT_UNIQUE'

# Inventory shares the exact-name resolver and does not authorize control.
$viewer=[pscustomobject]@{Name='Fixture Viewer';AppID="$family!Viewer"}
$inventory=@(Get-MelPackagedAppInventory -StartEntries @($entry,$entry,$viewer) -RegisteredPackages @($package) -ReadManifest $manifest)
if ($inventory.Count -ne 2 -or @($inventory | Where-Object { $_.control_authorized -isnot [bool] -or $_.control_authorized }).Count -ne 0) { throw 'PACKAGED_INVENTORY_UNEXPECTED' }
$inventory=@(Get-MelPackagedAppInventory -StartEntries @($entry,$other,$viewer) -RegisteredPackages @($package) -ReadManifest $manifest)
if ($inventory.Count -ne 1 -or $inventory[0].name -cne 'Fixture Viewer') { throw 'PACKAGED_INVENTORY_AMBIGUITY_ACCEPTED' }
$inventory=@(Get-MelPackagedAppInventory -StartEntries @($entry,$uri) -RegisteredPackages @($package) -ReadManifest $manifest)
if ($inventory.Count -ne 0) { throw 'PACKAGED_INVENTORY_NONPACKAGED_COLLISION_ACCEPTED' }
$inventory=@(Get-MelPackagedAppInventory -StartEntries @($entry) -RegisteredPackages @($framework) -ReadManifest $manifest)
if ($inventory.Count -ne 0) { throw 'PACKAGED_INVENTORY_FRAMEWORK_ACCEPTED' }
# An invalid padded alias must not resolve a second time to a different catalogue row.
$padded=[pscustomobject]@{Name='Fixture Paint ';AppID="$family!Viewer"}
$inventory=@(Get-MelPackagedAppInventory -StartEntries @($entry,$padded) -RegisteredPackages @($package) -ReadManifest $manifest)
if ($inventory.Count -ne 1 -or $inventory[0].app_user_model_id -cne "$family!Editor") { throw 'PACKAGED_INVENTORY_PADDED_ALIAS_DUPLICATE' }
$caseAlias=[pscustomobject]@{Name='fixture paint';AppID="$family!Viewer"}
$inventory=@(Get-MelPackagedAppInventory -StartEntries @($entry,$caseAlias,$viewer) -RegisteredPackages @($package) -ReadManifest $manifest)
if ($inventory.Count -ne 1 -or $inventory[0].name -cne 'Fixture Viewer') { throw 'PACKAGED_INVENTORY_CASE_COLLISION_ACCEPTED' }
$inventory=@(Get-MelPackagedAppInventory -StartEntries @() -RegisteredPackages @() -ReadManifest $manifest)
if ($inventory.Count -ne 0) { throw 'PACKAGED_INVENTORY_EMPTY_FAILED' }
Assert-Error { Get-MelPackagedAppInventory -StartEntries (@($entry)*8193) -RegisteredPackages @($package) -ReadManifest $manifest } 'PACKAGED_APP_INVENTORY_LIMIT'

. (Join-Path $PSScriptRoot '..\..\windows-companion\MEL-Packaged-Process-Identity.ps1')
$proof=[pscustomobject]@{
    ProcessId=[uint32]42
    CreationFileTime=[long]12345
    AppUserModelId=$result.app_user_model_id
    PackageFullName=$result.package_full_name
}
if (-not (Test-MelPackagedIdentityEvidence $result $proof)) { throw 'PACKAGED_PROCESS_EVIDENCE_MATCH_FAILED' }
foreach ($field in @('AppUserModelId','PackageFullName','ProcessId','CreationFileTime')) {
    $wrongProof=$proof.PSObject.Copy()
    switch ($field) {
        'AppUserModelId' { $wrongProof.$field='Other.App_abcdefghijklm!Editor' }
        'PackageFullName' { $wrongProof.$field='Other.Package' }
        'ProcessId' { $wrongProof.$field=[uint32]0 }
        'CreationFileTime' { $wrongProof.$field=[long]0 }
    }
    if (Test-MelPackagedIdentityEvidence $result $wrongProof) { throw "PACKAGED_PROCESS_MISMATCH_ACCEPTED:$field" }
}
if (Test-MelPackagedIdentityEvidence $result $null) { throw 'PACKAGED_PROCESS_EMPTY_EVIDENCE_ACCEPTED' }
$untrusted=$result.PSObject.Copy()
$untrusted.control_authorized=$true
if (Test-MelPackagedIdentityEvidence $untrusted $proof) { throw 'PACKAGED_PROCESS_FORGED_AUTHORIZATION_ACCEPTED' }
# Liveness uses the actual handle's signaled state, not the ambiguous exit code 259.
$nativeSource=Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '..\..\windows-companion\MEL-Packaged-Process-Identity.ps1')
if ($nativeSource -match 'GetExitCodeProcess|StillActive' -or
    $nativeSource -notmatch 'OpenProcess\(QueryLimited \| Synchronize, false, processId\)' -or
    ([regex]::Matches($nativeSource,'WaitForSingleObject\(process,0\)!=WaitTimeout')).Count -ne 2) {
    throw 'PACKAGED_NATIVE_LIVENESS_CONTRACT_INVALID'
}
# Invoke real native query against the test host itself: no launch, no external process.
$native=Get-MelOwnPackagedProcessIdentity -ProcessId ([uint32]$PID)
if ($null -ne $native -and ($native.ProcessId -ne $PID -or $native.CreationFileTime -le 0)) { throw 'PACKAGED_NATIVE_SELF_EVIDENCE_INVALID' }
if ($null -ne (Get-MelOwnPackagedProcessIdentity -ProcessId 0)) { throw 'PACKAGED_NATIVE_ZERO_PID_ACCEPTED' }

Write-Output 'COMPANION_PACKAGED_IDENTITY_FIXTURES_OK'
