param([string]$LabSid,[string]$WorkerSid,[string]$ProductionSid)
$ErrorActionPreference='Stop'
# Invoked only by the hosted disposable account harness, not on the owner PC.
if ([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -cne $LabSid -or $LabSid -ceq $WorkerSid -or $LabSid -ceq $ProductionSid) {throw 'FIXTURE_IDENTITY'}
$localRoot=[Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
if ([string]::IsNullOrWhiteSpace($localRoot)) { throw 'MAX3_LAB_PROFILE_PATH_REFUSED' }
$root=Join-Path $localRoot 'MEL-Max3-Lab'
if(Test-Path -LiteralPath $root){throw 'FIXTURE_ROOT_PRESENT'}
$acl=[Security.AccessControl.DirectorySecurity]::new()
$acl.SetOwner([Security.Principal.SecurityIdentifier]::new($LabSid))
$acl.SetAccessRuleProtection($true,$false)
$inherit=[Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit
foreach($sid in @($LabSid,'S-1-5-18')){
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($sid),
    [Security.AccessControl.FileSystemRights]::FullControl,$inherit,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow))
}
$null=[IO.Directory]::CreateDirectory($root,$acl)
$utf8=[Text.UTF8Encoding]::new($false)
$node=Join-Path $PSScriptRoot 'node.exe'
$verifier=Join-Path $PSScriptRoot 'max3-lab-journal-recovery.mjs'
$recover=Join-Path $PSScriptRoot 'recover-max3-lab-failed-journal.ps1'
$signer=Join-Path $PSScriptRoot 'max3-lab-journal-recovery-fixture.mjs'
$approvalPath=Join-Path $root 'fixture-approval.json'
$journal=Join-Path $root 'max3-lab-mimo-result.bin'
$intent=$journal+'.lab-intent'
function Pin($p){(Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant()}
try{
  Add-Type -AssemblyName System.Security
  $stamp=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $launchEnd=$stamp-10000
  $cfg=@{server_url='http://127.0.0.1:17693';computer_id='max3-lab-fixture';remote_access_enabled=$false;local_compute_enabled=$false;local_compute_gpu_enabled=$false;local_compute_profile='performance'}
  [IO.File]::WriteAllText((Join-Path $root 'computer.json'),($cfg|ConvertTo-Json -Compress),$utf8)
  [IO.File]::WriteAllBytes(($journal+'.lane-lock'),[byte[]]@())
  $i=@{schema='mel.max3.lab-mimo-intent.v1';command_id='lab-command-fixture';plan_sha256=('ab'*32);source_sha=('cd'*20);model_digest=('ef'*32);expires_at=$launchEnd;device_id='max3-lab-fixture'}
  $r=@{command_id='lab-command-fixture';ok=$false;error_code='SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED';result=@{outputs=@()}}
  foreach($entry in @(@{path=$journal;body=$r},@{path=$intent;body=$i})){
    $plain=$utf8.GetBytes(($entry.body|ConvertTo-Json -Depth 8 -Compress))
    try{[IO.File]::WriteAllBytes($entry.path,[Security.Cryptography.ProtectedData]::Protect($plain,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))}
    finally{[Array]::Clear($plain,0,$plain.Length)}
  }
  $resultPin=Pin $journal;$intentPin=Pin $intent
  $unsigned=@{schema='mel.max3.lab-journal-recovery.v1';operation='ARCHIVE_FAILED_JOURNAL_ONLY';status='FAILED';database_sha256=('11'*32);
    scope_sha256=('22'*32);approval_sha256=('33'*32);command_id=$i.command_id;device_id=$i.device_id;source_sha=$i.source_sha;
    model_digest=$i.model_digest;plan_sha256=$i.plan_sha256;error_code=$r.error_code;claimed_at=$launchEnd-20000;
    finished_at=$launchEnd-10000;launch_expires_at=$launchEnd;lab_sid=$LabSid;worker_sid=$WorkerSid;production_sid=$ProductionSid;
    intent_sha256=$intentPin;result_sha256=$resultPin;nonce=('44'*32);issued_at=$stamp;expires_at=$stamp+240000}
  $json=($unsigned|ConvertTo-Json -Compress)
  $signed=$json|& $node $signer
  if($LASTEXITCODE -ne 0){throw 'FIXTURE_SIGN_FAILED'}
  $record=$signed|ConvertFrom-Json
  [IO.File]::WriteAllText($approvalPath,$signed,$utf8)
  $params=@{ApprovalFile=$approvalPath;ApprovalSha256=(Pin $approvalPath);OwnerPublicKeySha256=$record.approval.owner_public_key_sha256;
    NodeExe=$node;NodeSha256=(Pin $node);VerifierFile=$verifier;VerifierSha256=(Pin $verifier)}
  # Collision must leave both ciphertexts and preexisting archive unchanged.
  $archive=Join-Path $root ('max3-lab-recovered-failure-'+$resultPin+'.json')
  [IO.File]::WriteAllText($archive,'fixture-collision',$utf8)
  $denied=$false
  try{& $recover @params|Out-Null}catch{$denied=$true}
  if(!$denied -or (Pin $journal) -cne $resultPin -or (Pin $intent) -cne $intentPin -or [IO.File]::ReadAllText($archive) -cne 'fixture-collision'){throw 'FIXTURE_COLLISION_UNSAFE'}
  [IO.File]::Delete($archive)
  $ok=& $recover @params
  if($ok.status -cne 'FAILED_JOURNAL_ARCHIVED' -or (Test-Path -LiteralPath $journal) -or (Test-Path -LiteralPath $intent) -or
      !(Test-Path -LiteralPath ($journal+'.lane-lock')) -or (Pin $archive) -cne $ok.archive_sha256){throw 'FIXTURE_RECOVERY_FAILED'}
  $saved=[IO.File]::ReadAllText($archive)|ConvertFrom-Json
  if($saved.intent_sha256 -cne $intentPin -or $saved.result_sha256 -cne $resultPin -or $saved.status -cne 'FAILED'){throw 'FIXTURE_ARCHIVE_INVALID'}
  $denied=$false
  try{& $recover @params|Out-Null}catch{$denied=$true}
  if(!$denied){throw 'FIXTURE_REPLAY'}
  Write-Output 'MAX3_LAB_OFFLINE_RECOVERY_FIXTURE_OK'
}finally{
  # Only the disposable root created above; never a preexisting lab root.
  Remove-Item -LiteralPath $root -Recurse -Force
}
