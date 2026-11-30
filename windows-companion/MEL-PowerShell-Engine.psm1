Set-StrictMode -Version 2.0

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
  $status = 'FAILED'
  $errorCode = ''
  try {
    $process.StartInfo = $startInfo
    if (-not $process.Start()) {
      return (New-MelPowerShellResult $Operation $requestId 'FAILED_TO_START' '' '' $null 0 'PROCESS_START_FAILED')
    }

    # Drain both pipes asynchronously to prevent the classic stdout/stderr deadlock.
    $stdoutTask = $process.StandardOutput.ReadToEndAsync()
    $stderrTask = $process.StandardError.ReadToEndAsync()
    $cancelled = $false
    $timedOut = $false

    while (-not $process.WaitForExit(100)) {
      if ($CancelFile -and [IO.File]::Exists($CancelFile)) { $cancelled = $true; break }
      if ($watch.ElapsedMilliseconds -ge $TimeoutMilliseconds) { $timedOut = $true; break }
    }

    if ($cancelled -or $timedOut) {
      try { $process.Kill() } catch {}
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
    }

    try { $stdout = $stdoutTask.GetAwaiter().GetResult() } catch { $errorCode = 'STDOUT_READ_FAILED'; $status = 'FAILED' }
    try { $stderr = $stderrTask.GetAwaiter().GetResult() } catch { $errorCode = 'STDERR_READ_FAILED'; $status = 'FAILED' }

    if ($stdout.Length -gt 262144 -or $stderr.Length -gt 65536) {
      $status = 'OUTPUT_LIMIT'; $errorCode = 'OUTPUT_LIMIT_EXCEEDED'
      $stdout = $stdout.Substring(0,[Math]::Min(262144,$stdout.Length))
      $stderr = $stderr.Substring(0,[Math]::Min(65536,$stderr.Length))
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
    if ($process) { $process.Dispose() }
  }
}

Export-ModuleMember -Function Invoke-MelPowerShellTask
