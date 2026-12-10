# Windows PowerShell 5.1; local fixtures only; no MEL, network, OAuth or GitHub access.
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).ProviderPath
$module = Join-Path $root 'windows-companion\MEL-PowerShell-Engine.psm1'
$worker = Join-Path $root 'windows-companion\MEL-PowerShell-Worker.ps1'
if (!(Test-Path -LiteralPath $module -PathType Leaf)) { throw 'ENGINE_MODULE_MISSING' }
if (!(Test-Path -LiteralPath $worker -PathType Leaf)) { throw 'ENGINE_WORKER_MISSING' }

$passed = 0
function Assert-Test([string]$Name, [bool]$Condition) {
  if (!$Condition) { throw ('FAIL:' + $Name) }
  $script:passed++
  Write-Output ('PASS:' + $Name)
}
Import-Module -Name $module -Force

Assert-Test '01_EXPORTED_FUNCTION' ([bool](Get-Command Invoke-MelPowerShellTask -ErrorAction SilentlyContinue))
Assert-Test '02_WORKER_FILE' (Test-Path -LiteralPath $worker -PathType Leaf)
Assert-Test '03_WINDOWS_POWERSHELL' (Test-Path -LiteralPath (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -PathType Leaf)

$version = Invoke-MelPowerShellTask -Operation version -TimeoutMilliseconds 15000
if ($version.status -ne 'SUCCEEDED') {
  Write-Output ('VERSION_DIAGNOSTIC status={0};exit_code={1};error_code={2};duration_ms={3};stdout={4};stderr={5}' -f
    $version.status, $version.exit_code, $version.error_code, $version.duration_ms,
    ([string]$version.stdout).Replace("`r",' ').Replace("`n",' '),
    ([string]$version.stderr).Replace("`r",' ').Replace("`n",' '))
}
Assert-Test '04_VERSION_SUCCEEDED' ($version.status -eq 'SUCCEEDED')
Assert-Test '05_VERSION_EXIT_ZERO' ($version.exit_code -eq 0)
Assert-Test '06_VERSION_RESULT_OK' ($version.result.ok -eq $true)
Assert-Test '07_VERSION_REQUEST_ID' ($version.request_id -match '^[a-f0-9]{32}$')
Assert-Test '08_VERSION_OPERATION_BOUND' ($version.result.operation -eq 'version')
Assert-Test '09_VERSION_STDOUT_PRESENT' ($version.stdout.Length -gt 0)
Assert-Test '10_VERSION_STDERR_EMPTY' ([string]::IsNullOrEmpty($version.stderr))
Assert-Test '11_VERSION_DURATION_NONNEGATIVE' ($version.duration_ms -ge 0)
Assert-Test '12_VERSION_VALUE' (![string]::IsNullOrWhiteSpace($version.result.data.powershell_version))
Assert-Test '13_VERSION_EDITION' (![string]::IsNullOrWhiteSpace($version.result.data.edition))
Assert-Test '14_VERSION_BITNESS' ($version.result.data.is_64bit_process -is [bool])

$system = Invoke-MelPowerShellTask -Operation system_info -TimeoutMilliseconds 15000
Assert-Test '15_SYSTEM_SUCCEEDED' ($system.status -eq 'SUCCEEDED')
Assert-Test '16_SYSTEM_RESULT_OK' ($system.result.ok -eq $true)
Assert-Test '17_SYSTEM_VERSION' (![string]::IsNullOrWhiteSpace($system.result.data.version))
Assert-Test '18_SYSTEM_PLATFORM' (![string]::IsNullOrWhiteSpace($system.result.data.platform))
Assert-Test '19_SYSTEM_SESSION' ($system.result.data.session_id -ge 0)
Assert-Test '20_SYSTEM_INTERACTIVE_FLAG' ($system.result.data.interactive -is [bool])

$processes = Invoke-MelPowerShellTask -Operation process_list -TimeoutMilliseconds 15000
Assert-Test '21_PROCESS_LIST_SUCCEEDED' ($processes.status -eq 'SUCCEEDED')
Assert-Test '22_PROCESS_LIST_RESULT_OK' ($processes.result.ok -eq $true)
Assert-Test '23_PROCESS_LIST_COUNT' ($processes.result.data.count -gt 0)
Assert-Test '24_PROCESS_LIST_BOUND' ($processes.result.data.count -le 100)
Assert-Test '25_PROCESS_LIST_ITEMS' (@($processes.result.data.processes).Count -eq $processes.result.data.count)
Assert-Test '26_PROCESS_IDS_NONNEGATIVE' (@($processes.result.data.processes | Where-Object { $null -eq $_.PSObject.Properties['process_id'] -or [int]$_.process_id -lt 0 }).Count -eq 0)
Assert-Test '37_PROCESS_LIST_HAS_LIVE_PID' (@($processes.result.data.processes | Where-Object { [int]$_.process_id -gt 0 }).Count -gt 0)
Assert-Test '27_PROCESS_NAMES_PRESENT' (@($processes.result.data.processes | Where-Object { [string]::IsNullOrWhiteSpace($_.name) }).Count -eq 0)
Assert-Test '28_PROCESS_COMMAND_LINES_NOT_EXPOSED' ($null -eq $processes.result.data.processes[0].command_line)
Assert-Test '29_PROCESS_USER_NOT_EXPOSED' ($null -eq $processes.result.data.processes[0].user)
Assert-Test '30_UNIQUE_REQUEST_IDS' ($version.request_id -ne $system.request_id -and $system.request_id -ne $processes.request_id)

$invalidOperationRejected = $false
try { Invoke-MelPowerShellTask -Operation arbitrary_command } catch { $invalidOperationRejected = $true }
Assert-Test '31_OPERATION_ALLOWLIST' $invalidOperationRejected

$lowTimeoutRejected = $false
try { Invoke-MelPowerShellTask -Operation version -TimeoutMilliseconds 10 } catch { $lowTimeoutRejected = $true }
Assert-Test '32_TIMEOUT_LOWER_BOUND' $lowTimeoutRejected

$highTimeoutRejected = $false
try { Invoke-MelPowerShellTask -Operation version -TimeoutMilliseconds 60001 } catch { $highTimeoutRejected = $true }
Assert-Test '33_TIMEOUT_UPPER_BOUND' $highTimeoutRejected

$temp = Join-Path ([IO.Path]::GetTempPath()) ('mel-powershell-engine-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($temp)
try {
  $spaceRoot = Join-Path $temp 'engine path with spaces'
  [void][IO.Directory]::CreateDirectory($spaceRoot)
  Copy-Item -LiteralPath $module -Destination (Join-Path $spaceRoot 'MEL-PowerShell-Engine.psm1')
  Copy-Item -LiteralPath $worker -Destination (Join-Path $spaceRoot 'MEL-PowerShell-Worker.ps1')
  Import-Module -Name (Join-Path $spaceRoot 'MEL-PowerShell-Engine.psm1') -Force
  $spaceResult = Invoke-MelPowerShellTask -Operation version -TimeoutMilliseconds 15000
  Assert-Test '38_WORKER_PATH_WITH_SPACES' ($spaceResult.status -eq 'SUCCEEDED' -and $spaceResult.result.ok -eq $true)
  Remove-Module MEL-PowerShell-Engine -ErrorAction SilentlyContinue
  Import-Module -Name $module -Force

  $cancel = Join-Path $temp 'cancel.request'
  [IO.File]::WriteAllText($cancel,'cancel')
  $cancelled = Invoke-MelPowerShellTask -Operation version -CancelFile $cancel
  Assert-Test '34_PRESTART_CANCELLATION' ($cancelled.status -eq 'CANCELLED' -and $cancelled.error_code -eq 'CANCELLED_BEFORE_START')

  $slowRoot = Join-Path $temp 'slow'
  [void][IO.Directory]::CreateDirectory($slowRoot)
  Copy-Item -LiteralPath $module -Destination (Join-Path $slowRoot 'MEL-PowerShell-Engine.psm1')
  @'
param([string]$Operation,[string]$RequestId)
$ErrorActionPreference = 'Stop'
Start-Sleep -Seconds 5
@{ok=$true;operation=$Operation;request_id=$RequestId;data=@{}} | ConvertTo-Json -Compress
'@ | Set-Content -LiteralPath (Join-Path $slowRoot 'MEL-PowerShell-Worker.ps1') -Encoding UTF8
  Import-Module -Name (Join-Path $slowRoot 'MEL-PowerShell-Engine.psm1') -Force
  $timeout = Invoke-MelPowerShellTask -Operation version -TimeoutMilliseconds 250
  Assert-Test '35_TIMEOUT_KILLS_WORKER' ($timeout.status -eq 'TIMEOUT' -and $timeout.error_code -eq 'EXECUTION_TIMEOUT')

  $cancelDuring = Join-Path $temp 'cancel-during.request'
  $writer = Start-Job -ScriptBlock {
    param($file)
    Start-Sleep -Milliseconds 500
    [IO.File]::WriteAllText($file,'cancel')
  } -ArgumentList $cancelDuring
  try {
    $cancelResult = Invoke-MelPowerShellTask -Operation version -TimeoutMilliseconds 10000 -CancelFile $cancelDuring
    Assert-Test '36_RUNTIME_CANCELLATION' ($cancelResult.status -eq 'CANCELLED' -and $cancelResult.error_code -eq 'CANCELLED_BY_LOCAL_MARKER')
  } finally {
    Wait-Job -Job $writer -Timeout 5 | Out-Null
    Remove-Job -Job $writer -Force -ErrorAction SilentlyContinue
  }
  Remove-Module MEL-PowerShell-Engine -ErrorAction SilentlyContinue

  $outputRoot = Join-Path $temp 'oversized-output'
  [void][IO.Directory]::CreateDirectory($outputRoot)
  Copy-Item -LiteralPath $module -Destination (Join-Path $outputRoot 'MEL-PowerShell-Engine.psm1')
  @'
param([string]$Operation,[string]$RequestId)
[Console]::Out.WriteLine(('X' * 300000))
exit 0
'@ | Set-Content -LiteralPath (Join-Path $outputRoot 'MEL-PowerShell-Worker.ps1') -Encoding UTF8
  Import-Module -Name (Join-Path $outputRoot 'MEL-PowerShell-Engine.psm1') -Force
  $oversized = Invoke-MelPowerShellTask -Operation version -TimeoutMilliseconds 15000
  Assert-Test '39_OVERSIZED_OUTPUT_REJECTED' ($oversized.status -eq 'OUTPUT_LIMIT' -and $oversized.error_code -eq 'OUTPUT_LIMIT_EXCEEDED' -and $oversized.stdout.Length -le 262144)
  Remove-Module MEL-PowerShell-Engine -ErrorAction SilentlyContinue

  $missingRoot = Join-Path $temp 'missing-worker'
  [void][IO.Directory]::CreateDirectory($missingRoot)
  Copy-Item -LiteralPath $module -Destination (Join-Path $missingRoot 'MEL-PowerShell-Engine.psm1')
  Import-Module -Name (Join-Path $missingRoot 'MEL-PowerShell-Engine.psm1') -Force
  $missing = Invoke-MelPowerShellTask -Operation version
  Assert-Test '40_MISSING_WORKER_FAILS_CLOSED' ($missing.status -eq 'UNAVAILABLE' -and $missing.error_code -eq 'WORKER_MISSING')
  Remove-Module MEL-PowerShell-Engine -ErrorAction SilentlyContinue

  $invalidRoot = Join-Path $temp 'invalid-response'
  [void][IO.Directory]::CreateDirectory($invalidRoot)
  Copy-Item -LiteralPath $module -Destination (Join-Path $invalidRoot 'MEL-PowerShell-Engine.psm1')
  @'
param([string]$Operation,[string]$RequestId)
$response = @{ok=$true;operation=$Operation;request_id=('0' * 32);data=@{}} | ConvertTo-Json -Compress
[Console]::Out.WriteLine($response)
exit 0
'@ | Set-Content -LiteralPath (Join-Path $invalidRoot 'MEL-PowerShell-Worker.ps1') -Encoding UTF8
  Import-Module -Name (Join-Path $invalidRoot 'MEL-PowerShell-Engine.psm1') -Force
  $invalid = Invoke-MelPowerShellTask -Operation version
  Assert-Test '41_RESPONSE_CORRELATION_MISMATCH_REJECTED' ($invalid.status -eq 'INVALID_RESPONSE' -and $invalid.error_code -eq 'WORKER_RESPONSE_INVALID')
  Remove-Module MEL-PowerShell-Engine -ErrorAction SilentlyContinue

  $failedRoot = Join-Path $temp 'nonzero-exit'
  [void][IO.Directory]::CreateDirectory($failedRoot)
  Copy-Item -LiteralPath $module -Destination (Join-Path $failedRoot 'MEL-PowerShell-Engine.psm1')
  @'
param([string]$Operation,[string]$RequestId)
[Console]::Error.WriteLine('FIXTURE_FAILURE')
exit 7
'@ | Set-Content -LiteralPath (Join-Path $failedRoot 'MEL-PowerShell-Worker.ps1') -Encoding UTF8
  Import-Module -Name (Join-Path $failedRoot 'MEL-PowerShell-Engine.psm1') -Force
  $nonzero = Invoke-MelPowerShellTask -Operation version
  Assert-Test '42_NONZERO_EXIT_CODE_REPORTED' ($nonzero.status -eq 'FAILED' -and $nonzero.exit_code -eq 7 -and $nonzero.error_code -eq 'WORKER_EXIT_NONZERO')
  Remove-Module MEL-PowerShell-Engine -ErrorAction SilentlyContinue

  $treeRoot = Join-Path $temp 'process-tree'
  [void][IO.Directory]::CreateDirectory($treeRoot)
  Copy-Item -LiteralPath $module -Destination (Join-Path $treeRoot 'MEL-PowerShell-Engine.psm1')
  @'
param([string]$Operation,[string]$RequestId)
Start-Sleep -Milliseconds 300
$child = Start-Process -FilePath $env:ComSpec -ArgumentList '/c','ping -n 30 127.0.0.1 > nul' -PassThru
[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'child.pid'),[string]$child.Id)
Start-Sleep -Seconds 10
@{ok=$true;operation=$Operation;request_id=$RequestId;data=@{}} | ConvertTo-Json -Compress
'@ | Set-Content -LiteralPath (Join-Path $treeRoot 'MEL-PowerShell-Worker.ps1') -Encoding UTF8
  Import-Module -Name (Join-Path $treeRoot 'MEL-PowerShell-Engine.psm1') -Force
  # Allow the hosted runner to start PowerShell and record the real child
  # before timing out. The fixture still sleeps for 10 seconds, so success
  # before timeout is impossible. Do not retry the operation or kill the
  # child from the test before checking the production Job Object behavior.
  $treeResult = Invoke-MelPowerShellTask -Operation version -TimeoutMilliseconds 5000
  $childPidFile = Join-Path $treeRoot 'child.pid'
  $childStopped = $false
  $childRecorded = Test-Path -LiteralPath $childPidFile -PathType Leaf
  if ($childRecorded) {
    $childPid = [int][IO.File]::ReadAllText($childPidFile)
    $childProcess = Get-Process -Id $childPid -ErrorAction SilentlyContinue
    if ($null -eq $childProcess) {
      $childStopped = $true
    } else {
      try { $childStopped = $childProcess.WaitForExit(3000) }
      finally { $childProcess.Dispose() }
    }
  }
  if ($treeResult.status -ne 'TIMEOUT' -or !$childRecorded -or !$childStopped) {
    Write-Output ('TREE_DIAGNOSTIC status={0};error={1};duration_ms={2};child_recorded={3};child_stopped={4}' -f
      $treeResult.status,$treeResult.error_code,$treeResult.duration_ms,$childRecorded,$childStopped)
  }
  Assert-Test '43_JOB_OBJECT_TERMINATES_DESCENDANTS' ($treeResult.status -eq 'TIMEOUT' -and $childRecorded -and $childStopped)
  Remove-Module MEL-PowerShell-Engine -ErrorAction SilentlyContinue

  $dualOutputRoot = Join-Path $temp 'dual-output'
  [void][IO.Directory]::CreateDirectory($dualOutputRoot)
  Copy-Item -LiteralPath $module -Destination (Join-Path $dualOutputRoot 'MEL-PowerShell-Engine.psm1')
  @'
param([string]$Operation,[string]$RequestId)
[Console]::Out.WriteLine(('O' * 300000))
[Console]::Error.WriteLine(('E' * 70000))
exit 0
'@ | Set-Content -LiteralPath (Join-Path $dualOutputRoot 'MEL-PowerShell-Worker.ps1') -Encoding UTF8
  Import-Module -Name (Join-Path $dualOutputRoot 'MEL-PowerShell-Engine.psm1') -Force
  $dualOutput = Invoke-MelPowerShellTask -Operation version -TimeoutMilliseconds 15000
  Assert-Test '44_STDOUT_STDERR_STREAMING_LIMITS_WITHOUT_DEADLOCK' ($dualOutput.status -eq 'OUTPUT_LIMIT' -and $dualOutput.stdout.Length -le 262144 -and $dualOutput.stderr.Length -le 65536 -and $dualOutput.error_code -eq 'OUTPUT_LIMIT_EXCEEDED')
  Remove-Module MEL-PowerShell-Engine -ErrorAction SilentlyContinue

  $normalExitRoot = Join-Path $temp 'normal-exit-orphan'
  [void][IO.Directory]::CreateDirectory($normalExitRoot)
  Copy-Item -LiteralPath $module -Destination (Join-Path $normalExitRoot 'MEL-PowerShell-Engine.psm1')
  @'
param([string]$Operation,[string]$RequestId)
$psi = New-Object Diagnostics.ProcessStartInfo
$psi.FileName = $env:ComSpec
$psi.Arguments = '/c ping -n 30 127.0.0.1 > nul'
$psi.UseShellExecute = $false
$psi.CreateNoWindow = $true
$child = [Diagnostics.Process]::Start($psi)
[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'child.pid'),[string]$child.Id)
@{ok=$true;operation=$Operation;request_id=$RequestId;data=@{}} | ConvertTo-Json -Compress
exit 0
'@ | Set-Content -LiteralPath (Join-Path $normalExitRoot 'MEL-PowerShell-Worker.ps1') -Encoding UTF8
  $normalExitJob = Start-Job -ScriptBlock {
    param($modulePath)
    Import-Module -Name $modulePath -Force -ErrorAction Stop
    Invoke-MelPowerShellTask -Operation version -TimeoutMilliseconds 10000
  } -ArgumentList (Join-Path $normalExitRoot 'MEL-PowerShell-Engine.psm1')
  try {
    $normalExitState = Wait-Job -Job $normalExitJob -Timeout 8
    if ($normalExitState.State -ne 'Completed') {
      Stop-Job -Job $normalExitJob -ErrorAction SilentlyContinue
      Assert-Test '45_NORMAL_EXIT_REAPS_INHERITED_PIPE_CHILD' $false
    } else {
      $normalExitResult = Receive-Job -Job $normalExitJob
      $normalChildFile = Join-Path $normalExitRoot 'child.pid'
      $normalChildStopped = $false
      if (Test-Path -LiteralPath $normalChildFile) {
        $normalChildPid = [int][IO.File]::ReadAllText($normalChildFile)
        Start-Sleep -Milliseconds 300
        $normalChildStopped = $null -eq (Get-Process -Id $normalChildPid -ErrorAction SilentlyContinue)
      }
      Assert-Test '45_NORMAL_EXIT_REAPS_INHERITED_PIPE_CHILD_COMPLETES' ($normalExitResult.status -eq 'SUCCEEDED' -and $normalExitResult.result.ok -eq $true -and $normalChildStopped)
    }
  } finally {
    Remove-Job -Job $normalExitJob -Force -ErrorAction SilentlyContinue
  }
  # Deterministically hold one pipe-drain task open and exercise the same
  # decision helper used by Invoke-MelPowerShellTask. No orphan process,
  # network access, production configuration or OAuth is involved.
  Import-Module -Name $module -Force
  $drainModule = Get-Module MEL-PowerShell-Engine
  $pendingDrain = New-Object 'System.Threading.Tasks.TaskCompletionSource[object]'
  $completedDrain = [System.Threading.Tasks.Task]::CompletedTask
  $drainClock = [Diagnostics.Stopwatch]::StartNew()
  $drainFailure = & $drainModule {
    param($tasks)
    Get-MelPowerShellPipeDrainFailure -Tasks $tasks -TimeoutMilliseconds 200 -Operation 'version' -RequestId ('a' * 32) -DurationMs 200
  } ([System.Threading.Tasks.Task[]]@($pendingDrain.Task,$completedDrain))
  $drainClock.Stop()
  Assert-Test '46_PIPE_DRAIN_TIMEOUT_ERROR_CODE' ($drainFailure.status -eq 'TERMINATION_UNCONFIRMED' -and $drainFailure.error_code -eq 'PIPE_DRAIN_TIMEOUT')
  Assert-Test '47_PIPE_DRAIN_TIMEOUT_BOUNDED' ($drainClock.ElapsedMilliseconds -ge 150 -and $drainClock.ElapsedMilliseconds -lt 2000 -and $drainFailure.request_id -eq ('a' * 32))
  $pendingDrain.SetResult($null)

  # Exercise the timeout decision against a real Windows anonymous pipe whose
  # writer remains open. This proves a pending OS pipe read is bounded, not
  # merely an artificial TaskCompletionSource.
  $pipeServer = $null
  $pipeClient = $null
  $pipeReader = $null
  try {
    $pipeServer = [System.IO.Pipes.AnonymousPipeServerStream]::new([System.IO.Pipes.PipeDirection]::In,[System.IO.HandleInheritability]::Inheritable)
    $pipeClient = [System.IO.Pipes.AnonymousPipeClientStream]::new([System.IO.Pipes.PipeDirection]::Out,$pipeServer.ClientSafePipeHandle)
    $pipeReader = [System.IO.StreamReader]::new($pipeServer)
    $pipeReadTask = $pipeReader.ReadToEndAsync()
    $pipeClock = [Diagnostics.Stopwatch]::StartNew()
    $pipeDrainFailure = & $drainModule {
      param($tasks)
      Get-MelPowerShellPipeDrainFailure -Tasks $tasks -TimeoutMilliseconds 200 -Operation 'version' -RequestId ('b' * 32) -DurationMs 200
    } ([System.Threading.Tasks.Task[]]@($pipeReadTask,$completedDrain))
    $pipeClock.Stop()
    Assert-Test '48_REAL_PIPE_READ_TIMEOUT_BOUNDED' ($pipeDrainFailure.status -eq 'TERMINATION_UNCONFIRMED' -and $pipeDrainFailure.error_code -eq 'PIPE_DRAIN_TIMEOUT' -and $pipeClock.ElapsedMilliseconds -ge 150 -and $pipeClock.ElapsedMilliseconds -lt 2000)
  } finally {
    if ($pipeClient) { $pipeClient.Dispose() }
    if ($pipeReadTask) { [void]$pipeReadTask.Wait(2000) }
    if ($pipeReader) { $pipeReader.Dispose() }
    elseif ($pipeServer) { $pipeServer.Dispose() }
  }

  # Warm up one invocation, then measure handle growth across 25 real
  # process/pipe lifetimes in this PowerShell host.
  $warmup = Invoke-MelPowerShellTask -Operation version -TimeoutMilliseconds 15000
  Assert-Test '49_REPEATED_WARMUP_SUCCEEDED' ($warmup.status -eq 'SUCCEEDED' -and $warmup.result.ok -eq $true)
  [GC]::Collect()
  [GC]::WaitForPendingFinalizers()
  [GC]::Collect()
  $handlesBefore = (Get-Process -Id $PID).HandleCount
  $workersBefore = @(Get-Process -Name powershell -ErrorAction SilentlyContinue | ForEach-Object { [int]$_.Id })
  $repeatResults = @()
  $stressClock = [Diagnostics.Stopwatch]::StartNew()
  for ($repeatIndex = 0; $repeatIndex -lt 250; $repeatIndex++) {
    $repeatResults += Invoke-MelPowerShellTask -Operation version -TimeoutMilliseconds 15000
  }
  $stressClock.Stop()
  Start-Sleep -Milliseconds 500
  [GC]::Collect()
  [GC]::WaitForPendingFinalizers()
  [GC]::Collect()
  $handlesAfter = (Get-Process -Id $PID).HandleCount
  $workersAfter = @(Get-Process -Name powershell -ErrorAction SilentlyContinue | ForEach-Object { [int]$_.Id })
  $newWorkerPids = @($workersAfter | Where-Object { $workersBefore -notcontains $_ })
  Assert-Test '50_REPEATED_250_INVOCATIONS_ALL_SUCCEED' (@($repeatResults | Where-Object { $_.status -ne 'SUCCEEDED' -or $_.result.ok -ne $true }).Count -eq 0)
  Assert-Test '51_REPEATED_250_INVOCATIONS_UNIQUE_REQUEST_IDS' (@($repeatResults.request_id | Select-Object -Unique).Count -eq 250)
  Assert-Test '52_HANDLE_COUNT_GROWTH_BOUNDED' (($handlesAfter - $handlesBefore) -le 8)
  Assert-Test '53_NO_POWERSHELL_WORKER_PROCESSES_LEFT' ($newWorkerPids.Count -eq 0)
  Assert-Test '54_250_RUN_STRESS_DURATION_BOUNDED' ($stressClock.ElapsedMilliseconds -gt 0 -and $stressClock.ElapsedMilliseconds -lt 180000)
} finally {
  Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
}
Write-Output ('WINDOWS_POWERSHELL_ENGINE_TESTS=' + $passed + '/54')
if ($passed -ne 54) { throw 'WINDOWS_POWERSHELL_ENGINE_TEST_COUNT_MISMATCH' }
