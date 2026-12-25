$ErrorActionPreference='Stop'
# Production execution context: Companion helpers branch on the laboratory flag.
$script:CompanionContext=[pscustomobject]@{IsLaboratory=$false;RequiredServer=''}
Set-StrictMode -Version 2
$agent=Join-Path $PSScriptRoot '..\..\assets\MEL-Computer-Companion.ps1'
$source=[IO.File]::ReadAllText([IO.Path]::GetFullPath($agent))
$start=$source.IndexOf('function Get-SovereigntyLocalAiState {')
$end=$source.IndexOf('function Get-LocalComputeProfile',$start)
if($start -lt 0 -or $end -lt $start){throw 'LOCAL_AI_FUNCTION_NOT_FOUND'}
# Parse only this one pure orchestration function; never dot-source/start the
# Companion engine and never permit any connection to external hosts.
Invoke-Expression $source.Substring($start,$end-$start)
$script:FakeTags=$null
$script:FreeKb=8388608
$script:BootstrapCount=0
function Test-SovereigntyLocalAiEndpoint { param($ignored) return $script:FakeTags }
function Get-StrictLocalOllamaJson { param($Route) if($Route -ne 'tags'){throw 'FORBIDDEN_ROUTE'};return $script:FakeTags }
function Start-SovereigntyAiBootstrap {param($requestedModel) $script:BootstrapCount++;return 'STARTED'}
function Get-CimInstance {param($ClassName) if($ClassName -ne 'Win32_OperatingSystem'){throw 'FORBIDDEN_PROBE'};return [pscustomobject]@{FreePhysicalMemory=$script:FreeKb}}
function ExpectFailure([string]$expected) {
  try { [void](Get-SovereigntyLocalAiState -NoBootstrap -Profile 'light');throw 'EXPECTED_FAILURE_NOT_THROWN' }
  catch {if([string]$_.Exception.Message -ne $expected){throw "Expected $expected but got $($_.Exception.Message)"}}
}
$originalModel=$env:MEL_LOCAL_AI_MODEL
try {
  $env:MEL_LOCAL_AI_MODEL=''
  ExpectFailure 'SOVEREIGNTY_AI_LOCAL_ENGINE_UNAVAILABLE'
  if($script:BootstrapCount -ne 0){throw 'INFERENCE_AUTO_STARTED_INSTALLER'}
  $script:FakeTags=[pscustomobject]@{models=@()}
  ExpectFailure 'SOVEREIGNTY_AI_LOCAL_MODEL_MISSING'
  if($script:BootstrapCount -ne 0){throw 'INFERENCE_AUTO_PULLED_MODEL'}
  $script:FakeTags=[pscustomobject]@{models=@(
    [pscustomobject]@{name='too-big:7b';size=4294967296},
    [pscustomobject]@{name='small-local:latest';size=838860800},
    [pscustomobject]@{name='unknown-size';size=0}
  )}
  $found=Get-SovereigntyLocalAiState -NoBootstrap -Profile 'light'
  if($found.model -ne 'small-local:latest'){throw 'DID_NOT_SELECT_SMALLEST_SAFE_MODEL'}
  if($script:BootstrapCount -ne 0){throw 'UNEXPECTED_INSTALL_WITH_CACHED_MODEL'}
  $script:FakeTags=[pscustomobject]@{models=@(
    [pscustomobject]@{name='tiny-cloud';size=1},
    [pscustomobject]@{name='renamed-alias';size=2;remote_host='remote.example';remote_model='model'},
    [pscustomobject]@{name='small-local:latest';size=838860800}
  )}
  $strict=Get-SovereigntyLocalAiState -NoBootstrap -Profile 'light' -RequireLocalOnly
  if($strict.model -ne 'small-local:latest'){throw 'STRICT_LOCAL_SELECTED_REMOTE_MODEL'}
  $env:MEL_LOCAL_AI_MODEL='renamed-alias'
  try {
    [void](Get-SovereigntyLocalAiState -NoBootstrap -Profile 'light' -RequireLocalOnly)
    throw 'STRICT_LOCAL_ACCEPTED_REMOTE_ALIAS'
  } catch {if([string]$_.Exception.Message -ne 'SOVEREIGNTY_AI_LOCAL_MODEL_OVER_BUDGET_OR_NOT_INSTALLED'){throw}}
  $script:FakeTags=[pscustomobject]@{models=@(
    [pscustomobject]@{name='too-big:7b';size=4294967296},
    [pscustomobject]@{name='small-local:latest';size=838860800}
  )}
  $env:MEL_LOCAL_AI_MODEL='too-big:7b'
  ExpectFailure 'SOVEREIGNTY_AI_LOCAL_MODEL_OVER_BUDGET_OR_NOT_INSTALLED'
  if($script:BootstrapCount -ne 0){throw 'OVERSIZED_MODEL_TRIGGERED_PULL'}
  $env:MEL_LOCAL_AI_MODEL=''
  $script:FreeKb=512000
  ExpectFailure 'SOVEREIGNTY_AI_LOCAL_INSUFFICIENT_RAM'
  if($script:BootstrapCount -ne 0){throw 'LOW_RAM_TRIGGERED_INSTALL'}
  $script:FreeKb=8388608
  $d1='a'*64
  $d2='b'*64
  $script:FakeTags=[pscustomobject]@{models=@(
    [pscustomobject]@{name='small-a:latest';size=838860800;digest=$d1},
    [pscustomobject]@{name='small-b:latest';size=943718400;digest=('sha256:'+$d2)},
    [pscustomobject]@{name='remote-alias';size=1;digest=$d2;remote_host='remote.example'}
  )}
  foreach($profileName in @('light','balanced','performance')){
    $p=Get-SovereigntyLocalAiState -NoBootstrap -Profile $profileName -RequireLocalOnly -PinnedModel 'small-b:latest' -PinnedDigest $d2
    if($p.model -cne 'small-b:latest' -or $p.model_digest -cne $d2){throw 'PINNED_MODEL_NOT_SELECTED'}
  }
  foreach($bad in @($d1,('c'*64))){
    try { [void](Get-SovereigntyLocalAiState -NoBootstrap -Profile 'light' -RequireLocalOnly -PinnedModel 'small-b:latest' -PinnedDigest $bad);throw 'PINNED_DIGEST_NOT_REJECTED' }
    catch {if([string]$_.Exception.Message -ne 'SOVEREIGNTY_AI_PINNED_MODEL_MISMATCH'){throw}}
  }
  $env:MEL_LOCAL_AI_MODEL='small-a:latest'
  try { [void](Get-SovereigntyLocalAiState -NoBootstrap -Profile 'light' -RequireLocalOnly -PinnedModel 'small-b:latest' -PinnedDigest $d2);throw 'OWNER_MODEL_NOT_RESPECTED' }
  catch {if([string]$_.Exception.Message -ne 'SOVEREIGNTY_AI_MODEL_NOT_ALLOWED'){throw}}
  if($script:BootstrapCount -ne 0){throw 'PINNED_MODEL_TRIGGERED_INSTALL'}
  Write-Output 'No-bootstrap local Ollama model selection and pinned manifest PASS (mocked, no network)'
}
finally {$env:MEL_LOCAL_AI_MODEL=$originalModel}
