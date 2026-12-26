$ErrorActionPreference = 'Stop'
$engine = (Resolve-Path (Join-Path $PSScriptRoot '..\..\assets\MEL-Computer-Companion.ps1')).Path
$tokens = $null; $errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($engine, [ref]$tokens, [ref]$errors)
if ($errors.Count -ne 0) { throw 'LAB_TRANSPORT_PARSE_FAILED' }
foreach ($name in @('Assert-CompanionLabRequest','Invoke-MelJson', 'Assert-ActiveRemoteCommand')) {
  $function = $ast.Find({
    param($node)
    $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name
  }, $true)
  if (-not $function) { throw ('LAB_TRANSPORT_FUNCTION_MISSING:' + $name) }
  . ([scriptblock]::Create($function.Extent.Text))
}
function Assert-Test([bool]$Condition, [string]$Message) {
  if (-not $Condition) { throw ('LAB_TRANSPORT_FAILED:' + $Message) }
}
$script:HeadersCount = 0
$script:LabCalls = 0
function Headers { $script:HeadersCount++; return @{ 'X-MEL-Computer-ID' = 'synthetic-device' } }
function Assert-LocalRemoteAccess {}
function Invoke-RestMethod {
  param($Uri, $Method, $Headers, $TimeoutSec, $ContentType, $Body, $MaximumRedirection)
  $script:LastCall = @{ Uri=$Uri; Method=$Method; Body=$Body; Production=$true;
    RedirectBound=$PSBoundParameters.ContainsKey('MaximumRedirection') }
  return @{ ok = $true; permitted = $true }
}
function Send-CompanionLabHttp([string]$Path, [string]$Method, $Body, [int]$TimeoutSec) {
  $script:LabCalls++
  $script:LastCall = @{ Path=$Path; Method=$Method; Body=$Body; TimeoutSec=$TimeoutSec; Production=$false }
  return [pscustomobject]@{ ok=$true; permitted=$true }
}
$script:MelExitRequested = $false
$script:CompanionContext = [pscustomobject]@{ IsLaboratory = $true; RequiredServer = 'http://127.0.0.1:17693' }
$Server = 'http://127.0.0.1:17693'
$ComputerId = 'max3-lab-fixture'
$Token = 'a' * 43
[void](Invoke-MelJson -Path '/api/computer/v1/commands')
Assert-Test ($script:LastCall.Path -ceq '/api/computer/v1/commands' -and
  $script:LastCall.Method -ceq 'GET' -and -not $script:LastCall.Production) 'local GET'
[void](Invoke-MelJson -Path '/api/computer/v1/result' -Method POST -Body @{ text = 'fixture' })
Assert-Test ($script:LastCall.Method -ceq 'POST' -and $script:LastCall.Body.text -ceq 'fixture') 'local POST'
Assert-ActiveRemoteCommand 'test-command'
Assert-Test ($script:LastCall.Path -ceq '/api/computer/v1/control-state?command_id=test-command' -and
  $script:LastCall.TimeoutSec -eq 5) 'authority probe'
function Reject-Test([scriptblock]$Action,[string]$Expected) {
  $before = $script:LabCalls; $headers = $script:HeadersCount; $rejected = $false
  try { [void](& $Action) }
  catch { $rejected = $_.Exception.Message -ceq $Expected }
  Assert-Test ($rejected -and $script:LabCalls -eq $before -and $script:HeadersCount -eq $headers) $Expected
}
foreach ($path in @('/api/computer/v1/proposals/next', '/api/computer/v1/commands/../result',
                    '/api/computer/v1/commands?target=production', '//example.invalid',
                    '/api/computer/v1/control-state?command_id=foo%26bar', "/api/computer/v1/commands`n")) {
  Reject-Test { Invoke-MelJson -Path $path } 'MAX3_LAB_WORKER_ENDPOINT_INVALID'
}
Reject-Test { Invoke-MelJson -Path '/api/computer/v1/result' } 'MAX3_LAB_WORKER_METHOD_INVALID'
Reject-Test { Invoke-MelJson -Path '/api/computer/v1/commands' -Method POST -Body @{} } 'MAX3_LAB_WORKER_METHOD_INVALID'
Reject-Test { Invoke-MelJson -Path '/api/computer/v1/commands' -Body @{} } 'MAX3_LAB_WORKER_METHOD_INVALID'
$ComputerId = 'production-device'
Reject-Test { Invoke-MelJson -Path '/api/computer/v1/commands' } 'MAX3_LAB_WORKER_IDENTITY_INVALID'
$ComputerId = 'max3-lab-fixture'
$Token = 'invalid-token'
Reject-Test { Invoke-MelJson -Path '/api/computer/v1/commands' } 'MAX3_LAB_WORKER_IDENTITY_INVALID'
$Token = 'a' * 43
$Server = 'https://production.example'
Reject-Test { Invoke-MelJson -Path '/api/computer/v1/commands' } 'MAX3_LAB_WORKER_ENDPOINT_INVALID'
$script:CompanionContext.RequiredServer = $Server
Reject-Test { Invoke-MelJson -Path '/api/computer/v1/commands' } 'MAX3_LAB_WORKER_ENDPOINT_INVALID'
$script:CompanionContext.IsLaboratory = $false
[void](Invoke-MelJson -Path '/synthetic-result')
Assert-Test ($script:LastCall.Production -and -not $script:LastCall.RedirectBound) 'production transport unchanged'
Write-Output 'COMPANION_LAB_TRANSPORT_OK'
