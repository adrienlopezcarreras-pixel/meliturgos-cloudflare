$ErrorActionPreference = 'Stop'
$engine = Join-Path $PSScriptRoot '..\..\assets\MEL-Computer-Companion.ps1'
$tokens = $null
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile((Resolve-Path $engine).Path, [ref]$tokens, [ref]$errors)
if ($errors.Count -ne 0) { throw 'COMPANION_CONTEXT_PARSE_FAILED' }
foreach ($name in @('Assert-ViaCompanionProcess', 'Release-CompanionQueueBlockers', 'Test-ViaCompanionClaimBlocked', 'Test-ViaLocalSlotQuarantined', 'Test-ViaExecutionIntentPending', 'New-CompanionExecutionContext', 'Test-CompanionContextConfiguration', 'Ensure-DevExecutor', 'Sovereignty-Root', 'Assert-CompanionLabPlan', 'Perform-Step', 'Wait-ProposalWake', 'Poll-SignedProposalOnce', 'Receive-DevExecutorControl', 'Invoke-ViaEnginePreviewOnce', 'Invoke-CompanionAccessRecovery', 'Start-HiddenImageEngine')) {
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
# Use the actual profile resolver with no user files or device credentials.
$viaScript = Join-Path $root 'VIA ONE\Composants\0123456789abcdef\MEL-Computer-Companion.ps1'
$standalone = Join-Path $root 'MEL\MEL-Computer-Companion.ps1'
$script:viaChecks = 0
$script:rejectParent = $false
function Assert-ViaCompanionParent([string]$EnginePath, [string]$LocalRoot) {
  $script:viaChecks++
  if ($script:rejectParent) { throw 'VIA_PARENT_UNVERIFIED' }
  Assert-Context ($EnginePath -ceq $viaScript -and $LocalRoot -ceq $root) 'parent input'
}
$via = New-CompanionExecutionContext $false $root $viaScript
Assert-Context ($via.DataDirectory -ceq (Join-Path $root 'VIA ONE\Companion')) 'VIA must never select the standalone identity'
Assert-Context ($via.IsVia -and !$via.IsLaboratory -and $script:viaChecks -eq 1) 'verified VIA host'
$script:rejectParent = $true
$refused = $false
try { New-CompanionExecutionContext $false $root $viaScript | Out-Null }
catch { $refused = $_.Exception.Message -ceq 'VIA_PARENT_UNVERIFIED' }
Assert-Context $refused 'unverified launcher cannot fall back to MEL'
foreach ($invalid in @('0123456789abcde','0123456789abcdef0','xyz','0123456789abcdeg','0123456789ABCDEF')) {
  $refused = $false
  try { New-CompanionExecutionContext $false $root ($viaScript.Replace('0123456789abcdef', $invalid)) | Out-Null }
  catch { $refused = $_.Exception.Message -ceq 'VIA_COMPONENT_PATH_INVALID' }
  Assert-Context $refused 'invalid component identity'
}
$refused = $false
try { New-CompanionExecutionContext $false (Join-Path $root 'different') $viaScript | Out-Null }
catch { $refused = $_.Exception.Message -ceq 'VIA_COMPONENT_PATH_INVALID' }
Assert-Context $refused 'wrong root must not select standalone'
$desktop = New-CompanionExecutionContext $false $root $standalone
$labVia = New-CompanionExecutionContext $true $root $viaScript
Assert-Context (!$desktop.IsVia -and $desktop.DataDirectory -ceq $production.DataDirectory) 'desktop identity unchanged'
Assert-Context (!$labVia.IsVia -and $labVia.DataDirectory -ceq $laboratory.DataDirectory) 'lab always isolated'
Assert-Context ($script:viaChecks -eq 2) 'only exact VIA component paths use VIA parent validation'
Remove-Item Function:\Assert-ViaCompanionParent
# The real parent verifier must refuse before reading configuration in this non-VIA test process.
$verifier = $ast.Find({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Assert-ViaCompanionParent' }, $true)
Assert-Context ($null -ne $verifier) 'production parent check exists'
. ([scriptblock]::Create($verifier.Extent.Text))
$refused = $false
try { New-CompanionExecutionContext $false $root $viaScript | Out-Null }
catch { $refused = $_.Exception.Message -ceq 'VIA_PARENT_UNVERIFIED' }
Assert-Context $refused 'real non-VIA process refused'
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
  $script:CompanionContext = $via
  $MelDir = Join-Path $testRoot 'VIA ONE\Companion'
  $viaSandbox = Sovereignty-Root
  # TEMP may use an 8.3 alias on Windows runners. Compare full paths as for the lab.
  Assert-Context ($viaSandbox -ceq [IO.Path]::GetFullPath((Join-Path $MelDir 'Sovereignty'))) 'VIA sandbox root'
  Assert-Context (-not [IO.Directory]::Exists((Join-Path $testRoot 'MEL'))) 'VIA sandbox leaves MEL untouched'
  $script:ResultJournal = Join-Path $MelDir 'journal.bin'
  $marker = Join-Path $MelDir 'via-local-slot-unreconciled.v1'
  $intent = $script:ResultJournal + '.intent'
  $quarantine = $script:ResultJournal + '.quarantine-test'
  Assert-Context (!(Test-ViaCompanionClaimBlocked)) 'fresh VIA slot'
  [IO.File]::WriteAllText($marker,'pending')
  Assert-Context (Test-ViaCompanionClaimBlocked) 'slot blocks claims'
  [IO.File]::Delete($marker)
  [IO.File]::WriteAllText($intent,'pending')
  Assert-Context (Test-ViaCompanionClaimBlocked) 'intent blocks claims'
  [IO.File]::WriteAllText($marker,'pending')
  [IO.File]::WriteAllText($quarantine,'pending')
  Release-CompanionQueueBlockers
  foreach ($artifact in @($marker,$intent,$quarantine)) {
    Assert-Context ([IO.File]::ReadAllText($artifact) -ceq 'pending') 'preserve unresolved VIA evidence'
  }
} finally {
  if ([IO.Directory]::Exists($testRoot)) { [IO.Directory]::Delete($testRoot, $true) }
}
Write-Output 'COMPANION_POWERSHELL_CONTEXT_OK'
