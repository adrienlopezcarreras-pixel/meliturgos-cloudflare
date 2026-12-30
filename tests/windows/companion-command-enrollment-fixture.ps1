param(
 [Parameter(Mandatory=$true)][ValidateSet('Invite','Lab','Worker')][string]$Phase,
 [Parameter(Mandatory=$true)][string]$LabSid,
 [Parameter(Mandatory=$true)][string]$WorkerSid,
 [Parameter(Mandatory=$true)][string]$ProductionSid,
 [Parameter(Mandatory=$true)][string]$RunId
)
$ErrorActionPreference='Stop'
# Runs only in the disposable accounts set up by the hosted runner harness.
if ($RunId -cnotmatch '\A[0-9a-f]{32}\z' -or
    [IO.Path]::GetFileName($PSScriptRoot) -cnotmatch '\Amax3-native-storage-fixture-[0-9a-f]{32}\z') {throw 'MAX3_ENROLLMENT_FIXTURE_SCOPE'}
. (Join-Path $PSScriptRoot 'max3-lab-command-auth.ps1')
. (Join-Path $PSScriptRoot 'max3-lab-command-enrollment.ps1')
Add-Type -Path (Join-Path $PSScriptRoot 'max3-lab-credential-store.cs')
$binding=@{lab_id=($RunId+$RunId);pairing_id=('b'*32);device_id='max3-lab-enrollment-fixture';source_sha=('c'*40);key_id=('d'*32)}
$digest='a'*64
$scope=Get-Max3LabEnrollmentScope $binding
$expected=if($Phase -ceq 'Lab'){$LabSid}else{$WorkerSid}
$root=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'MEL-Max3-Lab'
function Assert-Test([bool]$Condition,[string]$Code){if(!$Condition){throw ('MAX3_ENROLLMENT_FIXTURE_'+$Code)}}
function Reject-Test([scriptblock]$Action,[string]$Code){
  $denied=$false
  try{& $Action|Out-Null}catch{$denied=$true}
  if(!$denied){throw ('MAX3_ENROLLMENT_FIXTURE_ACCEPTED_'+$Code)}
}
function Create-TestPrivateDirectory([string]$Path) {
  if(Test-Path -LiteralPath $Path){throw 'MAX3_ENROLLMENT_FIXTURE_ROOT_EXISTS'}
  $sid=[Security.Principal.SecurityIdentifier]::new($expected)
  $system=[Security.Principal.SecurityIdentifier]::new('S-1-5-18')
  $acl=[Security.AccessControl.DirectorySecurity]::new()
  $acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
  $inherit=[Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit
  foreach($id in @($sid,$system)){
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($id,[Security.AccessControl.FileSystemRights]::FullControl,$inherit,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow))
  }
  $null=[IO.Directory]::CreateDirectory($Path,$acl)
}
if($Phase -ceq 'Invite'){
  Assert-Max3LabEnrollmentContext $binding $LabSid $WorkerSid $ProductionSid 'worker'
  Create-TestPrivateDirectory $root
  Create-TestPrivateDirectory (Join-Path $root 'worker')
  Reject-Test {New-Max3LabSupervisorEnrollmentKey $binding $LabSid $WorkerSid $ProductionSid} 'CROSS_ROLE'
  $invite=New-Max3LabWorkerEnrollmentInvite $binding $LabSid $WorkerSid $ProductionSid
  Reject-Test {New-Max3LabWorkerEnrollmentInvite $binding $LabSid $WorkerSid $ProductionSid} 'OVERWRITE_CNG'
  [ordered]@{marker='MAX3_NATIVE_ENROLLMENT_INVITE_OK';invite=[Convert]::ToBase64String($invite.InviteBytes);invite_pin=$invite.InviteSha256}|ConvertTo-Json -Compress
  exit 0
}
$record=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'enrollment-record.json') -Raw | ConvertFrom-Json
$inviteBytes=[Convert]::FromBase64String($record.invite)
$invitePin=[string]$record.invite_pin
if($Phase -ceq 'Lab'){
  Assert-Max3LabEnrollmentContext $binding $LabSid $WorkerSid $ProductionSid 'lab'
  Create-TestPrivateDirectory $root
  Reject-Test {New-Max3LabWorkerEnrollmentInvite $binding $LabSid $WorkerSid $ProductionSid} 'CROSS_ROLE'
  Reject-Test {New-Max3LabCommandEnrollment $binding $LabSid $WorkerSid $ProductionSid $digest $inviteBytes ('f'*64)} 'BAD_INVITE_PIN'
  $supervisor=New-Max3LabSupervisorEnrollmentKey $binding $LabSid $WorkerSid $ProductionSid
  $name='MEL-MAX3-LAB-ADMISSION-'+$scope
  try {
    Reject-Test {New-Max3LabSupervisorEnrollmentKey $binding $LabSid $WorkerSid $ProductionSid} 'OVERWRITE_SUPERVISOR'
    $result=New-Max3LabCommandEnrollment $binding $LabSid $WorkerSid $ProductionSid $digest $inviteBytes $invitePin
    Save-Max3LabCommandEnrollment $binding $LabSid $WorkerSid $ProductionSid $digest $result.BootstrapBytes $result.BootstrapSha256 $result.TransportKeySha256
    Reject-Test {Save-Max3LabCommandEnrollment $binding $LabSid $WorkerSid $ProductionSid $digest $result.BootstrapBytes $result.BootstrapSha256 $result.TransportKeySha256} 'OVERWRITE_BOOTSTRAP'
    $stored=(Get-FileHash -LiteralPath (Join-Path $root 'lab-command-bootstrap-v1.json')).Hash.ToLowerInvariant()
    Assert-Test ($stored -ceq $result.BootstrapSha256) 'BOOTSTRAP_PIN'
    [ordered]@{marker='MAX3_NATIVE_ENROLLMENT_LAB_OK';invite=$record.invite;invite_pin=$invitePin
      envelope=[Convert]::ToBase64String($result.EnvelopeBytes);envelope_pin=$result.EnvelopeSha256;transport_pin=$result.TransportKeySha256
      fixture_bootstrap=[Convert]::ToBase64String($result.BootstrapBytes);supervisor_pin=$supervisor.PublicSha256}|ConvertTo-Json -Compress
  }finally{
    $key=[Security.Cryptography.CngKey]::Open($name,[Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider)
    try{$key.Delete()}finally{$key.Dispose()}
  }
  exit 0
}
Assert-Max3LabEnrollmentContext $binding $LabSid $WorkerSid $ProductionSid 'worker'
$name='MEL-MAX3-LAB-TRANSFER-'+$scope
try {
  $envelope=[Convert]::FromBase64String($record.envelope)
  $pin=[string]$record.envelope_pin;$transportPin=[string]$record.transport_pin
  Reject-Test {Complete-Max3LabWorkerEnrollment $binding $LabSid $WorkerSid $ProductionSid $digest $inviteBytes $invitePin $envelope ('f'*64) $transportPin} 'BAD_ENVELOPE_PIN'
  Reject-Test {Complete-Max3LabWorkerEnrollment $binding $LabSid $WorkerSid $ProductionSid ('f'*64) $inviteBytes $invitePin $envelope $pin $transportPin} 'BAD_MODEL'
  Reject-Test {Complete-Max3LabWorkerEnrollment $binding $LabSid $WorkerSid $ProductionSid $digest $inviteBytes $invitePin $envelope $pin ('f'*64)} 'BAD_TRANSPORT_PIN'
  $result=Complete-Max3LabWorkerEnrollment $binding $LabSid $WorkerSid $ProductionSid $digest $inviteBytes $invitePin $envelope $pin $transportPin
  Save-Max3LabWorkerEnrollment $binding $LabSid $WorkerSid $ProductionSid $result.WorkerDpapiBytes $result.WorkerDpapiSha256 $transportPin
  Reject-Test {Save-Max3LabWorkerEnrollment $binding $LabSid $WorkerSid $ProductionSid $result.WorkerDpapiBytes $result.WorkerDpapiSha256 $transportPin} 'OVERWRITE_WORKER'
  $stored=(Get-FileHash -LiteralPath (Join-Path $root 'worker\worker-transport-key.dpapi')).Hash.ToLowerInvariant()
  Assert-Test ($stored -ceq $result.WorkerDpapiSha256) 'WORKER_PIN'
  # Exact fixture bootstrap DPAPI ciphertext, with correct entropy but wrong
  # Windows identity, must not decrypt. No plaintext is emitted.
  $bootstrap=([Text.UTF8Encoding]::new($false,$true)).GetString([Convert]::FromBase64String($record.fixture_bootstrap))|ConvertFrom-Json
  $sha=[Security.Cryptography.SHA256]::Create()
  try{
    $entropy=$sha.ComputeHash([Text.Encoding]::UTF8.GetBytes((@('mel.max3.lab-command-bootstrap/v1',$LabSid,$ProductionSid,$digest,$transportPin,
      $binding.lab_id,$binding.pairing_id,$binding.device_id,$binding.source_sha,$binding.key_id) -join '|')))
    Assert-Test ($bootstrap.lab_sid -ceq $LabSid -and $bootstrap.transport_key_sha256 -ceq $transportPin -and $bootstrap.mimo_digest -ceq $digest) 'BOOTSTRAP_BINDING'
    $protected=[Convert]::FromBase64String($bootstrap.key_protected)
    $unexpected=$null;$denied=$false
    try{$unexpected=[Security.Cryptography.ProtectedData]::Unprotect($protected,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)}
    catch{if($_.Exception.GetBaseException() -isnot [Security.Cryptography.CryptographicException]){throw};$denied=$true}
    finally{if($null -ne $unexpected){[Array]::Clear($unexpected,0,$unexpected.Length)}}
    Assert-Test $denied 'CROSS_ACCOUNT_DPAPI'
  }finally{$sha.Dispose()}
  [ordered]@{marker='MAX3_NATIVE_ENROLLMENT_CROSS_ACCOUNT_OK';transport_pin=$result.TransportKeySha256}|ConvertTo-Json -Compress
}finally{
  $key=[Security.Cryptography.CngKey]::Open($name,[Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider)
  try{$key.Delete()}finally{$key.Dispose()}
}
