# Explicit offline provisioning functions only. Load the independently pinned
# max3-lab-command-auth.ps1 first. No accounts, authority, listener or launch.
# The shared handoff contains RSA-OAEP ciphertext and public pins only.
function Assert-Max3LabEnrollmentContext($Binding,[string]$LabSid,[string]$WorkerSid,[string]$ProductionSid,[string]$Role) {
  Assert-Max3LabCommandBinding $Binding
  $ids=@($LabSid,$WorkerSid,$ProductionSid)
  if(@($ids|Select-Object -Unique).Count -ne 3 -or $Role -cnotin @('lab','worker')){throw 'MAX3_LAB_ENROLLMENT_IDENTITY_REFUSED'}
  foreach($sid in $ids){
    $id=[Security.Principal.SecurityIdentifier]::new($sid)
    if(!$id.IsAccountSid() -or $id.Value -cne $sid -or $sid -cnotmatch '\AS-1-5-21-(?:[0-9]+-){3}[0-9]+\z'){throw 'MAX3_LAB_ENROLLMENT_IDENTITY_REFUSED'}
  }
  $impersonated=[Security.Principal.WindowsIdentity]::GetCurrent($true)
  if($null -ne $impersonated){$impersonated.Dispose();throw 'MAX3_LAB_ENROLLMENT_IDENTITY_REFUSED'}
  $identity=[Security.Principal.WindowsIdentity]::GetCurrent()
  try{
    $expected=if($Role -ceq 'lab'){$LabSid}else{$WorkerSid}
    if($identity.User.Value -cne $expected -or @($identity.Groups|ForEach-Object {$_.Value}) -contains 'S-1-5-32-544'){
      throw 'MAX3_LAB_ENROLLMENT_IDENTITY_REFUSED'
    }
  }finally{$identity.Dispose()}
}
function Get-Max3LabEnrollmentScope($Binding) {
  Assert-Max3LabCommandBinding $Binding
  $transcript='["mel.max3.native-admission/v1","'+$Binding.lab_id+'","'+$Binding.pairing_id+'","'+$Binding.device_id+'","'+$Binding.source_sha+'","'+$Binding.key_id+'"]'
  return (Get-Max3LabCommandBodySha ([Text.Encoding]::ASCII.GetBytes($transcript)))
}
function Assert-Max3LabEnrollmentPin([string]$Pin) {
  if($Pin -cnotmatch '\A(?!0{64}\z)[a-f0-9]{64}\z'){throw 'MAX3_LAB_ENROLLMENT_PIN_REFUSED'}
}
function ConvertFrom-Max3LabEnrollmentRecord([byte[]]$Bytes,[string]$Pin,[string[]]$Fields) {
  Assert-Max3LabEnrollmentPin $Pin
  if(!$Bytes -or $Bytes.Length -gt 8192 -or (Get-Max3LabCommandBodySha $Bytes) -cne $Pin){throw 'MAX3_LAB_ENROLLMENT_PIN_REFUSED'}
  $json=[Text.UTF8Encoding]::new($false,$true).GetString($Bytes)
  $record=ConvertFrom-Json -InputObject $json -ErrorAction Stop
  if($record -isnot [PSCustomObject]){throw 'MAX3_LAB_ENROLLMENT_RECORD_REFUSED'}
  $result=[ordered]@{}
  foreach($name in $Fields){
    if($record.PSObject.Properties.Name -cnotcontains $name -or $record.$name -isnot [string]){throw 'MAX3_LAB_ENROLLMENT_RECORD_REFUSED'}
    $result.Add($name,$record.$name)
  }
  Assert-Max3LabCommandFields $result $Fields
  if(@($record.PSObject.Properties).Count -ne $Fields.Count -or (ConvertTo-Json -InputObject $result -Compress) -cne $json){
    throw 'MAX3_LAB_ENROLLMENT_RECORD_REFUSED'
  }
  return $result
}
function ConvertTo-Max3LabEnrollmentBytes($Record) {
  return ,([Text.UTF8Encoding]::new($false,$true).GetBytes((ConvertTo-Json -InputObject $Record -Compress)))
}
function Get-Max3LabEnrollmentPublic($Key) {
  $rsa=[Security.Cryptography.RSACng]::new($Key)
  try {
    $p=$rsa.ExportParameters($false)
    if($p.Modulus.Length -ne 384 -or $p.Modulus[0] -lt 128 -or ([Convert]::ToBase64String($p.Exponent)) -cne 'AQAB'){
      throw 'MAX3_LAB_ENROLLMENT_KEY_REFUSED'
    }
    return @{modulus=[Convert]::ToBase64String($p.Modulus);exponent='AQAB'}
  }finally{$rsa.Dispose()}
}
function Assert-Max3LabEnrollmentCng($Key,[string]$Name,[Security.Cryptography.CngKeyUsages]$Usage) {
  if($Key.IsMachineKey -or $Key.KeyName -cne $Name -or $Key.KeySize -ne 3072 -or
    $Key.AlgorithmGroup -ne [Security.Cryptography.CngAlgorithmGroup]::Rsa -or
    $Key.ExportPolicy -ne [Security.Cryptography.CngExportPolicies]::None -or $Key.KeyUsage -ne $Usage){
      throw 'MAX3_LAB_ENROLLMENT_KEY_REFUSED'
  }
}
function New-Max3LabEnrollmentCng([string]$Name,[Security.Cryptography.CngKeyUsages]$Usage) {
  $provider=[Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider
  if([Security.Cryptography.CngKey]::Exists($Name,$provider)){throw 'MAX3_LAB_ENROLLMENT_KEY_ALREADY_EXISTS'}
  $parameters=[Security.Cryptography.CngKeyCreationParameters]::new()
  $parameters.Provider=$provider
  $parameters.ExportPolicy=[Security.Cryptography.CngExportPolicies]::None
  $parameters.KeyUsage=$Usage
  $parameters.Parameters.Add([Security.Cryptography.CngProperty]::new('Length',[BitConverter]::GetBytes([int]3072),[Security.Cryptography.CngPropertyOptions]::None))
  # Never request overwrite, machine key or an exportable private key.
  $key=[Security.Cryptography.CngKey]::Create([Security.Cryptography.CngAlgorithm]::Rsa,$Name,$parameters)
  try{Assert-Max3LabEnrollmentCng $key $Name $Usage;return $key}catch{$key.Dispose();throw}
}
function New-Max3LabWorkerEnrollmentInvite($Binding,[string]$LabSid,[string]$WorkerSid,[string]$ProductionSid) {
  Assert-Max3LabEnrollmentContext $Binding $LabSid $WorkerSid $ProductionSid 'worker'
  $scope=Get-Max3LabEnrollmentScope $Binding
  $name='MEL-MAX3-LAB-TRANSFER-'+$scope
  $key=New-Max3LabEnrollmentCng $name ([Security.Cryptography.CngKeyUsages]::Decryption)
  try {
    $public=Get-Max3LabEnrollmentPublic $key
    $bytes=ConvertTo-Max3LabEnrollmentBytes ([ordered]@{
      schema='mel.max3.lab-worker-enrollment-invite.v1';scope_sha256=$scope;lab_sid=$LabSid;worker_sid=$WorkerSid;production_sid=$ProductionSid
      modulus=$public.modulus;exponent=$public.exponent
    })
    return [PSCustomObject]@{InviteBytes=$bytes;InviteSha256=(Get-Max3LabCommandBodySha $bytes)}
  } finally {$key.Dispose()}
}
function New-Max3LabSupervisorEnrollmentKey($Binding,[string]$LabSid,[string]$WorkerSid,[string]$ProductionSid) {
  Assert-Max3LabEnrollmentContext $Binding $LabSid $WorkerSid $ProductionSid 'lab'
  $scope=Get-Max3LabEnrollmentScope $Binding
  $key=New-Max3LabEnrollmentCng ('MEL-MAX3-LAB-ADMISSION-'+$scope) ([Security.Cryptography.CngKeyUsages]::Signing)
  try {
    $public=Get-Max3LabEnrollmentPublic $key
    $bytes=ConvertTo-Max3LabEnrollmentBytes ([ordered]@{
      schema='mel.max3.lab-supervisor-enrollment-public.v1';scope_sha256=$scope;lab_sid=$LabSid;worker_sid=$WorkerSid;production_sid=$ProductionSid
      modulus=$public.modulus;exponent=$public.exponent
    })
    return [PSCustomObject]@{PublicBytes=$bytes;PublicSha256=(Get-Max3LabCommandBodySha $bytes)}
  } finally {$key.Dispose()}
}
function Read-Max3LabWorkerEnrollmentInvite([byte[]]$Bytes,[string]$Pin,[string]$Scope,[string]$LabSid,[string]$WorkerSid,[string]$ProductionSid) {
  $invite=ConvertFrom-Max3LabEnrollmentRecord $Bytes $Pin @('schema','scope_sha256','lab_sid','worker_sid','production_sid','modulus','exponent')
  if($invite.schema -cne 'mel.max3.lab-worker-enrollment-invite.v1' -or $invite.scope_sha256 -cne $Scope -or
    $invite.lab_sid -cne $LabSid -or $invite.worker_sid -cne $WorkerSid -or $invite.production_sid -cne $ProductionSid -or
    $invite.exponent -cne 'AQAB'){throw 'MAX3_LAB_ENROLLMENT_INVITE_REFUSED'}
  $modulus=[Convert]::FromBase64String($invite.modulus)
  if($modulus.Length -ne 384 -or $modulus[0] -lt 128 -or [Convert]::ToBase64String($modulus) -cne $invite.modulus){
    throw 'MAX3_LAB_ENROLLMENT_INVITE_REFUSED'
  }
  return $invite
}
function Get-Max3LabEnrollmentContextHash([string]$Scope,[string]$InvitePin,[string]$MimoDigest) {
  foreach($pin in @($Scope,$InvitePin,$MimoDigest)){Assert-Max3LabEnrollmentPin $pin}
  $sha=[Security.Cryptography.SHA256]::Create()
  try{return ,($sha.ComputeHash([Text.Encoding]::ASCII.GetBytes('mel.max3.lab-enrollment-oaep/v1|'+$Scope+'|'+$InvitePin+'|'+$MimoDigest)))}
  finally{$sha.Dispose()}
}
function New-Max3LabCommandEnrollment($Binding,[string]$LabSid,[string]$WorkerSid,[string]$ProductionSid,[string]$MimoDigest,[byte[]]$InviteBytes,[string]$InvitePin) {
  Assert-Max3LabEnrollmentContext $Binding $LabSid $WorkerSid $ProductionSid 'lab'
  $scope=Get-Max3LabEnrollmentScope $Binding
  $invite=Read-Max3LabWorkerEnrollmentInvite $InviteBytes $InvitePin $scope $LabSid $WorkerSid $ProductionSid
  $contextHash=Get-Max3LabEnrollmentContextHash $scope $InvitePin $MimoDigest
  $p=[Security.Cryptography.RSAParameters]::new()
  $p.Modulus=[Convert]::FromBase64String($invite.modulus);$p.Exponent=[Convert]::FromBase64String($invite.exponent)
  $rsa=[Security.Cryptography.RSACng]::new()
  $key=New-Object byte[] 32;$plain=New-Object byte[] 64
  $rng=[Security.Cryptography.RandomNumberGenerator]::Create()
  try {
    $rsa.ImportParameters($p)
    $rng.GetBytes($key)
    $keyPin=Get-Max3LabCommandBodySha $key
    [Buffer]::BlockCopy($contextHash,0,$plain,0,32);[Buffer]::BlockCopy($key,0,$plain,32,32)
    $cipher=$rsa.Encrypt($plain,[Security.Cryptography.RSAEncryptionPadding]::OaepSHA256)
    if($cipher.Length -ne 384){throw 'MAX3_LAB_ENROLLMENT_CIPHER_REFUSED'}
    $bootstrap=New-Max3LabCommandBootstrap $Binding $key $LabSid $ProductionSid $MimoDigest
    $envelope=ConvertTo-Max3LabEnrollmentBytes ([ordered]@{
      schema='mel.max3.lab-worker-enrollment-envelope.v1';scope_sha256=$scope;invite_sha256=$InvitePin;model_digest=$MimoDigest
      transport_key_sha256=$keyPin;encrypted_key=[Convert]::ToBase64String($cipher)
    })
    return [PSCustomObject]@{BootstrapBytes=$bootstrap;BootstrapSha256=(Get-Max3LabCommandBodySha $bootstrap)
      EnvelopeBytes=$envelope;EnvelopeSha256=(Get-Max3LabCommandBodySha $envelope);TransportKeySha256=$keyPin}
  }finally{
    [Array]::Clear($plain,0,$plain.Length);[Array]::Clear($key,0,$key.Length);$rng.Dispose();$rsa.Dispose()
  }
}
function Complete-Max3LabWorkerEnrollment($Binding,[string]$LabSid,[string]$WorkerSid,[string]$ProductionSid,[string]$MimoDigest,
  [byte[]]$InviteBytes,[string]$InvitePin,[byte[]]$EnvelopeBytes,[string]$EnvelopePin,[string]$TransportKeyPin) {
  Assert-Max3LabEnrollmentContext $Binding $LabSid $WorkerSid $ProductionSid 'worker'
  Assert-Max3LabEnrollmentPin $TransportKeyPin
  $scope=Get-Max3LabEnrollmentScope $Binding
  $invite=Read-Max3LabWorkerEnrollmentInvite $InviteBytes $InvitePin $scope $LabSid $WorkerSid $ProductionSid
  $envelope=ConvertFrom-Max3LabEnrollmentRecord $EnvelopeBytes $EnvelopePin @('schema','scope_sha256','invite_sha256','model_digest','transport_key_sha256','encrypted_key')
  if($envelope.schema -cne 'mel.max3.lab-worker-enrollment-envelope.v1' -or $envelope.scope_sha256 -cne $scope -or
    $envelope.invite_sha256 -cne $InvitePin -or $envelope.model_digest -cne $MimoDigest -or $envelope.transport_key_sha256 -cne $TransportKeyPin){
    throw 'MAX3_LAB_ENROLLMENT_ENVELOPE_REFUSED'
  }
  $contextHash=Get-Max3LabEnrollmentContextHash $scope $InvitePin $MimoDigest
  $cipher=[Convert]::FromBase64String($envelope.encrypted_key)
  if($cipher.Length -ne 384 -or [Convert]::ToBase64String($cipher) -cne $envelope.encrypted_key){throw 'MAX3_LAB_ENROLLMENT_CIPHER_REFUSED'}
  $name='MEL-MAX3-LAB-TRANSFER-'+$scope
  $key=[Security.Cryptography.CngKey]::Open($name,[Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider)
  $rsa=$null;$plain=$null;$secret=$null;$sha=$null
  try {
    Assert-Max3LabEnrollmentCng $key $name ([Security.Cryptography.CngKeyUsages]::Decryption)
    $public=Get-Max3LabEnrollmentPublic $key
    if($public.modulus -cne $invite.modulus -or $public.exponent -cne $invite.exponent){throw 'MAX3_LAB_ENROLLMENT_KEY_REFUSED'}
    $rsa=[Security.Cryptography.RSACng]::new($key)
    $plain=$rsa.Decrypt($cipher,[Security.Cryptography.RSAEncryptionPadding]::OaepSHA256)
    if($plain.Length -ne 64){throw 'MAX3_LAB_ENROLLMENT_CIPHER_REFUSED'}
    $diff=0
    for($i=0;$i -lt 32;$i++){$diff=$diff -bor ($plain[$i] -bxor $contextHash[$i])}
    if($diff -ne 0){throw 'MAX3_LAB_ENROLLMENT_CONTEXT_REFUSED'}
    $secret=New-Object byte[] 32
    [Buffer]::BlockCopy($plain,32,$secret,0,32)
    $null=Get-Max3LabCommandMac $secret 'mel.max3.bootstrap-key-check/v1'
    if((Get-Max3LabCommandBodySha $secret) -cne $TransportKeyPin){throw 'MAX3_LAB_ENROLLMENT_KEY_REFUSED'}
    Add-Type -AssemblyName System.Security
    $sha=[Security.Cryptography.SHA256]::Create()
    $entropy=$sha.ComputeHash([Text.Encoding]::UTF8.GetBytes('mel.max3.lab-worker-transport/v1|'+$WorkerSid+'|'+$scope))
    $dpapi=[Security.Cryptography.ProtectedData]::Protect($secret,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
    return [PSCustomObject]@{WorkerDpapiBytes=$dpapi;WorkerDpapiSha256=(Get-Max3LabCommandBodySha $dpapi);TransportKeySha256=$TransportKeyPin}
  }finally{
    if($null -ne $secret){[Array]::Clear($secret,0,$secret.Length)}
    if($null -ne $plain){[Array]::Clear($plain,0,$plain.Length)}
    if($null -ne $sha){$sha.Dispose()}
    if($null -ne $rsa){$rsa.Dispose()}
    $key.Dispose()
  }
}

# The following save functions require the independently pinned native
# LabCredentialStore type to have been loaded. Both validate their own DPAPI
# ciphertext before a fixed-path, create-once write. No arbitrary path input.
function Save-Max3LabCommandEnrollment($Binding,[string]$LabSid,[string]$WorkerSid,[string]$ProductionSid,[string]$MimoDigest,
  [byte[]]$BootstrapBytes,[string]$BootstrapPin,[string]$TransportKeyPin) {
  Assert-Max3LabEnrollmentContext $Binding $LabSid $WorkerSid $ProductionSid 'lab'
  Assert-Max3LabEnrollmentPin $TransportKeyPin
  $opened=Read-Max3LabCommandBootstrap $BootstrapBytes $BootstrapPin
  try {
    if((Get-Max3LabEnrollmentScope $opened.CommandBinding) -cne (Get-Max3LabEnrollmentScope $Binding) -or
      $opened.LabSid -cne $LabSid -or $opened.ProductionSid -cne $ProductionSid -or $opened.MimoDigest -cne $MimoDigest -or
      $opened.TransportKeySha256 -cne $TransportKeyPin){throw 'MAX3_LAB_ENROLLMENT_BOOTSTRAP_REFUSED'}
    [Mel.Max3.LabCredentialStore]::CreateCommandBootstrap($LabSid,$WorkerSid,$ProductionSid,$BootstrapBytes,$BootstrapPin)
  }finally{[Array]::Clear($opened.CommandKey,0,$opened.CommandKey.Length)}
}
function Save-Max3LabWorkerEnrollment($Binding,[string]$LabSid,[string]$WorkerSid,[string]$ProductionSid,
  [byte[]]$DpapiBytes,[string]$DpapiPin,[string]$TransportKeyPin) {
  Assert-Max3LabEnrollmentContext $Binding $LabSid $WorkerSid $ProductionSid 'worker'
  foreach($pin in @($DpapiPin,$TransportKeyPin)){Assert-Max3LabEnrollmentPin $pin}
  if(!$DpapiBytes -or $DpapiBytes.Length -gt 8192 -or (Get-Max3LabCommandBodySha $DpapiBytes) -cne $DpapiPin){throw 'MAX3_LAB_ENROLLMENT_PIN_REFUSED'}
  $scope=Get-Max3LabEnrollmentScope $Binding
  $sha=[Security.Cryptography.SHA256]::Create();$secret=$null
  try{
    Add-Type -AssemblyName System.Security
    $entropy=$sha.ComputeHash([Text.Encoding]::UTF8.GetBytes('mel.max3.lab-worker-transport/v1|'+$WorkerSid+'|'+$scope))
    $secret=[Security.Cryptography.ProtectedData]::Unprotect($DpapiBytes,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
    $null=Get-Max3LabCommandMac $secret 'mel.max3.bootstrap-key-check/v1'
    if((Get-Max3LabCommandBodySha $secret) -cne $TransportKeyPin){throw 'MAX3_LAB_ENROLLMENT_KEY_REFUSED'}
    [Mel.Max3.LabCredentialStore]::CreateWorkerTransport($WorkerSid,$LabSid,$ProductionSid,$DpapiBytes,$DpapiPin)
  }finally{
    if($null -ne $secret){[Array]::Clear($secret,0,$secret.Length)}
    $sha.Dispose()
  }
}
