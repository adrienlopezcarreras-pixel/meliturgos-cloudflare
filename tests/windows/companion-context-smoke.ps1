$ErrorActionPreference = 'Stop'
$engine = Join-Path $PSScriptRoot '..\..\assets\MEL-Computer-Companion.ps1'
$tokens = $null
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile((Resolve-Path $engine).Path, [ref]$tokens, [ref]$errors)
if ($errors.Count -ne 0) { throw 'COMPANION_CONTEXT_PARSE_FAILED' }
foreach ($name in @('New-CompanionExecutionContext', 'Test-CompanionContextConfiguration', 'Ensure-DevExecutor', 'Sovereignty-Root')) {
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
$script:CompanionContext = $laboratory
$script:DevExecutorCode = 'NOT_RUN'
Ensure-DevExecutor
Assert-Context ($script:DevExecutorCode -ceq 'DISABLED_LAB') 'legacy bridge'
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
