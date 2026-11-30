Set-StrictMode -Version 2.0

function Initialize-MelPowerShellJobObjectSupport {
  if ('MelCompanionJobObject' -as [type]) { return }
  $source = @'
using System;
using System.Runtime.InteropServices;
using System.IO;
using System.Text;
using System.Threading.Tasks;

public sealed class MelCompanionReadResult {
  public string Text { get; set; }
  public bool Truncated { get; set; }
}

public static class MelCompanionBoundedReader {
  public static async Task<MelCompanionReadResult> ReadAsync(TextReader reader, int maximum) {
    char[] buffer = new char[8192];
    StringBuilder output = new StringBuilder(Math.Min(maximum, 8192));
    bool truncated = false;
    int count;
    while ((count = await reader.ReadAsync(buffer, 0, buffer.Length).ConfigureAwait(false)) > 0) {
      int remaining = maximum - output.Length;
      if (remaining > 0) output.Append(buffer, 0, Math.Min(remaining, count));
      if (count > remaining) truncated = true;
    }
    return new MelCompanionReadResult { Text = output.ToString(), Truncated = truncated };
  }
}

public static class MelCompanionJobObject {
  [StructLayout(LayoutKind.Sequential)]
  private struct BasicLimitInformation {
    public long PerProcessUserTimeLimit;
    public long PerJobUserTimeLimit;
    public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize;
    public UIntPtr MaximumWorkingSetSize;
    public uint ActiveProcessLimit;
    public UIntPtr Affinity;
    public uint PriorityClass;
    public uint SchedulingClass;
  }
  [StructLayout(LayoutKind.Sequential)]
  private struct IoCounters {
    public ulong ReadOperationCount;
    public ulong WriteOperationCount;
    public ulong OtherOperationCount;
    public ulong ReadTransferCount;
    public ulong WriteTransferCount;
    public ulong OtherTransferCount;
  }
  [StructLayout(LayoutKind.Sequential)]
  private struct ExtendedLimitInformation {
    public BasicLimitInformation BasicLimitInformation;
    public IoCounters IoInfo;
    public UIntPtr ProcessMemoryLimit;
    public UIntPtr JobMemoryLimit;
    public UIntPtr PeakProcessMemoryUsed;
    public UIntPtr PeakJobMemoryUsed;
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  private static extern IntPtr CreateJobObject(IntPtr attributes, string name);
  [DllImport("kernel32.dll", SetLastError=true)]
  private static extern bool SetInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint length);
  [DllImport("kernel32.dll", SetLastError=true)]
  private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll", SetLastError=true)]
  private static extern bool TerminateJobObject(IntPtr job, uint exitCode);
  [DllImport("kernel32.dll", SetLastError=true)]
  private static extern bool CloseHandle(IntPtr handle);

  public static IntPtr CreateKillOnClose() {
    IntPtr job = CreateJobObject(IntPtr.Zero, null);
    if (job == IntPtr.Zero) return IntPtr.Zero;
    IntPtr memory = IntPtr.Zero;
    try {
      ExtendedLimitInformation info = new ExtendedLimitInformation();
      info.BasicLimitInformation.LimitFlags = 0x00002000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
      int size = Marshal.SizeOf(typeof(ExtendedLimitInformation));
      memory = Marshal.AllocHGlobal(size);
      Marshal.StructureToPtr(info, memory, false);
      if (!SetInformationJobObject(job, 9, memory, (uint)size)) {
        CloseHandle(job);
        return IntPtr.Zero;
      }
      return job;
    } finally {
      if (memory != IntPtr.Zero) Marshal.FreeHGlobal(memory);
    }
  }
  public static bool Assign(IntPtr job, IntPtr process) {
    return job != IntPtr.Zero && process != IntPtr.Zero && AssignProcessToJobObject(job, process);
  }
  public static bool Terminate(IntPtr job, uint exitCode) {
    return job != IntPtr.Zero && TerminateJobObject(job, exitCode);
  }
  public static void Close(IntPtr job) {
    if (job != IntPtr.Zero) CloseHandle(job);
  }
}
'@
  Add-Type -TypeDefinition $source -Language CSharp -ErrorAction Stop
}

function ConvertTo-MelWindowsArgument([string]$Value) {
  $builder = New-Object System.Text.StringBuilder
  [void]$builder.Append('"')
  $slashes = 0
  foreach ($character in $Value.ToCharArray()) {
    if ($character -eq '\') { $slashes++; continue }
    if ($character -eq '"') {
      if ($slashes -gt 0) { [void]$builder.Append(('\' * (2 * $slashes))) }
      [void]$builder.Append('\"')
      $slashes = 0
      continue
    }
    if ($slashes -gt 0) { [void]$builder.Append(('\' * $slashes)); $slashes = 0 }
    [void]$builder.Append($character)
  }
  if ($slashes -gt 0) { [void]$builder.Append(('\' * (2 * $slashes))) }
  [void]$builder.Append('"')
  return $builder.ToString()
}

function New-MelPowerShellResult {
  param(
    [string]$Operation,
    [string]$RequestId,
    [string]$Status,
    [string]$Stdout = '',
    [string]$Stderr = '',
    [Nullable[int]]$ExitCode = $null,
    [long]$DurationMs = 0,
    [string]$ErrorCode = ''
  )
  [pscustomobject]@{
    operation = $Operation
    request_id = $RequestId
    status = $Status
    stdout = $Stdout
    stderr = $Stderr
    exit_code = $ExitCode
    duration_ms = $DurationMs
    error_code = $ErrorCode
    result = $null
  }
}

function Get-MelPowerShellPipeDrainFailure {
  param(
    [Parameter(Mandatory=$true)]
    [System.Threading.Tasks.Task[]]$Tasks,
    [Parameter(Mandatory=$true)]
    [int]$TimeoutMilliseconds,
    [string]$Operation = 'version',
    [string]$RequestId = '',
    [Nullable[int]]$ExitCode = $null,
    [long]$DurationMs = 0
  )
  if ([System.Threading.Tasks.Task]::WaitAll($Tasks, $TimeoutMilliseconds)) { return $null }
  return (New-MelPowerShellResult $Operation $RequestId 'TERMINATION_UNCONFIRMED' '' '' $ExitCode $DurationMs 'PIPE_DRAIN_TIMEOUT')
}

function Invoke-MelPowerShellTask {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory=$true)]
    [ValidateSet('version','system_info','process_list')]
    [string]$Operation,

    [ValidateRange(250,60000)]
    [int]$TimeoutMilliseconds = 10000,

    [string]$CancelFile = ''
  )

  $requestId = [Guid]::NewGuid().ToString('N')
  $worker = Join-Path $PSScriptRoot 'MEL-PowerShell-Worker.ps1'
  $watch = [Diagnostics.Stopwatch]::StartNew()

  if (-not [IO.File]::Exists($worker)) {
    return (New-MelPowerShellResult $Operation $requestId 'UNAVAILABLE' '' '' $null 0 'WORKER_MISSING')
  }
  if ($CancelFile -and [IO.File]::Exists($CancelFile)) {
    return (New-MelPowerShellResult $Operation $requestId 'CANCELLED' '' '' $null 0 'CANCELLED_BEFORE_START')
  }

  $powerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  if (-not [IO.File]::Exists($powerShell)) {
    return (New-MelPowerShellResult $Operation $requestId 'UNAVAILABLE' '' '' $null 0 'POWERSHELL_51_MISSING')
  }

  $startInfo = New-Object Diagnostics.ProcessStartInfo
  $startInfo.FileName = $powerShell
  $startInfo.Arguments = '-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ' +
    (ConvertTo-MelWindowsArgument $worker) + ' -Operation ' +
    (ConvertTo-MelWindowsArgument $Operation) + ' -RequestId ' +
    (ConvertTo-MelWindowsArgument $requestId)
  $startInfo.WorkingDirectory = $PSScriptRoot
  $startInfo.UseShellExecute = $false
  $startInfo.CreateNoWindow = $true
  $startInfo.RedirectStandardOutput = $true
  $startInfo.RedirectStandardError = $true

  $process = New-Object Diagnostics.Process
  $stdout = ''
  $stderr = ''
  $exitCode = $null
  $jobHandle = [IntPtr]::Zero
  $status = 'FAILED'
  $errorCode = ''
  try {
    $process.StartInfo = $startInfo

    # Compile the fixed Job Object support and create the kill-on-close job
    # BEFORE starting the worker. Compiling Add-Type after Process.Start races
    # a fast worker: it can exit before AssignProcessToJobObject is called.
    try {
      Initialize-MelPowerShellJobObjectSupport
      $jobHandle = [MelCompanionJobObject]::CreateKillOnClose()
    } catch {
      return (New-MelPowerShellResult $Operation $requestId 'FAILED' '' '' $null 0 'JOB_OBJECT_SUPPORT_UNAVAILABLE')
    }
    if ($jobHandle -eq [IntPtr]::Zero) {
      return (New-MelPowerShellResult $Operation $requestId 'FAILED' '' '' $null 0 'JOB_OBJECT_CREATE_FAILED')
    }

    if (-not $process.Start()) {
      return (New-MelPowerShellResult $Operation $requestId 'FAILED_TO_START' '' '' $null 0 'PROCESS_START_FAILED')
    }
    # Assign immediately after Start: the worker is already running, but all
    # helper compilation and Job Object creation happened before this point.
    if (-not [MelCompanionJobObject]::Assign($jobHandle,$process.Handle)) {
      [MelCompanionJobObject]::Close($jobHandle)
      $jobHandle = [IntPtr]::Zero
      try { $process.Kill(); $process.WaitForExit(5000) } catch {}
      return (New-MelPowerShellResult $Operation $requestId 'FAILED' '' '' $null 0 'JOB_OBJECT_ASSIGNMENT_FAILED')
    }

    # Drain both pipes asynchronously to prevent the classic stdout/stderr deadlock.
    $stdoutTask = [MelCompanionBoundedReader]::ReadAsync($process.StandardOutput,262144)
    $stderrTask = [MelCompanionBoundedReader]::ReadAsync($process.StandardError,65536)
    $cancelled = $false
    $timedOut = $false

    while (-not $process.WaitForExit(100)) {
      if ($CancelFile -and [IO.File]::Exists($CancelFile)) { $cancelled = $true; break }
      if ($watch.ElapsedMilliseconds -ge $TimeoutMilliseconds) { $timedOut = $true; break }
    }

    if ($cancelled -or $timedOut) {
      $jobTerminated = [MelCompanionJobObject]::Terminate($jobHandle,1)
      if (-not $jobTerminated) { try { $process.Kill() } catch {} }
      if (-not $process.WaitForExit(5000)) {
        $errorCode = 'PROCESS_TERMINATION_UNCONFIRMED'
        $status = 'TERMINATION_UNCONFIRMED'
      } elseif ($cancelled) {
        $status = 'CANCELLED'; $errorCode = 'CANCELLED_BY_LOCAL_MARKER'
      } else {
        $status = 'TIMEOUT'; $errorCode = 'EXECUTION_TIMEOUT'
      }
    } else {
      $process.WaitForExit()
      $exitCode = $process.ExitCode
      $status = if ($exitCode -eq 0) { 'SUCCEEDED' } else { 'FAILED' }
      if ($exitCode -ne 0) { $errorCode = 'WORKER_EXIT_NONZERO' }

      # A worker may exit normally while a detached descendant still owns an
      # inherited stdout/stderr handle. Close the kill-on-close Job Object now,
      # before awaiting pipe readers, so those handles cannot deadlock the
      # synchronous caller beyond its timeout.
      if ($jobHandle -ne [IntPtr]::Zero) {
        [MelCompanionJobObject]::Close($jobHandle)
        $jobHandle = [IntPtr]::Zero
      }
    }

    # Close the job on every path before draining inherited pipe handles.
    if ($jobHandle -ne [IntPtr]::Zero) {
      [MelCompanionJobObject]::Close($jobHandle)
      $jobHandle = [IntPtr]::Zero
    }
    # Even if termination fails, never wait indefinitely for pipe EOF.
    $drainFailure = Get-MelPowerShellPipeDrainFailure -Tasks ([System.Threading.Tasks.Task[]]@($stdoutTask, $stderrTask)) -TimeoutMilliseconds 5000 -Operation $Operation -RequestId $requestId -ExitCode $exitCode -DurationMs $watch.ElapsedMilliseconds
    if ($null -ne $drainFailure) {
      $watch.Stop()
      $drainFailure.duration_ms = $watch.ElapsedMilliseconds
      return $drainFailure
    }
    $stdoutRead = $stdoutTask.GetAwaiter().GetResult()
    $stderrRead = $stderrTask.GetAwaiter().GetResult()
    $stdout = $stdoutRead.Text
    $stderr = $stderrRead.Text

    if ($stdoutRead.Truncated -or $stderrRead.Truncated) {
      $status = 'OUTPUT_LIMIT'; $errorCode = 'OUTPUT_LIMIT_EXCEEDED'
    }

    $result = $null
    if ($status -eq 'SUCCEEDED') {
      try {
        $result = ConvertFrom-Json -InputObject $stdout -ErrorAction Stop
        if ($result.ok -ne $true -or $result.request_id -cne $requestId -or $result.operation -cne $Operation) {
          throw 'WORKER_RESPONSE_MISMATCH'
        }
      } catch {
        $status = 'INVALID_RESPONSE'
        $errorCode = 'WORKER_RESPONSE_INVALID'
      }
    }

    $watch.Stop()
    $response = New-MelPowerShellResult $Operation $requestId $status $stdout $stderr $exitCode $watch.ElapsedMilliseconds $errorCode
    $response.result = $result
    return $response
  } catch {
    $watch.Stop()
    return (New-MelPowerShellResult $Operation $requestId 'FAILED' $stdout $stderr $exitCode $watch.ElapsedMilliseconds 'ENGINE_EXCEPTION')
  } finally {
    if ($jobHandle -ne [IntPtr]::Zero) { [MelCompanionJobObject]::Close($jobHandle) }
    if ($process) { $process.Dispose() }
  }
}

Export-ModuleMember -Function Invoke-MelPowerShellTask
