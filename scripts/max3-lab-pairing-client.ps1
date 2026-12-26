# Functions only. No startup hook, filesystem writes, secret loading or implicit
# provisioning. The qualified isolated runtime must supply the ticket/secret
# from an independent operator record, never production computer.json.
function Assert-Max3LabPairingTicket($Ticket, [long]$Now) {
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
      [long]$Ticket.expires_at -le $Now -or [long]$Ticket.expires_at -gt ($Now + 600000)) {
    throw 'MAX3_LAB_PAIRING_TICKET_INVALID'
  }
}

function Get-Max3LabPairingTranscript($Ticket, [string]$Purpose, [long]$Now, [string]$Challenge='') {
  Assert-Max3LabPairingTicket $Ticket $Now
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
  if ($Path -cnotin @('/api/max3/lab/pairing/proof','/api/max3/lab/pairing/confirm','/api/max3/lab/pairing/reconcile')) {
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
