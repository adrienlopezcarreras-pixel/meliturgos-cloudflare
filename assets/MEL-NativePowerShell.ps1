# Native PowerShell diagnostics prototype. Not wired to remote dispatch.
function Invoke-MelNativePowerShell {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]
        [ValidateSet('version','system_info','process_list')]
        [string]$Operation,
        [ValidateRange(1000,60000)][int]$TimeoutMs = 15000
    )
    $commands = @{
        version = '$PSVersionTable | ConvertTo-Json -Compress'
        system_info = 'Get-CimInstance Win32_OperatingSystem | Select-Object Caption,Version,OSArchitecture | ConvertTo-Json -Compress'
        process_list = 'Get-Process | Select-Object -First 200 Id,ProcessName | ConvertTo-Json -Compress'
    }
    $scriptText = '$ErrorActionPreference = "Stop"; ' + $commands[$Operation]
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($scriptText))
    $info = New-Object System.Diagnostics.ProcessStartInfo
    $hostExe = Join-Path $PSHOME 'powershell.exe'
    if (-not (Test-Path -LiteralPath $hostExe -PathType Leaf)) {
        return @{success=$false; operation=$Operation; error='WINDOWS_POWERSHELL_HOST_NOT_FOUND'; duration_ms=0}
    }
    $info.FileName = $hostExe
    $info.Arguments = "-NoProfile -NonInteractive -EncodedCommand $encoded"
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $process = New-Object System.Diagnostics.Process
    $process.StartInfo = $info
    $timer = [Diagnostics.Stopwatch]::StartNew()
    try {
        if (-not $process.Start()) { throw 'PROCESS_START_FAILED' }
        $stdout = $process.StandardOutput.ReadToEndAsync()
        $stderr = $process.StandardError.ReadToEndAsync()
        if (-not $process.WaitForExit($TimeoutMs)) {
            try {
                $process.Kill()
                [void]$process.WaitForExit(2000)
            } catch {}
            return @{success=$false; operation=$Operation; error='EXECUTION_TIMEOUT'; timed_out=$true; duration_ms=$timer.ElapsedMilliseconds}
        }
        if (-not [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($stdout,$stderr),1000)) {
            try { if (-not $process.HasExited) { $process.Kill(); [void]$process.WaitForExit(2000) } } catch {}
            return @{success=$false; operation=$Operation; error='OUTPUT_TIMEOUT'; timed_out=$false; duration_ms=$timer.ElapsedMilliseconds}
        }
        $out = $stdout.Result
        $err = $stderr.Result
        return @{success=($process.ExitCode -eq 0); operation=$Operation; exit_code=$process.ExitCode; stdout=$out.Substring(0,[Math]::Min(65536,$out.Length)); stderr=$err.Substring(0,[Math]::Min(65536,$err.Length)); truncated=($out.Length -gt 65536 -or $err.Length -gt 65536); duration_ms=$timer.ElapsedMilliseconds}
    } catch {
        return @{success=$false; operation=$Operation; error=$_.Exception.Message; duration_ms=$timer.ElapsedMilliseconds}
    } finally {
        $process.Dispose()
    }
}
