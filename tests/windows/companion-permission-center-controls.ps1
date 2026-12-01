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
  if (@($controls | Where-Object { $_ -is [System.Windows.Forms.ListBox] }).Count -ne 2) { throw 'BROKER_GRANT_OR_AUDIT_LIST_MISSING' }
  if (@($controls | Where-Object { $_ -is [System.Windows.Forms.SplitContainer] }).Count -ne 1) { throw 'BROKER_SPLIT_PANEL_MISSING' }
  Write-Host 'PASS grant and audit controls'
  if (@($controls | Where-Object { $_ -is [System.Windows.Forms.Button] }).Count -lt 3) { throw 'BROKER_ACTION_BUTTONS_MISSING' }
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
  try { [void]$api.Invoke($form,@('/grants','GET',$null)) }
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
