param([Parameter(Mandatory=$true)][ValidateSet('Pair','Status')][string]$Stage)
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
. (Join-Path $PSScriptRoot '../../scripts/max3-lab-pairing-client.ps1')
$recordFile=Join-Path $base 'synthetic-enrollment.json'
$root=Join-Path $base 'MEL-Max3-Lab'
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
try { $sid=$identity.User } finally { $identity.Dispose() }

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
    # Synthetic contrasting SID is explicitly not an independent authority.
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
    $status=Get-Max3LabHaltedStatusAtRoot $base $record
    if ($status.ok -ne $true -or $status.status -cne 'PAIRED_HALTED' -or
        $status.activation_allowed -ne $false -or $status.worker_proof_verified -ne $true -or
        $status.storage_verified -ne $true -or $status.independent_authority_verified -ne $false -or
        $status.PSObject.Properties.Name -contains 'token') { throw 'MAX3_LAB_PERSISTENT_STATUS_INVALID' }
  }
  Write-Output 'MAX3_LAB_PERSISTENT_NATIVE_RESTART_DPAPI_STATUS_OK'
}
