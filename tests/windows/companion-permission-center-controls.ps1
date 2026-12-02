param(
  [Parameter(Mandatory=$true)]
  [string]$NativeAssembly
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$assembly = [Reflection.Assembly]::LoadFrom((Resolve-Path -LiteralPath $NativeAssembly).Path)
$type = $assembly.GetType('BrokerPermissionsForm',$true,$false)
$app = $assembly.GetType('MelApp',$true,$false)
$instanceFlags = [Reflection.BindingFlags]::Instance -bor [Reflection.BindingFlags]::NonPublic
$server = $app.GetField('Server',[Reflection.BindingFlags]::Public -bor [Reflection.BindingFlags]::Static)
$originalServer = $server.GetValue($null)
$form = $null
function Get-AllControls($control) {
  foreach ($child in $control.Controls) {
    $child
    Get-AllControls $child
  }
}
try {
  # Construct only; never Show/ShowDialog, authenticate, or request a grant.
  $form = [Activator]::CreateInstance($type,$true)
  if ($form -isnot [System.Windows.Forms.Form]) { throw 'BROKER_FORM_CONSTRUCTION_FAILED' }
  Write-Host 'PASS construction'
  $controls = @(Get-AllControls $form)
  $lists = @($controls | Where-Object { $_ -is [System.Windows.Forms.ListBox] })
  if ($lists.Count -ne 3) { throw 'BROKER_GRANT_AUDIT_OR_DEVICE_LIST_MISSING' }
  $seen = @()
  foreach ($name in @('grants','audit','devices')) {
    $field = $type.GetField($name,$instanceFlags)
    if ($null -eq $field) { throw "BROKER_LIST_FIELD_MISSING:$name" }
    $list = $field.GetValue($form)
    if ($list -isnot [System.Windows.Forms.ListBox] -or $lists -notcontains $list -or $seen -contains $list) { throw "BROKER_LIST_NOT_DISTINCT_OR_ATTACHED:$name" }
    $seen += ,$list
    if ($list.Items.Count -ne 0) { throw "BROKER_INITIAL_LIST_NOT_EMPTY:$name" }
  }
  if (@($controls | Where-Object { $_ -is [System.Windows.Forms.SplitContainer] }).Count -ne 1) { throw 'BROKER_SPLIT_PANEL_MISSING' }
  $tabs = @($controls | Where-Object { $_ -is [System.Windows.Forms.TabControl] })
  if ($tabs.Count -ne 1 -or $tabs[0].TabPages.Count -ne 2) { throw 'BROKER_GRANT_DEVICE_TABS_MISSING' }
  Write-Host 'PASS grant, audit and device controls'
  if (@($controls | Where-Object { $_ -is [System.Windows.Forms.Button] }).Count -lt 5) { throw 'BROKER_ACTION_BUTTONS_MISSING' }
  foreach ($name in @('create','revoke','bindDevice','unbindDevice')) {
    $field = $type.GetField($name,$instanceFlags)
    if ($null -eq $field) { throw "BROKER_ACTION_FIELD_MISSING:$name" }
    $button = $field.GetValue($form)
    if ($button -isnot [System.Windows.Forms.Button] -or $controls -notcontains $button -or $button.Enabled) { throw "BROKER_ACTION_NOT_ATTACHED_OR_ENABLED_BEFORE_AUTH:$name" }
  }
  Write-Host 'PASS action controls'
  foreach ($name in @('ownerUser','ownerPassword')) {
    $field = $type.GetField($name,$instanceFlags)
    if ($null -eq $field -or $null -ne $field.GetValue($form)) { throw "BROKER_INITIAL_CREDENTIALS_UNEXPECTED:$name" }
  }
  Write-Host 'PASS credentials absent before authentication'
  # The invalid endpoint must be rejected before attempting HTTP or using credentials.
  $server.SetValue($null,'http://127.0.0.1:1/')
  $api = $type.GetMethod('Api',$instanceFlags)
  if ($null -eq $api) { throw 'BROKER_API_METHOD_MISSING' }
  $denied = $false
  try { [void]$api.Invoke($form,[object[]]@('/grants','GET',$null,$null,$null)) }
  catch {
    $cause = $_.Exception
    while ($null -ne $cause.InnerException) { $cause = $cause.InnerException }
    $denied = $cause -is [InvalidOperationException] -and $cause.Message -match 'HTTPS'
  }
  if (!$denied) { throw 'BROKER_INSECURE_ENDPOINT_NOT_REJECTED' }
  Write-Host 'PASS insecure endpoint rejected'
  Write-Host 'WINDOWS_PERMISSION_CENTER_CONTROLS=5/5'
} finally {
  $server.SetValue($null,$originalServer)
  if ($null -ne $form) { $form.Dispose() }
}
