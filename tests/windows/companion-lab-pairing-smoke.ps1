$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../../scripts/max3-lab-pairing-client.ps1')

function Assert-FixtureDenied([scriptblock]$Action) {
  $denied=$false
  try { $null = & $Action } catch { $denied=$true }
  if (-not $denied) { throw 'MAX3_LAB_FIXTURE_UNEXPECTED_ACCEPTANCE' }
}
function Get-FixtureTokenHash($Envelope, $Ticket, [long]$Now) {
  $cipher=[Convert]::FromBase64String($Envelope.token_protected)
  $scope=[Security.Cryptography.DataProtectionScope]::CurrentUser
  Assert-FixtureDenied { [Security.Cryptography.ProtectedData]::Unprotect($cipher,$null,$scope) }
  $changed=@{}
  foreach ($name in $Ticket.Keys) { $changed[$name]=$Ticket[$name] }
  $changed.nonce='44'*32
  Assert-FixtureDenied {
    [Security.Cryptography.ProtectedData]::Unprotect($cipher,(Get-Max3LabCredentialEntropy $changed $Now),$scope)
  }
  $plain=[Security.Cryptography.ProtectedData]::Unprotect($cipher,(Get-Max3LabCredentialEntropy $Ticket $Now),$scope)
  $sha=[Security.Cryptography.SHA256]::Create()
  try {
    if ($plain.Length -ne 43) { throw 'MAX3_LAB_FIXTURE_TOKEN_LENGTH' }
    return (ConvertTo-Max3LabHex ($sha.ComputeHash($plain)))
  } finally { [Array]::Clear($plain,0,$plain.Length); $sha.Dispose() }
}

function Get-FixtureEnvelopeBytes($Envelope) {
  return ,([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $Envelope -Compress -Depth 8)))
}
function Get-FixtureSha256([byte[]]$Bytes) {
  $sha=[Security.Cryptography.SHA256]::Create()
  try { return (ConvertTo-Max3LabHex ($sha.ComputeHash($Bytes))) } finally { $sha.Dispose() }
}
function New-FixtureEnrollment($Envelope,[byte[]]$Bytes,[string]$TokenHash) {
  $identity=[Security.Principal.WindowsIdentity]::GetCurrent()
  try { $sid=$identity.User.Value } finally { $identity.Dispose() }
  # The fixture has no independent second Windows account. A synthetic SID
  # exercises the equality guard only; it is not evidence of physical isolation.
  $production='S-1-5-21-111-222-333-1001'
  if ($sid -ceq $production) { $production='S-1-5-21-111-222-333-1002' }
  return @{schema='mel.max3.lab-enrollment-evidence/v1';status='PAIRED_HALTED';activation_allowed=$false
    lab_sid=$sid;production_sid=$production;envelope_sha256=(Get-FixtureSha256 $Bytes);token_sha256=$TokenHash
    pairing_id=$Envelope.pairing_id;computer_id=$Envelope.computer_id;source_sha=$Envelope.source_sha
    pairing_nonce=$Envelope.pairing_nonce;pairing_expires_at=$Envelope.pairing_expires_at
    receipt_proof=$Envelope.receipt_proof;reconciliation_nonce=$Envelope.reconciliation_nonce}
}

# Public synthetic test vector, never a deployment credential.
[byte[]]$secret = @(for ($i=0; $i -lt 32; $i++) { 0xab })
$ticket=@{pairing_id=('11'*16); device_id='max3-lab-fixture'; source_sha=('22'*20); expires_at=[long]50000; nonce=('33'*32)}
$proof=@{ok=$true; schema='mel.max3.lab-pairing/v1'; proof='2bcd823ae65de2a3e7a888a3bb2c048f26070cfe19f062ca26ae31e8f0bdedef'}
$confirmation=New-Max3LabPairingConfirmation $ticket $secret $proof 1000
if ($confirmation.confirmation -cne '285c7457b0e9f54975fddc457b6399dda0e5a86b3428b000d8001bdb94c1e811') { throw 'MAX3_LAB_FIXTURE_HMAC_MISMATCH' }
Assert-FixtureDenied { New-Max3LabPairingConfirmation $ticket $secret @{ok=$true; schema=$proof.schema; proof=('00'*32)} 1000 }
$receipt=@{ok=$true; schema=$proof.schema; pairing_id=$ticket.pairing_id; device_id=$ticket.device_id; source_sha=$ticket.source_sha; status='PAIRED_HALTED'; activation_allowed=$false; receipt_proof='d375acc768888efbd0bda6bf094be701fb00b36e16be446f7801e7f293bda7a5'}
$fixture=New-Max3LabCredentialEnvelope $ticket $secret $receipt 1000
if ((Get-FixtureTokenHash $fixture $ticket 1000) -cne '94acdabc655c89330b8e62be00334d9aa836627e1ac8c73c29d41f366734cd00') { throw 'MAX3_LAB_FIXTURE_TOKEN_MISMATCH' }
# The fixed ticket expired decades ago according to the real clock. Its
# historical envelope remains decryptable only for the exact enrollment.
$bytes=Get-FixtureEnvelopeBytes $fixture
$record=New-FixtureEnrollment $fixture $bytes '94acdabc655c89330b8e62be00334d9aa836627e1ac8c73c29d41f366734cd00'
Assert-FixtureDenied { Assert-Max3LabPairingTicket $ticket ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) }
$validation=Test-Max3LabEnrolledCredential $bytes $record
if ($validation.ok -ne $true -or $validation.activation_allowed -ne $false -or
    $validation.independent_authority_verified -ne $false -or
    $validation.token_sha256 -cne $record.token_sha256 -or $validation.PSObject.Properties.Name -contains 'token') {
  throw 'MAX3_LAB_FIXTURE_HISTORICAL_CREDENTIAL_INVALID'
}
Assert-FixtureDenied { Test-Max3LabEnrolledCredential $bytes @{} }
$wrong=$record.Clone(); $wrong.production_sid=$record.lab_sid
Assert-FixtureDenied { Test-Max3LabEnrolledCredential $bytes $wrong }
$wrong=$record.Clone(); $wrong.lab_sid=$record.production_sid; $wrong.production_sid=$record.lab_sid
Assert-FixtureDenied { Test-Max3LabEnrolledCredential $bytes $wrong }
$wrong=$record.Clone(); $wrong.token_sha256='00'*32
Assert-FixtureDenied { Test-Max3LabEnrolledCredential $bytes $wrong }
$wrong=$record.Clone(); $wrong.source_sha='44'*20
Assert-FixtureDenied { Test-Max3LabEnrolledCredential $bytes $wrong }
$mutated=[byte[]]$bytes.Clone(); $mutated[0]=$mutated[0] -bxor 1
Assert-FixtureDenied { Test-Max3LabEnrolledCredential $mutated $record }
foreach ($name in @('activation_allowed','remote_access_enabled','local_compute_enabled','allowed_apps','allowed_paths','server_url','token_protected')) {
  $altered=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString($bytes))
  switch ($name) {
    'allowed_apps' { $altered.$name=@('cmd') }
    'allowed_paths' { $altered.$name=@('C:\fixture') }
    'server_url' { $altered.$name='http://localhost:17693' }
    'token_protected' { $altered.$name='AAAA' }
    default { $altered.$name=$true }
  }
  $alteredBytes=Get-FixtureEnvelopeBytes $altered
  $wrong=$record.Clone(); $wrong.envelope_sha256=Get-FixtureSha256 $alteredBytes
  Assert-FixtureDenied { Test-Max3LabEnrolledCredential $alteredBytes $wrong }
}
Write-Output 'MAX3_LAB_HISTORICAL_DPAPI_VALIDATION_OK'

# Real NTFS/DPAPI persistence on an isolated disposable root. No writes to
# the actual profile, no account provisioning and no physical startup.
function Test-FixtureCredentialStore([byte[]]$Bytes, $Record, [switch]$VerifyStatus) {
  $base=Join-Path ([IO.Path]::GetTempPath()) ('max3-credential-fixture-'+[Guid]::NewGuid().ToString('N'))
  $root=Join-Path $base 'MEL-Max3-Lab'
  $leaf=Join-Path $root 'lab-credential-v1.json'
  $prod=Join-Path $base 'MEL'
  $sentinel=Join-Path $prod 'computer.json'
  $alias=Join-Path $root 'alias.json'
  $junctionBase=Join-Path $base 'junction-fixture'
  $junction=Join-Path $junctionBase 'MEL-Max3-Lab'
  $sid=[Security.Principal.SecurityIdentifier]::new($Record.lab_sid)
  $system=[Security.Principal.SecurityIdentifier]::new([Security.Principal.WellKnownSidType]::LocalSystemSid,$null)
  $world=[Security.Principal.SecurityIdentifier]::new([Security.Principal.WellKnownSidType]::WorldSid,$null)
  $acl=[Security.AccessControl.DirectorySecurity]::new()
  $acl.SetOwner($sid); $acl.SetAccessRuleProtection($true,$false)
  foreach ($id in @($sid,$system)) {
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($id,
      [Security.AccessControl.FileSystemRights]::FullControl,
      ([Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit),
      [Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow))
  }
  $allowWorld=[Security.AccessControl.FileSystemAccessRule]::new($world,[Security.AccessControl.FileSystemRights]::Read,
    [Security.AccessControl.AccessControlType]::Allow)
  try {
    $null=[IO.Directory]::CreateDirectory($base)
    $null=[IO.Directory]::CreateDirectory($prod)
    [IO.File]::WriteAllText($sentinel,'inert-production-sentinel')
    Assert-FixtureDenied { Save-Max3LabEnrolledCredentialAtRoot $base $Bytes $Record }
    if ([IO.Directory]::Exists($root)) { throw 'MAX3_LAB_FIXTURE_IMPLICIT_PROVISIONING' }
    $null=[IO.Directory]::CreateDirectory($root,$acl)
    $wrong=$Record.Clone();$wrong.production_sid=$Record.lab_sid
    Assert-FixtureDenied { Save-Max3LabEnrolledCredentialAtRoot $base $Bytes $wrong }
    $wrong=$Record.Clone();$wrong.envelope_sha256='00'*32
    Assert-FixtureDenied { Save-Max3LabEnrolledCredentialAtRoot $base $Bytes $wrong }
    $badRoot=[IO.Directory]::GetAccessControl($root)
    $badRoot.AddAccessRule($allowWorld);[IO.Directory]::SetAccessControl($root,$badRoot)
    Assert-FixtureDenied { Save-Max3LabEnrolledCredentialAtRoot $base $Bytes $Record }
    [IO.Directory]::SetAccessControl($root,$acl)
    if ([IO.File]::Exists($leaf)) { throw 'MAX3_LAB_FIXTURE_WRITE_BEFORE_VALIDATION' }
    $result=Save-Max3LabEnrolledCredentialAtRoot $base $Bytes $Record
    if ($result.ok -ne $true -or $result.storage_verified -ne $true -or $result.activation_allowed -ne $false -or
        $result.independent_authority_verified -ne $false -or $result.token_sha256 -cne $Record.token_sha256) {
      throw 'MAX3_LAB_FIXTURE_STORE_RESULT_INVALID'
    }
    $r=Read-Max3LabEnrolledCredentialAtRoot $base $Record
    if ($r.storage_verified -ne $true -or $r.token_sha256 -cne $Record.token_sha256) { throw 'MAX3_LAB_FIXTURE_REOPEN_FAILED' }
    if ($VerifyStatus) {
      $status=Get-Max3LabHaltedStatusAtRoot $base $Record
      if ($status.ok -ne $true -or $status.status -cne 'PAIRED_HALTED' -or
          $status.activation_allowed -ne $false -or $status.worker_proof_verified -ne $true -or
          $status.independent_authority_verified -ne $false -or $status.storage_verified -ne $true -or
          $status.PSObject.Properties.Name -contains 'token') { throw 'MAX3_LAB_FIXTURE_STATUS_INVALID' }
      # The HTTP fixture returns the previous success receipt for the second
      # fresh challenge. It must not be accepted as proof of this request.
      $replayDenied=$false
      try { $null=Get-Max3LabHaltedStatusAtRoot $base $Record }
      catch {
        if ($_.Exception.Message -cne 'MAX3_LAB_PAIRING_STATUS_PROOF_INVALID') { throw }
        $replayDenied=$true
      }
      if (-not $replayDenied) { throw 'MAX3_LAB_FIXTURE_STATUS_REPLAY_ACCEPTED' }
      Write-Output 'MAX3_LAB_STATUS_DPAPI_HTTP_OK'
    }
    Assert-FixtureDenied { Save-Max3LabEnrolledCredentialAtRoot $base $Bytes $Record }
    if ((Get-FixtureSha256 ([IO.File]::ReadAllBytes($leaf))) -cne $Record.envelope_sha256) { throw 'MAX3_LAB_FIXTURE_REPLACED' }
    $savedFileAcl=[IO.File]::GetAccessControl($leaf)
    $badFileAcl=[IO.File]::GetAccessControl($leaf)
    $badFileAcl.AddAccessRule($allowWorld);[IO.File]::SetAccessControl($leaf,$badFileAcl)
    Assert-FixtureDenied { Read-Max3LabEnrolledCredentialAtRoot $base $Record }
    [IO.File]::SetAccessControl($leaf,$savedFileAcl)
    $null=New-Item -ItemType HardLink -Path $alias -Target $leaf -ErrorAction Stop
    Assert-FixtureDenied { Read-Max3LabEnrolledCredentialAtRoot $base $Record }
    [IO.File]::Delete($alias)
    $null=[IO.Directory]::CreateDirectory($junctionBase)
    $null=New-Item -ItemType Junction -Path $junction -Target $root -ErrorAction Stop
    Assert-FixtureDenied { Read-Max3LabEnrolledCredentialAtRoot $junctionBase $Record }
    Assert-FixtureDenied { Save-Max3LabEnrolledCredentialAtRoot $junctionBase $Bytes $Record }
    [IO.Directory]::Delete($junction)
    # Simulate incomplete/corrupted durable data. Never auto-repair or rotate.
    [IO.File]::WriteAllBytes($leaf,[byte[]]@(1,2,3))
    Assert-FixtureDenied { Read-Max3LabEnrolledCredentialAtRoot $base $Record }
    Assert-FixtureDenied { Save-Max3LabEnrolledCredentialAtRoot $base $Bytes $Record }
    if ([IO.File]::ReadAllBytes($leaf).Length -ne 3) { throw 'MAX3_LAB_FIXTURE_PARTIAL_OVERWRITTEN' }
    if ([IO.File]::ReadAllText($sentinel) -cne 'inert-production-sentinel') { throw 'MAX3_LAB_FIXTURE_PRODUCTION_CHANGED' }
    Write-Output 'MAX3_LAB_CREDENTIAL_STORE_NTFS_DPAPI_OK'
  } finally {
    # Never recursively traverse a junction even after a fixture failure.
    if ([IO.Directory]::Exists($junction)) { [IO.Directory]::Delete($junction) }
    if ([IO.File]::Exists($alias)) { [IO.File]::Delete($alias) }
    if ([IO.Directory]::Exists($base)) { Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction Stop }
  }
}

Test-FixtureCredentialStore $bytes $record

$receipt.activation_allowed=$true
Assert-FixtureDenied { New-Max3LabCredentialEnvelope $ticket $secret $receipt 1000 }
$receipt.activation_allowed=$false
$receipt.receipt_proof=$proof.proof
Assert-FixtureDenied { New-Max3LabCredentialEnvelope $ticket $secret $receipt 1000 }
Assert-FixtureDenied { New-Max3LabPairingConfirmation $ticket $secret $proof 50000 }
Assert-FixtureDenied { Invoke-Max3LabPairingJson '/api/computer/pair' @{} }

# Real local HTTP service and disposable SQLite database from the Node fixture.
$ticket.expires_at=[long]$env:MAX3_LAB_FIXTURE_EXPIRES_AT
try {
  if ($env:MAX3_LAB_FIXTURE_RECOVER -ceq '1') {
    $uncertain=$false
    try { $null=Invoke-Max3LabPairingClient $ticket $secret }
    catch {
      if ($_.Exception.Message -cne 'MAX3_LAB_PAIRING_CONFIRM_UNCONFIRMED_DO_NOT_RETRY') { throw }
      $uncertain=$true
    }
    if (-not $uncertain) { throw 'MAX3_LAB_FIXTURE_LOST_RECEIPT_NOT_DETECTED' }
    # Explicit separate read; no retry and no pairing operation here.
    $envelope=Resolve-Max3LabPairingClient $ticket $secret
    if ($envelope.reconciliation_nonce -cnotmatch '\A[a-f0-9]{64}\z') { throw 'MAX3_LAB_FIXTURE_RECOVERY_CHALLENGE_MISSING' }
  } else {
    $envelope=Invoke-Max3LabPairingClient $ticket $secret
    if ($envelope.reconciliation_nonce -cne '') { throw 'MAX3_LAB_FIXTURE_UNEXPECTED_RECOVERY' }
  }
  if ($envelope.schema -cne 'mel.max3.lab-credential/v1' -or
      $envelope.scope -cne 'MAX3_LAB' -or $envelope.computer_id -cne $ticket.device_id -or
      $envelope.source_sha -cne $ticket.source_sha -or
      $envelope.activation_allowed -ne $false -or $envelope.remote_access_enabled -ne $false -or
      $envelope.local_compute_enabled -ne $false -or @($envelope.allowed_apps).Count -ne 0 -or
      @($envelope.allowed_paths).Count -ne 0 -or $envelope.PSObject.Properties.Name -contains 'token') {
    throw 'MAX3_LAB_FIXTURE_ENVELOPE_INVALID'
  }
  $hash=Get-FixtureTokenHash $envelope $ticket ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
  $bytes=Get-FixtureEnvelopeBytes $envelope
  $record=New-FixtureEnrollment $envelope $bytes $hash
  $verified=Test-Max3LabEnrolledCredential $bytes $record
  if ($verified.ok -ne $true -or $verified.activation_allowed -ne $false -or $verified.token_sha256 -cne $hash) { throw 'MAX3_LAB_FIXTURE_CREDENTIAL_CHECK_FAILED' }
  if ($env:MAX3_LAB_FIXTURE_RECOVER -cne '1' -and $env:GITHUB_ACTIONS -ceq 'true' -and
      $env:RUNNER_ENVIRONMENT -ceq 'github-hosted' -and $env:RUNNER_OS -ceq 'Windows') {
    . (Join-Path $PSScriptRoot 'companion-lab-cross-account.ps1')
    Test-LabCrossAccountOnHostedRunner $bytes $record $ticket $envelope
  } else { Write-Output 'MAX3_LAB_CROSS_ACCOUNT_SKIPPED_NONHOSTED_OR_RECOVERY' }
  Test-FixtureCredentialStore $bytes $record -VerifyStatus
  Write-Output ('MAX3_LAB_PAIRING_TOKEN_HASH='+$verified.token_sha256)
  Write-Output 'MAX3_LAB_PAIRING_FIXTURE_OK'
} finally { [Array]::Clear($secret,0,$secret.Length) }
