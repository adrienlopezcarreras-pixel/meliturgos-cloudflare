$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).ProviderPath
$source = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $root 'assets\MEL-Computer-Companion.ps1')
$match = [regex]::Match($source,'(?s)\$ProcessRuntime\s*=\s*@"\r?\n(.*?)\r?\n"@')
if (!$match.Success) { throw 'SYSTEM_EXEC_PROCESS_RUNTIME_SOURCE_MISSING' }
Add-Type -TypeDefinition $match.Groups[1].Value -Language CSharp -ErrorAction Stop

function Update-CompanionSupervision {
  param([switch]$DuringCommand,[switch]$SkipNetworkHeartbeat)
}
# Extract the exact production function from the PowerShell AST, independent of
# optional parameters and formatting. Never run the whole paired engine here.
$tokens = $null
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseInput($source,[ref]$tokens,[ref]$parseErrors)
if ($parseErrors.Count -ne 0) { throw 'SYSTEM_EXEC_PRODUCTION_SOURCE_PARSE_FAILED' }
$execNodes = @($ast.FindAll({
  param($node)
  $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
    $node.Name -ceq 'PcControl-SystemExec'
},$true))
if ($execNodes.Count -ne 1) { throw 'SYSTEM_EXEC_PRODUCTION_FUNCTION_NOT_UNIQUE' }
. ([scriptblock]::Create($execNodes[0].Extent.Text))

$temp = Join-Path ([IO.Path]::GetTempPath()) ('mel-system-exec-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($temp)
$worker = Join-Path $temp 'worker.ps1'
$pidFile = Join-Path $temp 'child.pid'
@'
param([string]$PidFile)
Start-Sleep -Milliseconds 500
$child = Start-Process -FilePath $env:ComSpec -ArgumentList '/c','ping -n 30 127.0.0.1 > nul' -PassThru
[IO.File]::WriteAllText($PidFile,[string]$child.Id)
[Console]::Out.WriteLine(('O' * 90000))
[Console]::Error.WriteLine(('E' * 50000))
[IO.File]::WriteAllText((Join-Path (Split-Path -Parent $PidFile) 'output.done'),'done')
Start-Sleep -Seconds 15
'@ | Set-Content -LiteralPath $worker -Encoding UTF8

$psi = New-Object Diagnostics.ProcessStartInfo
$psi.FileName = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$psi.Arguments = '-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $worker + '" -PidFile "' + $pidFile + '"'
$psi.WorkingDirectory = $temp
$psi.UseShellExecute = $false
$psi.CreateNoWindow = $true
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$process = $null
$job = [IntPtr]::Zero
try {
  $boundedResult = PcControl-SystemExec @{
    command="[Console]::Out.WriteLine(('O' * 90000)); [Console]::Error.WriteLine(('E' * 50000))"
    timeout_ms=10000
  }
  if ($boundedResult.stdout.Length -ne 65536 -or !$boundedResult.stdout_truncated) { throw 'SYSTEM_EXEC_PRODUCTION_STDOUT_CAP_FAILED' }
  if ($boundedResult.stderr.Length -ne 32768 -or !$boundedResult.stderr_truncated) { throw 'SYSTEM_EXEC_PRODUCTION_STDERR_CAP_FAILED' }
  if (!$boundedResult.output_limited -or $boundedResult.duration_ms -lt 0) { throw 'SYSTEM_EXEC_PRODUCTION_OUTPUT_METADATA_FAILED' }

  $timeoutObserved = $false
  try { [void](PcControl-SystemExec @{command='Start-Sleep -Seconds 10';timeout_ms=500}) }
  catch { $timeoutObserved = $_.Exception.Message -like '*SYSTEM_EXEC_TIMEOUT*' }
  if (!$timeoutObserved) { throw 'SYSTEM_EXEC_PRODUCTION_TIMEOUT_FAILED' }

  $nonzeroObserved = $false
  try { [void](PcControl-SystemExec @{command='exit 7';require_success_exit=$true}) }
  catch { $nonzeroObserved = $_.Exception.Message -like '*SYSTEM_EXEC_NONZERO_EXIT_CODE_7*' }
  if (!$nonzeroObserved) { throw 'SYSTEM_EXEC_PRODUCTION_EXIT_CODE_FAILED' }

  $productionChildFile = Join-Path $temp 'production-child.pid'
  $quotedChildFile = $productionChildFile.Replace("'","''")
  $spawnCommand = '$child = Start-Process -FilePath $env:ComSpec -ArgumentList ''/c'',''ping -n 30 127.0.0.1 > nul'' -PassThru; [IO.File]::WriteAllText(''' + $quotedChildFile + ''',[string]$child.Id)'
  [void](PcControl-SystemExec @{command=$spawnCommand;timeout_ms=10000})
  if (!(Test-Path -LiteralPath $productionChildFile)) { throw 'SYSTEM_EXEC_PRODUCTION_CHILD_PID_MISSING' }
  $productionChildPid = [int][IO.File]::ReadAllText($productionChildFile)
  Start-Sleep -Milliseconds 250
  if (Get-Process -Id $productionChildPid -ErrorAction SilentlyContinue) { throw 'SYSTEM_EXEC_PRODUCTION_ORPHAN_SURVIVED' }

  Write-Output 'SYSTEM_EXEC_PRODUCTION_FUNCTION_PASS'

  $process = [Diagnostics.Process]::Start($psi)
  if (!$process) { throw 'SYSTEM_EXEC_FIXTURE_START_FAILED' }
  $job = [MelPcJobObject]::CreateKillOnClose()
  if ($job -eq [IntPtr]::Zero -or ![MelPcJobObject]::Assign($job,$process.Handle)) {
    throw 'SYSTEM_EXEC_FIXTURE_JOB_ASSIGN_FAILED'
  }
  $stdoutTask = [MelPcBoundedReader]::ReadAsync($process.StandardOutput,65536)
  $stderrTask = [MelPcBoundedReader]::ReadAsync($process.StandardError,32768)
  $deadline = [DateTime]::UtcNow.AddSeconds(8)
  $outputMarker = Join-Path $temp 'output.done'
  while ((!(Test-Path -LiteralPath $pidFile) -or !(Test-Path -LiteralPath $outputMarker)) -and [DateTime]::UtcNow -lt $deadline) {
    if ($process.HasExited) { throw 'SYSTEM_EXEC_FIXTURE_EXITED_EARLY' }
    Start-Sleep -Milliseconds 50
  }
  if (!(Test-Path -LiteralPath $pidFile)) { throw 'SYSTEM_EXEC_FIXTURE_CHILD_PID_MISSING' }
  if (!(Test-Path -LiteralPath $outputMarker)) { throw 'SYSTEM_EXEC_FIXTURE_OUTPUT_NOT_DRAINED' }
  $childPid = [int][IO.File]::ReadAllText($pidFile)
  [void][MelPcJobObject]::Terminate($job,1)
  if (!$process.WaitForExit(5000)) { throw 'SYSTEM_EXEC_FIXTURE_PARENT_NOT_TERMINATED' }
  $stdout = $stdoutTask.GetAwaiter().GetResult()
  $stderr = $stderrTask.GetAwaiter().GetResult()
  if (!$stdout.Truncated -or $stdout.Text.Length -ne 65536) { throw 'SYSTEM_EXEC_STDOUT_NOT_BOUNDED' }
  if (!$stderr.Truncated -or $stderr.Text.Length -ne 32768) { throw 'SYSTEM_EXEC_STDERR_NOT_BOUNDED' }
  Start-Sleep -Milliseconds 250
  if (Get-Process -Id $childPid -ErrorAction SilentlyContinue) { throw 'SYSTEM_EXEC_DESCENDANT_SURVIVED_JOB_TERMINATION' }

  # A synchronous command may exit while a child still owns inherited pipe
  # handles. The production engine must reap that child after parent exit.
  $exitWorker = Join-Path $temp 'exit-worker.ps1'
  $exitPidFile = Join-Path $temp 'exit-child.pid'
  @'
param([string]$PidFile)
Start-Sleep -Milliseconds 500
$child = Start-Process -FilePath $env:ComSpec -ArgumentList '/c','ping -n 30 127.0.0.1 > nul' -PassThru
[IO.File]::WriteAllText($PidFile,[string]$child.Id)
'@ | Set-Content -LiteralPath $exitWorker -Encoding UTF8
  $exitPsi = New-Object Diagnostics.ProcessStartInfo
  $exitPsi.FileName = $psi.FileName
  $exitPsi.Arguments = '-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $exitWorker + '" -PidFile "' + $exitPidFile + '"'
  $exitPsi.WorkingDirectory = $temp
  $exitPsi.UseShellExecute = $false
  $exitPsi.CreateNoWindow = $true
  $exitProcess = [Diagnostics.Process]::Start($exitPsi)
  if (!$exitProcess) { throw 'SYSTEM_EXEC_EXIT_FIXTURE_START_FAILED' }
  $exitJob = [MelPcJobObject]::CreateKillOnClose()
  try {
    if ($exitJob -eq [IntPtr]::Zero -or ![MelPcJobObject]::Assign($exitJob,$exitProcess.Handle)) {
      throw 'SYSTEM_EXEC_EXIT_FIXTURE_JOB_ASSIGN_FAILED'
    }
    $exitDeadline = [DateTime]::UtcNow.AddSeconds(8)
    while (!(Test-Path -LiteralPath $exitPidFile) -and [DateTime]::UtcNow -lt $exitDeadline) {
      if ($exitProcess.HasExited) { throw 'SYSTEM_EXEC_EXIT_FIXTURE_CHILD_PID_MISSING' }
      Start-Sleep -Milliseconds 50
    }
    if (!(Test-Path -LiteralPath $exitPidFile)) { throw 'SYSTEM_EXEC_EXIT_FIXTURE_CHILD_PID_MISSING' }
    $exitChildPid = [int][IO.File]::ReadAllText($exitPidFile)
    if (!$exitProcess.WaitForExit(5000) -or $exitProcess.ExitCode -ne 0) { throw 'SYSTEM_EXEC_EXIT_FIXTURE_PARENT_NOT_EXITED' }
    [void][MelPcJobObject]::Terminate($exitJob,0)
    Start-Sleep -Milliseconds 250
    if (Get-Process -Id $exitChildPid -ErrorAction SilentlyContinue) { throw 'SYSTEM_EXEC_DESCENDANT_SURVIVED_PARENT_EXIT' }
  } finally {
    [void][MelPcJobObject]::Terminate($exitJob,1)
    if ($exitJob -ne [IntPtr]::Zero) { [MelPcJobObject]::Close($exitJob) }
    if ($exitProcess) { $exitProcess.Dispose() }
  }
  Write-Output 'SYSTEM_EXEC_BOUNDED_PIPES_AND_JOB_OBJECT_PASS'
} finally {
  if ($job -ne [IntPtr]::Zero) {
    [void][MelPcJobObject]::Terminate($job,1)
    [MelPcJobObject]::Close($job)
  }
  if ($process) {
    try { if (!$process.HasExited) { $process.Kill(); [void]$process.WaitForExit(3000) } } catch {}
    $process.Dispose()
  }
  Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
}
