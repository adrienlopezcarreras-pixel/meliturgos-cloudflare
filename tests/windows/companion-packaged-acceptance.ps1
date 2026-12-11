[CmdletBinding()]
param(
    [string]$AppName,
    [uint32]$AppProcessId=0,
    [switch]$FixtureOnly
)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '..\..\windows-companion\MEL-Packaged-Catalog.ps1')
. (Join-Path $PSScriptRoot '..\..\windows-companion\MEL-Packaged-Process-Identity.ps1')

# Read-only local acceptance. No activation, UI input, grant mutation or network.
# A PID is never sufficient: re-read process lifetime and current registration
# after the first observation. Return a bounded, privacy-preserving report.
function Test-LocalPackagedAcceptance {
    param([string]$Name,[uint32]$TargetPid,[scriptblock]$ReadRegistration,[scriptblock]$ReadProcess)
    $state='identity_unavailable'
    if ($TargetPid -ne 0) {
        try {
            $registration=& $ReadRegistration $Name
            $first=& $ReadProcess $TargetPid
            if ($null -eq $first -or $first.ProcessId -ne $TargetPid -or
                -not (Test-MelPackagedIdentityEvidence $registration $first)) {
                $state='initial_identity_mismatch'
            } else {
                $freshRegistration=& $ReadRegistration $Name
                $second=& $ReadProcess $TargetPid
                if ($null -eq $second -or $second.ProcessId -ne $TargetPid -or
                    $second.CreationFileTime -ne $first.CreationFileTime -or
                    -not (Test-MelPackagedIdentityEvidence $freshRegistration $second) -or
                    -not (Test-MelPackagedIdentityEvidence $registration $second)) {
                    $state='identity_changed'
                } else { $state='identity_verified' }
            }
        } catch { $state='identity_unavailable' }
    }
    [pscustomobject]@{
        schema='mel.packaged-local-acceptance.v1'
        state=$state
        launch_tested=$false
        control_tested=$false
        authorization_granted=$false
    }
}
if ($FixtureOnly) {
    $reg=[pscustomobject]@{schema='mel.packaged-app-identity.v1';kind='packaged';control_authorized=$false;
        app_user_model_id='Fixture.App_abcdefghijklm!Editor';package_full_name='Fixture.App_1.0.0.0_x64__abcdefghijklm'}
    $proof=[pscustomobject]@{ProcessId=[uint32]42;CreationFileTime=[long]12345;
        AppUserModelId=$reg.app_user_model_id;PackageFullName=$reg.package_full_name}
    $readReg={param($n) $reg}
    $readProc={param($p) $proof}
    $ok=Test-LocalPackagedAcceptance 'Fixture' 42 $readReg $readProc
    if ($ok.state -cne 'identity_verified' -or $ok.authorization_granted -or $ok.launch_tested -or $ok.control_tested) { throw 'PACKAGED_ACCEPTANCE_POSITIVE_FIXTURE_FAILED' }
    if ((Test-LocalPackagedAcceptance 'Fixture' 43 $readReg $readProc).state -cne 'initial_identity_mismatch') { throw 'PACKAGED_ACCEPTANCE_WRONG_PID_ACCEPTED' }
    if ((Test-LocalPackagedAcceptance 'Fixture' 42 $readReg {param($p) $null}).state -cne 'initial_identity_mismatch') { throw 'PACKAGED_ACCEPTANCE_MISSING_PID_ACCEPTED' }
    if ((Test-LocalPackagedAcceptance 'Fixture' 42 {throw 'unavailable'} $readProc).state -cne 'identity_unavailable') { throw 'PACKAGED_ACCEPTANCE_FAILED_LOOKUP_ACCEPTED' }
    $counter=@{value=0}
    $changed={param($p)
        $counter.value++
        $copy=$proof.PSObject.Copy()
        if ($counter.value -gt 1) { $copy.CreationFileTime=[long]12346 }
        $copy
    }
    if ((Test-LocalPackagedAcceptance 'Fixture' 42 $readReg $changed).state -cne 'identity_changed') { throw 'PACKAGED_ACCEPTANCE_PID_REUSE_ACCEPTED' }
    $counter.value=0
    $changedReg={param($n)
        $counter.value++
        $copy=$reg.PSObject.Copy()
        if ($counter.value -gt 1) { $copy.package_full_name='Fixture.App_2.0.0.0_x64__abcdefghijklm' }
        $copy
    }
    if ((Test-LocalPackagedAcceptance 'Fixture' 42 $changedReg $readProc).state -cne 'identity_changed') { throw 'PACKAGED_ACCEPTANCE_CHANGED_REGISTRATION_ACCEPTED' }
    Write-Output 'COMPANION_PACKAGED_ACCEPTANCE_FIXTURES_OK'
    return
}
if ([string]::IsNullOrWhiteSpace($AppName) -or $AppProcessId -eq 0) { throw 'PACKAGED_ACCEPTANCE_NAME_AND_PID_REQUIRED' }
$report=Test-LocalPackagedAcceptance $AppName $AppProcessId {param($n) Get-MelPackagedAppIdentity -Name $n} {param($p) Get-MelOwnPackagedProcessIdentity -ProcessId $p}
$report | ConvertTo-Json -Compress
if ($report.state -ne 'identity_verified') { exit 2 }
