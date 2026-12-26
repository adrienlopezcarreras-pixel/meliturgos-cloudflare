# Functions only. No startup hook, automatic filesystem writes, secret loading or implicit
# provisioning. The qualified isolated runtime must supply the ticket/secret
# from an independent operator record, never production computer.json.
function Assert-Max3LabPairingTicketShape($Ticket) {
  $fields = @('pairing_id','device_id','source_sha','expires_at','nonce')
  if ($Ticket -isnot [System.Collections.IDictionary] -or $Ticket.Count -ne $fields.Count) {
    throw 'MAX3_LAB_PAIRING_TICKET_INVALID'
  }
  foreach ($name in $fields) {
    if (-not ($Ticket.Keys -ccontains $name)) { throw 'MAX3_LAB_PAIRING_TICKET_INVALID' }
  }
  foreach ($name in @('pairing_id','device_id','source_sha','nonce')) {
    if ($Ticket[$name] -isnot [string]) { throw 'MAX3_LAB_PAIRING_TICKET_INVALID' }
  }
  if ($Ticket.pairing_id -cnotmatch '\A[a-f0-9]{32}\z' -or
      $Ticket.device_id -cnotmatch '\Amax3-lab-[a-z0-9-]{1,71}\z' -or
      $Ticket.source_sha -cnotmatch '\A[a-f0-9]{40}\z' -or
      $Ticket.nonce -cnotmatch '\A[a-f0-9]{64}\z' -or
      ($Ticket.expires_at -isnot [int] -and $Ticket.expires_at -isnot [long]) -or
      [long]$Ticket.expires_at -le 0 -or [long]$Ticket.expires_at -gt 9007199254740991) {
    throw 'MAX3_LAB_PAIRING_TICKET_INVALID'
  }
}

function Assert-Max3LabPairingTicket($Ticket, [long]$Now) {
  Assert-Max3LabPairingTicketShape $Ticket
  if ([long]$Ticket.expires_at -le $Now -or [long]$Ticket.expires_at -gt ($Now + 600000)) {
    throw 'MAX3_LAB_PAIRING_TICKET_INVALID'
  }
}

function Get-Max3LabPairingTranscriptBytes($Ticket, [string]$Purpose, [string]$Challenge='') {
  Assert-Max3LabPairingTicketShape $Ticket
  if ($Purpose -cnotin @('worker-proof','device-confirmation','device-reconcile','device-token','worker-confirmed-halted','worker-reconciled-halted','dpapi-token-envelope')) {
    throw 'MAX3_LAB_PAIRING_PURPOSE_INVALID'
  }
  if ($Purpose -cin @('device-reconcile','worker-reconciled-halted')) {
    if ($Challenge -cnotmatch '\A[a-f0-9]{64}\z') { throw 'MAX3_LAB_PAIRING_RECONCILIATION_CHALLENGE_INVALID' }
  } elseif ($Challenge -cne '') { throw 'MAX3_LAB_PAIRING_RECONCILIATION_CHALLENGE_INVALID' }
  # The validated fields contain only ASCII hex/id characters. Generate the
  # exact compact JSON array, independent of JSON serializer escape settings.
  $expiry = ([long]$Ticket.expires_at).ToString([Globalization.CultureInfo]::InvariantCulture)
  $transcript = '["mel.max3.lab-pairing/v1","http://127.0.0.1:17693","' + $Purpose + '","' +
    $Ticket.pairing_id + '","' + $Ticket.device_id + '","' + $Ticket.source_sha + '",' +
    $expiry + ',"' + $Ticket.nonce + '"'
  if ($Challenge -cne '') { $transcript += ',"'+$Challenge+'"' }
  $transcript += ']'
  return ,([Text.Encoding]::UTF8.GetBytes($transcript))
}

# All network HMAC operations still require a fresh ticket. Historical
# shape-only transcript bytes are used exclusively for local DPAPI entropy.
function Get-Max3LabPairingTranscript($Ticket, [string]$Purpose, [long]$Now, [string]$Challenge='') {
  Assert-Max3LabPairingTicket $Ticket $Now
  return ,(Get-Max3LabPairingTranscriptBytes $Ticket $Purpose $Challenge)
}

function Get-Max3LabPairingHmac($Ticket, [byte[]]$Secret, [string]$Purpose, [long]$Now, [string]$Challenge='') {
  if ($null -eq $Secret -or $Secret.Length -ne 32) { throw 'MAX3_LAB_PAIRING_SECRET_REQUIRED' }
  $nonzero = 0
  foreach ($b in $Secret) { $nonzero = $nonzero -bor [int]$b }
  if ($nonzero -eq 0) { throw 'MAX3_LAB_PAIRING_SECRET_REQUIRED' }
  $mac = New-Object Security.Cryptography.HMACSHA256
  try {
    $mac.Key = $Secret
    return ,($mac.ComputeHash((Get-Max3LabPairingTranscript $Ticket $Purpose $Now $Challenge)))
  } finally { $mac.Dispose() }
}

function ConvertTo-Max3LabHex([byte[]]$Bytes) {
  return [BitConverter]::ToString($Bytes).Replace('-','').ToLowerInvariant()
}

function Test-Max3LabPairingProof($Ticket, [byte[]]$Secret, [string]$Purpose, $Proof, [long]$Now, [string]$Challenge='') {
  if ($Proof -isnot [string] -or $Proof -cnotmatch '\A[a-f0-9]{64}\z') { return $false }
  $expected = Get-Max3LabPairingHmac $Ticket $Secret $Purpose $Now $Challenge
  $diff=0
  try {
    for ($i=0; $i -lt 32; $i++) {
      $diff = $diff -bor ([int]$expected[$i] -bxor [Convert]::ToInt32($Proof.Substring($i*2,2),16))
    }
    return ($diff -eq 0)
  } finally { [Array]::Clear($expected,0,$expected.Length) }
}

function New-Max3LabPairingConfirmation($Ticket, [byte[]]$Secret, $ProofResponse, [long]$Now) {
  if ($ProofResponse.ok -isnot [bool] -or -not $ProofResponse.ok -or
      $ProofResponse.schema -cne 'mel.max3.lab-pairing/v1' -or
      -not (Test-Max3LabPairingProof $Ticket $Secret 'worker-proof' $ProofResponse.proof $Now)) {
    throw 'MAX3_LAB_PAIRING_WORKER_PROOF_INVALID'
  }
  $proof=Get-Max3LabPairingHmac $Ticket $Secret 'device-confirmation' $Now
  try {
    $body = @{}
    foreach ($name in $Ticket.Keys) { $body[$name]=$Ticket[$name] }
    $body.confirmation = ConvertTo-Max3LabHex $proof
    return $body
  } finally { [Array]::Clear($proof,0,$proof.Length) }
}

function Get-Max3LabCredentialEntropy($Ticket, [long]$Now) {
  $sha=[Security.Cryptography.SHA256]::Create()
  try { return ,($sha.ComputeHash((Get-Max3LabPairingTranscript $Ticket 'dpapi-token-envelope' $Now))) }
  finally { $sha.Dispose() }
}

function Get-Max3LabEnrolledCredentialEntropy($Ticket) {
  $sha=[Security.Cryptography.SHA256]::Create()
  try { return ,($sha.ComputeHash((Get-Max3LabPairingTranscriptBytes $Ticket 'dpapi-token-envelope'))) }
  finally { $sha.Dispose() }
}

# Pure read/validation primitive. Enrollment MUST be supplied by an independently
# trusted operator record, not from the credential file, HTTP caller or current
# account self-attestation. This function validates bindings, not the authority
# of that record. No file IO, token output, network call, or activation.
function Test-Max3LabEnrolledCredential([byte[]]$EnvelopeBytes, $Enrollment) {
  $required=@('schema','status','activation_allowed','lab_sid','production_sid','envelope_sha256','token_sha256',
    'pairing_id','computer_id','source_sha','pairing_nonce','pairing_expires_at','receipt_proof','reconciliation_nonce')
  if ($Enrollment -isnot [System.Collections.IDictionary] -or $Enrollment.Count -ne $required.Count) {
    throw 'MAX3_LAB_ENROLLMENT_EVIDENCE_REQUIRED'
  }
  foreach ($name in $required) {
    if (-not ($Enrollment.Keys -ccontains $name)) { throw 'MAX3_LAB_ENROLLMENT_EVIDENCE_REQUIRED' }
  }
  if ($Enrollment.schema -cne 'mel.max3.lab-enrollment-evidence/v1' -or
      $Enrollment.status -cne 'PAIRED_HALTED' -or $Enrollment.activation_allowed -isnot [bool] -or
      $Enrollment.activation_allowed) { throw 'MAX3_LAB_ENROLLMENT_EVIDENCE_REQUIRED' }
  foreach ($name in @('envelope_sha256','token_sha256','receipt_proof')) {
    if ($Enrollment[$name] -isnot [string] -or $Enrollment[$name] -cnotmatch '\A[a-f0-9]{64}\z') {
      throw 'MAX3_LAB_ENROLLMENT_EVIDENCE_INVALID'
    }
  }
  if ($Enrollment.reconciliation_nonce -isnot [string] -or
      ($Enrollment.reconciliation_nonce -cne '' -and $Enrollment.reconciliation_nonce -cnotmatch '\A[a-f0-9]{64}\z')) {
    throw 'MAX3_LAB_ENROLLMENT_EVIDENCE_INVALID'
  }
  $ticket=@{pairing_id=$Enrollment.pairing_id;device_id=$Enrollment.computer_id;source_sha=$Enrollment.source_sha
    expires_at=$Enrollment.pairing_expires_at;nonce=$Enrollment.pairing_nonce}
  Assert-Max3LabPairingTicketShape $ticket
  if ($Enrollment.lab_sid -isnot [string] -or $Enrollment.production_sid -isnot [string]) {
    throw 'MAX3_LAB_ENROLLMENT_ACCOUNT_MISMATCH'
  }
  $lab=[Security.Principal.SecurityIdentifier]::new($Enrollment.lab_sid)
  $production=[Security.Principal.SecurityIdentifier]::new($Enrollment.production_sid)
  $identity=[Security.Principal.WindowsIdentity]::GetCurrent()
  try {
    if ($lab.Value -cne $Enrollment.lab_sid -or $production.Value -cne $Enrollment.production_sid -or
        $lab.Equals($production) -or -not $lab.Equals($identity.User)) {
      throw 'MAX3_LAB_ENROLLMENT_ACCOUNT_MISMATCH'
    }
  } finally { $identity.Dispose() }

  if ($null -eq $EnvelopeBytes -or $EnvelopeBytes.Length -lt 1 -or $EnvelopeBytes.Length -gt 8192) {
    throw 'MAX3_LAB_CREDENTIAL_ENVELOPE_INVALID'
  }
  $sha=[Security.Cryptography.SHA256]::Create()
  $plain=$null
  try {
    if ((ConvertTo-Max3LabHex ($sha.ComputeHash($EnvelopeBytes))) -cne $Enrollment.envelope_sha256) {
      throw 'MAX3_LAB_CREDENTIAL_ENVELOPE_SHA_MISMATCH'
    }
    $json=[Text.UTF8Encoding]::new($false,$true).GetString($EnvelopeBytes)
    $row=ConvertFrom-Json -InputObject $json -ErrorAction Stop
    $fields=@('schema','scope','server_url','pairing_id','computer_id','source_sha','pairing_nonce',
      'pairing_expires_at','receipt_proof','reconciliation_nonce','token_protected','remote_access_enabled',
      'local_compute_enabled','allowed_apps','allowed_paths','activation_allowed')
    if ($row -isnot [pscustomobject] -or @($row.PSObject.Properties).Count -ne $fields.Count) {
      throw 'MAX3_LAB_CREDENTIAL_ENVELOPE_INVALID'
    }
    foreach ($name in $fields) {
      if (-not ($row.PSObject.Properties.Name -ccontains $name)) { throw 'MAX3_LAB_CREDENTIAL_ENVELOPE_INVALID' }
    }
    if ($row.schema -cne 'mel.max3.lab-credential/v1' -or $row.scope -cne 'MAX3_LAB' -or
        $row.server_url -cne 'http://127.0.0.1:17693') { throw 'MAX3_LAB_CREDENTIAL_ENVELOPE_INVALID' }
    foreach ($name in @('pairing_id','computer_id','source_sha','pairing_nonce','receipt_proof','reconciliation_nonce')) {
      if ($row.$name -isnot [string] -or $row.$name -cne $Enrollment[$name]) {
        throw 'MAX3_LAB_CREDENTIAL_ENVELOPE_SCOPE_MISMATCH'
      }
    }
    if (($row.pairing_expires_at -isnot [long] -and $row.pairing_expires_at -isnot [int]) -or
        $row.pairing_expires_at -ne $ticket.expires_at) { throw 'MAX3_LAB_CREDENTIAL_ENVELOPE_SCOPE_MISMATCH' }
    foreach ($name in @('remote_access_enabled','local_compute_enabled','activation_allowed')) {
      if ($row.$name -isnot [bool] -or $row.$name) { throw 'MAX3_LAB_CREDENTIAL_ENVELOPE_AUTHORITY_REFUSED' }
    }
    foreach ($name in @('allowed_apps','allowed_paths')) {
      if ($row.$name -isnot [array] -or $row.$name.Count -ne 0) { throw 'MAX3_LAB_CREDENTIAL_ENVELOPE_AUTHORITY_REFUSED' }
    }
    if ($row.token_protected -isnot [string] -or $row.token_protected.Length -gt 4096 -or
        $row.token_protected -cnotmatch '\A[A-Za-z0-9+/]+={0,2}\z') { throw 'MAX3_LAB_CREDENTIAL_ENVELOPE_INVALID' }
    Add-Type -AssemblyName System.Security
    $cipher=[Convert]::FromBase64String($row.token_protected)
    $plain=[Security.Cryptography.ProtectedData]::Unprotect(
      $cipher,(Get-Max3LabEnrolledCredentialEntropy $ticket),[Security.Cryptography.DataProtectionScope]::CurrentUser)
    if ($plain.Length -ne 43) { throw 'MAX3_LAB_CREDENTIAL_TOKEN_INVALID' }
    foreach ($b in $plain) {
      if (-not (($b -ge 65 -and $b -le 90) -or ($b -ge 97 -and $b -le 122) -or
          ($b -ge 48 -and $b -le 57) -or $b -eq 45 -or $b -eq 95)) { throw 'MAX3_LAB_CREDENTIAL_TOKEN_INVALID' }
    }
    if ((ConvertTo-Max3LabHex ($sha.ComputeHash($plain))) -cne $Enrollment.token_sha256) {
      throw 'MAX3_LAB_CREDENTIAL_TOKEN_HASH_MISMATCH'
    }
    return [pscustomobject]@{ok=$true;schema='mel.max3.lab-credential-validation/v1';scope='MAX3_LAB'
      computer_id=$ticket.device_id;source_sha=$ticket.source_sha;token_sha256=$Enrollment.token_sha256
      activation_allowed=$false;independent_authority_verified=$false}
  } finally {
    if ($null -ne $plain) { [Array]::Clear($plain,0,$plain.Length) }
    $sha.Dispose()
  }
}

function New-Max3LabCredentialEnvelope($Ticket, [byte[]]$Secret, $Receipt, [long]$Now, [string]$Challenge='') {
  Assert-Max3LabPairingTicket $Ticket $Now
  $purpose='worker-confirmed-halted'
  if ($Challenge -cne '') {
    if ($Receipt.reconciliation_nonce -cne $Challenge) { throw 'MAX3_LAB_PAIRING_RECEIPT_INVALID' }
    $purpose='worker-reconciled-halted'
  } elseif ($null -ne $Receipt.reconciliation_nonce) { throw 'MAX3_LAB_PAIRING_RECEIPT_INVALID' }
  if ($Receipt.ok -isnot [bool] -or -not $Receipt.ok -or $Receipt.schema -cne 'mel.max3.lab-pairing/v1' -or
      $Receipt.pairing_id -cne $Ticket.pairing_id -or $Receipt.device_id -cne $Ticket.device_id -or
      $Receipt.source_sha -cne $Ticket.source_sha -or $Receipt.status -cne 'PAIRED_HALTED' -or
      $Receipt.activation_allowed -isnot [bool] -or $Receipt.activation_allowed -or
      -not (Test-Max3LabPairingProof $Ticket $Secret $purpose $Receipt.receipt_proof $Now $Challenge)) {
    throw 'MAX3_LAB_PAIRING_RECEIPT_INVALID'
  }
  Add-Type -AssemblyName System.Security
  $raw=Get-Max3LabPairingHmac $Ticket $Secret 'device-token' $Now
  $plain=$null
  try {
    $token=[Convert]::ToBase64String($raw).Replace('+','-').Replace('/','_').TrimEnd('=')
    $plain=[Text.Encoding]::UTF8.GetBytes($token)
    $protected=[Security.Cryptography.ProtectedData]::Protect(
      $plain,(Get-Max3LabCredentialEntropy $Ticket $Now),[Security.Cryptography.DataProtectionScope]::CurrentUser)
    # This is deliberately not ordinary computer.json and never contains a
    # raw token. The production DPAPI reader with null entropy cannot open it.
    return [pscustomobject]@{
      schema='mel.max3.lab-credential/v1'; scope='MAX3_LAB'; server_url='http://127.0.0.1:17693'
      pairing_id=$Ticket.pairing_id; computer_id=$Ticket.device_id; source_sha=$Ticket.source_sha
      pairing_nonce=$Ticket.nonce; pairing_expires_at=$Ticket.expires_at
      receipt_proof=$Receipt.receipt_proof; reconciliation_nonce=$Challenge; token_protected=[Convert]::ToBase64String($protected)
      remote_access_enabled=$false; local_compute_enabled=$false; allowed_apps=@(); allowed_paths=@()
      activation_allowed=$false
    }
  } finally {
    [Array]::Clear($raw,0,$raw.Length)
    if ($null -ne $plain) { [Array]::Clear($plain,0,$plain.Length) }
    $token=$null
  }
}

function Invoke-Max3LabPairingJson([string]$Path, $Body) {
  if ($Path -cnotin @('/api/max3/lab/pairing/proof','/api/max3/lab/pairing/confirm','/api/max3/lab/pairing/reconcile','/api/max3/lab/status')) {
    throw 'MAX3_LAB_PAIRING_ROUTE_REFUSED'
  }
  Add-Type -AssemblyName System.Net.Http
  $handler=New-Object System.Net.Http.HttpClientHandler
  $client=$null
  try {
    $handler.UseProxy=$false; $handler.AllowAutoRedirect=$false
    $handler.UseCookies=$false; $handler.UseDefaultCredentials=$false; $handler.Credentials=$null
    $client=[System.Net.Http.HttpClient]::new($handler)
    $client.Timeout=[TimeSpan]::FromSeconds(10)
    $client.MaxResponseContentBufferSize=4096
    $content=[System.Net.Http.StringContent]::new((ConvertTo-Json -InputObject $Body -Compress),[Text.Encoding]::UTF8,'application/json')
    try {
      $response=$client.PostAsync(('http://127.0.0.1:17693'+$Path),$content).GetAwaiter().GetResult()
      try {
        if (-not $response.IsSuccessStatusCode) { throw 'MAX3_LAB_PAIRING_HTTP_REFUSED' }
        $json=$response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        return (ConvertFrom-Json -InputObject $json -ErrorAction Stop)
      } finally { $response.Dispose() }
    } finally { $content.Dispose() }
  } finally {
    if ($null -ne $client) { $client.Dispose() } else { $handler.Dispose() }
  }
}

function Invoke-Max3LabPairingClient($Ticket, [byte[]]$Secret) {
  $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  Assert-Max3LabPairingTicket $Ticket $now
  $proof=Invoke-Max3LabPairingJson '/api/max3/lab/pairing/proof' $Ticket
  $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $confirmation=New-Max3LabPairingConfirmation $Ticket $Secret $proof $now
  try {
    $receipt=Invoke-Max3LabPairingJson '/api/max3/lab/pairing/confirm' $confirmation
    return (New-Max3LabCredentialEnvelope $Ticket $Secret $receipt ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()))
  } catch {
    # The server may have committed; never automatically resend confirmation.
    # A separate read-only reconciliation of the lab DB is required.
    throw 'MAX3_LAB_PAIRING_CONFIRM_UNCONFIRMED_DO_NOT_RETRY'
  }
}

# Explicit read-only recovery. Never invoked by the confirmation catch block.
# Failure or ticket expiration is still unconfirmed, never permission to pair.
function Resolve-Max3LabPairingClient($Ticket, [byte[]]$Secret) {
  $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  Assert-Max3LabPairingTicket $Ticket $now
  $random=New-Object byte[] 32
  $rng=[Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($random); $challenge=ConvertTo-Max3LabHex $random }
  finally { [Array]::Clear($random,0,$random.Length); $rng.Dispose() }
  $proof=Get-Max3LabPairingHmac $Ticket $Secret 'device-reconcile' $now $challenge
  try {
    $body=@{}
    foreach ($name in $Ticket.Keys) { $body[$name]=$Ticket[$name] }
    $body.reconciliation_nonce=$challenge
    $body.reconciliation=ConvertTo-Max3LabHex $proof
    $receipt=Invoke-Max3LabPairingJson '/api/max3/lab/pairing/reconcile' $body
    return (New-Max3LabCredentialEnvelope $Ticket $Secret $receipt ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) $challenge)
  } catch {
    throw 'MAX3_LAB_PAIRING_RECONCILIATION_UNCONFIRMED_DO_NOT_RETRY'
  } finally { [Array]::Clear($proof,0,$proof.Length) }
}

# Explicit local persistence/verification only. The caller must provide an
# independently sourced enrollment, never use information in the file as
# authority. This does not start the lab, return the token, pair or reconcile.
function Initialize-Max3LabCredentialStore {
  if (-not ('Mel.Max3.LabCredentialStore' -as [type])) {
    $definingFile=$MyInvocation.MyCommand.ScriptBlock.File
    if ([string]::IsNullOrWhiteSpace($definingFile)) { throw 'MAX3_LAB_CREDENTIAL_STORE_SOURCE_REQUIRED' }
    Add-Type -Path (Join-Path ([IO.Path]::GetDirectoryName($definingFile)) 'max3-lab-credential-store.cs') -ErrorAction Stop
  }
}

# The AtRoot variants are internal composition primitives exercised with a
# disposable NTFS fixture. The public profile-bound wrappers never accept a
# caller-controlled filename or read any production configuration.
function Save-Max3LabEnrolledCredentialAtRoot([string]$LocalAppData, [byte[]]$EnvelopeBytes, $Enrollment) {
  $null=Test-Max3LabEnrolledCredential $EnvelopeBytes $Enrollment
  Initialize-Max3LabCredentialStore
  [Mel.Max3.LabCredentialStore]::Create($LocalAppData,$Enrollment.lab_sid,$Enrollment.production_sid,
    $EnvelopeBytes,$Enrollment.envelope_sha256)
  # Reopen through the guarded read path; any interruption/uncertainty fails
  # closed and must not lead to an automatic create or replacement.
  return (Read-Max3LabEnrolledCredentialAtRoot $LocalAppData $Enrollment)
}

function Read-Max3LabEnrolledCredentialAtRoot([string]$LocalAppData, $Enrollment) {
  if ($Enrollment -isnot [System.Collections.IDictionary]) { throw 'MAX3_LAB_ENROLLMENT_EVIDENCE_REQUIRED' }
  Initialize-Max3LabCredentialStore
  [byte[]]$bytes=[Mel.Max3.LabCredentialStore]::Read($LocalAppData,$Enrollment.lab_sid,$Enrollment.production_sid,
    $Enrollment.envelope_sha256)
  try {
    $validation=Test-Max3LabEnrolledCredential $bytes $Enrollment
    $validation | Add-Member -NotePropertyName storage_verified -NotePropertyValue $true
    return $validation
  } finally { [Array]::Clear($bytes,0,$bytes.Length) }
}

function Save-Max3LabEnrolledCredential([byte[]]$EnvelopeBytes, $Enrollment) {
  return (Save-Max3LabEnrolledCredentialAtRoot ([Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)) $EnvelopeBytes $Enrollment)
}

function Read-Max3LabEnrolledCredential($Enrollment) {
  return (Read-Max3LabEnrolledCredentialAtRoot ([Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)) $Enrollment)
}

# Post-enrollment read-only status. No pairing secret needed. Only an exact
# previously validated DPAPI envelope can derive the separate status key.
# The token and key stay local; no caller-visible output contains either.
function Get-Max3LabStatusHmac([byte[]]$Key,[string]$Transcript) {
  $mac=New-Object Security.Cryptography.HMACSHA256
  try {
    $mac.Key=$Key
    return ,($mac.ComputeHash([Text.Encoding]::UTF8.GetBytes($Transcript)))
  } finally { $mac.Dispose() }
}

function Invoke-Max3LabHaltedStatusFromEnvelope([byte[]]$EnvelopeBytes,$Enrollment) {
  $null=Test-Max3LabEnrolledCredential $EnvelopeBytes $Enrollment
  $ticket=@{pairing_id=$Enrollment.pairing_id;device_id=$Enrollment.computer_id;source_sha=$Enrollment.source_sha
    expires_at=$Enrollment.pairing_expires_at;nonce=$Enrollment.pairing_nonce}
  $row=ConvertFrom-Json -InputObject ([Text.UTF8Encoding]::new($false,$true).GetString($EnvelopeBytes)) -ErrorAction Stop
  $plain=$null; $statusKey=$null; $requestMac=$null; $expected=$null
  $random=New-Object byte[] 32
  $rng=[Security.Cryptography.RandomNumberGenerator]::Create()
  try {
    $plain=[Security.Cryptography.ProtectedData]::Unprotect(
      [Convert]::FromBase64String($row.token_protected),(Get-Max3LabEnrolledCredentialEntropy $ticket),
      [Security.Cryptography.DataProtectionScope]::CurrentUser)
    $prefix='["mel.max3.lab-halted-status/v1","http://127.0.0.1:17693","'+$ticket.pairing_id+'","'+
      $ticket.device_id+'","'+$ticket.source_sha+'"'
    $statusKey=Get-Max3LabStatusHmac $plain ($prefix+',"status-key"]')
    $rng.GetBytes($random); $challenge=ConvertTo-Max3LabHex $random
    $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $stamp=$now.ToString([Globalization.CultureInfo]::InvariantCulture)
    $requestMac=Get-Max3LabStatusHmac $statusKey ($prefix+',"request","'+$challenge+'",'+$stamp+']')
    $body=@{pairing_id=$ticket.pairing_id;device_id=$ticket.device_id;source_sha=$ticket.source_sha
      challenge=$challenge;requested_at=$now;proof=(ConvertTo-Max3LabHex $requestMac)}
    $response=Invoke-Max3LabPairingJson '/api/max3/lab/status' $body
    $elapsed=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()-$now
    if ($elapsed -lt 0 -or $elapsed -gt 30000 -or
      $response.ok -isnot [bool] -or -not $response.ok -or
      $response.schema -cne 'mel.max3.lab-halted-status/v1' -or
      $response.pairing_id -cne $ticket.pairing_id -or $response.device_id -cne $ticket.device_id -or
      $response.source_sha -cne $ticket.source_sha -or $response.challenge -cne $challenge -or
      ($response.requested_at -isnot [int] -and $response.requested_at -isnot [long]) -or $response.requested_at -ne $now -or
      $response.status -cne 'PAIRED_HALTED' -or $response.activation_allowed -isnot [bool] -or $response.activation_allowed -or
      $response.proof -isnot [string] -or $response.proof -cnotmatch '\A[a-f0-9]{64}\z') {
      throw 'MAX3_LAB_PAIRING_STATUS_PROOF_INVALID'
    }
    $expected=Get-Max3LabStatusHmac $statusKey ($prefix+',"response","'+$challenge+'",'+$stamp+',"PAIRED_HALTED",false]')
    $diff=0
    for ($i=0; $i -lt 32; $i++) {
      $diff=$diff -bor ([int]$expected[$i] -bxor [Convert]::ToInt32($response.proof.Substring($i*2,2),16))
    }
    if ($diff -ne 0) { throw 'MAX3_LAB_PAIRING_STATUS_PROOF_INVALID' }
    return [pscustomobject]@{ok=$true;schema='mel.max3.lab-halted-status/v1';computer_id=$ticket.device_id
      source_sha=$ticket.source_sha;status='PAIRED_HALTED';activation_allowed=$false
      worker_proof_verified=$true;independent_authority_verified=$false}
  } finally {
    if ($null -ne $plain) { [Array]::Clear($plain,0,$plain.Length) }
    if ($null -ne $statusKey) { [Array]::Clear($statusKey,0,$statusKey.Length) }
    if ($null -ne $requestMac) { [Array]::Clear($requestMac,0,$requestMac.Length) }
    if ($null -ne $expected) { [Array]::Clear($expected,0,$expected.Length) }
    [Array]::Clear($random,0,$random.Length)
    $rng.Dispose()
  }
}

function Get-Max3LabHaltedStatusAtRoot([string]$LocalAppData,$Enrollment) {
  if ($Enrollment -isnot [System.Collections.IDictionary]) { throw 'MAX3_LAB_ENROLLMENT_EVIDENCE_REQUIRED' }
  Initialize-Max3LabCredentialStore
  [byte[]]$bytes=[Mel.Max3.LabCredentialStore]::Read($LocalAppData,$Enrollment.lab_sid,$Enrollment.production_sid,
    $Enrollment.envelope_sha256)
  try {
    $status=Invoke-Max3LabHaltedStatusFromEnvelope $bytes $Enrollment
    $status | Add-Member -NotePropertyName storage_verified -NotePropertyValue $true
    return $status
  } finally { [Array]::Clear($bytes,0,$bytes.Length) }
}

function Get-Max3LabHaltedStatus($Enrollment) {
  return (Get-Max3LabHaltedStatusAtRoot ([Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)) $Enrollment)
}
