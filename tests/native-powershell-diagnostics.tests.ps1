# Run with Windows PowerShell 5.1 from the repository root.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../assets/MEL-NativePowerShell.ps1')
function Assert-True($Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
}
foreach ($operation in @('version','system_info','process_list')) {
    $result = Invoke-MelNativePowerShell -Operation $operation -TimeoutMs 30000
    Assert-True ($result.success -eq $true) "$operation failed"
    Assert-True ($result.exit_code -eq 0) "$operation exit code"
    Assert-True (-not [string]::IsNullOrWhiteSpace($result.stdout)) "$operation empty output"
    Assert-True ($result.stdout.Length -le 65536) "$operation output limit"
    Assert-True ($result.stderr.Length -le 65536) "$operation error limit"
    Assert-True ($result.duration_ms -ge 0) "$operation duration"
    if (-not $result.truncated) {
        $parsed = ConvertFrom-Json -InputObject $result.stdout
        Assert-True ($null -ne $parsed) "$operation invalid JSON"
    }
}
$rejected = $false
try { Invoke-MelNativePowerShell -Operation 'arbitrary_command' -ErrorAction Stop | Out-Null } catch { $rejected = $true }
Assert-True $rejected 'Unknown operation accepted'
$rejected = $false
try { Invoke-MelNativePowerShell -Operation version -TimeoutMs 0 -ErrorAction Stop | Out-Null } catch { $rejected = $true }
Assert-True $rejected 'Invalid timeout accepted'
Write-Output 'Native PowerShell diagnostics smoke tests passed'
