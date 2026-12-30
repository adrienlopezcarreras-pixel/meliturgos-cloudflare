$ErrorActionPreference = 'Stop'
$engine = (Resolve-Path (Join-Path $PSScriptRoot '..\..\assets\MEL-Computer-Companion.ps1')).Path
$tokens = $null; $errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($engine, [ref]$tokens, [ref]$errors)
if ($errors.Count -ne 0) { throw 'LAB_TRANSPORT_PARSE_FAILED' }
foreach ($name in @('Assert-CompanionLabRequest','Invoke-MelJson', 'Assert-ActiveRemoteCommand', 'Convert-CompanionLabResponse')) {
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
. (Join-Path $PSScriptRoot '..\..\scripts\max3-lab-command-auth.ps1')
function Invoke-Max3LabAuthenticatedHttp { throw 'UNEXPECTED_REAL_HTTP' }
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
$script:CompanionContext | Add-Member -NotePropertyName CommandBinding -NotePropertyValue @{lab_id=('a1'*32);pairing_id=('b2'*16);device_id=$ComputerId;source_sha=('c3'*20);key_id=('d4'*16)}
$script:CompanionContext | Add-Member -NotePropertyName CommandKey -NotePropertyValue ([byte[]]@(1..32 | ForEach-Object {229}))
$Token = 'production-token-must-not-be-used'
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
$savedKey = $script:CompanionContext.CommandKey
$script:CompanionContext.CommandKey = $null
Reject-Test { Invoke-MelJson -Path '/api/computer/v1/commands' } 'MAX3_LAB_WORKER_IDENTITY_INVALID'
$script:CompanionContext.CommandKey = $savedKey
Remove-Item Function:\Invoke-Max3LabAuthenticatedHttp
Reject-Test { Invoke-MelJson -Path '/api/computer/v1/commands' } 'MAX3_LAB_WORKER_TRANSPORT_UNAVAILABLE'
function Invoke-Max3LabAuthenticatedHttp { throw 'UNEXPECTED_REAL_HTTP' }
$Server = 'https://production.example'
Reject-Test { Invoke-MelJson -Path '/api/computer/v1/commands' } 'MAX3_LAB_WORKER_ENDPOINT_INVALID'
$script:CompanionContext.RequiredServer = $Server
Reject-Test { Invoke-MelJson -Path '/api/computer/v1/commands' } 'MAX3_LAB_WORKER_ENDPOINT_INVALID'
$script:CompanionContext.IsLaboratory = $false
[void](Invoke-MelJson -Path '/synthetic-result')
Assert-Test ($script:LastCall.Production -and -not $script:LastCall.RedirectBound) 'production transport unchanged'

# Test the real local consent parser and strict server authority on isolated fixtures.
foreach ($name in @('Assert-LocalRemoteAccess','Read-CompanionLabConsent','Test-CompanionContextConfiguration')) {
  $function = $ast.Find({
    param($node)
    $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name
  }, $true)
  if (-not $function) { throw ('LAB_AUTHORITY_FUNCTION_MISSING:'+ $name) }
  . ([scriptblock]::Create($function.Extent.Text))
}
$script:CompanionContext.IsLaboratory = $true
$script:CompanionContext.RequiredServer = 'http://127.0.0.1:17693'
$Server = $script:CompanionContext.RequiredServer
function Invoke-MelJson { param($Path, $Method, $TimeoutSec) return $script:AuthorityFixture }
function Check-AuthorityCase([string]$Name,[string]$Authority,[string]$Consent,[string]$Expected,[bool]$Stop=$false) {
  $script:AuthorityFixture = ConvertFrom-Json -InputObject $Authority
  [IO.File]::WriteAllText($ConfigPath,$Consent,[Text.UTF8Encoding]::new($false))
  $script:MelExitRequested = $Stop
  $actual = ''
  try { Assert-ActiveRemoteCommand 'test-command' } catch { $actual = $_.Exception.Message }
  Assert-Test ($actual -ceq $Expected) ('strict authority: ' + $Name + ' result=' + $actual)
}
$fixtureRoot = [IO.Path]::Combine([IO.Path]::GetTempPath(), ('mel-lab-auth-' + [guid]::NewGuid().ToString('N')))
[void][IO.Directory]::CreateDirectory($fixtureRoot)
$script:CompanionContext | Add-Member -NotePropertyName DataDirectory -NotePropertyValue $fixtureRoot
$ConfigPath = Join-Path $fixtureRoot 'computer.json'
try {
  $valid = '{"ok":true,"permitted":true}'
  $consent = '{"server_url":"http://127.0.0.1:17693","computer_id":"max3-lab-fixture","remote_access_enabled":true,"local_compute_enabled":true,"local_compute_profile":"light","local_compute_gpu_enabled":false}'
  Check-AuthorityCase 'valid' $valid $consent ''
  Check-AuthorityCase 'string authority' '{"ok":"true","permitted":"true"}' $consent 'COMPUTER_REMOTE_COMMAND_REVOKED'
  Check-AuthorityCase 'numeric authority' '{"ok":1,"permitted":1}' $consent 'COMPUTER_REMOTE_COMMAND_REVOKED'
  Check-AuthorityCase 'missing authority' '{"ok":true}' $consent 'COMPUTER_REMOTE_COMMAND_REVOKED'
  Check-AuthorityCase 'string consent' $valid ($consent.Replace('"remote_access_enabled":true','"remote_access_enabled":"true"')) 'REMOTE_ACCESS_DISABLED_LOCALLY'
  Check-AuthorityCase 'numeric consent' $valid ($consent.Replace('"remote_access_enabled":true','"remote_access_enabled":1')) 'REMOTE_ACCESS_DISABLED_LOCALLY'
  Check-AuthorityCase 'missing consent' $valid '{}' 'REMOTE_ACCESS_DISABLED_LOCALLY'
  Check-AuthorityCase 'compute disabled' $valid ($consent.Replace('"local_compute_enabled":true','"local_compute_enabled":false')) 'REMOTE_ACCESS_DISABLED_LOCALLY'
  Check-AuthorityCase 'foreign endpoint' $valid ($consent.Replace('http://127.0.0.1:17693','https://production.invalid')) 'REMOTE_ACCESS_DISABLED_LOCALLY'
  Check-AuthorityCase 'foreign device' $valid ($consent.Replace('max3-lab-fixture','max3-lab-foreign')) 'REMOTE_ACCESS_DISABLED_LOCALLY'
  Check-AuthorityCase 'revoked' '{"ok":true,"permitted":false}' $consent 'COMPUTER_REMOTE_COMMAND_REVOKED'
  Check-AuthorityCase 'STOP' $valid $consent 'COMPUTER_LOCAL_STOP_ACTIVE' $true
} finally {
  $script:MelExitRequested = $false
  Remove-Item -LiteralPath $fixtureRoot -Recurse -Force
}
# Reject non-object authority envelopes before PowerShell can enumerate them.
$authorityPath = '/api/computer/v1/control-state?command_id=test-command'
$parsed = Convert-CompanionLabResponse $authorityPath ' {"ok":true,"permitted":true}'
Assert-Test ($parsed.ok -is [bool] -and $parsed.ok -and $parsed.permitted) 'object authority envelope'
foreach ($invalid in @('[{"ok":true,"permitted":true}]', '[]', 'null', 'true', '"true"', '', '{')) {
  Reject-Test { Convert-CompanionLabResponse $authorityPath $invalid } 'MAX3_LAB_WORKER_JSON_INVALID'
}
# Do not change the response behavior of other laboratory endpoints.
$parsed = Convert-CompanionLabResponse '/api/computer/v1/commands' '{"commands":[]}'
Assert-Test ($null -ne $parsed.PSObject.Properties['commands']) 'commands response unchanged'
$workerTokens=$null;$workerErrors=$null
$null=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot '..\..\scripts\max3-lab-start-worker.ps1'),[ref]$workerTokens,[ref]$workerErrors)
Assert-Test ($workerErrors.Count -eq 0) ('worker launcher parse: '+($workerErrors|ForEach-Object {$_.Message}|Out-String))
Write-Output 'MAX3_LAB_WORKER_LAUNCHER_PARSE_OK'
Write-Output 'COMPANION_LAB_AUTHORITY_ENVELOPE_OK'
Write-Output 'COMPANION_LAB_TRANSPORT_OK'
