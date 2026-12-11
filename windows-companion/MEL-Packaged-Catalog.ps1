# Read-only packaged application identity resolver. This file defines
# functions only. It does NOT launch apps, change permissions, or grant control.
# All identities originate from the current user's local package registration
# and Start catalogue, not a caller-supplied path, executable, or arguments.
# Microsoft: https://learn.microsoft.com/windows/configuration/store/find-aumid

function Resolve-MelPackagedAppIdentity {
    param(
        [Parameter(Mandatory=$true)][string]$Name,
        [AllowEmptyCollection()][object[]]$StartEntries,
        [AllowEmptyCollection()][object[]]$RegisteredPackages,
        [Parameter(Mandatory=$true)][scriptblock]$ReadManifest
    )
    if ([string]::IsNullOrWhiteSpace($Name) -or $Name.Length -gt 200 -or $Name -match '[\p{Cc}\p{Cf}]') {
        throw 'PACKAGED_APP_NAME_INVALID'
    }
    $nameToMatch=$Name.Trim()
    $matchesFound=@($StartEntries | Where-Object { [string]$_.Name -eq $nameToMatch })
    if ($matchesFound.Count -eq 0) { throw 'PACKAGED_APP_NOT_FOUND' }
    if (@($matchesFound | Where-Object { [string]::IsNullOrWhiteSpace([string]$_.AppID) }).Count -gt 0) {
        throw 'PACKAGED_APP_NAME_AMBIGUOUS'
    }
    $ids=@($matchesFound | ForEach-Object { [string]$_.AppID } | Sort-Object -CaseSensitive -Unique)
    if ($ids.Count -ne 1) { throw 'PACKAGED_APP_NAME_AMBIGUOUS' }
    $aumid=$ids[0]
    # Match the locally registered identity; never parse URI or executable input.
    if ($aumid -cnotmatch '^([A-Za-z0-9][A-Za-z0-9.-]*_[a-z0-9]{13})!([A-Za-z0-9][A-Za-z0-9.-]{0,63})$') {
        throw 'PACKAGED_APP_ID_NOT_SUPPORTED'
    }
    $family=$Matches[1]
    $applicationId=$Matches[2]
    $packages=@($RegisteredPackages | Where-Object { [string]$_.PackageFamilyName -ceq $family })
    if ($packages.Count -ne 1) { throw 'PACKAGED_APP_REGISTRATION_NOT_UNIQUE' }
    $package=$packages[0]
    if ($package.IsFramework -isnot [bool] -or $package.IsResourcePackage -isnot [bool] -or
        $package.IsFramework -or $package.IsResourcePackage -or [string]$package.Status -ne 'Ok' -or
        [string]::IsNullOrWhiteSpace([string]$package.PackageFullName)) {
        throw 'PACKAGED_APP_REGISTRATION_NOT_ELIGIBLE'
    }
    # Bind the manifest to the package object returned by the OS, not the AUMID.
    try {
        $manifest=& $ReadManifest $package
        if ($manifest -isnot [xml]) { throw 'MANIFEST_TYPE_INVALID' }
        $nodes=@($manifest.SelectNodes("/*[local-name()='Package']/*[local-name()='Applications']/*[local-name()='Application']"))
        $exact=@($nodes | Where-Object { $_.GetAttribute('Id') -ceq $applicationId })
    } catch { throw 'PACKAGED_APP_MANIFEST_UNAVAILABLE' }
    if ($exact.Count -ne 1) { throw 'PACKAGED_APP_MANIFEST_ID_NOT_UNIQUE' }
    [pscustomobject]@{
        schema='mel.packaged-app-identity.v1'
        kind='packaged'
        name=[string]$matchesFound[0].Name
        app_user_model_id=$aumid
        package_family_name=$family
        package_full_name=[string]$package.PackageFullName
        application_id=$applicationId
        # An identity alone must never be treated as permission to act.
        control_authorized=$false
    }
}

function Get-MelPackagedAppIdentity {
    param([Parameter(Mandatory=$true)][string]$Name)
    $start=@(Get-StartApps -ErrorAction Stop)
    $packages=@(Get-AppxPackage -ErrorAction Stop)
    Resolve-MelPackagedAppIdentity -Name $Name -StartEntries $start -RegisteredPackages $packages -ReadManifest {
        param($registeredPackage)
        Get-AppxPackageManifest -Package $registeredPackage.PackageFullName -ErrorAction Stop
    }
}


# Read-only owner-local inventory. Resolve every candidate against the entire
# Start catalogue so a duplicate display name cannot silently select an app.
function Get-MelPackagedAppInventory {
    param(
        [AllowEmptyCollection()][object[]]$StartEntries,
        [AllowEmptyCollection()][object[]]$RegisteredPackages,
        [Parameter(Mandatory=$true)][scriptblock]$ReadManifest
    )
    if (@($StartEntries).Count -gt 8192 -or @($RegisteredPackages).Count -gt 8192) {
        throw 'PACKAGED_APP_INVENTORY_LIMIT'
    }
    $names=@($StartEntries | Where-Object {
        [string]$_.AppID -cmatch '^[A-Za-z0-9][A-Za-z0-9.-]*_[a-z0-9]{13}![A-Za-z0-9][A-Za-z0-9.-]{0,63}$'
    } | ForEach-Object { [string]$_.Name } | Where-Object {
        -not [string]::IsNullOrWhiteSpace($_) -and $_.Length -le 200 -and
        $_ -ceq $_.Trim() -and $_ -notmatch '[\p{Cc}\p{Cf}]'
    } | Sort-Object -Unique)
    if ($names.Count -gt 512) { throw 'PACKAGED_APP_INVENTORY_LIMIT' }
    foreach ($name in $names) {
        try {
            Resolve-MelPackagedAppIdentity -Name $name -StartEntries $StartEntries -RegisteredPackages $RegisteredPackages -ReadManifest $ReadManifest
        } catch { continue }
    }
}
function Get-MelLocalPackagedAppInventory {
    $entries=@(Get-StartApps -ErrorAction Stop)
    $packages=@(Get-AppxPackage -ErrorAction Stop)
    Get-MelPackagedAppInventory -StartEntries $entries -RegisteredPackages $packages -ReadManifest {
        param($registeredPackage)
        Get-AppxPackageManifest -Package $registeredPackage.PackageFullName -ErrorAction Stop
    }
}
