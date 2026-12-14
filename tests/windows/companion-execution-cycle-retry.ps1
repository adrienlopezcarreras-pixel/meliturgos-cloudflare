# Windows PowerShell 5.1; isolated temporary lock file only.
# No Companion process, live journal, permission, grant or command queue is touched.
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).ProviderPath
$enginePath = Join-Path $root 'assets\MEL-Computer-Companion.ps1'
if (-not (Test-Path -LiteralPath $enginePath -PathType Leaf)) { throw 'EXECUTION_CYCLE_ENGINE_MISSING' }

$tokens = $null
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($enginePath,[ref]$tokens,[ref]$parseErrors)
if ($parseErrors.Count -ne 0) { throw 'EXECUTION_CYCLE_ENGINE_PARSE_FAILED' }
$enterAst = $ast.Find({
  param($node)
  $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Enter-ViaExecutionCycle'
},$true)
$retryAst = $ast.Find({
  param($node)
  $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Enter-ViaExecutionCycleWithRetry'
},$true)
if (-not $enterAst -or -not $retryAst) { throw 'EXECUTION_CYCLE_FUNCTIONS_MISSING' }

. ([scriptblock]::Create($enterAst.Extent.Text))
. ([scriptblock]::Create($retryAst.Extent.Text))
$script:ResultJournal = Join-Path $env:TEMP ('via-execution-cycle-retry-' + [guid]::NewGuid().ToString('N') + '.bin')
$lanePath = $script:ResultJournal + '.lane-lock'
$passed = 0
function Assert-Test([string]$Name,[bool]$Condition) {
  if (-not $Condition) { throw ('FAIL:' + $Name) }
  $script:passed++
  Write-Output ('PASS:' + $Name)
}
try {
  # Exercise the actual FileStream(FileShare.None) lock on this Windows runner.
  [IO.File]::WriteAllText($lanePath,'')
  $holder = [IO.FileStream]::new($lanePath,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
  try {
    $blocked = Enter-ViaExecutionCycle
    Assert-Test '01_REAL_EXCLUSIVE_HANDLE_BLOCKS' ($null -eq $blocked)
    Assert-Test '02_ONLY_WIN32_SHARING_IS_CLASSIFIED_CONTENTION' ($script:ViaExecutionCycleLastFailureCode -ceq 'NATIVE_LOCK_CONTENTION')
  } finally { $holder.Dispose() }
  $available = Enter-ViaExecutionCycle
  Assert-Test '03_REAL_LOCK_ACQUIRED_AFTER_RELEASE' ($null -ne $available)
  Assert-Test '04_SUCCESS_CLEARS_FAILURE_CODE' ($null -eq $script:ViaExecutionCycleLastFailureCode)
  $available.Dispose()

  # Replace only the extracted function's acquisition call to deterministically
  # qualify retry count, identifiers and backoff. No native action is performed.
  $script:MockAttempts = 0
  $script:MockFailures = 5
  $script:RecordedDelays = @()
  function Enter-ViaExecutionCycle {
    $script:MockAttempts++
    $script:ViaExecutionCycleLastFailureCode = 'NATIVE_LOCK_CONTENTION'
    return $null
  }
  function Start-Sleep {
    param([int]$Milliseconds)
    $script:RecordedDelays += $Milliseconds
  }
  $exhausted = Enter-ViaExecutionCycleWithRetry
  Assert-Test '05_MAX_FIVE_NATIVE_ATTEMPTS' ($script:MockAttempts -eq 5 -and $exhausted.attempts -eq 5)
  Assert-Test '06_FIVE_DISTINCT_ATTEMPT_IDS' (@($exhausted.attempt_ids | Select-Object -Unique).Count -eq 5)
  Assert-Test '07_STABLE_CYCLE_ID' ($exhausted.cycle_id -match '^[a-f0-9]{32}$' -and $exhausted.logical_operation_id -ceq $exhausted.cycle_id)
  Assert-Test '08_EXHAUSTION_TYPED_NOT_ADMITTED' ($exhausted.status -ceq 'CONTENTION_RETRY_EXHAUSTED' -and $exhausted.code -ceq 'MAX2_CONTENTION_RETRY_EXHAUSTED' -and $null -eq $exhausted.lease)
  Assert-Test '09_EXACT_PROGRESSIVE_BACKOFF' (($script:RecordedDelays -join ',') -ceq '250,500,1000,2000')

  # An access/path failure is not contention and must not enter the retry loop.
  $script:MockAttempts = 0
  $script:RecordedDelays = @()
  function Enter-ViaExecutionCycle {
    $script:MockAttempts++
    $script:ViaExecutionCycleLastFailureCode = 'NATIVE_LOCK_UNAVAILABLE'
    return $null
  }
  $unavailable = Enter-ViaExecutionCycleWithRetry
  Assert-Test '10_UNAVAILABLE_FAILS_CLOSED_WITHOUT_RETRY' ($script:MockAttempts -eq 1 -and $unavailable.status -ceq 'UNAVAILABLE' -and $script:RecordedDelays.Count -eq 0)

  # Contention followed by admission succeeds on the third acquisition.
  $script:MockAttempts = 0
  $script:RecordedDelays = @()
  function Enter-ViaExecutionCycle {
    $script:MockAttempts++
    if ($script:MockAttempts -lt 3) {
      $script:ViaExecutionCycleLastFailureCode = 'NATIVE_LOCK_CONTENTION'
      return $null
    }
    $script:ViaExecutionCycleLastFailureCode = $null
    return [pscustomobject]@{ marker='synthetic-lock-handle' }
  }
  $recovered = Enter-ViaExecutionCycleWithRetry
  Assert-Test '11_CONTENTION_RECOVERS_ON_THIRD_ATTEMPT' ($recovered.status -ceq 'ACQUIRED' -and $recovered.attempts -eq 3 -and $script:MockAttempts -eq 3)
  Assert-Test '12_RECOVERY_USES_ONLY_TWO_BACKOFFS' (($script:RecordedDelays -join ',') -ceq '250,500')
  Assert-Test '13_RECOVERY_ATTEMPT_IDS_ARE_UNIQUE' (@($recovered.attempt_ids | Select-Object -Unique).Count -eq 3)

  Write-Output ('COMPANION_EXECUTION_CYCLE_RETRY_TESTS=' + $script:passed + '/13')
} finally {
  if ([IO.File]::Exists($lanePath)) { [IO.File]::Delete($lanePath) }
  if ([IO.File]::Exists($script:ResultJournal)) { [IO.File]::Delete($script:ResultJournal) }
} -and $exhausted.logical_operation_id -ceq $exhausted.cycle_id)
  Assert-Test '08_EXHAUSTION_TYPED_NOT_ADMITTED' ($exhausted.status -ceq 'CONTENTION_RETRY_EXHAUSTED' -and $exhausted.code -ceq 'MAX2_CONTENTION_RETRY_EXHAUSTED' -and $null -eq $exhausted.lease)
  Assert-Test '09_EXACT_PROGRESSIVE_BACKOFF' (($script:RecordedDelays -join ',') -ceq '250,500,1000,2000')

  # An access/path failure is not contention and must not enter the retry loop.
  $script:MockAttempts = 0
  $script:RecordedDelays = @()
  function Enter-ViaExecutionCycle {
    $script:MockAttempts++
    $script:ViaExecutionCycleLastFailureCode = 'NATIVE_LOCK_UNAVAILABLE'
    return $null
  }
  $unavailable = Enter-ViaExecutionCycleWithRetry
  Assert-Test '10_UNAVAILABLE_FAILS_CLOSED_WITHOUT_RETRY' ($script:MockAttempts -eq 1 -and $unavailable.status -ceq 'UNAVAILABLE' -and $script:RecordedDelays.Count -eq 0)

  # Contention followed by admission succeeds on the third acquisition.
  $script:MockAttempts = 0
  $script:RecordedDelays = @()
  function Enter-ViaExecutionCycle {
    $script:MockAttempts++
    if ($script:MockAttempts -lt 3) {
      $script:ViaExecutionCycleLastFailureCode = 'NATIVE_LOCK_CONTENTION'
      return $null
    }
    $script:ViaExecutionCycleLastFailureCode = $null
    return [pscustomobject]@{ marker='synthetic-lock-handle' }
  }
  $recovered = Enter-ViaExecutionCycleWithRetry
  Assert-Test '11_CONTENTION_RECOVERS_ON_THIRD_ATTEMPT' ($recovered.status -ceq 'ACQUIRED' -and $recovered.attempts -eq 3 -and $script:MockAttempts -eq 3)
  Assert-Test '12_RECOVERY_USES_ONLY_TWO_BACKOFFS' (($script:RecordedDelays -join ',') -ceq '250,500')
  Assert-Test '13_RECOVERY_ATTEMPT_IDS_ARE_UNIQUE' (@($recovered.attempt_ids | Select-Object -Unique).Count -eq 3)

  Write-Output ('COMPANION_EXECUTION_CYCLE_RETRY_TESTS=' + $script:passed + '/13')
} finally {
  if ([IO.File]::Exists($lanePath)) { [IO.File]::Delete($lanePath) }
  if ([IO.File]::Exists($script:ResultJournal)) { [IO.File]::Delete($script:ResultJournal) }
}