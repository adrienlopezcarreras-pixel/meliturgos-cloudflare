$ErrorActionPreference = 'Stop'
$engine = Join-Path $PSScriptRoot '..\..\assets\MEL-Computer-Companion.ps1'
$tokens = $null
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile((Resolve-Path $engine).Path, [ref]$tokens, [ref]$errors)
if ($errors.Count -ne 0) { throw 'COMPANION_CONTEXT_PARSE_FAILED' }
foreach ($name in @('New-CompanionExecutionContext', 'Test-CompanionContextConfiguration', 'Ensure-DevExecutor', 'Sovereignty-Root', 'Assert-CompanionLabPlan', 'Perform-Step', 'Wait-ProposalWake', 'Poll-SignedProposalOnce', 'Receive-DevExecutorControl', 'Invoke-ViaEnginePreviewOnce', 'Invoke-CompanionAccessRecovery', 'Start-HiddenImageEngine')) {
  $function = $ast.Find({
    param($node)
    $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name
  }, $true)
  if (-not $function) { throw ('COMPANION_CONTEXT_FUNCTION_MISSING:' + $name) }
  . ([scriptblock]::Create($function.Extent.Text))
}
function Assert-Context([bool]$Condition, [string]$Message) {
  if (-not $Condition) { throw ('COMPANION_CONTEXT_FAILED:' + $Message) }
}
$root = [IO.Path]::GetFullPath($env:TEMP)
$production = New-CompanionExecutionContext $false $root
$laboratory = New-CompanionExecutionContext $true $root
Assert-Context ($production.DataDirectory -ceq (Join-Path $root 'MEL')) 'production directory'
Assert-Context ($laboratory.DataDirectory -ceq (Join-Path $root 'MEL-Max3-Lab')) 'lab directory'
Assert-Context (Test-CompanionContextConfiguration $production 'https://production.example' 'existing-device') 'production config'
Assert-Context (Test-CompanionContextConfiguration $laboratory 'http://127.0.0.1:17693' 'max3-lab-pc-1') 'lab config'
Assert-Context (-not (Test-CompanionContextConfiguration $laboratory 'https://production.example' 'max3-lab-pc-1')) 'production URL'
Assert-Context (-not (Test-CompanionContextConfiguration $laboratory 'http://localhost:17693' 'max3-lab-pc-1')) 'worker alias'
Assert-Context (-not (Test-CompanionContextConfiguration $laboratory 'http://127.0.0.1:17693/' 'max3-lab-pc-1')) 'non-exact URL'
Assert-Context (-not (Test-CompanionContextConfiguration $laboratory 'http://127.0.0.1:17693' 'production-pc')) 'production identity'
Assert-Context (-not (Test-CompanionContextConfiguration $laboratory 'http://127.0.0.1:17693' 'max3-lab-')) 'empty lab identity'
Assert-Context (-not (Test-CompanionContextConfiguration $laboratory 'http://127.0.0.1:17693' 'max3-lab-../pc')) 'invalid lab identity'
function New-TestPlan([string]$Action) {
  [pscustomobject]@{
    schema = 'mel.sovereignty.local-command/v1'; origin_engine = 'MAX3'
    internal_executor = $true; owner_authorized = $true
    steps = @([pscustomobject]@{ action = $Action; payload = @{} })
  }
}
Assert-CompanionLabPlan (New-TestPlan 'sovereignty.ai.invoke')
Assert-CompanionLabPlan (New-TestPlan 'sovereignty.source_control.max3_audit')
foreach ($variant in @('action', 'origin', 'schema', 'authorization', 'multiple')) {
  $plan = New-TestPlan 'sovereignty.ai.invoke'
  switch ($variant) {
    'action' { $plan.steps[0].action = 'ui.snapshot' }
    'origin' { $plan.origin_engine = 'MAX2' }
    'schema' { $plan.schema = 'mel.devices.pc-control.v1' }
    'authorization' { $plan.owner_authorized = $false }
    'multiple' { $plan.steps += [pscustomobject]@{ action = 'ui.snapshot' } }
  }
  $rejected = $false
  try { Assert-CompanionLabPlan $plan } catch { $rejected = $_.Exception.Message -ceq 'MAX3_LAB_PLAN_INVALID' }
  Assert-Context $rejected ('plan ' + $variant)
}
$script:CompanionContext = $laboratory
$rejected = $false
try { Perform-Step ([pscustomobject]@{ action = 'ui.snapshot' }) 'test' 'mel.sovereignty.local-command/v1' }
catch { $rejected = $_.Exception.Message -ceq 'MAX3_LAB_ACTION_NOT_ALLOWED' }
Assert-Context $rejected 'step action'
$script:DevExecutorCode = 'NOT_RUN'
Ensure-DevExecutor
Assert-Context ($script:DevExecutorCode -ceq 'DISABLED_LAB') 'legacy bridge'
$script:NetworkCalls = 0
function Invoke-WebRequest { $script:NetworkCalls++; throw 'UNEXPECTED_NETWORK' }
function Invoke-MelJson { $script:NetworkCalls++; throw 'UNEXPECTED_NETWORK' }
Wait-ProposalWake 0
Poll-SignedProposalOnce
Receive-DevExecutorControl
Invoke-ViaEnginePreviewOnce
Invoke-CompanionAccessRecovery
Start-HiddenImageEngine
Assert-Context ($script:NetworkCalls -eq 0) 'optional services disabled'
$testRoot = Join-Path $env:TEMP ('max3-context-' + [guid]::NewGuid().ToString('N'))
try {
  $script:CompanionContext = New-CompanionExecutionContext $true $testRoot
  $MelDir = $script:CompanionContext.DataDirectory
  $sandboxRoot = Sovereignty-Root
  Assert-Context ($sandboxRoot -ceq [IO.Path]::GetFullPath((Join-Path $MelDir 'Sovereignty'))) 'sandbox root'
  Assert-Context ([IO.Directory]::Exists((Join-Path $sandboxRoot 'repos'))) 'sandbox repos'
  Assert-Context ([IO.Directory]::Exists((Join-Path $sandboxRoot 'worktrees'))) 'sandbox worktrees'
  Assert-Context (-not [IO.Directory]::Exists((Join-Path $testRoot 'MEL'))) 'production root untouched'
} finally {
  if ([IO.Directory]::Exists($testRoot)) { [IO.Directory]::Delete($testRoot, $true) }
}
Write-Output 'COMPANION_POWERSHELL_CONTEXT_OK'
