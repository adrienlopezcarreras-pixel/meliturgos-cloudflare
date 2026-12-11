[CmdletBinding()]
param([string]$AppName,[switch]$FixtureOnly,[switch]$ListEligible,[long]$VerifyWindowHandle,[switch]$ChooseApp)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'MEL-Packaged-Catalog.ps1')
. (Join-Path $PSScriptRoot 'MEL-Packaged-Process-Identity.ps1')

# Local owner-operated launch recipe, not a remote endpoint or a control grant.
# No caller-provided URI, path, activation argument, file or protocol.
# https://learn.microsoft.com/windows/win32/api/shobjidl_core/nf-shobjidl_core-iapplicationactivationmanager-activateapplication
function Initialize-MelLocalActivation {
    if ('MelLocalActivation.Launcher' -as [type]) { return }
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace MelLocalActivation {
    [ComImport, Guid("2E941141-7F97-4756-BA1D-9DECDE894A3D"),
     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IApplicationActivationManager {
        [PreserveSig]
        int ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string appUserModelId,
            [MarshalAs(UnmanagedType.LPWStr)] string arguments, uint options, out uint processId);
    }
    public static class Launcher {
        public static uint Activate(string identity) {
            object instance=null;
            try {
                var clsid=new Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C");
                instance=Activator.CreateInstance(Type.GetTypeFromCLSID(clsid,true));
                uint pid;
                int hr=((IApplicationActivationManager)instance).ActivateApplication(identity,null,0,out pid);
                if (hr<0) Marshal.ThrowExceptionForHR(hr);
                return pid;
            } finally {
                if (instance!=null && Marshal.IsComObject(instance)) Marshal.ReleaseComObject(instance);
            }
        }
    }
}
'@ -ErrorAction Stop
}
function Test-LocalLaunchRegistration($Registration) {
    return ($null -ne $Registration -and
        $Registration.schema -ceq 'mel.packaged-app-identity.v1' -and
        $Registration.kind -ceq 'packaged' -and
        $Registration.control_authorized -is [bool] -and
        -not $Registration.control_authorized -and
        -not [string]::IsNullOrWhiteSpace([string]$Registration.app_user_model_id) -and
        -not [string]::IsNullOrWhiteSpace([string]$Registration.package_full_name))
}
# Display the exact same registered identity that is revalidated after consent.
function Get-LocalLaunchConsentText($Registration) {
    if (-not (Test-LocalLaunchRegistration $Registration)) { throw 'LOCAL_ACTIVATION_CONSENT_IDENTITY_INVALID' }
    $values=@([string]$Registration.name,[string]$Registration.app_user_model_id,[string]$Registration.package_full_name)
    foreach ($value in $values) {
        if ([string]::IsNullOrWhiteSpace($value) -or $value.Length -gt 1024 -or $value -match '[\p{Cc}\p{Cf}]') {
            throw 'LOCAL_ACTIVATION_CONSENT_DISPLAY_INVALID'
        }
    }
    return ("Ouvrir cette application pour la recette locale ?{0}{0}Nom : {1}{0}AUMID : {2}{0}Package : {3}{0}{0}Aucun droit de pilotage ne sera accorde." -f [Environment]::NewLine,$values[0],$values[1],$values[2])
}
function Invoke-LocalLaunchRecipe {
    param([string]$Name,[scriptblock]$ReadRegistration,[scriptblock]$ConfirmLaunch,[scriptblock]$Activate,[scriptblock]$ReadProcess,[scriptblock]$Delay)
    $state='registration_unavailable'
    $attempted=$false
    try {
        $reg=& $ReadRegistration $Name
        if (Test-LocalLaunchRegistration $reg) {
            $answer=& $ConfirmLaunch $reg
            if ($answer -isnot [bool] -or -not $answer) { $state='cancelled' }
            else {
                $fresh=& $ReadRegistration $Name
                if (-not (Test-LocalLaunchRegistration $fresh) -or
                    $fresh.app_user_model_id -cne $reg.app_user_model_id -or
                    $fresh.package_full_name -cne $reg.package_full_name) { $state='registration_changed' }
                else {
                    # Never retry activation: it may have succeeded even if the response is lost.
                    $attempted=$true
                    $state='activation_unverified'
                    $targetPid=& $Activate $fresh.app_user_model_id
                    if ($targetPid -is [uint32] -and $targetPid -ne 0) {
                        $state='process_identity_unverified'
                        for ($i=0;$i -lt 10;$i++) {
                            $proof=& $ReadProcess $targetPid
                            if ($null -ne $proof -and $proof.ProcessId -eq $targetPid -and
                                (Test-MelPackagedIdentityEvidence $fresh $proof)) {
                                $check=& $ReadRegistration $Name
                                $second=& $ReadProcess $targetPid
                                if ((Test-LocalLaunchRegistration $check) -and
                                    $null -ne $second -and $second.ProcessId -eq $targetPid -and
                                    $second.CreationFileTime -eq $proof.CreationFileTime -and
                                    (Test-MelPackagedIdentityEvidence $check $second) -and
                                    (Test-MelPackagedIdentityEvidence $fresh $second)) { $state='launch_identity_verified' }
                                break
                            }
                            if ($i -lt 9) { & $Delay | Out-Null }
                        }
                    }
                }
            }
        }
    } catch { if ($attempted) { $state='activation_unverified' } else { $state='registration_unavailable' } }
    [pscustomobject]@{schema='mel.packaged-local-launch.v1';state=$state;
        activation_attempted=$attempted;control_tested=$false;authorization_granted=$false}
}
# Owner-local read-only proof. Not a grant and not a control endpoint.
function Invoke-LocalWindowIdentityRecipe {
    param([string]$Name,[IntPtr]$WindowHandle,[scriptblock]$ReadIdentity,[scriptblock]$VerifyDirectWindow)
    $state='window_identity_unverified'
    if ($WindowHandle -ne [IntPtr]::Zero) {
        try {
            $initialRegistration=& $ReadIdentity $Name
            if (Test-LocalLaunchRegistration $initialRegistration) {
                $initialVerified=& $VerifyDirectWindow $WindowHandle $initialRegistration
                if ($initialVerified -isnot [bool] -or -not $initialVerified) { throw 'WINDOW_IDENTITY_INITIAL_UNVERIFIED' }
                $freshRegistration=& $ReadIdentity $Name
                if ((Test-LocalLaunchRegistration $freshRegistration) -and
                    $freshRegistration.app_user_model_id -ceq $initialRegistration.app_user_model_id -and
                    $freshRegistration.package_full_name -ceq $initialRegistration.package_full_name) {
                    $verified=& $VerifyDirectWindow $WindowHandle $freshRegistration
                    if ($verified -is [bool] -and $verified) { $state='direct_window_identity_verified' }
                }
            }
        } catch { $state='window_identity_unverified' }
    }
    [pscustomobject]@{schema='mel.packaged-local-window.v1';state=$state;
        activation_attempted=$false;control_tested=$false;authorization_granted=$false}
}
# Selection is local UI only. Preserve the exact identity displayed by the
# picker; a package update or an ambiguous name requires a new selection.
function Test-LocalPickedIdentity($SelectedIdentity,$CurrentIdentity) {
    return ((Test-LocalLaunchRegistration $SelectedIdentity) -and
        (Test-LocalLaunchRegistration $CurrentIdentity) -and
        $SelectedIdentity.name -ceq $CurrentIdentity.name -and
        $SelectedIdentity.app_user_model_id -ceq $CurrentIdentity.app_user_model_id -and
        $SelectedIdentity.package_full_name -ceq $CurrentIdentity.package_full_name)
}
function Show-LocalPackagedAppPicker([object[]]$Items) {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    $form=New-Object Windows.Forms.Form
    try {
        $form.Text='COMPANION - Applications Microsoft Store'
        $form.StartPosition='CenterScreen'
        $form.ClientSize=[Drawing.Size]::new(720,460)
        $form.MinimumSize=[Drawing.Size]::new(620,380)
        $layout=New-Object Windows.Forms.TableLayoutPanel
        $layout.Dock='Fill'; $layout.ColumnCount=1; $layout.RowCount=3
        $layout.Padding=[Windows.Forms.Padding]::new(12)
        [void]$layout.RowStyles.Add([Windows.Forms.RowStyle]::new([Windows.Forms.SizeType]::Absolute,40))
        [void]$layout.RowStyles.Add([Windows.Forms.RowStyle]::new([Windows.Forms.SizeType]::Percent,100))
        [void]$layout.RowStyles.Add([Windows.Forms.RowStyle]::new([Windows.Forms.SizeType]::Absolute,42))
        $label=New-Object Windows.Forms.Label
        $label.Text='Choisissez une application. Aucun droit de pilotage ne sera modifie.'
        $label.Dock='Fill'
        $list=New-Object Windows.Forms.ListBox
        $list.Dock='Fill'; $list.HorizontalScrollbar=$true
        $displayedItems=New-Object 'System.Collections.Generic.List[object]'
        foreach ($item in @($Items | Where-Object { Test-LocalLaunchRegistration $_ })) {
            try { [void](Get-LocalLaunchConsentText $item) } catch { continue }
            [void]$displayedItems.Add($item)
            [void]$list.Items.Add([string]$item.name)
        }
        $buttons=New-Object Windows.Forms.FlowLayoutPanel
        $buttons.Dock='Fill'; $buttons.FlowDirection='RightToLeft'
        $cancel=New-Object Windows.Forms.Button
        $cancel.Text='Annuler'; $cancel.AutoSize=$true; $cancel.DialogResult='Cancel'
        $select=New-Object Windows.Forms.Button
        $select.Text='Continuer'; $select.AutoSize=$true; $select.DialogResult='OK'; $select.Enabled=$false
        $list.add_SelectedIndexChanged({ $select.Enabled=($list.SelectedIndex -ge 0) }.GetNewClosure())
        [void]$buttons.Controls.Add($cancel); [void]$buttons.Controls.Add($select)
        $form.CancelButton=$cancel
        [void]$layout.Controls.Add($label,0,0)
        [void]$layout.Controls.Add($list,0,1)
        [void]$layout.Controls.Add($buttons,0,2)
        [void]$form.Controls.Add($layout)
        if ($form.ShowDialog() -eq [Windows.Forms.DialogResult]::OK -and $list.SelectedIndex -ge 0) {
            return $displayedItems[$list.SelectedIndex]
        }
        return $null
    } finally { $form.Dispose() }
}
if ($FixtureOnly) {
    $fixtureRegistration=[pscustomobject]@{schema='mel.packaged-app-identity.v1';kind='packaged';control_authorized=$false;name='Fixture Paint';
        app_user_model_id='Fixture.App_abcdefghijklm!Editor';package_full_name='Fixture.App_1.0.0.0_x64__abcdefghijklm'}
    $prompt=Get-LocalLaunchConsentText $fixtureRegistration
    foreach ($expected in @($fixtureRegistration.name,$fixtureRegistration.app_user_model_id,$fixtureRegistration.package_full_name)) {
        if (-not $prompt.Contains($expected)) {throw 'LOCAL_ACTIVATION_CONSENT_REFERENCE_MISSING'}
    }
    $spoof=$fixtureRegistration.PSObject.Copy()
    $spoof.name="Fixture`r`nPackage : spoof"
    $rejected=$false
    try { Get-LocalLaunchConsentText $spoof | Out-Null } catch {
        if ($_.Exception.Message -cne 'LOCAL_ACTIVATION_CONSENT_DISPLAY_INVALID') {throw}
        $rejected=$true
    }
    if (-not $rejected) {throw 'LOCAL_ACTIVATION_CONSENT_MULTILINE_ACCEPTED'}
    # Use fixture-specific names: PowerShell 5.1 scriptblocks resolve caller-local variables dynamically.
    # The delayed callback must not read the recipe's previous (null) $proof.
    $fixtureProcessEvidence=[pscustomobject]@{ProcessId=[uint32]42;CreationFileTime=[long]12345;
        AppUserModelId=$fixtureRegistration.app_user_model_id;PackageFullName=$fixtureRegistration.package_full_name}
    $read={param($n) $fixtureRegistration}
    $proc={param($p) $fixtureProcessEvidence}
    $count=@{activation=0;reads=0}
    $activate={param($id) $count.activation++; [uint32]42}
    $yes={param($r) $true}
    $no={param($r) $false}
    $delay={}
    $r=Invoke-LocalLaunchRecipe Fixture $read $yes $activate $proc $delay
    if ($r.state -cne 'launch_identity_verified' -or $count.activation -ne 1 -or $r.control_tested -or $r.authorization_granted) {throw 'LOCAL_ACTIVATION_POSITIVE_FAILED'}
    $r=Invoke-LocalLaunchRecipe Fixture $read $no $activate $proc $delay
    if ($r.state -cne 'cancelled' -or $r.activation_attempted -or $count.activation -ne 1) {throw 'LOCAL_ACTIVATION_CANCEL_FAILED'}
    $r=Invoke-LocalLaunchRecipe Fixture $read {'true'} $activate $proc $delay
    if ($r.state -cne 'cancelled' -or $count.activation -ne 1) {throw 'LOCAL_ACTIVATION_STRING_CONSENT_ACCEPTED'}
    $change={param($n) $count.reads++; $copy=$fixtureRegistration.PSObject.Copy(); if ($count.reads -gt 1) {$copy.package_full_name='changed'}; $copy}
    $r=Invoke-LocalLaunchRecipe Fixture $change $yes $activate $proc $delay
    if ($r.state -cne 'registration_changed' -or $count.activation -ne 1) {throw 'LOCAL_ACTIVATION_STALE_REGISTRATION_ACCEPTED'}
    $r=Invoke-LocalLaunchRecipe Fixture $read $yes {param($id) $count.activation++; throw 'unknown'} $proc $delay
    if ($r.state -cne 'activation_unverified' -or $count.activation -ne 2) {throw 'LOCAL_ACTIVATION_UNCERTAIN_RETRIED'}
    $r=Invoke-LocalLaunchRecipe Fixture $read $yes $activate {param($p) $null} $delay
    if ($r.state -cne 'process_identity_unverified' -or $count.activation -ne 3) {throw 'LOCAL_ACTIVATION_MISSING_IDENTITY_ACCEPTED'}
    # A slow app may publish its identity later. Polling is bounded and never
    # reactivates the application; the final independent read still has to match.
    $polls=@{reads=0;delays=0;activations=0}
    $singleActivation={param($id) $polls.activations++; [uint32]42}
    $slowProof={param($p) $polls.reads++; if ($polls.reads -ge 3) { $fixtureProcessEvidence }}
    $countDelay={$polls.delays++}
    $r=Invoke-LocalLaunchRecipe Fixture $read $yes $singleActivation $slowProof $countDelay
    if ($r.state -cne 'launch_identity_verified' -or $polls.activations -ne 1 -or $polls.reads -ne 4 -or $polls.delays -ne 2) {
        throw 'LOCAL_ACTIVATION_SLOW_IDENTITY_FAILED'
    }
    $polls.reads=0; $polls.delays=0; $polls.activations=0
    $missingProof={param($p) $polls.reads++; $null}
    $r=Invoke-LocalLaunchRecipe Fixture $read $yes $singleActivation $missingProof $countDelay
    if ($r.state -cne 'process_identity_unverified' -or $polls.activations -ne 1 -or $polls.reads -ne 10 -or $polls.delays -ne 9) {
        throw 'LOCAL_ACTIVATION_POLL_LIMIT_FAILED'
    }
    $polls.reads=0; $polls.activations=0
    $reusedPid={param($p) $polls.reads++; $copy=$fixtureProcessEvidence.PSObject.Copy(); if ($polls.reads -gt 1) {$copy.CreationFileTime=[long]12346}; $copy}
    $r=Invoke-LocalLaunchRecipe Fixture $read $yes $singleActivation $reusedPid $delay
    if ($r.state -cne 'process_identity_unverified' -or $polls.activations -ne 1 -or $polls.reads -ne 2) {
        throw 'LOCAL_ACTIVATION_REUSED_PID_ACCEPTED'
    }
    $polls.reads=0; $polls.activations=0
    $updatedPackage={param($n) $polls.reads++; $copy=$fixtureRegistration.PSObject.Copy(); if ($polls.reads -gt 2) {$copy.package_full_name='Fixture.App_2.0.0.0_x64__abcdefghijklm'}; $copy}
    $r=Invoke-LocalLaunchRecipe Fixture $updatedPackage $yes $singleActivation $proc $delay
    if ($r.state -cne 'process_identity_unverified' -or $polls.activations -ne 1 -or $polls.reads -ne 3) {
        throw 'LOCAL_ACTIVATION_UPDATED_PACKAGE_ACCEPTED'
    }
    $r=Invoke-LocalLaunchRecipe Fixture $read $yes {param($id) '42'} $proc $delay
    if ($r.state -cne 'activation_unverified' -or -not $r.activation_attempted) {
        throw 'LOCAL_ACTIVATION_UNTYPED_PID_ACCEPTED'
    }
    $windowRecipeHandle=[IntPtr]123
    $windowRecipeCheck={param($h,$identity) $true}
    $windowResult=Invoke-LocalWindowIdentityRecipe Fixture $windowRecipeHandle $read $windowRecipeCheck
    if ($windowResult.state -cne 'direct_window_identity_verified' -or $windowResult.activation_attempted -or $windowResult.authorization_granted -or $windowResult.control_tested) { throw 'WINDOW_RECIPE_POSITIVE_FAILED' }
    $windowResult=Invoke-LocalWindowIdentityRecipe Fixture ([IntPtr]::Zero) $read $windowRecipeCheck
    if ($windowResult.state -cne 'window_identity_unverified') { throw 'WINDOW_RECIPE_ZERO_HANDLE_ACCEPTED' }
    $windowResult=Invoke-LocalWindowIdentityRecipe Fixture $windowRecipeHandle $read {param($h,$identity) 'true'}
    if ($windowResult.state -cne 'window_identity_unverified') { throw 'WINDOW_RECIPE_UNTYPED_PROOF_ACCEPTED' }
    $windowRecipeCounter=@{reads=0}
    $windowRecipeChanging={param($n) $windowRecipeCounter.reads++; $copy=$fixtureRegistration.PSObject.Copy(); if ($windowRecipeCounter.reads -gt 1) {$copy.package_full_name='changed'}; $copy}
    $windowResult=Invoke-LocalWindowIdentityRecipe Fixture $windowRecipeHandle $windowRecipeChanging $windowRecipeCheck
    if ($windowResult.state -cne 'window_identity_unverified') { throw 'WINDOW_RECIPE_CHANGED_PACKAGE_ACCEPTED' }
    $windowRecipeCounter.reads=0
    $windowRecipeStale={param($h,$identity) $windowRecipeCounter.reads++; return ($windowRecipeCounter.reads -eq 1)}
    $windowResult=Invoke-LocalWindowIdentityRecipe Fixture $windowRecipeHandle $read $windowRecipeStale
    if ($windowResult.state -cne 'window_identity_unverified') { throw 'WINDOW_RECIPE_STALE_WINDOW_ACCEPTED' }
    if (-not (Test-LocalPickedIdentity $fixtureRegistration $fixtureRegistration)) { throw 'LOCAL_PICKER_MATCH_FAILED' }
    foreach ($field in @('name','app_user_model_id','package_full_name')) {
        $pickerChanged=$fixtureRegistration.PSObject.Copy()
        $pickerChanged.$field='changed'
        if (Test-LocalPickedIdentity $fixtureRegistration $pickerChanged) { throw "LOCAL_PICKER_CHANGED_IDENTITY_ACCEPTED:$field" }
    }
    if (Test-LocalPickedIdentity $fixtureRegistration $null) { throw 'LOCAL_PICKER_MISSING_IDENTITY_ACCEPTED' }
    Initialize-MelLocalActivation
    Write-Output 'COMPANION_PACKAGED_LOCAL_LAUNCH_FIXTURES_OK'
    return
}
$pickedIdentity=$null
if ($ChooseApp) {
    if ($ListEligible -or $PSBoundParameters.ContainsKey('VerifyWindowHandle') -or -not [string]::IsNullOrWhiteSpace($AppName)) {
        throw 'LOCAL_PICKER_ARGUMENT_CONFLICT'
    }
    if (-not [Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -eq 0) { throw 'LOCAL_PICKER_INTERACTIVE_SESSION_REQUIRED' }
    if ([Threading.Thread]::CurrentThread.ApartmentState -ne [Threading.ApartmentState]::STA) { throw 'LOCAL_PICKER_STA_REQUIRED' }
    $pickedIdentity=Show-LocalPackagedAppPicker @(Get-MelLocalPackagedAppInventory)
    if ($null -eq $pickedIdentity) {
        [pscustomobject]@{schema='mel.packaged-local-launch.v1';state='cancelled';activation_attempted=$false;control_tested=$false;authorization_granted=$false} | ConvertTo-Json -Compress
        return
    }
    $AppName=[string]$pickedIdentity.name
}
if ($PSBoundParameters.ContainsKey('VerifyWindowHandle')) {
    if ($ListEligible -or [string]::IsNullOrWhiteSpace($AppName) -or $VerifyWindowHandle -le 0) { throw 'WINDOW_RECIPE_ARGUMENT_INVALID' }
    if (-not [Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -eq 0) { throw 'WINDOW_RECIPE_INTERACTIVE_SESSION_REQUIRED' }
    $report=Invoke-LocalWindowIdentityRecipe $AppName ([IntPtr]$VerifyWindowHandle) {
        param($name) Get-MelPackagedAppIdentity -Name $name
    } {
        param($handle,$identity) Test-MelOwnDirectPackagedWindowEvidence -WindowHandle $handle -RegisteredIdentity $identity
    }
    $report | ConvertTo-Json -Compress
    if ($report.state -cne 'direct_window_identity_verified') { exit 2 }
    return
}
if ($ListEligible) {
    if (-not [string]::IsNullOrWhiteSpace($AppName)) { throw 'PACKAGED_APP_LIST_AND_LAUNCH_CONFLICT' }
    $items=@(Get-MelLocalPackagedAppInventory)
    [pscustomobject]@{schema='mel.packaged-local-inventory.v1';apps=$items;control_authorized=$false} | ConvertTo-Json -Depth 5
    return
}
if ([string]::IsNullOrWhiteSpace($AppName)) {throw 'LOCAL_ACTIVATION_NAME_REQUIRED'}
if (-not [Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -eq 0) {throw 'LOCAL_ACTIVATION_INTERACTIVE_SESSION_REQUIRED'}
Add-Type -AssemblyName System.Windows.Forms
$read={
    param($n)
    $localRegistration=Get-MelPackagedAppIdentity -Name $n
    if ($null -ne $pickedIdentity -and -not (Test-LocalPickedIdentity $pickedIdentity $localRegistration)) {
        throw 'LOCAL_PICKER_IDENTITY_CHANGED'
    }
    $localRegistration
}
$confirm={param($reg)
    $choice=[Windows.Forms.MessageBox]::Show((Get-LocalLaunchConsentText $reg),'COMPANION - recette de lancement',
      [Windows.Forms.MessageBoxButtons]::YesNo,[Windows.Forms.MessageBoxIcon]::Question,[Windows.Forms.MessageBoxDefaultButton]::Button2)
    return ($choice -eq [Windows.Forms.DialogResult]::Yes)
}
$activate={param($id) Initialize-MelLocalActivation; [MelLocalActivation.Launcher]::Activate($id)}
$process={param($p) Get-MelOwnPackagedProcessIdentity -ProcessId $p}
$report=Invoke-LocalLaunchRecipe $AppName $read $confirm $activate $process {Start-Sleep -Milliseconds 250}
$report | ConvertTo-Json -Compress
if ($report.state -ne 'launch_identity_verified') {exit 2}
