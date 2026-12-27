param(
  [Parameter(Mandatory=$true)][string]$WorkerSid,
  [Parameter(Mandatory=$true)][string]$LabSid,
  [Parameter(Mandatory=$true)][string]$ProductionSid,
  [Parameter(Mandatory=$true)][string]$ManifestSha256,
  [Parameter(Mandatory=$true)][string]$OwnerPublicKeySha256,
  [Parameter(Mandatory=$true)][string]$SupervisorPublicKeySha256,
  [Parameter(Mandatory=$true)][string]$NodeSha256,
  [Parameter(Mandatory=$true)][string]$InventorySha256,
  [switch]$ProvisionOnly
)
$ErrorActionPreference='Stop'
# Explicit one-shot worker under its own standard account; no installation,
# scheduled task, ACL creation, key creation or production token.
# ProvisionOnly is a separate explicit two-signature, create-once mode.
$leases=[Collections.Generic.List[IO.FileStream]]::new()
$secret=$null;$payloadBytes=$null;$child=$null;$success=$false
function Assert-Pin([string]$Pin) {
  if ($Pin -cnotmatch '\A(?!0{64}\z)[a-f0-9]{64}\z') {throw 'MAX3_LAB_WORKER_PIN_REFUSED'}
}
function Assert-PlainPath([string]$Path,[bool]$Directory) {
  $info=Get-Item -LiteralPath $Path -Force -ErrorAction Stop
  if ($info.PSIsContainer -ne $Directory -or ($info.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'MAX3_LAB_WORKER_PATH_REFUSED'
  }
  for ($dir=[IO.DirectoryInfo]::new($(if($Directory){$Path}else{[IO.Path]::GetDirectoryName($Path)}));$null -ne $dir;$dir=$dir.Parent) {
    if (!$dir.Exists -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) {throw 'MAX3_LAB_WORKER_PATH_REFUSED'}
  }
}
function Assert-PrivateAcl([string]$Path) {
  $acl=Get-Acl -LiteralPath $Path
  if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $WorkerSid) {throw 'MAX3_LAB_WORKER_ACL_REFUSED'}
  $full=$false
  foreach($ace in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
    if($ace.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or
      $ace.IdentityReference.Value -cnotin @($WorkerSid,'S-1-5-18')) {throw 'MAX3_LAB_WORKER_ACL_REFUSED'}
    if($ace.IdentityReference.Value -ceq $WorkerSid -and
      ($ace.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -eq 0 -and
      ($ace.FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -eq [Security.AccessControl.FileSystemRights]::FullControl) {$full=$true}
  }
  if(!$full){throw 'MAX3_LAB_WORKER_ACL_REFUSED'}
}
function Open-PinnedFile([string]$Path,[string]$Pin,[long]$Limit,[bool]$Private=$true) {
  Assert-Pin $Pin
  Assert-PlainPath $Path $false
  if($Private){Assert-PrivateAcl $Path}
  $stream=[IO.File]::Open($Path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
  $leases.Add($stream)
  if(![MelLabWorkerFileInfo]::SingleRegularFile($stream.SafeFileHandle) -or
    $stream.Length -lt 1 -or $stream.Length -gt $Limit -or
    (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash -ine $Pin){throw 'MAX3_LAB_WORKER_FILE_PIN_REFUSED'}
  $stream.Position=0
  return $stream
}
function Read-LeasedBytes([IO.FileStream]$Stream) {
  $bytes=New-Object byte[] ([int]$Stream.Length)
  $offset=0
  while($offset -lt $bytes.Length){
    $read=$Stream.Read($bytes,$offset,$bytes.Length-$offset)
    if($read -le 0){throw 'MAX3_LAB_WORKER_FILE_READ_REFUSED'}
    $offset+=$read
  }
  return ,$bytes
}
try {
  if($PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -ne 1){throw 'MAX3_LAB_WORKER_WINDOWS_REQUIRED'}
  foreach($pin in @($ManifestSha256,$OwnerPublicKeySha256,$SupervisorPublicKeySha256,$NodeSha256,$InventorySha256)){Assert-Pin $pin}
  $ids=@($WorkerSid,$LabSid,$ProductionSid)
  if(@($ids|Select-Object -Unique).Count -ne 3){throw 'MAX3_LAB_WORKER_SID_REFUSED'}
  foreach($sid in $ids){
    $id=[Security.Principal.SecurityIdentifier]::new($sid)
    if(!$id.IsAccountSid() -or $id.Value -cne $sid -or $sid -cnotmatch '\AS-1-5-21-(?:[0-9]+-){3}[0-9]+\z'){throw 'MAX3_LAB_WORKER_SID_REFUSED'}
  }
  $impersonated=[Security.Principal.WindowsIdentity]::GetCurrent($true)
  if($null -ne $impersonated){$impersonated.Dispose();throw 'MAX3_LAB_WORKER_SID_REFUSED'}
  $identity=[Security.Principal.WindowsIdentity]::GetCurrent()
  try{
    if($identity.User.Value -cne $WorkerSid -or @($identity.Groups|ForEach-Object {$_.Value}) -contains 'S-1-5-32-544'){
      throw 'MAX3_LAB_WORKER_SID_REFUSED'
    }
  }finally{$identity.Dispose()}
  Add-Type -Language CSharp -TypeDefinition @'
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class MelLabWorkerFileInfo {
  [StructLayout(LayoutKind.Sequential)]
  private struct Info {
    public uint Attributes;
    public System.Runtime.InteropServices.ComTypes.FILETIME Creation,Access,Write;
    public uint Volume,SizeHigh,SizeLow,Links,IndexHigh,IndexLow;
  }
  [DllImport("kernel32.dll",SetLastError=true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool GetFileInformationByHandle(SafeFileHandle handle,out Info info);
  public static bool SingleRegularFile(SafeFileHandle handle) {
    Info info;
    return handle!=null&&!handle.IsInvalid&&GetFileInformationByHandle(handle,out info)&&
      info.Links==1&&(info.Attributes&0x410)==0;
  }
}
'@
  $root=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'MEL-Max3-Lab'
  $worker=Join-Path $root 'worker'
  $code=Join-Path $worker 'code'
  $tmp=Join-Path $worker 'tmp'
  foreach($dir in @($root,$worker,$code,$tmp)){Assert-PlainPath $dir $true;Assert-PrivateAcl $dir}
  if(!(Get-Acl -LiteralPath $root).AreAccessRulesProtected){throw 'MAX3_LAB_WORKER_ACL_REFUSED'}
  if(([IO.DriveInfo]::new([IO.Path]::GetPathRoot($root))).DriveFormat -cne 'NTFS'){throw 'MAX3_LAB_WORKER_PATH_REFUSED'}
  # A single exclusive lease covers the worker's entire native launch or
  # provision operation. OS releases it on exit; never delete the lease file.
  $lockPath=Join-Path $worker 'mission-lease.lock'
  if(Test-Path -LiteralPath $lockPath){Assert-PlainPath $lockPath $false;Assert-PrivateAcl $lockPath}
  $missionLease=[IO.File]::Open($lockPath,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
  $leases.Add($missionLease)
  Assert-PlainPath $lockPath $false;Assert-PrivateAcl $lockPath
  if(![MelLabWorkerFileInfo]::SingleRegularFile($missionLease.SafeFileHandle) -or $missionLease.Length -ne 0){throw 'MAX3_LAB_WORKER_LEASE_REFUSED'}
  $manifestLeaf=if($ProvisionOnly){'provision-manifest.json'}else{'launch-manifest.json'}
  $manifestStream=Open-PinnedFile (Join-Path $worker $manifestLeaf) $ManifestSha256 32768
  $manifestBytes=Read-LeasedBytes $manifestStream
  $manifest=ConvertFrom-Json -InputObject ([Text.UTF8Encoding]::new($false,$true).GetString($manifestBytes))
  $approval=if($ProvisionOnly){$manifest.launchApproval}else{$manifest.approval}
  $expectedSchema=if($ProvisionOnly){'mel.max3.lab-worker-provision.v1'}else{'mel.max3.lab-worker-launch.v1'}
  if($approval.command_id -isnot [string] -or $approval.command_id -cnotmatch '\A[A-Za-z0-9._~-]{1,128}\z'){throw 'MAX3_LAB_WORKER_MANIFEST_REFUSED'}
  $commandHash=[Security.Cryptography.SHA256]::Create()
  try{$commandPin=[BitConverter]::ToString($commandHash.ComputeHash([Text.Encoding]::ASCII.GetBytes($approval.command_id.ToLowerInvariant()))).Replace('-','').ToLowerInvariant()}finally{$commandHash.Dispose()}
  $expectedDatabase=Join-Path $worker ('max3-lab-command-'+$commandPin+'.sqlite')
  if($manifest.schema -cne $expectedSchema -or
    $manifest.databasePath -cne $expectedDatabase -or
    $approval.owner_public_key_sha256 -cne $OwnerPublicKeySha256 -or
    $approval.supervisor_public_key_sha256 -cne $SupervisorPublicKeySha256){throw 'MAX3_LAB_WORKER_MANIFEST_REFUSED'}
  Assert-Pin $approval.scope_sha256
  Assert-Pin $approval.transport_key_sha256
  if($ProvisionOnly){
    if(Test-Path -LiteralPath $manifest.databasePath){throw 'MAX3_LAB_WORKER_DATABASE_EXISTS'}
    $workerAcl=Get-Acl -LiteralPath $worker
    $inherits=$false
    foreach($ace in $workerAcl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
      if($ace.IdentityReference.Value -ceq $WorkerSid -and
         ($ace.InheritanceFlags -band [Security.AccessControl.InheritanceFlags]::ObjectInherit) -ne 0 -and
         ($ace.FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -eq [Security.AccessControl.FileSystemRights]::FullControl){$inherits=$true}
    }
    if(!$inherits){throw 'MAX3_LAB_WORKER_ACL_REFUSED'}
  }else{
    Assert-PlainPath $manifest.databasePath $false
    Assert-PrivateAcl $manifest.databasePath
  }
  # The independently pinned inventory covers every file in the worker code
  # tree; keep read leases through process exit. Never use an ambient checkout.
  $inventoryStream=Open-PinnedFile (Join-Path $worker 'code-inventory.json') $InventorySha256 1048576
  $inventory=ConvertFrom-Json -InputObject ([Text.UTF8Encoding]::new($false,$true).GetString((Read-LeasedBytes $inventoryStream)))
  if($inventory.schema -cne 'mel.max3.lab-worker-code.v1' -or $inventory.files -isnot [array] -or
    $inventory.files.Count -lt 1 -or $inventory.files.Count -gt 4096){throw 'MAX3_LAB_WORKER_INVENTORY_REFUSED'}
  $seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  foreach($item in $inventory.files){
    if($item.path -isnot [string] -or $item.path -cnotmatch '\A[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)*\z' -or
      @($item.path.Split('/')|Where-Object {$_ -match '\.$' -or $_ -match '^(?i:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)'}).Count -ne 0 -or !$seen.Add($item.path)){
      throw 'MAX3_LAB_WORKER_INVENTORY_REFUSED'
    }
    $null=Open-PinnedFile (Join-Path $code ($item.path.Replace('/','\'))) $item.sha256 33554432
  }
  if(!$seen.Contains('package.json') -or !$seen.Contains('scripts/max3-lab-command-worker.mjs')){throw 'MAX3_LAB_WORKER_INVENTORY_REFUSED'}
  if($ProvisionOnly -and !$seen.Contains('scripts/max3-lab-mission-provision.mjs')){throw 'MAX3_LAB_WORKER_INVENTORY_REFUSED'}
  # Node must not resolve an unlisted ancestor package or node_modules.
  for($dir=[IO.DirectoryInfo]::new($worker);$null -ne $dir;$dir=$dir.Parent){
    if((Test-Path -LiteralPath (Join-Path $dir.FullName 'node_modules')) -or
       (Test-Path -LiteralPath (Join-Path $dir.FullName 'package.json'))){throw 'MAX3_LAB_WORKER_INVENTORY_REFUSED'}
  }
  # Reject unlisted files and aliases using explicit traversal (never follow
  # a junction via recursive enumeration).
  $dirs=[Collections.Generic.Stack[string]]::new();$dirs.Push($code);$count=0
  while($dirs.Count -gt 0){
    $dir=$dirs.Pop()
    foreach($path in [IO.Directory]::EnumerateFileSystemEntries($dir)){
      $count++
      if($count -gt 8192){throw 'MAX3_LAB_WORKER_INVENTORY_REFUSED'}
      $info=Get-Item -LiteralPath $path -Force
      if($info.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'MAX3_LAB_WORKER_INVENTORY_REFUSED'}
      if($info.PSIsContainer){$dirs.Push($path)}
      else{
        $relative=$path.Substring($code.Length+1).Replace('\','/')
        if(!$seen.Remove($relative)){throw 'MAX3_LAB_WORKER_INVENTORY_REFUSED'}
      }
    }
  }
  if($seen.Count -ne 0){throw 'MAX3_LAB_WORKER_INVENTORY_REFUSED'}
  $node=Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'nodejs\node.exe'
  $null=Open-PinnedFile $node $NodeSha256 268435456 $false
  $entryLeaf=if($ProvisionOnly){'scripts\max3-lab-mission-provision.mjs'}else{'scripts\max3-lab-command-worker.mjs'}
  $entry=Join-Path $code $entryLeaf
  Assert-PlainPath $entry $false
  # The key is provisioned separately under the worker's DPAPI identity.
  # No plaintext key file, console prompt, argument, or environment value.
  $keyPath=Join-Path $worker 'worker-transport-key.dpapi'
  Assert-PlainPath $keyPath $false;Assert-PrivateAcl $keyPath
  $keyStream=[IO.File]::Open($keyPath,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
  $leases.Add($keyStream)
  if(![MelLabWorkerFileInfo]::SingleRegularFile($keyStream.SafeFileHandle) -or $keyStream.Length -lt 1 -or $keyStream.Length -gt 8192){throw 'MAX3_LAB_WORKER_KEY_REFUSED'}
  Add-Type -AssemblyName System.Security
  $sha=[Security.Cryptography.SHA256]::Create()
  try{
    $entropy=$sha.ComputeHash([Text.Encoding]::UTF8.GetBytes('mel.max3.lab-worker-transport/v1|'+$WorkerSid+'|'+$approval.scope_sha256))
    $secret=[Security.Cryptography.ProtectedData]::Unprotect((Read-LeasedBytes $keyStream),$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
    if($secret.Length -ne 32 -or @($secret|Where-Object {$_ -ne 0}).Count -eq 0 -or ([BitConverter]::ToString($sha.ComputeHash($secret)).Replace('-','').ToLowerInvariant()) -cne $approval.transport_key_sha256){
      throw 'MAX3_LAB_WORKER_KEY_REFUSED'
    }
  }finally{$sha.Dispose()}
  if(!$ProvisionOnly){
  # The native pipe may not exist yet. Wait for availability without opening
  # the pipe or consuming a challenge, then Node must obtain a real proof.
  Add-Type -Language CSharp -TypeDefinition @'
using System.Runtime.InteropServices;
public static class MelLabWorkerPipeWait {
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
  public static extern bool WaitNamedPipe(string name,uint timeout);
}
'@
  $pipe='\\.\pipe\MEL-Max3-Admission-v1-'+$approval.scope_sha256
  $clock=[Diagnostics.Stopwatch]::StartNew()
  while($true){
    if($clock.ElapsedMilliseconds -ge 90000 -or [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge [long]$approval.expires_at){
      throw 'MAX3_LAB_WORKER_PIPE_TIMEOUT'
    }
    if([MelLabWorkerPipeWait]::WaitNamedPipe($pipe,100)){break}
    if([Runtime.InteropServices.Marshal]::GetLastWin32Error() -notin @(2,121,231)){throw 'MAX3_LAB_WORKER_PIPE_REFUSED'}
    Start-Sleep -Milliseconds 50
  }
  }
  $psi=[Diagnostics.ProcessStartInfo]::new()
  $psi.FileName=$node
  $psi.Arguments='"'+$entry+'" --manifest-sha256 '+$ManifestSha256+' --owner-pin '+$OwnerPublicKeySha256+' --supervisor-pin '+$SupervisorPublicKeySha256
  $psi.WorkingDirectory=$code;$psi.UseShellExecute=$false;$psi.RedirectStandardInput=$true;$psi.CreateNoWindow=$true
  if($ProvisionOnly){$psi.RedirectStandardOutput=$true}
  $psi.EnvironmentVariables.Clear()
  $windows=[Environment]::GetFolderPath('Windows')
  foreach($name in @('PATH','NODE_OPTIONS','NODE_PATH','HOMEDRIVE','HOMEPATH','LOGONSERVER','USERDOMAIN','USERNAME','USERPROFILE')){$psi.EnvironmentVariables[$name]=''}
  $psi.EnvironmentVariables['SystemRoot']=$windows;$psi.EnvironmentVariables['WINDIR']=$windows
  $psi.EnvironmentVariables['SystemDrive']=[IO.Path]::GetPathRoot($windows).TrimEnd('\')
  $psi.EnvironmentVariables['TEMP']=$tmp;$psi.EnvironmentVariables['TMP']=$tmp
  $payload=@{manifest_base64=[Convert]::ToBase64String($manifestBytes);transport_secret=([BitConverter]::ToString($secret).Replace('-','').ToLowerInvariant())}|ConvertTo-Json -Compress
  $payloadBytes=[Text.Encoding]::ASCII.GetBytes($payload)
  $child=[Diagnostics.Process]::Start($psi)
  if($ProvisionOnly){$receiptTask=$child.StandardOutput.ReadToEndAsync()}
  $child.StandardInput.BaseStream.Write($payloadBytes,0,$payloadBytes.Length);$child.StandardInput.Close()
  [Array]::Clear($payloadBytes,0,$payloadBytes.Length);[Array]::Clear($secret,0,$secret.Length)
  Remove-Variable payload -ErrorAction SilentlyContinue
  if(!$child.WaitForExit(185000)){throw 'MAX3_LAB_WORKER_PROCESS_TIMEOUT'}
  if($child.ExitCode -ne 0){throw 'MAX3_LAB_WORKER_PROCESS_REFUSED'}
  if($ProvisionOnly){
    Assert-PlainPath $manifest.databasePath $false;Assert-PrivateAcl $manifest.databasePath
    $receiptText=$receiptTask.GetAwaiter().GetResult().Trim()
    if($receiptText.Length -gt 4096){throw 'MAX3_LAB_WORKER_RECEIPT_REFUSED'}
    $receipt=ConvertFrom-Json -InputObject $receiptText
    if($receipt.schema -cne 'mel.max3.lab-mission-provision-receipt.v1' -or
       $receipt.status -cne 'PENDING_NATIVE_ADMISSION' -or
       $receipt.command_id -cne $manifest.draft.command_id -or
       $receipt.plan_sha256 -cne $approval.plan_sha256 -or
       $receipt.expires_at -ne $approval.expires_at){throw 'MAX3_LAB_WORKER_RECEIPT_REFUSED'}
    Assert-Pin $receipt.provision_sha256
    Write-Output $receiptText
  }
  $success=$true
}finally{
  try{
    if($null -ne $child){try{if(!$child.HasExited){$child.Kill();if(!$child.WaitForExit(5000)){throw 'MAX3_LAB_WORKER_STOP_UNCONFIRMED'}}}finally{$child.Dispose()}}
  }finally{
    if($null -ne $payloadBytes){[Array]::Clear($payloadBytes,0,$payloadBytes.Length)}
    if($null -ne $secret){[Array]::Clear($secret,0,$secret.Length)}
    for($i=$leases.Count-1;$i -ge 0;$i--){$leases[$i].Dispose()}
  }
}
if(!$success){exit 2}
