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
  Write-Output ('MAX3_LAB_PAIRING_TOKEN_HASH='+$hash)
  Write-Output 'MAX3_LAB_PAIRING_FIXTURE_OK'
} finally { [Array]::Clear($secret,0,$secret.Length) }
