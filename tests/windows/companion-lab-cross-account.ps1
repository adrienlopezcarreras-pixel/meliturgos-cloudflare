# Hosted-runner test only. Never invoke on the owner's physical PC or a
# self-hosted runner. Creates a disposable non-admin local account to prove a
# different real SID cannot read/write the laboratory file or decrypt DPAPI.
function Test-LabCrossAccountOnHostedRunner([byte[]]$EnvelopeBytes, $Enrollment, $Ticket, $Envelope, $LiveProbe=$null) {
  if ($env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:RUNNER_OS -cne 'Windows') {
    throw 'MAX3_LAB_CROSS_ACCOUNT_HOSTED_RUNNER_REQUIRED'
  }
  $name='m3fx'+[Guid]::NewGuid().ToString('N').Substring(0,12)
  $password=ConvertTo-SecureString ('Fx9!'+[Guid]::NewGuid().ToString('N')+[Guid]::NewGuid().ToString('N')) -AsPlainText -Force
  $created=$null;$process=$null
  $base=Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::CommonApplicationData)) ('max3-cross-fixture-'+[Guid]::NewGuid().ToString('N'))
  $root=Join-Path $base 'MEL-Max3-Lab';$leaf=Join-Path $root 'lab-credential-v1.json'
  $control=Join-Path $base 'readable-fixture.txt'
  $childFile=Join-Path $base 'cross-account-child.ps1'
  try {
    $created=New-LocalUser -Name $name -Password $password -Description 'Disposable MAX3 hosted CI fixture' -ErrorAction Stop
    $lab=[Security.Principal.SecurityIdentifier]::new($Enrollment.lab_sid)
    $other=$created.SID
    if ($lab.Equals($other) -or -not $other.IsAccountSid()) { throw 'MAX3_LAB_CROSS_ACCOUNT_SID_INVALID' }
    $sys=[Security.Principal.SecurityIdentifier]::new([Security.Principal.WellKnownSidType]::LocalSystemSid,$null)
    $baseAcl=[Security.AccessControl.DirectorySecurity]::new()
    $baseAcl.SetOwner($lab);$baseAcl.SetAccessRuleProtection($true,$false)
    $inherit=[Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit
    foreach($sid in @($lab,$sys)) {
      $baseAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::FullControl,
        $inherit,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow))
    }
    # The other account can traverse/read the control file but the protected
    # lab directory below has no ACE for that account.
    $baseAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($other,[Security.AccessControl.FileSystemRights]::ReadAndExecute,
      $inherit,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow))
    $null=[IO.Directory]::CreateDirectory($base,$baseAcl)
    [IO.File]::WriteAllText($control,'cross-account-positive-control')
    $labAcl=[Security.AccessControl.DirectorySecurity]::new()
    $labAcl.SetOwner($lab);$labAcl.SetAccessRuleProtection($true,$false)
    foreach($sid in @($lab,$sys)) {
      $labAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::FullControl,
        $inherit,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow))
    }
    $null=[IO.Directory]::CreateDirectory($root,$labAcl)
    $record=$Enrollment.Clone();$record.production_sid=$other.Value
    $stored=Save-Max3LabEnrolledCredentialAtRoot $base $EnvelopeBytes $record
    if ($stored.storage_verified -ne $true -or $stored.activation_allowed -ne $false) { throw 'MAX3_LAB_CROSS_ACCOUNT_LAB_CONTROL_FAILED' }

    # The fixed fixture ciphertext and exact entropy are public/synthetic
    # test inputs. Neither the plaintext token nor password enters arguments.
    $cipher=$Envelope.token_protected
    $entropy=[Convert]::ToBase64String((Get-Max3LabEnrolledCredentialEntropy $Ticket))
    $leaf64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($leaf))
    $control64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($control))
    $live64=''
    if ($null -ne $LiveProbe) {
      # The actual persistent credential/DB paths and public ticket scope;
      # no token, pairing secret or status key is given to the other user.
      $live=@{database_path=$LiveProbe.database_path;credential_path=$LiveProbe.credential_path
        pairing_id=$Ticket.pairing_id;device_id=$Ticket.device_id;source_sha=$Ticket.source_sha}
      $live64=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json $live -Compress)))
    }
    $child=@'
$ErrorActionPreference='Stop'
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
try {
  if ($identity.User.Value -cne '__SID__') { throw 'CROSS_ACCOUNT_WRONG_EFFECTIVE_SID' }
  $principal=[Security.Principal.WindowsPrincipal]::new($identity)
  if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'CROSS_ACCOUNT_ADMIN_REFUSED' }
} finally { $identity.Dispose() }
$path=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__LEAF__'))
$control=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__CONTROL__'))
if ([IO.File]::ReadAllText($control) -cne 'cross-account-positive-control') { throw 'CROSS_ACCOUNT_CONTROL_FILE_UNREADABLE' }
$readDenied=$false
try { $null=[IO.File]::ReadAllBytes($path) } catch {
  if ($_.Exception.GetBaseException() -is [UnauthorizedAccessException]) { $readDenied=$true } else { throw }
}
if (-not $readDenied) { throw 'CROSS_ACCOUNT_READ_ACCEPTED' }
$writeDenied=$false
try {
  $handle=[IO.File]::Open($path,[IO.FileMode]::Open,[IO.FileAccess]::Write,[IO.FileShare]::None)
  $handle.Dispose()
} catch {
  if ($_.Exception.GetBaseException() -is [UnauthorizedAccessException]) { $writeDenied=$true } else { throw }
}
if (-not $writeDenied) { throw 'CROSS_ACCOUNT_WRITE_ACCEPTED' }
Add-Type -AssemblyName System.Security
$scope=[Security.Cryptography.DataProtectionScope]::CurrentUser
$probe=[byte[]]@(4,2,1)
$protected=[Security.Cryptography.ProtectedData]::Protect($probe,$null,$scope)
$roundtrip=[Security.Cryptography.ProtectedData]::Unprotect($protected,$null,$scope)
if (($roundtrip -join ',') -cne '4,2,1') { throw 'CROSS_ACCOUNT_DPAPI_CONTROL_FAILED' }
$plain=$null;$denied=$false
try {
  $plain=[Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String('__CIPHER__'),
    [Convert]::FromBase64String('__ENTROPY__'),$scope)
} catch {
  if ($_.Exception.GetBaseException() -is [Security.Cryptography.CryptographicException]) { $denied=$true } else { throw }
} finally {
  if ($null -ne $plain) { [Array]::Clear($plain,0,$plain.Length) }
}
if (-not $denied) { throw 'CROSS_ACCOUNT_DPAPI_ACCEPTED' }
if ('__LIVE__' -cne '') {
  $live=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('__LIVE__')))
  foreach ($target in @($live.database_path,$live.credential_path)) {
    $denied=$false
    try { $null=[IO.File]::ReadAllBytes($target) } catch {
      if ($_.Exception.GetBaseException() -is [UnauthorizedAccessException]) { $denied=$true } else { throw }
    }
    if (-not $denied) { throw 'CROSS_ACCOUNT_LIVE_READ_ACCEPTED' }
    $denied=$false
    try {
      $handle=[IO.File]::Open($target,[IO.FileMode]::Open,[IO.FileAccess]::Write,[IO.FileShare]::ReadWrite)
      $handle.Dispose()
    } catch {
      if ($_.Exception.GetBaseException() -is [UnauthorizedAccessException]) { $denied=$true } else { throw }
    }
    if (-not $denied) { throw 'CROSS_ACCOUNT_LIVE_WRITE_ACCEPTED' }
  }
  # The unprivileged user can reach loopback, but must not be able to
  # authenticate as the enrolled user, or reach a command dispatch route.
  Add-Type -AssemblyName System.Net.Http
  $handler=[System.Net.Http.HttpClientHandler]::new()
  $handler.UseProxy=$false;$handler.AllowAutoRedirect=$false
  $handler.UseCookies=$false;$handler.UseDefaultCredentials=$false;$handler.Credentials=$null
  $client=[System.Net.Http.HttpClient]::new($handler)
  $client.Timeout=[TimeSpan]::FromSeconds(10);$client.MaxResponseContentBufferSize=4096
  try {
    $body=@{pairing_id=$live.pairing_id;device_id=$live.device_id;source_sha=$live.source_sha
      challenge=('42'*32);requested_at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();proof=('00'*32)}
    $routes=@(
      @{path='/api/max3/lab/status';body=$body;code='MAX3_LAB_PAIRING_STATUS_UNCONFIRMED'},
      @{path='/api/max3/lab/commands/next';body=@{};code='MAX3_LAB_LOCAL_HTTP_REFUSED'}
    )
    foreach ($route in $routes) {
      $content=[System.Net.Http.StringContent]::new((ConvertTo-Json -InputObject $route.body -Compress),[Text.Encoding]::UTF8,'application/json')
      try {
        $response=$client.PostAsync(('http://127.0.0.1:17693'+$route.path),$content).GetAwaiter().GetResult()
        try {
          $json=ConvertFrom-Json ($response.Content.ReadAsStringAsync().GetAwaiter().GetResult())
          if ([int]$response.StatusCode -ne 403 -or $json.ok -isnot [bool] -or $json.ok -or
              $json.code -cne $route.code -or $json.PSObject.Properties.Name -contains 'proof' -or
              $json.PSObject.Properties.Name -contains 'token') { throw 'CROSS_ACCOUNT_LIVE_HTTP_NOT_REFUSED' }
        } finally { $response.Dispose() }
      } finally { $content.Dispose() }
    }
  } finally { $client.Dispose() }
  Write-Output 'MAX3_LAB_LIVE_FOREIGN_SID_CHILD_OK'
}
Write-Output 'MAX3_LAB_CROSS_ACCOUNT_CHILD_OK'
'@
    $child=$child.Replace('__SID__',$other.Value).Replace('__LEAF__',$leaf64).Replace('__CONTROL__',$control64)
    $child=$child.Replace('__CIPHER__',$cipher).Replace('__ENTROPY__',$entropy).Replace('__LIVE__',$live64)
    # A long encoded script exceeds the credentialed Windows launch boundary.
    # Store only synthetic fixture code in the parent directory whose ACL
    # grants the secondary SID read/execute, never write.
    [IO.File]::WriteAllText($childFile,$child,[Text.UTF8Encoding]::new($true))
    $psi=[Diagnostics.ProcessStartInfo]::new()
    $psi.FileName=Join-Path $PSHOME 'powershell.exe'
    $psi.Arguments=('-NoProfile -NonInteractive -File "{0}"' -f $childFile)
    if ($psi.Arguments.Length -gt 700) { throw 'MAX3_LAB_CROSS_ACCOUNT_ARGUMENTS_TOO_LONG' }
    $psi.UserName=$name;$psi.Domain=$env:COMPUTERNAME;$psi.Password=$password;$psi.LoadUserProfile=$true
    $psi.WorkingDirectory=[Environment]::GetFolderPath([Environment+SpecialFolder]::CommonApplicationData)
    $psi.UseShellExecute=$false;$psi.CreateNoWindow=$true;$psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true
    $process=[Diagnostics.Process]::Start($psi)
    $outTask=$process.StandardOutput.ReadToEndAsync();$errTask=$process.StandardError.ReadToEndAsync()
    if (-not $process.WaitForExit(30000)) { $process.Kill();$process.WaitForExit();throw 'MAX3_LAB_CROSS_ACCOUNT_CHILD_TIMEOUT' }
    $stdout=$outTask.GetAwaiter().GetResult();$stderr=$errTask.GetAwaiter().GetResult()
    if ($process.ExitCode -ne 0 -or $stdout -notmatch '(?m)^MAX3_LAB_CROSS_ACCOUNT_CHILD_OK\s*$') {
      throw ('MAX3_LAB_CROSS_ACCOUNT_CHILD_FAILED '+$stderr.Substring(0,[Math]::Min(1500,$stderr.Length)))
    }
    if ($null -ne $LiveProbe) {
      if ($stdout -notmatch '(?m)^MAX3_LAB_LIVE_FOREIGN_SID_CHILD_OK\s*$') { throw 'MAX3_LAB_LIVE_FOREIGN_SID_MARKER_MISSING' }
      Write-Output 'MAX3_LAB_PERSISTENT_FOREIGN_SID_STORAGE_HTTP_REFUSED'
    }
    $reopened=Read-Max3LabEnrolledCredentialAtRoot $base $record
    if ($reopened.storage_verified -ne $true -or $reopened.token_sha256 -cne $record.token_sha256) {
      throw 'MAX3_LAB_CROSS_ACCOUNT_LAB_REOPEN_FAILED'
    }
    Write-Output 'MAX3_LAB_CROSS_ACCOUNT_WINDOWS_ACL_DPAPI_OK'
  } finally {
    if ($null -ne $process) {
      if (-not $process.HasExited) { $process.Kill();$process.WaitForExit() }
      $process.Dispose()
    }
    # Never select an existing account by name. Clean this exact newly
    # created fixture SID only; its profile lives on the disposable VM.
    try {
      if ($null -ne $created) { Remove-LocalUser -SID $created.SID -ErrorAction Stop }
    } finally {
      if ([IO.Directory]::Exists($base)) { Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction Stop }
      $password.Dispose()
    }
  }
}
