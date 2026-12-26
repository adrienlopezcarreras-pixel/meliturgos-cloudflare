param([Parameter(Mandatory=$true)][ValidateSet('Protect','Pair','Status','Broker','Cleanup')][string]$Stage)
$ErrorActionPreference='Stop'
# Only the disposable hosted Windows environment is permitted. Never use
# LocalApplicationData, a production credential, or a real operator record.
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or
    $env:RUNNER_OS -cne 'Windows') { throw 'MAX3_LAB_PERSISTENT_HOSTED_REQUIRED' }
$base=$env:MAX3_LAB_PERSISTENT_FIXTURE_ROOT
if ([string]::IsNullOrWhiteSpace($base) -or -not [IO.Path]::IsPathRooted($base) -or
    [IO.Path]::GetFileName($base) -cne 'client' -or
    [IO.Path]::GetFileName([IO.Path]::GetDirectoryName($base)) -cnotmatch '^max3-persistent-native-[A-Za-z0-9]+$' -or
    -not [IO.Directory]::Exists($base)) { throw 'MAX3_LAB_PERSISTENT_FIXTURE_ROOT_INVALID' }
if ($Stage -ceq 'Broker') {
  # Only the hosted runner invokes this broker; the child gets no runner
  # credentials or command authority. It is an actual non-admin Windows SID.
  $fixture=[IO.Path]::GetDirectoryName($base)
  $programData=[Environment]::GetFolderPath([Environment+SpecialFolder]::CommonApplicationData)
  if ([IO.Path]::GetDirectoryName($fixture) -ine $programData) { throw 'MAX3_SPLIT_FIXTURE_ROOT_INVALID' }
  $worker=Join-Path (Join-Path $fixture 'MEL-Max3-Lab') 'worker'
  if (-not [IO.Directory]::Exists($worker) -or [IO.Directory]::GetFileSystemEntries($worker).Length -ne 0 -or
      [IO.Directory]::GetFileSystemEntries($base).Length -ne 0) { throw 'MAX3_SPLIT_FIXTURE_NOT_FRESH' }
  $id=[Security.Principal.WindowsIdentity]::GetCurrent()
  try { $primary=$id.User } finally { $id.Dispose() }
  $system=[Security.Principal.SecurityIdentifier]::new([Security.Principal.WellKnownSidType]::LocalSystemSid,$null)
  $name='m3pair'+[Guid]::NewGuid().ToString('N').Substring(0,10)
  $password=ConvertTo-SecureString ('Fx9!'+[Guid]::NewGuid().ToString('N')+[Guid]::NewGuid().ToString('N')) -AsPlainText -Force
  $created=$null;$childReady=$false
  function Set-FixtureAcl($path,$clientRights,$runnerRights) {
    $acl=[Security.AccessControl.DirectorySecurity]::new()
    $acl.SetOwner($primary);$acl.SetAccessRuleProtection($true,$false)
    $inherit=[Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit
    foreach($entry in @(@{sid=$primary;rights=$runnerRights},@{sid=$system;rights='FullControl'},@{sid=$created.SID;rights=$clientRights})){
      if ($null -ne $entry.rights) {
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($entry.sid,
          [Security.AccessControl.FileSystemRights]$entry.rights,$inherit,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow))
      }
    }
    Set-Acl -LiteralPath $path -AclObject $acl
  }
  function Invoke-SplitStage([string]$phase,[string]$marker) {
    $psi=[Diagnostics.ProcessStartInfo]::new()
    $psi.FileName=Join-Path $PSHOME 'powershell.exe'
    $psi.Arguments=('-NoProfile -NonInteractive -File "{0}" -Stage {1}' -f $launcher,$phase)
    if ($psi.Arguments.Length -gt 700) { throw 'MAX3_SPLIT_ARGUMENTS_TOO_LONG' }
    $psi.UserName=$name;$psi.Domain=$env:COMPUTERNAME;$psi.Password=$password;$psi.LoadUserProfile=$true
    $psi.WorkingDirectory=$programData;$psi.UseShellExecute=$false;$psi.CreateNoWindow=$true
    $psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true
    $process=[Diagnostics.Process]::Start($psi)
    try {
      $out=$process.StandardOutput.ReadToEndAsync();$err=$process.StandardError.ReadToEndAsync()
      if (-not $process.WaitForExit(60000)) { $process.Kill();$process.WaitForExit();throw 'MAX3_SPLIT_CHILD_TIMEOUT' }
      $stdout=$out.GetAwaiter().GetResult();$stderr=$err.GetAwaiter().GetResult()
      if ($process.ExitCode -ne 0 -or $stdout -notmatch ('(?m)^'+$marker+'\s*$')) {
        throw ('MAX3_SPLIT_CHILD_FAILED '+$phase+' '+$stderr.Substring(0,[Math]::Min(1000,$stderr.Length)))
      }
      [Console]::WriteLine($marker)
      [Console]::Out.Flush()
    } finally { if (-not $process.HasExited) { $process.Kill();$process.WaitForExit() };$process.Dispose() }
  }
  try {
    $created=New-LocalUser -Name $name -Password $password -Description 'Disposable hosted MAX3 authorized client' -ErrorAction Stop
    if ($primary.Equals($created.SID)) { throw 'MAX3_SPLIT_SID_COLLISION' }
    Set-FixtureAcl $fixture 'ReadAndExecute' 'FullControl'
    Set-FixtureAcl $worker $null 'FullControl'
    Set-FixtureAcl $base 'FullControl' 'ReadAndExecute'
    $scripts=Join-Path $fixture 'scripts'
    $tests=Join-Path $fixture 'tests/windows'
    $null=[IO.Directory]::CreateDirectory($scripts);$null=[IO.Directory]::CreateDirectory($tests)
    foreach($file in @('max3-lab-pairing-client.ps1','max3-lab-credential-store.cs')){
      Copy-Item -LiteralPath (Join-Path $PSScriptRoot ('../../scripts/'+$file)) -Destination $scripts
    }
    $stageFile=Join-Path $tests 'companion-lab-persistent-listener-smoke.ps1'
    Copy-Item -LiteralPath $PSCommandPath -Destination $stageFile
    $launcher=Join-Path $fixture 'authorized-client.ps1'
    # No account password, status key or token is placed in this file. Only
    # fixture path, expected real SIDs and the public synthetic ticket expiry.
    $root64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($base))
    $child=@'
param([Parameter(Mandatory=$true)][ValidateSet('Pair','Status','Cleanup')][string]$Stage)
$ErrorActionPreference='Stop'
$env:GITHUB_ACTIONS='true';$env:RUNNER_ENVIRONMENT='github-hosted';$env:RUNNER_OS='Windows'
$env:MAX3_LAB_PERSISTENT_FIXTURE_ROOT=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__ROOT__'))
$env:MAX3_LAB_PERSISTENT_SPLIT_CLIENT_SID='__CLIENT__'
$env:MAX3_LAB_PERSISTENT_SPLIT_WORKER_SID='__WORKER__'
$scratch=Join-Path $env:MAX3_LAB_PERSISTENT_FIXTURE_ROOT 'compile-temp'
$null=[IO.Directory]::CreateDirectory($scratch)
$env:TEMP=$scratch;$env:TMP=$scratch
Remove-Item Env:MAX3_LAB_PERSISTENT_FIXTURE_EXPIRES -ErrorAction SilentlyContinue
if ($Stage -ceq 'Pair') { $env:MAX3_LAB_PERSISTENT_FIXTURE_EXPIRES='__EXPIRY__' }
try { & (Join-Path $PSScriptRoot 'tests/windows/companion-lab-persistent-listener-smoke.ps1') -Stage $Stage }
finally { if ($Stage -ceq 'Cleanup') { Remove-Item -LiteralPath $scratch -Recurse -Force -ErrorAction Stop } }
'@
    $child=$child.Replace('__ROOT__',$root64).Replace('__CLIENT__',$created.SID.Value).Replace('__WORKER__',$primary.Value).Replace('__EXPIRY__',$env:MAX3_LAB_PERSISTENT_FIXTURE_EXPIRES)
    [IO.File]::WriteAllText($launcher,$child,[Text.UTF8Encoding]::new($true))
    $childReady=$true
    [Console]::WriteLine('MAX3_LAB_SPLIT_BROKER_READY');[Console]::Out.Flush()
    if ([Console]::ReadLine() -cne 'Pair') { throw 'MAX3_SPLIT_PAIR_REQUIRED' }
    Invoke-SplitStage 'Pair' 'MAX3_LAB_PERSISTENT_NATIVE_PAIR_DPAPI_OK'
    if ([Console]::ReadLine() -cne 'Status') { throw 'MAX3_SPLIT_STATUS_REQUIRED' }
    Invoke-SplitStage 'Status' 'MAX3_LAB_SPLIT_AUTHORIZED_STATUS_OK'
    if ([Console]::ReadLine() -cne 'Close') { throw 'MAX3_SPLIT_CLOSE_REQUIRED' }
  } finally {
    try {
      if ($childReady) { Invoke-SplitStage 'Cleanup' 'MAX3_LAB_SPLIT_CLEANUP_OK' }
    } finally {
      try { if ($null -ne $created) {
        try { Set-FixtureAcl $base $null 'FullControl' }
        finally { Remove-LocalUser -SID $created.SID -ErrorAction Stop }
      } }
      finally { $password.Dispose() }
    }
  }
  return
}

. (Join-Path $PSScriptRoot '../../scripts/max3-lab-pairing-client.ps1')
$recordFile=Join-Path $base 'synthetic-enrollment.json'
$root=Join-Path $base 'MEL-Max3-Lab'
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
try { $sid=$identity.User } finally { $identity.Dispose() }
$split= -not [string]::IsNullOrWhiteSpace($env:MAX3_LAB_PERSISTENT_SPLIT_CLIENT_SID)
if ($split) {
  $actual=[Security.Principal.WindowsIdentity]::GetCurrent()
  try {
    if ($sid.Value -cne $env:MAX3_LAB_PERSISTENT_SPLIT_CLIENT_SID -or
        $sid.Value -ceq $env:MAX3_LAB_PERSISTENT_SPLIT_WORKER_SID -or
        ([Security.Principal.WindowsPrincipal]::new($actual)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
      throw 'MAX3_SPLIT_CLIENT_IDENTITY_INVALID'
    }
  } finally { $actual.Dispose() }
  $fixture=[IO.Path]::GetDirectoryName($base)
  if ([IO.Path]::GetDirectoryName($fixture) -ine [Environment]::GetFolderPath([Environment+SpecialFolder]::CommonApplicationData)) {
    throw 'MAX3_SPLIT_FIXTURE_ROOT_INVALID'
  }
  if ($Stage -ceq 'Cleanup') {
    if ([IO.Directory]::Exists($root)) { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction Stop }
    if ([IO.File]::Exists($recordFile)) { Remove-Item -LiteralPath $recordFile -Force -ErrorAction Stop }
    Write-Output 'MAX3_LAB_SPLIT_CLEANUP_OK'
    return
  }
  $database=Join-Path (Join-Path (Join-Path $fixture 'MEL-Max3-Lab') 'worker') 'max3-lab-pairing.sqlite'
  foreach($access in @([IO.FileAccess]::Read,[IO.FileAccess]::Write)) {
    $denied=$false
    try { $h=[IO.File]::Open($database,[IO.FileMode]::Open,$access,[IO.FileShare]::ReadWrite);$h.Dispose() }
    catch { if ($_.Exception.GetBaseException() -is [UnauthorizedAccessException]) { $denied=$true } else { throw } }
    if (-not $denied) { throw 'MAX3_SPLIT_CLIENT_DB_ACCESS_ACCEPTED' }
  }
} elseif ($Stage -ceq 'Cleanup') { throw 'MAX3_SPLIT_CLEANUP_REFUSED' }


if ($Stage -ceq 'Protect') {
  # Fixture-only database ACL, before SQLite is created. The worker owner
  # and SYSTEM are the only allowed principals; journal files inherit it.
  $worker=Join-Path (Join-Path ([IO.Path]::GetDirectoryName($base)) 'MEL-Max3-Lab') 'worker'
  if (-not [IO.Directory]::Exists($worker) -or [IO.Directory]::GetFileSystemEntries($worker).Length -ne 0) {
    throw 'MAX3_LAB_PERSISTENT_WORKER_NOT_FRESH'
  }
  $acl=[Security.AccessControl.DirectorySecurity]::new()
  $acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
  $system=[Security.Principal.SecurityIdentifier]::new([Security.Principal.WellKnownSidType]::LocalSystemSid,$null)
  foreach ($principal in @($sid,$system)) {
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($principal,
      [Security.AccessControl.FileSystemRights]::FullControl,
      ([Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit),
      [Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow))
  }
  Set-Acl -LiteralPath $worker -AclObject $acl
  Write-Output 'MAX3_LAB_PERSISTENT_WORKER_ACL_OK'
  return
}

if ($Stage -ceq 'Pair') {
  if ([IO.File]::Exists($recordFile) -or [IO.Directory]::Exists($root)) { throw 'MAX3_LAB_PERSISTENT_FIXTURE_NOT_FRESH' }
  $ticket=@{pairing_id=('11'*16);device_id='max3-lab-native-persistent';source_sha=('22'*20)
    expires_at=[long]$env:MAX3_LAB_PERSISTENT_FIXTURE_EXPIRES;nonce=('33'*32)}
  # Public synthetic fixture secret only, never a deployment credential.
  [byte[]]$secret=@(for ($i=0;$i -lt 32;$i++){0xab})
  $bytes=$null;$plain=$null
  $sha=[Security.Cryptography.SHA256]::Create()
  try {
    $envelope=Invoke-Max3LabPairingClient $ticket $secret
    if ($envelope.activation_allowed -ne $false -or $envelope.reconciliation_nonce -cne '') {
      throw 'MAX3_LAB_PERSISTENT_PAIRING_INVALID'
    }
    $bytes=[Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $envelope -Compress -Depth 8))
    # Independently derive only the fixture hash from the returned DPAPI
    # ciphertext. The plaintext is never emitted or written.
    $plain=[Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($envelope.token_protected),
      (Get-Max3LabEnrolledCredentialEntropy $ticket),[Security.Cryptography.DataProtectionScope]::CurrentUser)
    $hash=ConvertTo-Max3LabHex ($sha.ComputeHash($plain))
    $production='S-1-5-21-111-222-333-1001'
    if ($sid.Value -ceq $production) { $production='S-1-5-21-111-222-333-1002' }
    if ($split) { $production=$env:MAX3_LAB_PERSISTENT_SPLIT_WORKER_SID }
    # The contrasting SID (synthetic or actual hosted worker) is not an independent authority.
    $record=@{schema='mel.max3.lab-enrollment-evidence/v1';status='PAIRED_HALTED';activation_allowed=$false
      lab_sid=$sid.Value;production_sid=$production;envelope_sha256=(ConvertTo-Max3LabHex ($sha.ComputeHash($bytes)));token_sha256=$hash
      pairing_id=$envelope.pairing_id;computer_id=$envelope.computer_id;source_sha=$envelope.source_sha
      pairing_nonce=$envelope.pairing_nonce;pairing_expires_at=$envelope.pairing_expires_at
      receipt_proof=$envelope.receipt_proof;reconciliation_nonce=$envelope.reconciliation_nonce}
    $acl=[Security.AccessControl.DirectorySecurity]::new()
    $acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
    $system=[Security.Principal.SecurityIdentifier]::new([Security.Principal.WellKnownSidType]::LocalSystemSid,$null)
    foreach($principal in @($sid,$system)){
      $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($principal,
        [Security.AccessControl.FileSystemRights]::FullControl,
        ([Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit),
        [Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow))
    }
    $null=[IO.Directory]::CreateDirectory($root,$acl)
    $stored=Save-Max3LabEnrolledCredentialAtRoot $base $bytes $record
    if ($stored.storage_verified -ne $true -or $stored.activation_allowed -ne $false -or
        $stored.independent_authority_verified -ne $false -or $stored.token_sha256 -cne $hash) {
      throw 'MAX3_LAB_PERSISTENT_CREDENTIAL_SAVE_FAILED'
    }
    [IO.File]::WriteAllText($recordFile,(ConvertTo-Json -InputObject $record -Compress -Depth 5),[Text.UTF8Encoding]::new($false))
    Write-Output 'MAX3_LAB_PERSISTENT_NATIVE_PAIR_DPAPI_OK'
  } finally {
    [Array]::Clear($secret,0,$secret.Length)
    if ($null -ne $plain) { [Array]::Clear($plain,0,$plain.Length) }
    if ($null -ne $bytes) { [Array]::Clear($bytes,0,$bytes.Length) }
    $sha.Dispose()
  }
} else {
  # This is a new PowerShell process. It receives no pairing secret or
  # expiry variable; its only inputs are the persisted fixture files.
  if ($null -ne $env:MAX3_LAB_PERSISTENT_FIXTURE_EXPIRES) { throw 'MAX3_LAB_PERSISTENT_STATUS_PAIRING_ENV_FORBIDDEN' }
  $json=ConvertFrom-Json ([IO.File]::ReadAllText($recordFile))
  $record=@{}
  foreach ($property in $json.PSObject.Properties) { $record[$property.Name]=$property.Value }
  $reopened=Read-Max3LabEnrolledCredentialAtRoot $base $record
  if ($reopened.storage_verified -ne $true -or $reopened.token_sha256 -cne $record.token_sha256) {
    throw 'MAX3_LAB_PERSISTENT_CREDENTIAL_REOPEN_FAILED'
  }
  # The actual listener returns freshly authenticated responses, not a fake
  # HTTP receipt. Replay denial remains covered by the original smoke test.
  for ($i=0;$i -lt 2;$i++){
    if ($i -eq 1 -and -not $split) {
      # Place the distinct-account denial between two successful authenticated
      # reads against the same restarted, status-only Node/SQLite listener.
      . (Join-Path $PSScriptRoot 'companion-lab-cross-account.ps1')
      $leaf=Join-Path $root 'lab-credential-v1.json'
      $worker=Join-Path (Join-Path ([IO.Path]::GetDirectoryName($base)) 'MEL-Max3-Lab') 'worker'
      $ticket=@{pairing_id=$record.pairing_id;device_id=$record.computer_id;source_sha=$record.source_sha
        expires_at=[long]$record.pairing_expires_at;nonce=$record.pairing_nonce}
      [byte[]]$bytes=[IO.File]::ReadAllBytes($leaf)
      try {
        $envelope=ConvertFrom-Json ([Text.UTF8Encoding]::new($false,$true).GetString($bytes))
        Test-LabCrossAccountOnHostedRunner $bytes $record $ticket $envelope @{
          database_path=(Join-Path $worker 'max3-lab-pairing.sqlite');credential_path=$leaf}
      } finally { [Array]::Clear($bytes,0,$bytes.Length) }
    }
    $status=Get-Max3LabHaltedStatusAtRoot $base $record
    if ($status.ok -ne $true -or $status.status -cne 'PAIRED_HALTED' -or
        $status.activation_allowed -ne $false -or $status.worker_proof_verified -ne $true -or
        $status.storage_verified -ne $true -or $status.independent_authority_verified -ne $false -or
        $status.PSObject.Properties.Name -contains 'token') { throw 'MAX3_LAB_PERSISTENT_STATUS_INVALID' }
  }
  if ($split) {
    if ($record.production_sid -cne $env:MAX3_LAB_PERSISTENT_SPLIT_WORKER_SID) { throw 'MAX3_SPLIT_WORKER_SID_CHANGED' }
    Write-Output 'MAX3_LAB_SPLIT_AUTHORIZED_STATUS_OK'
  }
  Write-Output 'MAX3_LAB_PERSISTENT_NATIVE_RESTART_DPAPI_STATUS_OK'
}
