$ErrorActionPreference='Stop'
# Production execution context: Companion helpers branch on the laboratory flag.
$script:CompanionContext=[pscustomobject]@{IsLaboratory=$false;RequiredServer=''}
Add-Type -AssemblyName System.Security -ErrorAction Stop
$VerbosePreference='Continue'
Set-StrictMode -Version 2
# Load the real helpers only. No MEL engine startup, provider, GPU, or network.
$source=[IO.File]::ReadAllText((Join-Path $PSScriptRoot '..\..\assets\MEL-Computer-Companion.ps1'))
$tokens=$null; $parseErrors=$null
$ast=[Management.Automation.Language.Parser]::ParseInput($source,[ref]$tokens,[ref]$parseErrors)
if($parseErrors.Count){$details=($parseErrors|ForEach-Object { "$($_.Extent.StartLineNumber):$($_.Extent.StartColumnNumber) $($_.Message)" }) -join ' | ';throw ('COMPANION_PARSE_FAILED:'+$details)}
foreach($name in @('PcControl-LimitText','Receive-DevExecutorControl','Publish-DevExecutorView','Update-CompanionSupervision','Stop-PcControlProcessTree','Convert-PcControlCreationDateUtc','Stop-PcControlProcessDescendants','Test-ViaLocalSlotQuarantined','Assert-ActiveRemoteCommand','Assert-LocalRemoteAccess','Assert-LocalPowerShellOptIn','PcControl-SystemExec')) {
  $node=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true)
  if($null -eq $node){throw ('MISSING_REAL_HELPER:'+ $name)}
  Invoke-Expression $node.Extent.Text
}
$runtimeNode=$ast.Find({param($n) $n -is [Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq '$ProcessRuntime'},$true)
if($null -eq $runtimeNode){throw 'MISSING_REAL_PROCESS_RUNTIME'}
Invoke-Expression $runtimeNode.Extent.Text
Add-Type -TypeDefinition $ProcessRuntime -Language CSharp -ErrorAction Stop
# Exercise both documented Win32_Process CreationDate representations.
$creationSample=[DateTime]::Now
$nativeCreationUtc=Convert-PcControlCreationDateUtc $creationSample
$dmtfCreation=[Management.ManagementDateTimeConverter]::ToDmtfDateTime($creationSample)
$dmtfCreationUtc=Convert-PcControlCreationDateUtc $dmtfCreation
if([Math]::Abs(($nativeCreationUtc-$dmtfCreationUtc).TotalSeconds) -gt 1){throw 'CREATION_DATE_NATIVE_DMTF_MISMATCH'}
$invalidCreationRejected=$false
try { Convert-PcControlCreationDateUtc 'not-a-date' | Out-Null }
catch { $invalidCreationRejected=$true }
if(-not $invalidCreationRejected){throw 'CREATION_DATE_INVALID_VALUE_ACCEPTED'}
Write-Host 'PASS: native DateTime and DMTF process creation times normalize to the same UTC instant.'
$MelDir=Join-Path $env:TEMP ('mel-liveness-'+[guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($MelDir)
try {
$Headless=$true
$script:DevExecutorLastRequest=$null
$script:SupervisionHeartbeatAt=Get-Date '2000-01-01'
$script:HeartbeatTimes=@()
$script:OwnerControls=@()
$script:EnsureCalls=0
$script:EnsureCallStacks=@()
function Get-DevExecutorDisplay { return @{state='fixture-stopped';running=$false;error=''} }
function Ensure-DevExecutor { $script:EnsureCalls++; $script:EnsureCallStacks += ,(@(Get-PSCallStack | ForEach-Object { $_.Command + ':' + $_.Location })) }
function Invoke-DevExecutorControl($Action,$Repo) { $script:OwnerControls+=@{action=$Action;at=[DateTime]::UtcNow} }
function Send-Heartbeat {
  # Receipt transport is deliberately stubbed; this test proves cadence, not
  # a production connection. It must not contact MEL or spend any neurons.
  $view=Get-Content -LiteralPath (Join-Path $MelDir 'dev-executor-view.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  $age=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-[long]$view.observed_at
  if($age -gt 2500 -or $view.state -ne 'fixture-stopped' -or $view.running -ne $false){throw 'STALE_OR_FABRICATED_EXECUTOR_VIEW'}
  $script:HeartbeatTimes += [DateTime]::UtcNow
}
# Live owner revocation: authorization is checked before spawn and while
# the child is running. A probe after the PID fixture is written revokes and must kill
# the owned process tree before returning to the caller.
$revokedPidPath=(Join-Path $MelDir 'revoked-child.pid').Replace("'","''")
$script:RemoteCommandChecks=0
function Assert-ActiveRemoteCommand([string]$commandId) {
  $script:RemoteCommandChecks++
  if($commandId -cne 'revocation-fixture-001'){throw 'REVOCATION_FIXTURE_WRONG_COMMAND_ID'}
  if($script:RemoteCommandChecks -ge 3 -and (Test-Path -LiteralPath $revokedPidPath)){throw 'COMPUTER_REMOTE_COMMAND_REVOKED'}
}
$childPowerShell=(Join-Path $PSHOME 'powershell.exe').Replace("'","''")
$childCommand='Start-Sleep -Seconds 30'
$childEncoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($childCommand))
$revocationCommand="`$child=Start-Process -FilePath '$childPowerShell' -ArgumentList @('-NoProfile','-NonInteractive','-EncodedCommand','$childEncoded') -PassThru -WindowStyle Hidden;[IO.File]::WriteAllText('$revokedPidPath',[string]`$child.Id);Start-Sleep -Seconds 30"
$revocationObserved=$false
try { PcControl-SystemExec @{command=$revocationCommand;timeout_ms=60000} 'revocation-fixture-001' | Out-Null }
catch { if($_.Exception.Message -ne 'COMPUTER_REMOTE_COMMAND_REVOKED'){throw};$revocationObserved=$true }
if(-not $revocationObserved -or $script:RemoteCommandChecks -lt 3){throw 'LIVE_REMOTE_REVOCATION_NOT_ENFORCED'}
if(-not (Test-Path -LiteralPath $revokedPidPath)){throw 'REVOCATION_DESCENDANT_PID_NOT_RECORDED'}
$revokedChildPid=[int](Get-Content -LiteralPath $revokedPidPath -Raw)
$revokedChildStopped=$false
for($attempt=0;$attempt -lt 30;$attempt++) {
  if(-not (Get-Process -Id $revokedChildPid -ErrorAction SilentlyContinue)){$revokedChildStopped=$true;break}
  Start-Sleep -Milliseconds 100
}
if(-not $revokedChildStopped) {
  try { Stop-Process -Id $revokedChildPid -Force -ErrorAction SilentlyContinue } catch {}
  throw 'REVOKED_COMMAND_DESCENDANT_STILL_RUNNING'
}
Write-Host 'PASS: owner revocation during system.exec terminates the real child process tree within the next authorization probe.'
$authorizationNode=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Assert-ActiveRemoteCommand'},$true)
if($null -eq $authorizationNode){throw 'ASSERT_ACTIVE_REMOTE_COMMAND_AST_MISSING'}
Invoke-Expression $authorizationNode.Extent.Text
# Local owner revocation: the real Assert-ActiveRemoteCommand path must
# re-read the local consent file during execution and stop the process tree.
$localGrantPath=Join-Path $MelDir 'local-grant.json'
$localRevokedPidPath=(Join-Path $MelDir 'locally-revoked-child.pid').Replace("'", "''")
$script:ConfigPath=$localGrantPath
$script:Server='https://fixture.invalid'
$script:MelExitRequested=$false
@{remote_access_enabled=$true;allowed_apps=@('powershell')}|ConvertTo-Json -Compress|Set-Content -Encoding UTF8 -LiteralPath $localGrantPath
function Headers { return @{Authorization='fixture-only'} }
function Invoke-RestMethod { param([string]$Uri,[string]$Method,$Headers,[int]$TimeoutSec); return @{ok=$true;permitted=$true} }
# Real strict-mode authority helper: legacy success and typed server outage.
Assert-ActiveRemoteCommand 'legacy-authority-fixture'
function Invoke-RestMethod { param([string]$Uri,[string]$Method,$Headers,[int]$TimeoutSec); return [pscustomobject]@{ok=$false;permitted=$false;code='MAX2_LOCAL_COMMAND_AUTHORITY_CHECK_UNAVAILABLE'} }
$typedUnavailable=$false
try { Assert-ActiveRemoteCommand 'typed-outage-fixture' }
catch { if($_.Exception.Message -ne 'COMPUTER_CONTROL_CHECK_UNAVAILABLE'){throw};$typedUnavailable=$true }
if(-not $typedUnavailable){throw 'TYPED_AUTHORITY_OUTAGE_NOT_REJECTED'}
Write-Host 'PASS: legacy authority response and typed outage preserve strict-mode compatibility.'
function Invoke-RestMethod { param([string]$Uri,[string]$Method,$Headers,[int]$TimeoutSec); return @{ok=$true;permitted=$true} }
$childPowerShell=(Join-Path $PSHOME 'powershell.exe').Replace("'", "''")
$childCommand='Start-Sleep -Seconds 30'
$childEncoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($childCommand))
$localRevokeCommand="`$child=Start-Process -FilePath '$childPowerShell' -ArgumentList @('-NoProfile','-NonInteractive','-EncodedCommand','$childEncoded') -PassThru -WindowStyle Hidden;[IO.File]::WriteAllText('$localRevokedPidPath',[string]`$child.Id);[IO.File]::WriteAllText('$localGrantPath','{`"remote_access_enabled`":true,`"allowed_apps`":[`"notepad`"]}');Start-Sleep -Seconds 30"
$localRevocationObserved=$false
try { PcControl-SystemExec @{command=$localRevokeCommand;timeout_ms=60000;require_local_powershell_permission=$true} 'local-revocation-fixture-001' | Out-Null }
catch { if($_.Exception.Message -ne 'LOCAL_POWERSHELL_OPT_IN_REQUIRED'){throw};$localRevocationObserved=$true }
if(-not $localRevocationObserved){throw 'LOCAL_POWERSHELL_OPT_IN_REVOCATION_NOT_ENFORCED'}
$persistedGrant=Get-Content -Raw -Encoding UTF8 -LiteralPath $localGrantPath | ConvertFrom-Json -ErrorAction Stop
if($persistedGrant.remote_access_enabled -ne $true -or @($persistedGrant.allowed_apps) -contains 'powershell'){throw 'LOCAL_POWERSHELL_REVOKE_FIXTURE_DID_NOT_REMOVE_OPT_IN'}
if(-not (Test-Path -LiteralPath $localRevokedPidPath)){throw 'LOCAL_REVOCATION_DESCENDANT_PID_NOT_RECORDED'}
$localRevokedChildPid=[int](Get-Content -LiteralPath $localRevokedPidPath -Raw)
$localRevokedChildStopped=$false
for($attempt=0;$attempt -lt 30;$attempt++){if(-not (Get-Process -Id $localRevokedChildPid -ErrorAction SilentlyContinue)){$localRevokedChildStopped=$true;break};Start-Sleep -Milliseconds 100}
if(-not $localRevokedChildStopped){try{Stop-Process -Id $localRevokedChildPid -Force -ErrorAction SilentlyContinue}catch{};throw 'LOCAL_POWERSHELL_REVOKED_COMMAND_DESCENDANT_STILL_RUNNING'}
Write-Host 'PASS: dedicated PowerShell opt-in revocation is re-read during system.exec and terminates the real child process tree.'
# Input validation and truthful non-zero exit behavior.
$emptyRejected=$false
try { PcControl-SystemExec @{command='   '} | Out-Null }
catch { if($_.Exception.Message -ne 'SYSTEM_COMMAND_REQUIRED'){throw};$emptyRejected=$true }
if(-not $emptyRejected){throw 'EMPTY_COMMAND_ACCEPTED'}
$longRejected=$false
try { PcControl-SystemExec @{command=('x'*8193)} | Out-Null }
catch { if($_.Exception.Message -ne 'SYSTEM_COMMAND_TOO_LONG'){throw};$longRejected=$true }
if(-not $longRejected){throw 'OVERSIZED_COMMAND_ACCEPTED'}
$reportedNonzero=PcControl-SystemExec @{command='exit 23';timeout_ms=5000;require_success_exit=$false}
if($reportedNonzero.exit_code -ne 23){throw 'NONZERO_EXIT_CODE_NOT_REPORTED'}
Write-Host 'PASS: empty/oversized commands are rejected and non-zero exit codes remain truthful.'

# Live authorization revocation during a real, long-running system.exec child.
$Server='https://companion-fixture.invalid'
$script:AuthProbeCount=0
$script:AuthProbeMode='Revoke'
function Assert-LocalRemoteAccess {}
function Headers { return @{} }
function Invoke-RestMethod {
  param([string]$Uri,[string]$Method,$Headers,[int]$TimeoutSec)
  $script:AuthProbeCount++
  $readyPath=if($script:AuthProbeMode -eq 'Unavailable'){$unavailablePidPath}else{$revokePidPath}
  $ready=($script:AuthProbeCount -ge 3 -and (Test-Path -LiteralPath $readyPath))
  if($script:AuthProbeMode -eq 'Unavailable' -and $ready){throw 'FIXTURE_CONTROL_STATE_UNAVAILABLE'}
  return @{ok=$true;permitted=(-not $ready)}
}
$revokePidPath=(Join-Path $MelDir 'revoked-exec.pid').Replace("'","''")
$revokeCommand="[IO.File]::WriteAllText('$revokePidPath',[string]`$PID);Start-Sleep -Seconds 30"
$revokedDuringExec=$false
$revokeStarted=[DateTime]::UtcNow
try { PcControl-SystemExec @{command=$revokeCommand;timeout_ms=30000} 'revocation-fixture-001' | Out-Null }
catch { if($_.Exception.Message -ne 'COMPUTER_REMOTE_COMMAND_REVOKED'){throw};$revokedDuringExec=$true }
if(-not $revokedDuringExec -or $script:AuthProbeCount -lt 3){throw 'LIVE_COMMAND_REVOCATION_NOT_ENFORCED'}
if(-not (Test-Path -LiteralPath $revokePidPath)){throw 'REVOKED_EXEC_PID_NOT_RECORDED'}
$revokedPid=[int](Get-Content -LiteralPath $revokePidPath -Raw)
$revokedStopped=$false
for($attempt=0;$attempt -lt 30;$attempt++){
  if(-not (Get-Process -Id $revokedPid -ErrorAction SilentlyContinue)){$revokedStopped=$true;break}
  Start-Sleep -Milliseconds 100
}
if(-not $revokedStopped){try{Stop-Process -Id $revokedPid -Force -ErrorAction SilentlyContinue}catch{};throw 'REVOKED_EXEC_PROCESS_STILL_RUNNING'}
if(([DateTime]::UtcNow-$revokeStarted).TotalSeconds -gt 8){throw 'LIVE_REVOCATION_RESPONSE_TOO_SLOW'}
Write-Host 'PASS: remote revocation during system.exec terminates the real PowerShell child within the bounded check interval.'

# An unavailable authorization endpoint must fail closed and kill the child.
$script:AuthProbeCount=0
$script:AuthProbeMode='Unavailable'
$unavailablePidPath=(Join-Path $MelDir 'unavailable-exec.pid').Replace("'","''")
$unavailableCommand="[IO.File]::WriteAllText('$unavailablePidPath',[string]`$PID);Start-Sleep -Seconds 30"
$checkFailedClosed=$false
try { PcControl-SystemExec @{command=$unavailableCommand;timeout_ms=30000} 'control-state-unavailable-fixture' | Out-Null }
catch { if($_.Exception.Message -ne 'COMPUTER_CONTROL_CHECK_UNAVAILABLE'){throw};$checkFailedClosed=$true }
if(-not $checkFailedClosed -or $script:AuthProbeCount -lt 3){throw 'CONTROL_STATE_UNAVAILABLE_DID_NOT_FAIL_CLOSED'}
$unavailablePid=[int](Get-Content -LiteralPath $unavailablePidPath -Raw)
$unavailableStopped=$false
for($attempt=0;$attempt -lt 30;$attempt++){
  if(-not (Get-Process -Id $unavailablePid -ErrorAction SilentlyContinue)){$unavailableStopped=$true;break}
  Start-Sleep -Milliseconds 100
}
if(-not $unavailableStopped){try{Stop-Process -Id $unavailablePid -Force -ErrorAction SilentlyContinue}catch{};throw 'UNAVAILABLE_AUTH_CHECK_PROCESS_STILL_RUNNING'}
Write-Host 'PASS: unavailable authorization probe fails closed and terminates the real PowerShell child.'
# Output bounds and non-zero exit contract; no persistent files.
$largeText=('L'*70000)
$limitedText=PcControl-LimitText $largeText 65536
if(-not $limitedText.StartsWith(('L'*65536)) -or -not $limitedText.EndsWith('[TRUNCATED]')){throw 'OUTPUT_LIMIT_HELPER_FAILED'}
$capCommand="[Console]::Out.Write(('O'*70000));[Console]::Error.Write(('R'*40000))"
$capResult=PcControl-SystemExec @{command=$capCommand;timeout_ms=10000;require_success_exit=$true}
if($capResult.stdout.Length -ne 65536 -or -not $capResult.stdout_truncated){throw 'STDOUT_CAP_FAILED'}
if($capResult.stderr.Length -ne 32768 -or -not $capResult.stderr_truncated){throw 'STDERR_CAP_FAILED'}
$nonZeroRejected=$false
try { PcControl-SystemExec @{command='exit 23';timeout_ms=5000;require_success_exit=$true} | Out-Null }
catch { if($_.Exception.Message -ne 'SYSTEM_EXEC_NONZERO_EXIT_CODE_23'){throw};$nonZeroRejected=$true }
if(-not $nonZeroRejected){throw 'NONZERO_EXIT_ACCEPTED_WHEN_SUCCESS_REQUIRED'}
Write-Host 'PASS: stdout/stderr caps and non-zero exit policy are enforced.'
  Update-CompanionSupervision
  $request=@{action='Stop';repo='';request_id=('a'*32);issued_at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();engine_pid=$PID}|ConvertTo-Json -Compress
  $escapedPath=(Join-Path $MelDir 'dev-executor-request.json').Replace("'","''")
  $escapedRequest=$request.Replace("'","''")
  $command="[Console]::Out.Write(('X'*12000));[Console]::Error.Write(('E'*8000));Start-Sleep -Seconds 12;[IO.File]::WriteAllText('$escapedPath','$escapedRequest');Start-Sleep -Seconds 36"
  $started=[DateTime]::UtcNow
  $result=PcControl-SystemExec @{command=$command;timeout_ms=90000;require_success_exit=$true}
  $ended=[DateTime]::UtcNow
  if($result.exit_code -ne 0 -or $result.stdout.Length -ne 12000 -or -not $result.stderr.Contains(('E'*8000))){throw ('CHILD_PIPE_DRAIN_FAILED exit=' + $result.exit_code + ' stdout_chars=' + $result.stdout.Length + ' stderr_chars=' + $result.stderr.Length + ' stdout_head=' + $result.stdout.Substring(0,[Math]::Min(100,$result.stdout.Length)) + ' stderr_head=' + $result.stderr.Substring(0,[Math]::Min(100,$result.stderr.Length)))}
  if($script:HeartbeatTimes.Count -lt 4){throw 'HEARTBEAT_STARVED_BY_LONG_COMMAND'}
  for($i=1;$i -lt $script:HeartbeatTimes.Count;$i++) {
    if(($script:HeartbeatTimes[$i]-$script:HeartbeatTimes[$i-1]).TotalSeconds -gt 20){throw 'HEARTBEAT_INTERVAL_TOO_LONG'}
  }
  if($script:OwnerControls.Count -ne 1 -or $script:OwnerControls[0].action -ne 'Stop' -or $script:OwnerControls[0].at -ge $ended){throw 'OWNER_CONTROL_BLOCKED_BY_CHILD'}
  if($script:EnsureCalls -ne 0){throw ('AUTOMATIC_EXECUTOR_STARTED_DURING_CHILD count=' + $script:EnsureCalls + ' stacks=' + (($script:EnsureCallStacks | ForEach-Object { $_ -join '>' }) -join ' || '))}
  $view=Get-Content -LiteralPath (Join-Path $MelDir 'dev-executor-view.json') -Raw -Encoding UTF8|ConvertFrom-Json
  if([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-[long]$view.observed_at -gt 2500){throw 'VIEW_EXPIRED_AFTER_CHILD'}
  Write-Host 'PASS: 48-second real child retains liveness and owner controls, with truthful stopped executor state.'

  $pidPath=(Join-Path $MelDir 'child.pid').Replace("'","''")
  $timedOut=$false
  $childPowerShell=(Join-Path $PSHOME 'powershell.exe').Replace("'","''")
  $childCommand='Start-Sleep -Seconds 30'
  $childEncoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($childCommand))
  $parentCommand="`$child=Start-Process -FilePath '$childPowerShell' -ArgumentList @('-NoProfile','-NonInteractive','-EncodedCommand','$childEncoded') -PassThru -WindowStyle Hidden;[IO.File]::WriteAllText('$pidPath',[string]`$child.Id);Start-Sleep -Seconds 8"
  try {PcControl-SystemExec @{command=$parentCommand;timeout_ms=1000}|Out-Null}
  catch {if($_.Exception.Message -ne 'SYSTEM_EXEC_TIMEOUT'){throw};$timedOut=$true}
  if(-not $timedOut){throw 'CHILD_TIMEOUT_DISABLED'}
  if(-not (Test-Path -LiteralPath $pidPath)){throw 'DESCENDANT_PID_NOT_RECORDED'}
  $childPid=[int](Get-Content -LiteralPath $pidPath -Raw)
  $descendantStopped=$false
  for($attempt=0;$attempt -lt 20;$attempt++) {
    if(-not (Get-Process -Id $childPid -ErrorAction SilentlyContinue)){$descendantStopped=$true;break}
    Start-Sleep -Milliseconds 100
  }
  if(-not $descendantStopped) {
    try { Stop-Process -Id $childPid -Force -ErrorAction SilentlyContinue } catch {}
    throw 'TIMED_OUT_DESCENDANT_STILL_RUNNING'
  }
  Write-Host 'PASS: timeout terminates the root process and its real PowerShell descendant.'

  # Repeat the normal-parent-exit case to expose timing-sensitive cleanup races.
  # Each iteration owns a unique PID file and child process fixture.
  $childPowerShell=(Join-Path $PSHOME 'powershell.exe').Replace("'","''")
  for($repeat=1;$repeat -le 3;$repeat++) {
    $inheritPidPath=(Join-Path $MelDir ("inherited-child-{0}.pid" -f $repeat)).Replace("'","''")
    $childCommand='[Console]::Out.WriteLine("CHILD_PIPE_HOLD");Start-Sleep -Seconds 30'
    $childEncoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($childCommand))
    $parentExitCommand="`$psi=New-Object Diagnostics.ProcessStartInfo;`$psi.FileName='$childPowerShell';`$psi.Arguments='-NoProfile -NonInteractive -EncodedCommand $childEncoded';`$psi.UseShellExecute=`$false;`$psi.CreateNoWindow=`$true;`$child=[Diagnostics.Process]::Start(`$psi);[IO.File]::WriteAllText('$inheritPidPath',[string]`$child.Id);exit 0"
    $pipeDrainTimedOut=$false
    $drainClock=[Diagnostics.Stopwatch]::StartNew()
    try { PcControl-SystemExec @{command=$parentExitCommand;timeout_ms=1500;require_success_exit=$true} | Out-Null }
    catch { if($_.Exception.Message -ne 'SYSTEM_EXEC_PIPE_DRAIN_TIMEOUT'){throw};$pipeDrainTimedOut=$true }
        if($drainClock.ElapsedMilliseconds -gt 10000){throw 'INHERITED_PIPE_DRAIN_TOO_SLOW'}
 # A clean Job Object shutdown may drain the pipes successfully; either outcome is valid if descendants stop.
    if(-not (Test-Path -LiteralPath $inheritPidPath)){throw ("INHERITED_PIPE_CHILD_PID_NOT_RECORDED iteration=$repeat")}
    $inheritChildPid=[int](Get-Content -LiteralPath $inheritPidPath -Raw)
    $inheritChildStopped=$false
    for($attempt=0;$attempt -lt 30;$attempt++) {
      if(-not (Get-Process -Id $inheritChildPid -ErrorAction SilentlyContinue)){$inheritChildStopped=$true;break}
      Start-Sleep -Milliseconds 100
    }
    if(-not $inheritChildStopped) {
      $observedChild=$null
      try { $observedChild=Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=$inheritChildPid" -ErrorAction Stop } catch {}
      $createdAt='unavailable'
      $parentId='unavailable'
      $image='unavailable'
      if($observedChild) {
        $createdAt=[string]$observedChild.CreationDate
        $parentId=[string]$observedChild.ParentProcessId
        $image=[string]$observedChild.ExecutablePath
      }
      try { Stop-Process -Id $inheritChildPid -Force -ErrorAction SilentlyContinue } catch {}
      $diagnostic="INHERITED_PIPE_DESCENDANT_STILL_RUNNING iteration=$repeat pid=$inheritChildPid parent=$parentId created=$createdAt image=$image"
      throw $diagnostic
    }
  }
  Write-Host 'PASS: three normal-parent exits cannot hang on inherited stdout/stderr handles; all descendants stopped.'

  # Nested descendant case: the direct child launches a grandchild before the
  # root exits. Cleanup must traverse the complete verified process tree.
  $nestedChildPidPath=(Join-Path $MelDir 'nested-child.pid').Replace("'","''")
  $nestedGrandchildPidPath=(Join-Path $MelDir 'nested-grandchild.pid').Replace("'","''")
  $childPowerShell=(Join-Path $PSHOME 'powershell.exe').Replace("'","''")
  $grandchildCommand='[Console]::Out.WriteLine("NESTED_GRANDCHILD_PIPE_HOLD");Start-Sleep -Seconds 30'
  $grandchildEncoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($grandchildCommand))
  $childCommand="`$grandchild=Start-Process -FilePath '$childPowerShell' -ArgumentList @('-NoProfile','-NonInteractive','-EncodedCommand','$grandchildEncoded') -PassThru -WindowStyle Hidden;[IO.File]::WriteAllText('$nestedGrandchildPidPath',[string]`$grandchild.Id);Start-Sleep -Seconds 30"
  $childEncoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($childCommand))
  $rootCommand="`$psi=New-Object Diagnostics.ProcessStartInfo;`$psi.FileName='$childPowerShell';`$psi.Arguments='-NoProfile -NonInteractive -EncodedCommand $childEncoded';`$psi.UseShellExecute=`$false;`$psi.CreateNoWindow=`$true;`$child=[Diagnostics.Process]::Start(`$psi);[IO.File]::WriteAllText('$nestedChildPidPath',[string]`$child.Id);Start-Sleep -Seconds 1;exit 0"
  $nestedPipeTimedOut=$false
  try { PcControl-SystemExec @{command=$rootCommand;timeout_ms=5000;require_success_exit=$true} | Out-Null }
  catch { if($_.Exception.Message -ne 'SYSTEM_EXEC_PIPE_DRAIN_TIMEOUT'){throw};$nestedPipeTimedOut=$true }
   # Successful drainage after terminating the job is also valid.
  if(-not (Test-Path -LiteralPath $nestedChildPidPath) -or -not (Test-Path -LiteralPath $nestedGrandchildPidPath)) {
    throw 'NESTED_DESCENDANT_PIDS_NOT_RECORDED'
  }
  $nestedPids=@(
    [int](Get-Content -LiteralPath $nestedChildPidPath -Raw),
    [int](Get-Content -LiteralPath $nestedGrandchildPidPath -Raw)
  )
  $nestedStopped=$false
  for($attempt=0;$attempt -lt 40;$attempt++) {
    $remaining=@($nestedPids | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })
    if($remaining.Count -eq 0){$nestedStopped=$true;break}
    Start-Sleep -Milliseconds 100
  }
  if(-not $nestedStopped) {
    foreach($pidValue in $nestedPids){try{Stop-Process -Id $pidValue -Force -ErrorAction SilentlyContinue}catch{}}
    throw ("NESTED_DESCENDANT_STILL_RUNNING pids=" + ($nestedPids -join ','))
  }
  Write-Host 'PASS: normal parent exit stops both child and grandchild while bounding inherited pipe drainage.'

  # Simulate PID reuse deterministically. The initial Win32_Process snapshot
  # contains two live descendants, one old PID and one future PID. On the
  # immediate re-check, PID 7200 has been reused by a process created after
  # the root exited. Only the original two live descendants may be stopped.
  $global:MelPidReuseRows = @(
    [pscustomobject]@{ProcessId=7100;ParentProcessId=7000;CreationDate=[DateTime]::SpecifyKind([DateTime]'2026-11-30T12:00:02',[DateTimeKind]::Utc)},
    [pscustomobject]@{ProcessId=7150;ParentProcessId=7100;CreationDate=[DateTime]::SpecifyKind([DateTime]'2026-11-30T12:00:03',[DateTimeKind]::Utc)},
    [pscustomobject]@{ProcessId=7200;ParentProcessId=7000;CreationDate=[DateTime]::SpecifyKind([DateTime]'2026-11-30T12:00:04',[DateTimeKind]::Utc)},
    [pscustomobject]@{ProcessId=7300;ParentProcessId=7000;CreationDate=[DateTime]::SpecifyKind([DateTime]'2026-11-30T11:59:59',[DateTimeKind]::Utc)},
    [pscustomobject]@{ProcessId=7400;ParentProcessId=7000;CreationDate=[DateTime]::SpecifyKind([DateTime]'2026-11-30T12:00:08',[DateTimeKind]::Utc)}
  )
  $global:MelPidReuseStopped = @()
  $global:MelPidReuseCurrent = @{
    7100=[DateTime]::SpecifyKind([DateTime]'2026-11-30T12:00:02',[DateTimeKind]::Utc)
    7150=[DateTime]::SpecifyKind([DateTime]'2026-11-30T12:00:03',[DateTimeKind]::Utc)
    7200=[DateTime]::SpecifyKind([DateTime]'2026-11-30T12:00:06',[DateTimeKind]::Utc)
  }
  function global:Get-CimInstance {
    [CmdletBinding()]
    param([string]$ClassName,[string]$Filter)
    if($Filter -match 'ProcessId=(\d+)') {
      $id=[int]$Matches[1]
      if($global:MelPidReuseCurrent.ContainsKey($id)) {
        return [pscustomobject]@{ProcessId=$id;ParentProcessId=7000;CreationDate=$global:MelPidReuseCurrent[$id]}
      }
      return $null
    }
    return $global:MelPidReuseRows
  }
  function global:Stop-Process {
    [CmdletBinding()]
    param([int]$Id,[switch]$Force)
    $global:MelPidReuseStopped += $Id
  }
  $reuseStart=[DateTime]::SpecifyKind([DateTime]'2026-11-30T12:00:00',[DateTimeKind]::Utc)
  $reuseExit=[DateTime]::SpecifyKind([DateTime]'2026-11-30T12:00:05',[DateTimeKind]::Utc)
  $reuseCandidates=Stop-PcControlProcessDescendants -RootProcessId 7000 -RootStartedAt $reuseStart -RootExitedAt $reuseExit
  if($reuseCandidates -ne 3){throw ('PID_REUSE_CANDIDATE_COUNT_WRONG:'+ $reuseCandidates)}
  if(($global:MelPidReuseStopped -join ',') -ne '7100,7150'){throw ('PID_REUSE_GUARD_FAILED:'+($global:MelPidReuseStopped -join ','))}

  Write-Host 'PASS: reused PIDs and out-of-lifetime processes are never terminated.'

  # Durable result journal recovery across PowerShell process restarts.
  # The first process writes a DPAPI-protected result. A new process simulates
  # network failure, verifies the journal remains, then a later new process
  # receives an acknowledgement and removes the journal.
  $journalPath=(Join-Path $MelDir 'restart-result.bin').Replace("'","''")
  $ackPath=(Join-Path $MelDir 'restart-result-ack.json').Replace("'","''")
  $journalFunctions=(@('Save-CommandResult','Flush-CommandResult','Submit-CommandResult') | ForEach-Object {
    $name=$_
    $node=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true)
    if($null -eq $node){throw ('MISSING_REAL_JOURNAL_HELPER:'+ $name)}
    $node.Extent.Text
  }) -join [Environment]::NewLine
  $resultBody=@{command_id='restart-fixture-001';ok=$true;result=@{outputs=@(@{action='system.info';fixture=$true})}}
  . ([ScriptBlock]::Create($journalFunctions))
  $script:ResultJournal=$journalPath
  Save-CommandResult $resultBody
  if(-not (Test-Path -LiteralPath $journalPath)){throw 'RESULT_JOURNAL_NOT_CREATED'}
  $duplicateRejected=$false
  try { Save-CommandResult @{command_id='overwrite-attempt'} }
  catch { if($_.Exception.Message -eq 'COMPUTER_RESULT_PENDING_ALREADY'){$duplicateRejected=$true}else{throw} }
  if(-not $duplicateRejected){throw 'PENDING_RESULT_OVERWRITE_NOT_BLOCKED'}

  $childPrefix=@'
param([string]$Mode,[string]$Journal,[string]$Ack)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security -ErrorAction Stop
$script:ResultJournal=$Journal
$global:FixtureMode=$Mode
$global:FixtureAck=$Ack
function Invoke-MelJson {
  param([string]$Path,[string]$Method,$Body)
  if($global:FixtureMode -eq 'Fail'){throw 'FIXTURE_NETWORK_UNAVAILABLE'}
  $Body | ConvertTo-Json -Depth 12 -Compress | Set-Content -Encoding UTF8 -LiteralPath $global:FixtureAck
  return @{ok=$true}
}
'@
  $childSuffix=@'
$flushed=Flush-CommandResult
if($Mode -eq 'Fail') {
  if($flushed -or -not (Test-Path -LiteralPath $Journal)){throw 'FAILED_DELIVERY_DID_NOT_PRESERVE_RESULT'}
  exit 0
}
if(-not $flushed -or (Test-Path -LiteralPath $Journal) -or -not (Test-Path -LiteralPath $Ack)) {
  throw 'RESTARTED_RESULT_ACK_DID_NOT_CLEAR_JOURNAL'
}
exit 0
'@
  $childTemplate=$childPrefix+[Environment]::NewLine+$journalFunctions+[Environment]::NewLine+$childSuffix
  $childScript=Join-Path $MelDir 'journal-recovery-child.ps1'
  Set-Content -Encoding UTF8 -LiteralPath $childScript -Value $childTemplate
  $childPowerShell=(Join-Path $PSHOME 'powershell.exe')
  foreach($mode in @('Fail','Success')) {
    $psi=New-Object Diagnostics.ProcessStartInfo
    $psi.FileName=$childPowerShell
    $psi.Arguments='-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "'+$childScript+'" -Mode '+$mode+' -Journal "'+$journalPath+'" -Ack "'+$ackPath+'"'
    $psi.UseShellExecute=$false
    $psi.CreateNoWindow=$true
    $psi.RedirectStandardOutput=$true
    $psi.RedirectStandardError=$true
    $child=$null
    try {
      $child=[Diagnostics.Process]::Start($psi)
      if($null -eq $child){throw 'RESULT_JOURNAL_RESTART_CHILD_NOT_STARTED'}
      $outTask=$child.StandardOutput.ReadToEndAsync()
      $errTask=$child.StandardError.ReadToEndAsync()
      if(-not $child.WaitForExit(30000)){throw "RESULT_JOURNAL_RESTART_CHILD_TIMEOUT mode=$mode"}
      if(-not [Threading.Tasks.Task]::WaitAll([Threading.Tasks.Task[]]@($outTask,$errTask),5000)){throw "RESULT_JOURNAL_RESTART_PIPE_TIMEOUT mode=$mode"}
      $childOut=$outTask.GetAwaiter().GetResult()
      $childErr=$errTask.GetAwaiter().GetResult()
      if($child.ExitCode -ne 0){throw ("RESULT_JOURNAL_RESTART_CHILD_FAILED mode=$mode code=$($child.ExitCode) out=$childOut err=$childErr")}
    } finally {
      if($null -ne $child){
        try { if(-not $child.HasExited){$child.Kill();[void]$child.WaitForExit(3000)} } finally { $child.Dispose() }
      }
    }
    if($mode -eq 'Fail' -and -not (Test-Path -LiteralPath $journalPath)){throw 'RESULT_JOURNAL_LOST_ON_NETWORK_FAILURE'}
  }
  $acked=Get-Content -Raw -Encoding UTF8 -LiteralPath $ackPath | ConvertFrom-Json
  if($acked.command_id -cne 'restart-fixture-001' -or $acked.ok -ne $true){throw 'RESTARTED_RESULT_ACK_CONTENT_MISMATCH'}
  Write-Host 'PASS: DPAPI result journal survives process restart and network failure, then is acknowledged exactly once without overwrite.'
} finally {
  if(Test-Path -LiteralPath $MelDir){Remove-Item -LiteralPath $MelDir -Recurse -Force}
}
