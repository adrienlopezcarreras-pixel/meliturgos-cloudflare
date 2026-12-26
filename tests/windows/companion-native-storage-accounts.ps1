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
$lab=$null;$foreign=$null
$labPassword=ConvertTo-SecureString ('Fx9!'+[Guid]::NewGuid().ToString('N')+[Guid]::NewGuid().ToString('N')) -AsPlainText -Force
$foreignPassword=ConvertTo-SecureString ('Fx9!'+[Guid]::NewGuid().ToString('N')+[Guid]::NewGuid().ToString('N')) -AsPlainText -Force
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
try { $runner=$identity.User } finally { $identity.Dispose() }
$system=[Security.Principal.SecurityIdentifier]::new([Security.Principal.WellKnownSidType]::LocalSystemSid,$null)
$inherit=[Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit
function New-StorageFixtureAcl([bool]$isWork) {
  $acl=[Security.AccessControl.DirectorySecurity]::new()
  $acl.SetOwner($runner);$acl.SetAccessRuleProtection($true,$false)
  foreach ($sid in @($runner,$system,$lab.SID,$foreign.SID)) {
    $rights=[Security.AccessControl.FileSystemRights]::ReadAndExecute
    if ($sid.Equals($runner) -or $sid.Equals($system) -or ($isWork -and $sid.Equals($lab.SID))) {
      $rights=[Security.AccessControl.FileSystemRights]::FullControl
    }
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,$rights,$inherit,
      [Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow))
  }
  return $acl
}
function Invoke-StorageFixture([string]$phase,$account,[Security.SecureString]$password,[string]$marker) {
  $psi=[Diagnostics.ProcessStartInfo]::new()
  $psi.FileName=$exe
  $psi.Arguments=('--native-storage-account {0} "{1}" {2} {3}' -f $phase,$work,$lab.SID.Value,$foreign.SID.Value)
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
    if ($phase -ceq 'child-job') { $timeout=120000 }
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
      foreach ($required in @('COMPANION_LAB_IMAGE_LEASE_FIXTURE_OK','MAX3_NATIVE_CHILD_IMPERSONATION_REFUSED','MAX3_NATIVE_STORAGE_IMPERSONATED_ADMISSION_REFUSED','MAX3_NATIVE_CHILD_PROFILE_ENVIRONMENT_OK','MAX3_NATIVE_CHILD_WORKING_DIRECTORY_LEASE_OK','MAX3_NATIVE_POWERSHELL51_CONTEXT_OK','MAX3_NATIVE_ENGINE_ADMISSION_LIFETIME_OK','MAX3_NATIVE_ADMISSION_PIPE_CRYPTO_OK','MAX3_NATIVE_CHILD_STOP_CONFIRMED_OK','MAX3_NATIVE_SUPERVISOR_EXCLUSIVE_LEASE_OK','MAX3_NATIVE_POWERSHELL_ENGINE_LEASE_OK','MAX3_NATIVE_JOB_DIRECTORY_LIFETIME_OK','MAX3_NATIVE_POWERSHELL_GENERIC_ENTRY_REFUSED','COMPANION_LAB_CHILD_JOB_FIXTURE_OK')) {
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
  if ($lab.SID.Equals($foreign.SID) -or $runner.Equals($lab.SID) -or $runner.Equals($foreign.SID)) { throw 'MAX3_NATIVE_STORAGE_IDENTITIES_NOT_DISTINCT' }
  $null=[IO.Directory]::CreateDirectory($base,(New-StorageFixtureAcl $false))
  $null=[IO.Directory]::CreateDirectory($work,(New-StorageFixtureAcl $true))
  [IO.File]::Copy((Resolve-Path -LiteralPath $FixtureExecutable).Path,$exe,$false)
  [IO.File]::WriteAllText((Join-Path $work 'positive-control.txt'),'native-storage-fixture')
  $privilegedOutput=& $exe --native-storage-privileged-check $runner.Value $lab.SID.Value $work
  if ($LASTEXITCODE -ne 0 -or ($privilegedOutput -join "`n") -notmatch '(?m)^MAX3_NATIVE_CHILD_PRIVILEGED_TOKEN_REFUSED\s*$') {
    throw 'MAX3_NATIVE_CHILD_PRIVILEGED_TOKEN_NOT_REFUSED'
  }
  Write-Output 'MAX3_NATIVE_CHILD_PRIVILEGED_TOKEN_REFUSED'
  if (($privilegedOutput -join "`n") -notmatch '(?m)^MAX3_NATIVE_STORAGE_PRIVILEGED_ADMISSION_REFUSED\s*$') {
    throw 'MAX3_NATIVE_STORAGE_PRIVILEGED_ADMISSION_MISSING'
  }
  Write-Output 'MAX3_NATIVE_STORAGE_PRIVILEGED_ADMISSION_REFUSED'
  Invoke-StorageFixture 'child-job' $lab $labPassword 'MAX3_NATIVE_CHILD_NONADMIN_DESCENDANTS_OK'
  Invoke-StorageFixture 'create' $lab $labPassword 'MAX3_NATIVE_STORAGE_LAB_ACCOUNT_OK'
  Invoke-StorageFixture 'foreign' $foreign $foreignPassword 'MAX3_NATIVE_STORAGE_FOREIGN_ACCOUNT_REFUSED'
  Invoke-StorageFixture 'recheck' $lab $labPassword 'MAX3_NATIVE_STORAGE_LAB_RECHECK_OK'
} finally {
  # Only the actual owner removes its private tree; no takeown or ACL bypass.
  try {
    if ($null -ne $lab -and $null -ne $foreign -and [IO.File]::Exists($exe) -and [IO.Directory]::Exists($work)) {
      Invoke-StorageFixture 'cleanup' $lab $labPassword 'MAX3_NATIVE_STORAGE_ACCOUNT_CLEANUP_OK'
    }
  } finally {
    try {
      if ($null -ne $lab) { Remove-LocalUser -SID $lab.SID -ErrorAction Stop }
    } finally {
      try {
        if ($null -ne $foreign) { Remove-LocalUser -SID $foreign.SID -ErrorAction Stop }
      } finally {
        try {
          if ([IO.Directory]::Exists($base)) { Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction Stop }
        } finally { $labPassword.Dispose();$foreignPassword.Dispose() }
      }
    }
  }
}
Write-Output 'MAX3_NATIVE_STORAGE_TWO_NONADMIN_ACCOUNTS_OK'
