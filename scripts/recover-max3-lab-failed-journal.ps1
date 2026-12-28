# Offline, owner-authorized recovery of the narrow terminal CPU failure.
# Run only under the isolated laboratory SID after independent native
# storage, process shutdown and worker evidence checks. Never auto-run.
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$ApprovalFile,
  [Parameter(Mandatory)][string]$ApprovalSha256,
  [Parameter(Mandatory)][string]$OwnerPublicKeySha256,
  [Parameter(Mandatory)][string]$NodeExe,
  [Parameter(Mandatory)][string]$NodeSha256,
  [Parameter(Mandatory)][string]$VerifierFile,
  [Parameter(Mandatory)][string]$VerifierSha256
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version 2
$script:RecoveryStage='INPUT'
function Refuse { throw ('MAX3_LAB_OFFLINE_RECOVERY_REFUSED:'+$script:RecoveryStage) }
function Hex([byte[]]$bytes) {
  $h=[Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($h.ComputeHash($bytes)).Replace('-','').ToLowerInvariant() }
  finally { $h.Dispose() }
}
function RequirePin([string]$pin) {
  if ($pin -cnotmatch '\A(?!0{64}\z)[a-f0-9]{64}\z') { Refuse }
}
function Open-Regular([string]$path,[long]$limit) {
  if (![IO.Path]::IsPathRooted($path) -or [IO.Path]::GetFullPath($path) -ine $path -or $path -notmatch '^[A-Za-z]:\\') { Refuse }
  $f=[IO.FileInfo]::new($path)
  if (!$f.Exists -or ($f.Attributes -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint))) { Refuse }
  for($d=$f.Directory;$null -ne $d;$d=$d.Parent) {
    if (!$d.Exists -or ($d.Attributes -band [IO.FileAttributes]::ReparsePoint)) { Refuse }
  }
  $lease=[IO.File]::Open($path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
  if ($lease.Length -lt 1 -or $lease.Length -gt $limit) { $lease.Dispose(); Refuse }
  return $lease
}
function Read-Leased($lease) {
  $memory=[IO.MemoryStream]::new()
  try { $lease.Position=0; $lease.CopyTo($memory); return ,($memory.ToArray()) } finally { $memory.Dispose() }
}
function Read-Pinned([string]$path,[string]$pin,[long]$limit) {
  RequirePin $pin
  $lease=Open-Regular $path $limit
  if ((Get-FileHash -InputStream $lease -Algorithm SHA256).Hash.ToLowerInvariant() -cne $pin) { $lease.Dispose(); Refuse }
  return $lease
}
function Exact($obj,[string[]]$fields) {
  if ($obj -isnot [pscustomobject] -or @($obj.PSObject.Properties).Count -ne $fields.Count) { Refuse }
  foreach($field in $fields) { if (@($obj.PSObject.Properties.Name) -cnotcontains $field) { Refuse } }
}
function Assert-Private([string]$path,[string]$sid,[bool]$root) {
  $acl=Get-Acl -LiteralPath $path
  if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid -or ($root -and !$acl.AreAccessRulesProtected)) { Refuse }
  $full=$false
  foreach($ace in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
    if ($ace.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or $ace.IdentityReference.Value -cnotin @($sid,'S-1-5-18')) { Refuse }
    if ($ace.IdentityReference.Value -ceq $sid -and ($ace.FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -eq [Security.AccessControl.FileSystemRights]::FullControl -and
        !($ace.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)) { $full=$true }
  }
  if (!$full) { Refuse }
}
function Assert-HaltedConfig($cfg,[string]$device) {
  Exact $cfg @('server_url','computer_id','remote_access_enabled','local_compute_enabled','local_compute_profile','local_compute_gpu_enabled')
  if ($cfg.server_url -cne 'http://127.0.0.1:17693' -or $cfg.computer_id -cne $device -or
      $cfg.remote_access_enabled -isnot [bool] -or $cfg.remote_access_enabled -or
      $cfg.local_compute_enabled -isnot [bool] -or $cfg.local_compute_enabled -or
      $cfg.local_compute_gpu_enabled -isnot [bool] -or $cfg.local_compute_gpu_enabled -or
      $cfg.local_compute_profile -cnotin @('light','balanced','performance')) { Refuse }
}
function Assert-SignedTime($a) {
  $n=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if ($a.issued_at -gt $n -or $a.expires_at -le $n) { Refuse }
}
function Invoke-PinnedVerifier([byte[]]$inputBytes) {
  # The Node executable and the standalone verifier remain leased and pinned
  # for the whole child lifetime. No environment secrets or profile startup.
  $psi=[Diagnostics.ProcessStartInfo]::new()
  $psi.FileName=$NodeExe
  $psi.Arguments='--no-addons "'+$VerifierFile+'" --verify-approval '+$OwnerPublicKeySha256
  $psi.WorkingDirectory=[IO.Path]::GetDirectoryName($VerifierFile)
  $psi.UseShellExecute=$false; $psi.CreateNoWindow=$true
  $psi.RedirectStandardInput=$true; $psi.RedirectStandardOutput=$true; $psi.RedirectStandardError=$true
  $psi.EnvironmentVariables.Clear()
  $psi.EnvironmentVariables['SystemRoot']=$env:SystemRoot
  $proc=[Diagnostics.Process]::new(); $proc.StartInfo=$psi
  try {
    if (!$proc.Start()) { Refuse }
    $stdout=$proc.StandardOutput.ReadToEndAsync(); $stderr=$proc.StandardError.ReadToEndAsync()
    $proc.StandardInput.BaseStream.Write($inputBytes,0,$inputBytes.Length)
    $proc.StandardInput.Close()
    if (!$proc.WaitForExit(15000)) { $proc.Kill(); $proc.WaitForExit(); Refuse }
    if ($proc.ExitCode -ne 0 -or $stderr.GetAwaiter().GetResult().Length -ne 0) { Refuse }
    return ($stdout.GetAwaiter().GetResult() | ConvertFrom-Json)
  } finally { $proc.Dispose() }
}
RequirePin $OwnerPublicKeySha256
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
try {
  $labSid=$identity.User.Value
  if (@($identity.Groups|ForEach-Object {$_.Value}) -contains 'S-1-5-32-544') { Refuse }
} finally { $identity.Dispose() }

$localRoot=[Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
if ([string]::IsNullOrWhiteSpace($localRoot)) { throw 'MAX3_LAB_PROFILE_PATH_REFUSED' }
$root=Join-Path $localRoot 'MEL-Max3-Lab'
$journal=Join-Path $root 'max3-lab-mimo-result.bin'
$intentPath=$journal+'.lab-intent'
$lockPath=$journal+'.lane-lock'
$leases=@()
$lane=$null;$resultLease=$null;$intentLease=$null;$plainResult=$null;$plainIntent=$null
try {
  Assert-Private $root $labSid $true
  $approvalLease=Read-Pinned $ApprovalFile $ApprovalSha256 65536; $leases+=,$approvalLease
  $nodeLease=Read-Pinned $NodeExe $NodeSha256 268435456; $leases+=,$nodeLease
  $verifierLease=Read-Pinned $VerifierFile $VerifierSha256 1048576; $leases+=,$verifierLease
  $approvalBytes=Read-Leased $approvalLease
  $script:RecoveryStage='AUTHENTICATION'
  $a=Invoke-PinnedVerifier $approvalBytes
  if ($a.schema -cne 'mel.max3.lab-journal-recovery.v1' -or $a.operation -cne 'ARCHIVE_FAILED_JOURNAL_ONLY' -or $a.status -cne 'FAILED' -or
      $a.lab_sid -cne $labSid -or $a.worker_sid -ceq $labSid -or $a.production_sid -ceq $labSid -or
      $a.owner_public_key_sha256 -cne $OwnerPublicKeySha256) { Refuse }
  Assert-SignedTime $a
  # Open the pre-existing exclusive lane lock; never create or delete it.
  $script:RecoveryStage='LOCK'
  Assert-Private $lockPath $labSid $false
  if ([IO.File]::GetAttributes($lockPath) -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) { Refuse }
  $lane=[IO.File]::Open($lockPath,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
  $script:RecoveryStage='CONSENT'
  $configPath=Join-Path $root 'computer.json'
  Assert-Private $configPath $labSid $false
  $configLease=Open-Regular $configPath 8192; $leases+=,$configLease
  $utf8=[Text.UTF8Encoding]::new($false,$true)
  Assert-HaltedConfig ($utf8.GetString((Read-Leased $configLease))|ConvertFrom-Json) $a.device_id
  $entries=@([IO.Directory]::EnumerateFileSystemEntries($root,'max3-lab-mimo-result.bin*',[IO.SearchOption]::TopDirectoryOnly)|ForEach-Object {[IO.Path]::GetFileName($_)})
  if($entries.Count -ne 3 -or $entries -cnotcontains 'max3-lab-mimo-result.bin' -or
    $entries -cnotcontains 'max3-lab-mimo-result.bin.lab-intent' -or $entries -cnotcontains 'max3-lab-mimo-result.bin.lane-lock') { Refuse }
  $script:RecoveryStage='CIPHERTEXT_PIN'
  Assert-Private $journal $labSid $false
  Assert-Private $intentPath $labSid $false
  $resultLease=Read-Pinned $journal $a.result_sha256 4194304
  $intentLease=Read-Pinned $intentPath $a.intent_sha256 4194304
  $resultBytes=Read-Leased $resultLease
  $intentBytes=Read-Leased $intentLease
  # Decrypt only after signature, exact ciphertext pins, identity and STOP
  # checks. Plaintext never leaves this process or appears in the archive.
  $script:RecoveryStage='DPAPI_SCOPE'
  Add-Type -AssemblyName System.Security
  $plainResult=[Security.Cryptography.ProtectedData]::Unprotect($resultBytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  $plainIntent=[Security.Cryptography.ProtectedData]::Unprotect($intentBytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  $result=$utf8.GetString($plainResult)|ConvertFrom-Json
  $intent=$utf8.GetString($plainIntent)|ConvertFrom-Json
  Exact $result @('command_id','ok','error_code','result')
  Exact $result.result @('outputs')
  Exact $intent @('schema','command_id','plan_sha256','source_sha','model_digest','expires_at','device_id')
  if ($result.command_id -cne $a.command_id -or $result.ok -isnot [bool] -or $result.ok -or
      $result.error_code -cne 'SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED' -or $result.error_code -cne $a.error_code -or
      $result.result.outputs -isnot [array] -or $result.result.outputs.Count -ne 0 -or
      $intent.schema -cne 'mel.max3.lab-mimo-intent.v1' -or $intent.command_id -cne $a.command_id -or
      $intent.plan_sha256 -cne $a.plan_sha256 -or $intent.source_sha -cne $a.source_sha -or
      $intent.model_digest -cne $a.model_digest -or $intent.device_id -cne $a.device_id -or $intent.expires_at -ne $a.launch_expires_at) { Refuse }
  Assert-SignedTime $a
  $script:RecoveryStage='ARCHIVE'
  $archive=Join-Path $root ('max3-lab-recovered-failure-'+$a.result_sha256+'.json')
  $record=[ordered]@{schema='mel.max3.lab-offline-recovered-failure.v1';status='FAILED';approval_package=[Convert]::ToBase64String($approvalBytes);
    approval_sha256=$ApprovalSha256;transcript_sha256=$a.transcript_sha256;result_sha256=$a.result_sha256;intent_sha256=$a.intent_sha256;
    result_ciphertext=[Convert]::ToBase64String($resultBytes);intent_ciphertext=[Convert]::ToBase64String($intentBytes)}
  $archiveBytes=$utf8.GetBytes(($record|ConvertTo-Json -Compress))
  $archivePin=Hex $archiveBytes
  $writer=[IO.File]::Open($archive,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
  try {$writer.Write($archiveBytes,0,$archiveBytes.Length);$writer.Flush($true)} finally {$writer.Dispose()}
  Assert-Private $archive $labSid $false
  $archiveLease=Read-Pinned $archive $archivePin 12000000; $leases+=,$archiveLease
  # Intent remains until the archive has been read back and both original
  # records are still exact. Any partial deletion retains a veto.
  $script:RecoveryStage='FINAL_PINS'
  $resultLease.Dispose();$resultLease=$null
  $intentLease.Dispose();$intentLease=$null
  $checkResult=Read-Pinned $journal $a.result_sha256 4194304; $checkResult.Dispose()
  $checkIntent=Read-Pinned $intentPath $a.intent_sha256 4194304; $checkIntent.Dispose()
  Assert-SignedTime $a
  [IO.File]::Delete($journal)
  [IO.File]::Delete($intentPath)
  [pscustomobject]@{status='FAILED_JOURNAL_ARCHIVED';command_id=$a.command_id;archive_sha256=$archivePin;approval_sha256=$ApprovalSha256}
} finally {
  if($null -ne $plainResult){[Array]::Clear($plainResult,0,$plainResult.Length)}
  if($null -ne $plainIntent){[Array]::Clear($plainIntent,0,$plainIntent.Length)}
  if($null -ne $resultLease){$resultLease.Dispose()}
  if($null -ne $intentLease){$intentLease.Dispose()}
  if($null -ne $lane){$lane.Dispose()}
  foreach($lease in $leases){$lease.Dispose()}
}
