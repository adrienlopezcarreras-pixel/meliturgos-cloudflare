param([Parameter(Mandatory=$true)][string]$FixtureExecutable)
$ErrorActionPreference='Stop'
# Explicit hosted-Windows guard: never create accounts or launch this fixture
# on the owner's physical machine, including a self-hosted runner.
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:RUNNER_OS -cne 'Windows') {
  throw 'MAX3_NATIVE_STORAGE_HOSTED_RUNNER_REQUIRED'
}
$base=Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::CommonApplicationData)) ('max3-native-storage-fixture-'+[Guid]::NewGuid().ToString('N'))
$work=Join-Path $base 'work'
$exe=Join-Path $base 'StorageFixture.exe'
$lab=$null;$foreign=$null;$worker=$null
$labPassword=ConvertTo-SecureString ('Fx9!'+[Guid]::NewGuid().ToString('N')+[Guid]::NewGuid().ToString('N')) -AsPlainText -Force
$foreignPassword=ConvertTo-SecureString ('Fx9!'+[Guid]::NewGuid().ToString('N')+[Guid]::NewGuid().ToString('N')) -AsPlainText -Force
$workerPassword=ConvertTo-SecureString ('Fx9!'+[Guid]::NewGuid().ToString('N')+[Guid]::NewGuid().ToString('N')) -AsPlainText -Force
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
try { $runner=$identity.User } finally { $identity.Dispose() }
$system=[Security.Principal.SecurityIdentifier]::new([Security.Principal.WellKnownSidType]::LocalSystemSid,$null)
$inherit=[Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit
function New-StorageFixtureAcl([bool]$isWork) {
  $acl=[Security.AccessControl.DirectorySecurity]::new()
  $acl.SetOwner($runner);$acl.SetAccessRuleProtection($true,$false)
  foreach ($sid in @($runner,$system,$lab.SID,$foreign.SID,$worker.SID)) {
    $rights=[Security.AccessControl.FileSystemRights]::ReadAndExecute
    if ($sid.Equals($runner) -or $sid.Equals($system) -or ($isWork -and $sid.Equals($lab.SID))) {
      $rights=[Security.AccessControl.FileSystemRights]::FullControl
    }
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,$rights,$inherit,
      [Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow))
  }
  return $acl
}
function Invoke-AdmissionProbe($account,[Security.SecureString]$password,[string]$decision) {
  $psi=[Diagnostics.ProcessStartInfo]::new()
  $psi.FileName=(Join-Path $base 'node.exe')
  $publicRecord=if($decision -ceq 'engine') {'native-actual-engine-public.json'} else {'native-admission-public.json'}
  $psi.Arguments=('"'+(Join-Path $base 'tests/windows/companion-native-admission-worker.mjs')+'" "'+(Join-Path $work $publicRecord)+'" '+$decision)
  $psi.UserName=$account.Name;$psi.Domain=$env:COMPUTERNAME;$psi.Password=$password;$psi.LoadUserProfile=$true
  $psi.WorkingDirectory=$base;$psi.UseShellExecute=$false;$psi.CreateNoWindow=$true
  $psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true
  $probe=$null
  try {
    $profileClock=[Diagnostics.Stopwatch]::StartNew()
    $probe=[Diagnostics.Process]::Start($psi)
    Write-Output ('MAX3_NATIVE_ADMISSION_PROFILE_START_MS '+$decision+' '+$profileClock.ElapsedMilliseconds)
    $outTask=$probe.StandardOutput.ReadToEndAsync();$errTask=$probe.StandardError.ReadToEndAsync()
    $peerTimeout=if($decision -ceq 'engine'){220000}else{12000}
    if (-not $probe.WaitForExit($peerTimeout)) { $probe.Kill();$probe.WaitForExit();throw 'MAX3_NATIVE_ADMISSION_PEER_TIMEOUT' }
    $stdout=$outTask.GetAwaiter().GetResult();$stderr=$errTask.GetAwaiter().GetResult()
    $marker=if ($decision -ceq 'admitted') {'MAX3_NATIVE_ADMISSION_REAL_WORKER_OK'} elseif($decision -ceq 'engine'){'MAX3_NATIVE_ACTUAL_ENGINE_WORKER_RECEIPT_OK'} else {'MAX3_NATIVE_ADMISSION_PEER_REFUSED'}
    if ($probe.ExitCode -ne 0 -or $stdout -notmatch ('(?m)^'+$marker+'\s*$')) {
      throw ('MAX3_NATIVE_ADMISSION_PEER_FAILED '+$decision+' '+$stderr.Substring(0,[Math]::Min(1200,$stderr.Length)))
    }
    if ($decision -ceq 'admitted') {
      if ($stdout -notmatch '(?m)^MAX3_NATIVE_CROSS_ACCOUNT_HTTP_RECEIPT_OK\s*$') {throw 'MAX3_NATIVE_COMMAND_RECEIPT_MISSING'}
      Write-Output 'MAX3_NATIVE_CROSS_ACCOUNT_HTTP_RECEIPT_OK'
      if ($stdout -notmatch '(?m)^MAX3_NATIVE_CROSS_ACCOUNT_PERSISTENT_COMMAND_DB_OK\s*$') {throw 'MAX3_NATIVE_COMMAND_DB_RESTART_MISSING'}
      Write-Output 'MAX3_NATIVE_CROSS_ACCOUNT_PERSISTENT_COMMAND_DB_OK'
      if ($stdout -notmatch '(?m)^MAX3_NATIVE_CROSS_ACCOUNT_OWNER_APPROVAL_OK\s*$') {throw 'MAX3_NATIVE_OWNER_APPROVAL_MISSING'}
      Write-Output 'MAX3_NATIVE_CROSS_ACCOUNT_OWNER_APPROVAL_OK'
      if ($stdout -notmatch '(?m)^MAX3_NATIVE_WORKER_DATABASE_RECEIPT_OK\s*$') {throw 'MAX3_NATIVE_WORKER_DATABASE_RECEIPT_MISSING'}
      Write-Output 'MAX3_NATIVE_WORKER_DATABASE_RECEIPT_OK'
      if ($stdout -notmatch '(?m)^MAX3_NATIVE_SIGNED_TELEMETRY_REFRESH_OK\s*$') {throw 'MAX3_NATIVE_SIGNED_TELEMETRY_REFRESH_MISSING'}
      Write-Output 'MAX3_NATIVE_SIGNED_TELEMETRY_REFRESH_OK'
    }
    Write-Output $marker
  } finally { if ($null -ne $probe) {if (-not $probe.HasExited) {$probe.Kill();$probe.WaitForExit()};$probe.Dispose()} }
}
# Three separate standard-account processes perform an actual RSA-OAEP /
# DPAPI enrollment. Only public records/ciphertexts pass through the runner.
function Invoke-CommandEnrollmentPhase([string]$phase,$account,[Security.SecureString]$password,[string]$runId,[string]$marker) {
  $psi=[Diagnostics.ProcessStartInfo]::new()
  $psi.FileName=Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\powershell.exe'
  $psi.Arguments=('-NoLogo -NoProfile -NonInteractive -File "{0}" -Phase {1} -LabSid {2} -WorkerSid {3} -ProductionSid {4} -RunId {5}' -f
    (Join-Path $base 'companion-command-enrollment-fixture.ps1'),$phase,$lab.SID.Value,$worker.SID.Value,$foreign.SID.Value,$runId)
  $psi.UserName=$account.Name;$psi.Domain=$env:COMPUTERNAME;$psi.Password=$password;$psi.LoadUserProfile=$true
  $psi.WorkingDirectory=$base;$psi.UseShellExecute=$false;$psi.CreateNoWindow=$true
  $psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true
  $child=$null
  try{
    $child=[Diagnostics.Process]::Start($psi)
    $outTask=$child.StandardOutput.ReadToEndAsync();$errTask=$child.StandardError.ReadToEndAsync()
    if(!$child.WaitForExit(60000)){$child.Kill();$child.WaitForExit();throw 'MAX3_NATIVE_ENROLLMENT_PHASE_TIMEOUT'}
    $output=$outTask.GetAwaiter().GetResult();$errorText=$errTask.GetAwaiter().GetResult()
    if($child.ExitCode -ne 0){throw ('MAX3_NATIVE_ENROLLMENT_PHASE_FAILED '+$phase+' '+$errorText.Substring(0,[Math]::Min(1500,$errorText.Length)))}
    $record=ConvertFrom-Json -InputObject $output -ErrorAction Stop
    if($record.marker -cne $marker){throw 'MAX3_NATIVE_ENROLLMENT_PHASE_MARKER_MISSING'}
    return $record
  }finally{if($null -ne $child){if(!$child.HasExited){$child.Kill();$child.WaitForExit()};$child.Dispose()}}
}
function Invoke-OfflineRecoveryFixture {
  foreach($relative in @('scripts/max3-lab-journal-recovery.mjs','scripts/recover-max3-lab-failed-journal.ps1',
      'tests/windows/max3-lab-journal-recovery-fixture.mjs','tests/windows/max3-lab-journal-recovery-fixture.ps1')){
    [IO.File]::Copy((Resolve-Path -LiteralPath $relative).ProviderPath,(Join-Path $base ([IO.Path]::GetFileName($relative))),$false)
  }
  $psi=[Diagnostics.ProcessStartInfo]::new()
  $psi.FileName=Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\powershell.exe'
  $psi.Arguments=('-NoLogo -NoProfile -NonInteractive -File "{0}" -LabSid {1} -WorkerSid {2} -ProductionSid {3}' -f
    (Join-Path $base 'max3-lab-journal-recovery-fixture.ps1'),$lab.SID.Value,$worker.SID.Value,$foreign.SID.Value)
  $psi.UserName=$lab.Name;$psi.Domain=$env:COMPUTERNAME;$psi.Password=$labPassword;$psi.LoadUserProfile=$true
  $psi.WorkingDirectory=$base;$psi.UseShellExecute=$false;$psi.CreateNoWindow=$true
  $psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true
  $child=$null
  try{
    $child=[Diagnostics.Process]::Start($psi)
    $outTask=$child.StandardOutput.ReadToEndAsync();$errTask=$child.StandardError.ReadToEndAsync()
    if(!$child.WaitForExit(90000)){$child.Kill();$child.WaitForExit();throw 'MAX3_LAB_OFFLINE_RECOVERY_FIXTURE_TIMEOUT'}
    $output=$outTask.GetAwaiter().GetResult();$errorText=$errTask.GetAwaiter().GetResult()
    if($child.ExitCode -ne 0 -or $output -notmatch '(?m)^MAX3_LAB_OFFLINE_RECOVERY_FIXTURE_OK\s*$'){
      throw ('MAX3_LAB_OFFLINE_RECOVERY_FIXTURE_FAILED '+$errorText.Substring(0,[Math]::Min(1500,$errorText.Length)))
    }
    Write-Output 'MAX3_LAB_OFFLINE_RECOVERY_FIXTURE_OK'
  }finally{if($null -ne $child){if(!$child.HasExited){$child.Kill();$child.WaitForExit()};$child.Dispose()}}
}
function Invoke-CommandEnrollmentFixture {
  foreach($relative in @('scripts/max3-lab-command-auth.ps1','scripts/max3-lab-command-enrollment.ps1','scripts/max3-lab-credential-store.cs',
      'tests/windows/companion-command-enrollment-fixture.ps1')){
    [IO.File]::Copy((Resolve-Path -LiteralPath $relative).ProviderPath,(Join-Path $base ([IO.Path]::GetFileName($relative))),$false)
  }
  $runId=[Guid]::NewGuid().ToString('N')
  $invite=Invoke-CommandEnrollmentPhase 'Invite' $worker $workerPassword $runId 'MAX3_NATIVE_ENROLLMENT_INVITE_OK'
  Write-Output 'MAX3_NATIVE_ENROLLMENT_INVITE_OK'
  $handoff=Join-Path $base 'enrollment-record.json'
  [IO.File]::WriteAllText($handoff,(ConvertTo-Json -InputObject $invite -Compress),[Text.UTF8Encoding]::new($false))
  $envelope=Invoke-CommandEnrollmentPhase 'Lab' $lab $labPassword $runId 'MAX3_NATIVE_ENROLLMENT_LAB_OK'
  if($envelope.invite_pin -cne $invite.invite_pin){throw 'MAX3_NATIVE_ENROLLMENT_INVITE_CHANGED'}
  Write-Output 'MAX3_NATIVE_ENROLLMENT_LAB_OK'
  [IO.File]::WriteAllText($handoff,(ConvertTo-Json -InputObject $envelope -Compress),[Text.UTF8Encoding]::new($false))
  $receipt=Invoke-CommandEnrollmentPhase 'Worker' $worker $workerPassword $runId 'MAX3_NATIVE_ENROLLMENT_CROSS_ACCOUNT_OK'
  if($receipt.transport_pin -cne $envelope.transport_pin){throw 'MAX3_NATIVE_ENROLLMENT_PIN_MISMATCH'}
  Write-Output 'MAX3_NATIVE_ENROLLMENT_CROSS_ACCOUNT_OK'
}
function Invoke-StorageFixture([string]$phase,$account,[Security.SecureString]$password,[string]$marker) {
  $psi=[Diagnostics.ProcessStartInfo]::new()
  $psi.FileName=$exe
  $psi.Arguments=('--native-storage-account {0} "{1}" {2} {3}' -f $phase,$work,$lab.SID.Value,$foreign.SID.Value)
  if ($phase -ceq 'child-job') {$psi.Arguments+=' '+$worker.SID.Value}
  if ($psi.Arguments.Length -gt 700) { throw 'MAX3_NATIVE_STORAGE_ARGUMENT_LENGTH' }
  $psi.UserName=$account.Name;$psi.Domain=$env:COMPUTERNAME;$psi.Password=$password;$psi.LoadUserProfile=$true
  $psi.WorkingDirectory=$base;$psi.UseShellExecute=$false;$psi.CreateNoWindow=$true
  $psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true
  $process=$null
  try {
    $process=[Diagnostics.Process]::Start($psi)
    $outTask=$process.StandardOutput.ReadToEndAsync();$errTask=$process.StandardError.ReadToEndAsync()
    # The child-job phase includes a cold Windows PowerShell launch (45s)
    # as well as native descendant start/termination checks. Other phases
    # retain their original bounds.
    $timeout=30000
    if ($phase -ceq 'child-job') {
      $timeout=210000
      $clock=[Diagnostics.Stopwatch]::StartNew()
      while (-not [IO.File]::Exists((Join-Path $work 'native-admission-public.json')) -and -not $process.HasExited -and $clock.ElapsedMilliseconds -lt 100000) {
        Start-Sleep -Milliseconds 100
      }
      if (-not [IO.File]::Exists((Join-Path $work 'native-admission-public.json'))) {
        if ($process.HasExited) {
          $nativeError=$errTask.GetAwaiter().GetResult()
          Write-Output ('MAX3_NATIVE_ADMISSION_SUPERVISOR_ERROR '+$nativeError.Substring(0,[Math]::Min(1500,$nativeError.Length)))
          $nativeOut=$outTask.GetAwaiter().GetResult()
          foreach ($m in [Regex]::Matches($nativeOut,'(?m)^(?:MAX3_NATIVE_[A-Z0-9_]+|COMPANION_LAB_[A-Z0-9_]+)\s*$')) { Write-Output $m.Value.Trim() }
        }
        throw 'MAX3_NATIVE_ADMISSION_READY_MISSING'
      }
      $peerClock=[Diagnostics.Stopwatch]::StartNew()
      Invoke-AdmissionProbe $foreign $foreignPassword 'refused'
      if ($process.HasExited) {
        $nativeError=$errTask.GetAwaiter().GetResult()
        Write-Output ('MAX3_NATIVE_ADMISSION_SUPERVISOR_ERROR '+$nativeError.Substring(0,[Math]::Min(1500,$nativeError.Length)))
        throw 'MAX3_NATIVE_ADMISSION_FIXTURE_EXITED_BEFORE_WORKER'
      }
      try { Invoke-AdmissionProbe $worker $workerPassword 'admitted' } catch {
        if ($process.WaitForExit(1000)) {
          $nativeError=$errTask.GetAwaiter().GetResult()
          Write-Output ('MAX3_NATIVE_ADMISSION_SUPERVISOR_ERROR '+$nativeError.Substring(0,[Math]::Min(1500,$nativeError.Length)))
        }
        throw
      }
      Write-Output ('MAX3_NATIVE_ADMISSION_PEERS_ELAPSED_MS '+$peerClock.ElapsedMilliseconds)
      if ($process.HasExited) { throw 'MAX3_NATIVE_ADMISSION_FIXTURE_EXITED_BEFORE_RECEIPT' }
      [IO.File]::WriteAllText((Join-Path $work 'native-admission-worker-done.txt'),'worker-verified-by-hosted-runner')
      # Warm the already qualified worker identity before the native engine
      # starts its fixed readiness window; worker waits for the public CNG record.
      try { Invoke-AdmissionProbe $worker $workerPassword 'engine' } catch {
        if ($process.WaitForExit(5000)) {
          $nativeError=$errTask.GetAwaiter().GetResult()
          $nativeOut=$outTask.GetAwaiter().GetResult()
          foreach($m in [Regex]::Matches($nativeOut,'(?m)^(?:MAX3_NATIVE_[A-Z0-9_]+|COMPANION_LAB_[A-Z0-9_]+)\s*$')){Write-Output $m.Value.Trim()}
          Write-Output ('MAX3_NATIVE_ACTUAL_ENGINE_SUPERVISOR_ERROR '+$nativeError.Substring(0,[Math]::Min(1500,$nativeError.Length)))
        }
        throw
      }
    }
    if (-not $process.WaitForExit($timeout)) { $process.Kill();$process.WaitForExit();throw ('MAX3_NATIVE_STORAGE_PROCESS_TIMEOUT '+$phase) }
    $stdout=$outTask.GetAwaiter().GetResult();$stderr=$errTask.GetAwaiter().GetResult()
    if ($process.ExitCode -ne 0 -or $stdout -notmatch ('(?m)^'+[Regex]::Escape($marker)+'\s*$')) {
      # Print only fixed fixture markers, not credentials or arbitrary
      # stdout, so a failed run identifies the last proven milestone.
      $markers=[Regex]::Matches($stdout,'(?m)^(?:MAX3_NATIVE_[A-Z0-9_]+|COMPANION_LAB_[A-Z0-9_]+)\s*$')
      foreach ($m in $markers) { Write-Output $m.Value.Trim() }
      throw ('MAX3_NATIVE_STORAGE_CHILD_FAILED '+$phase+' '+$stderr.Substring(0,[Math]::Min(1500,$stderr.Length)))
    }
    if ($phase -ceq 'child-job') {
      foreach ($required in @('COMPANION_LAB_IMAGE_LEASE_FIXTURE_OK','MAX3_NATIVE_CHILD_IMPERSONATION_REFUSED','MAX3_NATIVE_STORAGE_IMPERSONATED_ADMISSION_REFUSED','MAX3_NATIVE_CHILD_PROFILE_ENVIRONMENT_OK','MAX3_NATIVE_CHILD_WORKING_DIRECTORY_LEASE_OK','MAX3_NATIVE_POWERSHELL51_CONTEXT_OK','MAX3_NATIVE_ENGINE_ADMISSION_LIFETIME_OK','MAX3_NATIVE_ADMISSION_PIPE_CRYPTO_OK','MAX3_NATIVE_SUPERVISOR_EXIT_CONFIRMED_OK','MAX3_NATIVE_SUPERVISOR_DEADLINE_OK','MAX3_NATIVE_CHILD_STOP_CONFIRMED_OK','MAX3_NATIVE_SUPERVISOR_EXCLUSIVE_LEASE_OK','MAX3_NATIVE_POWERSHELL_ENGINE_LEASE_OK','MAX3_NATIVE_POWERSHELL_TRANSPORT_LEASE_OK','MAX3_NATIVE_POWERSHELL_BOOTSTRAP_LEASE_OK','MAX3_NATIVE_ACTUAL_ENGINE_PREFLIGHT_OK','MAX3_NATIVE_ACTUAL_ENGINE_RUN_ONCE_REFUSALS_OK','MAX3_NATIVE_ACTUAL_ENGINE_SYNTHETIC_MODEL_RECEIPT_OK','MAX3_NATIVE_JOB_DIRECTORY_LIFETIME_OK','MAX3_NATIVE_POWERSHELL_GENERIC_ENTRY_REFUSED','COMPANION_LAB_CHILD_JOB_FIXTURE_OK')) {
        if ($stdout -notmatch ('(?m)^'+[Regex]::Escape($required)+'\s*$')) { throw ('MAX3_NATIVE_CHILD_MARKER_MISSING '+$required) }
        Write-Output $required
      }
    }
    if ($phase -ceq 'create' -or $phase -ceq 'recheck') {
      if ($stdout -notmatch '(?m)^MAX3_NATIVE_STORAGE_NONADMIN_ADMISSION_OK\s*$') { throw 'MAX3_NATIVE_STORAGE_NONADMIN_ADMISSION_MISSING' }
      Write-Output 'MAX3_NATIVE_STORAGE_NONADMIN_ADMISSION_OK'
      if ($stdout -notmatch '(?m)^MAX3_NATIVE_STORAGE_HANDLE_DACL_OK\s*$') { throw 'MAX3_NATIVE_STORAGE_HANDLE_DACL_MISSING' }
      Write-Output 'MAX3_NATIVE_STORAGE_HANDLE_DACL_OK'
    }
    if ($phase -ceq 'child-job') { Invoke-AdmissionProbe $worker $workerPassword 'refused' }
    Write-Output $marker
  } finally {
    if ($null -ne $process) {
      if (-not $process.HasExited) { $process.Kill();$process.WaitForExit() }
      $process.Dispose()
    }
  }
}
try {
  $lab=New-LocalUser -Name ('m3ls'+[Guid]::NewGuid().ToString('N').Substring(0,12)) -Password $labPassword -Description 'Disposable hosted MAX3 lab storage identity'
  $foreign=New-LocalUser -Name ('m3fs'+[Guid]::NewGuid().ToString('N').Substring(0,12)) -Password $foreignPassword -Description 'Disposable hosted MAX3 foreign storage identity'
  $worker=New-LocalUser -Name ('m3ws'+[Guid]::NewGuid().ToString('N').Substring(0,12)) -Password $workerPassword -Description 'Disposable hosted MAX3 admission worker identity'
  if ($worker.SID.Equals($lab.SID) -or $worker.SID.Equals($foreign.SID) -or $worker.SID.Equals($runner) -or $lab.SID.Equals($foreign.SID) -or $runner.Equals($lab.SID) -or $runner.Equals($foreign.SID)) { throw 'MAX3_NATIVE_STORAGE_IDENTITIES_NOT_DISTINCT' }
  $null=[IO.Directory]::CreateDirectory($base,(New-StorageFixtureAcl $false))
  $null=[IO.Directory]::CreateDirectory($work,(New-StorageFixtureAcl $true))
  [IO.File]::Copy((Resolve-Path -LiteralPath $FixtureExecutable).Path,$exe,$false)
  [IO.File]::WriteAllText((Join-Path $work 'positive-control.txt'),'native-storage-fixture')
  $nodePath=(& node -p 'process.execPath' | Select-Object -Last 1)
  if ($LASTEXITCODE -ne 0 -or -not $nodePath -or -not [IO.File]::Exists($nodePath)) {throw 'MAX3_NATIVE_ADMISSION_NODE_PATH_INVALID'}
  [IO.File]::Copy([string]$nodePath,(Join-Path $base 'node.exe'),$false)
  Write-Output 'MAX3_NATIVE_ADMISSION_NODE_STAGED' 
  $modules=@(& node tests/windows/companion-admission-files.mjs)
  if ($LASTEXITCODE -ne 0 -or $modules -cnotcontains 'tests/max3-command-fixture.mjs' -or
      $modules -cnotcontains 'scripts/max3-native-supervisor-admission.mjs') {throw 'MAX3_NATIVE_FIXTURE_GRAPH_INVALID'}
  foreach ($relative in $modules) {
    if ($relative -cnotmatch '^(src|scripts|tests)/[a-zA-Z0-9_./-]+\.m?js$' -or $relative.Contains('..')) {
      throw 'MAX3_NATIVE_FIXTURE_PATH_INVALID'
    }
    $destination=Join-Path $base ($relative.Replace('/',[IO.Path]::DirectorySeparatorChar))
    $null=[IO.Directory]::CreateDirectory((Split-Path -Parent $destination))
    $source=(Resolve-Path -LiteralPath $relative).ProviderPath
    [IO.File]::Copy([string]$source,[string]$destination,$false)
  }
  [IO.File]::WriteAllText((Join-Path $base 'package.json'),'{"type":"module"}')
  Write-Output 'MAX3_NATIVE_ADMISSION_JS_STAGED'
  $actualEngine=Join-Path $base 'engine-preflight'
  $null=[IO.Directory]::CreateDirectory($actualEngine)
  foreach ($relative in @('assets/MEL-Computer-Companion.ps1','scripts/max3-lab-command-auth.ps1','scripts/max3-lab-command-http.ps1')) {
    $source=(Resolve-Path -LiteralPath $relative).ProviderPath
    [IO.File]::Copy($source,(Join-Path $actualEngine ([IO.Path]::GetFileName($relative))),$false)
  }

  $privilegedOutput=& $exe --native-storage-privileged-check $runner.Value $lab.SID.Value $work
  if ($LASTEXITCODE -ne 0 -or ($privilegedOutput -join "`n") -notmatch '(?m)^MAX3_NATIVE_CHILD_PRIVILEGED_TOKEN_REFUSED\s*$') {
    throw 'MAX3_NATIVE_CHILD_PRIVILEGED_TOKEN_NOT_REFUSED'
  }
  Write-Output 'MAX3_NATIVE_CHILD_PRIVILEGED_TOKEN_REFUSED'
  if (($privilegedOutput -join "`n") -notmatch '(?m)^MAX3_NATIVE_STORAGE_PRIVILEGED_ADMISSION_REFUSED\s*$') {
    throw 'MAX3_NATIVE_STORAGE_PRIVILEGED_ADMISSION_MISSING'
  }
  Write-Output 'MAX3_NATIVE_STORAGE_PRIVILEGED_ADMISSION_REFUSED'
  & node --test tests/max3-lab-journal-recovery.test.mjs
  if($LASTEXITCODE -ne 0){throw 'MAX3_LAB_OFFLINE_RECOVERY_EVIDENCE_TEST_FAILED'}
  Invoke-OfflineRecoveryFixture
  Invoke-CommandEnrollmentFixture
  Invoke-StorageFixture 'child-job' $lab $labPassword 'MAX3_NATIVE_CHILD_NONADMIN_DESCENDANTS_OK'
  Invoke-StorageFixture 'create' $lab $labPassword 'MAX3_NATIVE_STORAGE_LAB_ACCOUNT_OK'
  Invoke-StorageFixture 'foreign' $foreign $foreignPassword 'MAX3_NATIVE_STORAGE_FOREIGN_ACCOUNT_REFUSED'
  Invoke-StorageFixture 'recheck' $lab $labPassword 'MAX3_NATIVE_STORAGE_LAB_RECHECK_OK'
} catch {
  Write-Output ('MAX3_NATIVE_STORAGE_PRIMARY_FAILURE: '+$_.Exception.Message)
  throw
} finally {
  # Only the actual owner removes its private tree; no takeown or ACL bypass.
  try {
    if ($null -ne $lab -and $null -ne $foreign -and $null -ne $worker -and [IO.File]::Exists($exe) -and [IO.Directory]::Exists((Join-Path $work 'MEL-Max3-Lab')) -and [IO.File]::Exists((Join-Path $work 'positive-control.txt'))) {
      Invoke-StorageFixture 'cleanup' $lab $labPassword 'MAX3_NATIVE_STORAGE_ACCOUNT_CLEANUP_OK'
    }
  } finally {
    try {
      try {
        if ($null -ne $worker) { Remove-LocalUser -SID $worker.SID -ErrorAction Stop }
      } finally {
        if ($null -ne $lab) { Remove-LocalUser -SID $lab.SID -ErrorAction Stop }
      }
    } finally {
      try {
        if ($null -ne $foreign) { Remove-LocalUser -SID $foreign.SID -ErrorAction Stop }
      } finally {
        try {
          if ([IO.Directory]::Exists($base)) { Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction Stop }
        } finally { $labPassword.Dispose();$foreignPassword.Dispose();$workerPassword.Dispose() }
      }
    }
  }
}
Write-Output 'MAX3_NATIVE_STORAGE_TWO_NONADMIN_ACCOUNTS_OK'
