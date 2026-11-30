$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).ProviderPath
$source = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $root 'assets\MEL-Computer-Companion.ps1')
$match = [regex]::Match($source,'(?s)\$ProcessRuntime\s*=\s*@"\r?\n(.*?)\r?\n"@')
if (!$match.Success) { throw 'SYSTEM_EXEC_PROCESS_RUNTIME_SOURCE_MISSING' }
Add-Type -TypeDefinition $match.Groups[1].Value -Language CSharp -ErrorAction Stop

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
