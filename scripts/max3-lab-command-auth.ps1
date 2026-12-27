# Functions only. No listener, credential load, network, startup, or mission
# authority. A qualified caller must supply the independently provisioned key.
function Assert-Max3LabCommandFields($Value,[string[]]$Fields) {
  if ($Value -isnot [System.Collections.IDictionary] -or $Value.Count -ne $Fields.Count) {
    throw 'MAX3_LAB_COMMAND_FIELDS_INVALID'
  }
  foreach ($name in $Fields) {
    if ($Value.Keys -cnotcontains $name) { throw 'MAX3_LAB_COMMAND_FIELDS_INVALID' }
  }
}
function Assert-Max3LabCommandBinding($Binding) {
  Assert-Max3LabCommandFields $Binding @('lab_id','pairing_id','device_id','source_sha','key_id')
  foreach ($name in @('lab_id','pairing_id','device_id','source_sha','key_id')) {
    if ($Binding[$name] -isnot [string]) { throw 'MAX3_LAB_COMMAND_SCOPE_INVALID' }
  }
  if ($Binding.lab_id -cnotmatch '\A[a-f0-9]{64}\z' -or
      $Binding.pairing_id -cnotmatch '\A[a-f0-9]{32}\z' -or
      $Binding.device_id -cnotmatch '\Amax3-lab-[a-z0-9-]{1,71}\z' -or
      $Binding.source_sha -cnotmatch '\A[a-f0-9]{40}\z' -or
      $Binding.key_id -cnotmatch '\A[a-f0-9]{32}\z') { throw 'MAX3_LAB_COMMAND_SCOPE_INVALID' }
  foreach ($name in @('lab_id','pairing_id','source_sha','key_id')) {
    if ($Binding[$name] -cmatch '\A0+\z') { throw 'MAX3_LAB_COMMAND_SCOPE_INVALID' }
  }
}
function Get-Max3LabCommandHex([byte[]]$Bytes) {
  return [BitConverter]::ToString($Bytes).Replace('-','').ToLowerInvariant()
}
function Get-Max3LabCommandBodySha([byte[]]$Body) {
  if ($null -eq $Body -or $Body.Length -gt 2097152) { throw 'MAX3_LAB_COMMAND_BODY_INVALID' }
  $sha=[Security.Cryptography.SHA256]::Create()
  try { return (Get-Max3LabCommandHex ($sha.ComputeHash($Body))) } finally { $sha.Dispose() }
}
function Get-Max3LabCommandMac([byte[]]$Key,[string]$Transcript) {
  if ($null -eq $Key -or $Key.Length -ne 32) { throw 'MAX3_LAB_COMMAND_KEY_INVALID' }
  $nonzero=0
  foreach ($b in $Key) { $nonzero=$nonzero -bor [int]$b }
  if ($nonzero -eq 0) { throw 'MAX3_LAB_COMMAND_KEY_INVALID' }
  $mac=New-Object Security.Cryptography.HMACSHA256
  try {
    $mac.Key=$Key
    return (Get-Max3LabCommandHex ($mac.ComputeHash([Text.Encoding]::UTF8.GetBytes($Transcript))))
  } finally { $mac.Dispose() }
}
function Test-Max3LabCommandMac([string]$Expected,$Actual) {
  if ($Actual -isnot [string] -or $Actual -cnotmatch '\A[a-f0-9]{64}\z') { return $false }
  $diff=0
  for ($i=0;$i -lt 64;$i++) { $diff=$diff -bor ([int][char]$Expected[$i] -bxor [int][char]$Actual[$i]) }
  return ($diff -eq 0)
}
function Assert-Max3LabCommandRequest($Request,[byte[]]$Body,[long]$Now) {
  Assert-Max3LabCommandFields $Request @('nonce','issued_at','method','path','body_sha256','proof')
  foreach ($name in @('nonce','method','path','body_sha256','proof')) {
    if ($Request[$name] -isnot [string]) { throw 'MAX3_LAB_COMMAND_REQUEST_INVALID' }
  }
  if ($Request.nonce -cnotmatch '\A[a-f0-9]{64}\z' -or $Request.nonce -cmatch '\A0+\z' -or
      ($Request.issued_at -isnot [int] -and $Request.issued_at -isnot [long]) -or
      $Request.issued_at -le 0 -or $Request.issued_at -gt $Now -or $Now-$Request.issued_at -gt 30000 -or
      $Request.issued_at -gt 9007199254740991 -or $Now -gt 9007199254740991 -or
      $Request.body_sha256 -cnotmatch '\A[a-f0-9]{64}\z' -or $Request.proof -cnotmatch '\A[a-f0-9]{64}\z') {
    throw 'MAX3_LAB_COMMAND_REQUEST_INVALID'
  }
  $read=$Request.method -ceq 'GET' -and ($Request.path -cin @('/api/computer/v1/commands','/api/computer/v1/lab-ready') -or
    $Request.path -cmatch '\A/api/computer/v1/control-state\?command_id=[A-Za-z0-9._~-]{1,128}\z')
  $write=$Request.method -ceq 'POST' -and $Request.path -cin @('/api/computer/v1/heartbeat','/api/computer/v1/result')
  if ((-not $read -and -not $write) -or ($read -and $Body.Length -ne 0) -or ($write -and $Body.Length -eq 0)) {
    throw 'MAX3_LAB_COMMAND_ROUTE_INVALID'
  }
  if ((Get-Max3LabCommandBodySha $Body) -cne $Request.body_sha256) { throw 'MAX3_LAB_COMMAND_REQUEST_PROOF_INVALID' }
}
function Get-Max3LabCommandTranscript($Binding,$Request,[string]$Purpose,$Response=$null) {
  Assert-Max3LabCommandBinding $Binding
  $stamp=([long]$Request.issued_at).ToString([Globalization.CultureInfo]::InvariantCulture)
  # All interpolated strings have been strictly validated as printable ASCII
  # without JSON metacharacters. This is the exact compact ECMAScript array.
  $prefix='["mel.max3.lab-command-transport/v1","http://127.0.0.1:17693","'+$Purpose+'","'+
    $Binding.lab_id+'","'+$Binding.pairing_id+'","'+$Binding.device_id+'","'+$Binding.source_sha+'","'+
    $Binding.key_id+'","'+$Request.nonce+'",'+$stamp+',"'+$Request.method+'","'+$Request.path+'","'+
    $Request.body_sha256+'"'
  if ($Purpose -ceq 'request') { return ($prefix+']') }
  if ($Purpose -cne 'response') { throw 'MAX3_LAB_COMMAND_REQUEST_INVALID' }
  return ($prefix+',"'+$Request.proof+'",'+([long]$Response.status).ToString([Globalization.CultureInfo]::InvariantCulture)+
    ',"'+$Response.body_sha256+'"]')
}
function New-Max3LabCommandRequestProof($Binding,[byte[]]$Key,[string]$Nonce,[string]$Method,[string]$Path,[byte[]]$Body,[long]$Now) {
  $request=@{nonce=$Nonce;issued_at=$Now;method=$Method;path=$Path;body_sha256=(Get-Max3LabCommandBodySha $Body);proof=('0'*64)}
  Assert-Max3LabCommandRequest $request $Body $Now
  $request.proof=Get-Max3LabCommandMac $Key (Get-Max3LabCommandTranscript $Binding $request 'request')
  return $request
}
function Assert-Max3LabCommandResponseProof($Binding,[byte[]]$Key,$Request,[byte[]]$RequestBody,$Response,[byte[]]$Body,[long]$Now,[int]$HttpStatus) {
  Assert-Max3LabCommandRequest $Request $RequestBody $Now
  $expectedRequest=Get-Max3LabCommandMac $Key (Get-Max3LabCommandTranscript $Binding $Request 'request')
  if (-not (Test-Max3LabCommandMac $expectedRequest $Request.proof)) { throw 'MAX3_LAB_COMMAND_REQUEST_PROOF_INVALID' }
  Assert-Max3LabCommandFields $Response @('status','body_sha256','proof')
  if (($Response.status -isnot [int] -and $Response.status -isnot [long]) -or $Response.status -lt 200 -or
      $Response.status -gt 599 -or ($Response.status -ge 300 -and $Response.status -lt 400) -or
      $Response.body_sha256 -isnot [string] -or $Response.body_sha256 -cnotmatch '\A[a-f0-9]{64}\z' -or
      $Response.proof -isnot [string] -or $Response.proof -cnotmatch '\A[a-f0-9]{64}\z') {
    throw 'MAX3_LAB_COMMAND_RESPONSE_INVALID'
  }
  if ($HttpStatus -ne $Response.status) { throw 'MAX3_LAB_COMMAND_HTTP_CONTEXT_MISMATCH' }
  if ((Get-Max3LabCommandBodySha $Body) -cne $Response.body_sha256) { throw 'MAX3_LAB_COMMAND_RESPONSE_PROOF_INVALID' }
  $expected=Get-Max3LabCommandMac $Key (Get-Max3LabCommandTranscript $Binding $Request 'response' $Response)
  if (-not (Test-Max3LabCommandMac $expected $Response.proof)) { throw 'MAX3_LAB_COMMAND_RESPONSE_PROOF_INVALID' }
}

# Offline bootstrap only. Its file hash must be supplied independently.
# DPAPI is not owner authorization or a substitute for native SID/ACL admission.
function Get-Max3LabBootstrapEntropy($Binding,[string]$LabSid,[string]$ProductionSid,[string]$MimoDigest,[string]$KeySha) {
  Assert-Max3LabCommandBinding $Binding
  $identity=[Security.Principal.WindowsIdentity]::GetCurrent()
  try {
    if ($LabSid -cne $identity.User.Value -or $LabSid -ceq $ProductionSid -or
        $ProductionSid -cnotmatch '\AS-1-5-21-(?:[0-9]+-){3}[0-9]+\z' -or
        ([Security.Principal.SecurityIdentifier]::new($ProductionSid)).Value -cne $ProductionSid) {
      throw 'MAX3_LAB_BOOTSTRAP_IDENTITY_INVALID'
    }
  } finally { $identity.Dispose() }
  foreach ($value in @($MimoDigest,$KeySha)) {
    if ($value -cnotmatch '\A[a-f0-9]{64}\z' -or $value -cmatch '\A0+\z') {
      throw 'MAX3_LAB_BOOTSTRAP_DIGEST_INVALID'
    }
  }
  $parts=@('mel.max3.lab-command-bootstrap/v1',$LabSid,$ProductionSid,$MimoDigest,$KeySha,
    $Binding.lab_id,$Binding.pairing_id,$Binding.device_id,$Binding.source_sha,$Binding.key_id)
  $sha=[Security.Cryptography.SHA256]::Create()
  try { return ,($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes(($parts -join '|')))) }
  finally { $sha.Dispose() }
}
function ConvertTo-Max3LabBootstrapJson($Binding,[string]$LabSid,[string]$ProductionSid,[string]$MimoDigest,[string]$KeySha,[string]$ProtectedKey) {
  $record=[ordered]@{
    schema='mel.max3.lab-command-bootstrap.v1';lab_sid=$LabSid;production_sid=$ProductionSid
    binding=[ordered]@{lab_id=$Binding.lab_id;pairing_id=$Binding.pairing_id;device_id=$Binding.device_id;source_sha=$Binding.source_sha;key_id=$Binding.key_id}
    mimo_digest=$MimoDigest;transport_key_sha256=$KeySha;key_protected=$ProtectedKey
  }
  return (ConvertTo-Json -InputObject $record -Compress -Depth 4)
}
function New-Max3LabCommandBootstrap($Binding,[byte[]]$Key,[string]$LabSid,[string]$ProductionSid,[string]$MimoDigest) {
  $null=Get-Max3LabCommandMac $Key 'mel.max3.bootstrap-key-check/v1'
  $keySha=Get-Max3LabCommandBodySha $Key
  $entropy=Get-Max3LabBootstrapEntropy $Binding $LabSid $ProductionSid $MimoDigest $keySha
  Add-Type -AssemblyName System.Security
  $protected=[Security.Cryptography.ProtectedData]::Protect($Key,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  $json=ConvertTo-Max3LabBootstrapJson $Binding $LabSid $ProductionSid $MimoDigest $keySha ([Convert]::ToBase64String($protected))
  return ,([Text.Encoding]::UTF8.GetBytes($json))
}
function Read-Max3LabCommandBootstrap([byte[]]$Bytes,[string]$ExpectedSha256) {
  if ($null -eq $Bytes -or $Bytes.Length -lt 1 -or $Bytes.Length -gt 8192 -or
      $ExpectedSha256 -inotmatch '\A[a-f0-9]{64}\z' -or $ExpectedSha256 -match '\A0+\z' -or
      (Get-Max3LabCommandBodySha $Bytes) -ne $ExpectedSha256) {
    throw 'MAX3_LAB_BOOTSTRAP_SHA_MISMATCH'
  }
  $json=([Text.UTF8Encoding]::new($false,$true)).GetString($Bytes)
  $record=ConvertFrom-Json -InputObject $json -ErrorAction Stop
  if ($null -eq $record -or $record -isnot [PSCustomObject]) { throw 'MAX3_LAB_BOOTSTRAP_FIELDS_INVALID' }
  $fields=@{}
  foreach ($p in $record.PSObject.Properties) { $fields.Add($p.Name,$p.Value) }
  Assert-Max3LabCommandFields $fields @('schema','lab_sid','production_sid','binding','mimo_digest','transport_key_sha256','key_protected')
  foreach ($name in @('schema','lab_sid','production_sid','mimo_digest','transport_key_sha256','key_protected')) {
    if ($fields[$name] -isnot [string]) { throw 'MAX3_LAB_BOOTSTRAP_FIELDS_INVALID' }
  }
  if ($fields.schema -cne 'mel.max3.lab-command-bootstrap.v1' -or $fields.binding -isnot [PSCustomObject]) {
    throw 'MAX3_LAB_BOOTSTRAP_FIELDS_INVALID'
  }
  $binding=@{}
  foreach ($p in $fields.binding.PSObject.Properties) { $binding.Add($p.Name,$p.Value) }
  $entropy=Get-Max3LabBootstrapEntropy $binding $fields.lab_sid $fields.production_sid $fields.mimo_digest $fields.transport_key_sha256
  $protected=[Convert]::FromBase64String($fields.key_protected)
  if ($protected.Length -lt 1 -or ([Convert]::ToBase64String($protected)) -cne $fields.key_protected -or
      (ConvertTo-Max3LabBootstrapJson $binding $fields.lab_sid $fields.production_sid $fields.mimo_digest $fields.transport_key_sha256 $fields.key_protected) -cne $json) {
    throw 'MAX3_LAB_BOOTSTRAP_FIELDS_INVALID'
  }
  Add-Type -AssemblyName System.Security
  $plain=$null
  try {
    $plain=[Security.Cryptography.ProtectedData]::Unprotect($protected,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
    $null=Get-Max3LabCommandMac $plain 'mel.max3.bootstrap-key-check/v1'
    if ((Get-Max3LabCommandBodySha $plain) -cne $fields.transport_key_sha256) {
      throw 'MAX3_LAB_BOOTSTRAP_KEY_MISMATCH'
    }
    $result=[PSCustomObject]@{CommandBinding=$binding;CommandKey=$plain;MimoDigest=$fields.mimo_digest;
      LabSid=$fields.lab_sid;ProductionSid=$fields.production_sid;TransportKeySha256=$fields.transport_key_sha256}
    $plain=$null # caller owns the byte array and must clear it
    return $result
  } finally {
    if ($null -ne $plain) { [Array]::Clear($plain,0,$plain.Length) }
  }
}
