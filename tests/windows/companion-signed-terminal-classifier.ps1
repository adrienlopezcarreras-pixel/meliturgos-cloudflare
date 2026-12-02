$ErrorActionPreference = 'Stop'
$source = Get-Content -Raw -LiteralPath 'assets/MEL-Computer-Companion.ps1'
$start = $source.IndexOf('function Test-SignedPowerShellTerminal(')
$end = $source.IndexOf('function Test-SignedControlSession(', $start)
if ($start -lt 0 -or $end -le $start) { throw 'SIGNED_TERMINAL_CLASSIFIER_NOT_FOUND' }
$definition = $source.Substring($start, $end - $start)
. ([scriptblock]::Create($definition))

function Assert-TerminalCase([string]$Name,[bool]$Expected,[string]$Title,[uint32]$Root,$Processes) {
  $actual = Test-SignedPowerShellTerminal -WindowTitle $Title -RootProcessId $Root -Processes $Processes
  if ($actual -ne $Expected) {
    throw "SIGNED_TERMINAL_CLASSIFIER_MISMATCH:$Name expected=$Expected actual=$actual"
  }
  Write-Output "PASS: $Name"
}

$singlePowerShell = @(
  [pscustomobject]@{ ProcessId=200; ParentProcessId=100; Name='powershell.exe' }
)
Assert-TerminalCase 'single PowerShell session is admitted' $true 'Windows PowerShell 5.1' 100 $singlePowerShell

$singlePwsh = @(
  [pscustomobject]@{ ProcessId=210; ParentProcessId=100; Name='pwsh.exe' }
)
Assert-TerminalCase 'single PowerShell 7 session is admitted' $true 'PowerShell 7' 100 $singlePwsh

$powerShellAndCmd = @(
  [pscustomobject]@{ ProcessId=200; ParentProcessId=100; Name='powershell.exe' },
  [pscustomobject]@{ ProcessId=300; ParentProcessId=100; Name='cmd.exe' }
)
Assert-TerminalCase 'PowerShell and CMD under one Terminal host are rejected' $false 'Windows PowerShell 5.1' 100 $powerShellAndCmd

$twoPowerShell = @(
  [pscustomobject]@{ ProcessId=200; ParentProcessId=100; Name='powershell.exe' },
  [pscustomobject]@{ ProcessId=210; ParentProcessId=100; Name='pwsh.exe' }
)
Assert-TerminalCase 'two PowerShell sessions under one Terminal host are rejected' $false 'Windows PowerShell 5.1' 100 $twoPowerShell

$wrongTitle = @(
  [pscustomobject]@{ ProcessId=200; ParentProcessId=100; Name='powershell.exe' }
)
Assert-TerminalCase 'non-PowerShell window title is rejected' $false 'Command Prompt' 100 $wrongTitle

$noChild = @(
  [pscustomobject]@{ ProcessId=0; ParentProcessId=100; Name='powershell.exe' }
)
Assert-TerminalCase 'invalid child PID is rejected' $false 'Windows PowerShell 5.1' 100 $noChild


$separateWindows = @(
  [pscustomobject]@{ ProcessId=150; ParentProcessId=100; Name='OpenConsole.exe' },
  [pscustomobject]@{ ProcessId=200; ParentProcessId=150; Name='powershell.exe' },
  [pscustomobject]@{ ProcessId=450; ParentProcessId=400; Name='OpenConsole.exe' },
  [pscustomobject]@{ ProcessId=500; ParentProcessId=450; Name='cmd.exe' }
)
Assert-TerminalCase 'PowerShell in its own Terminal window is admitted when CMD is in a separate window' $true 'Windows PowerShell 5.1' 100 $separateWindows

Write-Output 'PASS: signed PowerShell terminal classifier Windows fixture complete'
