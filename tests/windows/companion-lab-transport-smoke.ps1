$ErrorActionPreference = 'Stop'
$engine = (Resolve-Path (Join-Path $PSScriptRoot '..\..\assets\MEL-Computer-Companion.ps1')).Path
$tokens = $null; $errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($engine, [ref]$tokens, [ref]$errors)
if ($errors.Count -ne 0) { throw 'LAB_TRANSPORT_PARSE_FAILED' }
foreach ($name in @('Invoke-MelJson', 'Assert-ActiveRemoteCommand')) {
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
function Headers { $script:HeadersCount++; return @{ 'X-MEL-Computer-ID' = 'synthetic-device' } }
function Assert-LocalRemoteAccess {}
function Invoke-RestMethod {
  param($Uri, $Method, $Headers, $TimeoutSec, $ContentType, $Body, $MaximumRedirection)
  $script:LastCall = @{
    Uri = $Uri; Method = $Method; Body = $Body
    RedirectBound = $PSBoundParameters.ContainsKey('MaximumRedirection')
    MaximumRedirection = $MaximumRedirection
  }
  return @{ ok = $true; permitted = $true }
}
function Invoke-WebRequest {
  param($Uri, $Method, $Headers, $TimeoutSec, $ContentType, $Body, $MaximumRedirection, $UseBasicParsing, $ErrorAction)
  $script:LastCall = @{
    Uri = $Uri; Method = $Method; Body = $Body
    RedirectBound = $PSBoundParameters.ContainsKey('MaximumRedirection')
    MaximumRedirection = $MaximumRedirection
  }
  return [pscustomobject]@{ StatusCode = 200; Content = '{"ok":true,"permitted":true}' }
}
$script:MelExitRequested = $false
$script:CompanionContext = [pscustomobject]@{ IsLaboratory = $true; RequiredServer = 'http://127.0.0.1:17693' }
$Server = 'http://127.0.0.1:17693'
[void](Invoke-MelJson -Path '/api/computer/v1/commands')
Assert-Test ($script:LastCall.Uri -ceq "$Server/api/computer/v1/commands" -and
  $script:LastCall.RedirectBound -and $script:LastCall.MaximumRedirection -eq 0) 'local GET without redirects'
[void](Invoke-MelJson -Path '/api/computer/v1/result' -Method POST -Body @{ text = 'fixture' })
Assert-Test ($script:LastCall.Method -ceq 'POST' -and $script:LastCall.RedirectBound -and
  $script:LastCall.MaximumRedirection -eq 0 -and $script:LastCall.Body -is [byte[]]) 'local POST without redirects'
Assert-ActiveRemoteCommand 'test-command'
Assert-Test ($script:LastCall.Uri -ceq "$Server/api/computer/v1/control-state?command_id=test-command" -and
  $script:LastCall.RedirectBound -and $script:LastCall.MaximumRedirection -eq 0) 'authority probe'
foreach ($path in @('/api/computer/v1/proposals/next', '/api/computer/v1/commands/../result',
                    '/api/computer/v1/commands?target=production', '//example.invalid')) {
  $before = $script:HeadersCount; $rejected = $false
  try { [void](Invoke-MelJson -Path $path) }
  catch { $rejected = $_.Exception.Message -ceq 'MAX3_LAB_WORKER_ENDPOINT_INVALID' }
  Assert-Test ($rejected -and $script:HeadersCount -eq $before) ('rejected path ' + $path)
}
$Server = 'https://production.example'
$before = $script:HeadersCount; $rejected = $false
try { [void](Invoke-MelJson -Path '/api/computer/v1/commands') }
catch { $rejected = $_.Exception.Message -ceq 'MAX3_LAB_WORKER_ENDPOINT_INVALID' }
Assert-Test ($rejected -and $script:HeadersCount -eq $before) 'rejected server'
$script:CompanionContext.IsLaboratory = $false
[void](Invoke-MelJson -Path '/synthetic-result')
Assert-Test (-not $script:LastCall.RedirectBound) 'production transport unchanged'
Write-Output 'COMPANION_LAB_TRANSPORT_OK'
