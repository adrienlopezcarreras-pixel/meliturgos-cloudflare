# Windows CI only. No pairing, no real command, no production store.
param([Parameter(Mandatory=$true)][string]$NativeAssembly,
      [Parameter(Mandatory=$true)][string]$EngineScript)
$ErrorActionPreference='Stop'
$flags=[Reflection.BindingFlags]'Instance,NonPublic,Public'
function Assert-True([bool]$Condition,[string]$Name) {
  if (-not $Condition) { throw "PACKAGED_LANE_FAILED:$Name" }
  Write-Host "PASS $Name"
}
function Get-MethodExact([Type]$Type,[string]$Name) {
  $method=$Type.GetMethod($Name,$flags)
  if ($null -eq $method) { throw "PACKAGED_LANE_METHOD_MISSING:$Name" }
  return $method
}
# Reflection does not perform PowerShell's normal PSObject unwrapping.
# Preserve exact CLR argument types, including FileStream and byte[].
function Get-ClrArguments([object[]]$Arguments) {
  $plain=New-Object 'object[]' $Arguments.Length
  for ($i=0; $i -lt $Arguments.Length; $i++) {
    if ($null -ne $Arguments[$i]) { $plain[$i]=$Arguments[$i].PSObject.BaseObject }
  }
  return ,$plain
}
function Invoke-Internal([Reflection.MethodInfo]$Method,[object]$Instance,[object[]]$Arguments) {
  $result=$Method.Invoke($Instance.PSObject.BaseObject,(Get-ClrArguments $Arguments))
  if ($result -is [array]) { return ,$result }
  return $result
}
function New-Internal([Type]$Type,[object[]]$Arguments) {
  $constructors=@($Type.GetConstructors($flags))
  if ($constructors.Count -ne 1) { throw "PACKAGED_LANE_CONSTRUCTOR_MISMATCH:$($Type.FullName)" }
  return $constructors[0].Invoke((Get-ClrArguments $Arguments))
}
function New-ProducerJournalFixture([string]$Directory,[string]$Lane,[string]$Device,
    [string]$NativeHash,[string]$EngineHash,[string]$StoreIdentity,[IO.FileStream]$HeldLane) {
  if ([IO.Directory]::Exists($Directory) -or [IO.File]::Exists($Directory)) {
    throw 'PACKAGED_PRODUCER_FIXTURE_DIRECTORY_ALREADY_EXISTS'
  }
  $approvalType=$journalType.GetNestedType('OwnerProvisioningApproval',[Reflection.BindingFlags]'Public,NonPublic')
  if ($null -eq $approvalType) { throw 'PACKAGED_OWNER_PROVISIONING_APPROVAL_TYPE_MISSING' }
  $create=$approvalType.GetMethod('Create',[Reflection.BindingFlags]'Static,NonPublic,Public')
  if ($null -eq $create) { throw 'PACKAGED_OWNER_PROVISIONING_FACTORY_MISSING' }
  $owner=[Security.Principal.WindowsIdentity]::GetCurrent()
  try { $ownerSid=$owner.User.Value } finally { $owner.Dispose() }
  $expiry=[long]([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+30000)
  $approvalArgs=[object[]]@(
    [IO.Path]::GetFullPath($Directory),[IO.Path]::GetFullPath($Lane),$Device,
    $NativeHash,$EngineHash,$StoreIdentity,$ownerSid,$HeldLane,
    [Threading.Thread]::CurrentThread.ManagedThreadId,
    $expiry
  )
  Assert-True ($approvalArgs.Length -eq $create.GetParameters().Length) 'PACKAGED_OWNER_PROVISIONING_FACTORY_ARITY'
  $approval=$create.Invoke($null,(Get-ClrArguments $approvalArgs))
  $provision=$journalType.GetMethod('ProvisionProducerStore',[Reflection.BindingFlags]'Static,NonPublic,Public')
  if ($null -eq $provision) { throw 'PACKAGED_PRODUCER_PROVISION_METHOD_MISSING' }
  return $provision.Invoke($null,(Get-ClrArguments ([object[]]@($approval))))
}
function Expect-Rejection([scriptblock]$Operation,[string]$Name) {
  $rejected=$false
  try { & $Operation | Out-Null }
  catch {
    $cause=$_.Exception.GetBaseException()
    # Only the native journal's lane guard counts; binder errors never pass.
    if ($cause -isnot [InvalidOperationException] -or
        $cause.Message -cne 'LOCAL_JOURNAL_EXISTING_LANE_REQUIRED') { throw }
    $rejected=$true
  }
  Assert-True $rejected $Name
}
$exe=(Resolve-Path -LiteralPath $NativeAssembly).Path
$engine=(Resolve-Path -LiteralPath $EngineScript).Path
$assembly=[Reflection.Assembly]::Load([IO.File]::ReadAllBytes($exe))
$journalType=$assembly.GetType('ViaLocalActionJournal',$true)
$bindingType=$assembly.GetType('ViaLocalActionJournal+Binding',$true)
$queryType=$assembly.GetType('ViaLocalActionReceiptContract+Query',$true)
# Qualify initialization with the real packaged source, not a synthetic
# function set. No script startup or body invocation is authorized here.
$runspaceType=$assembly.GetType('ViaImmediateNativeEngineRunspace',$true)
$engineDigest=(Get-FileHash -LiteralPath $engine -Algorithm SHA256).Hash.ToLowerInvariant()
$nativeRunspace=$null
try {
  Assert-True ([Threading.Thread]::CurrentThread.ApartmentState -eq [Threading.ApartmentState]::STA) 'PACKAGED_NATIVE_RUNSPACE_STA'
  $nativeRunspace=New-Internal $runspaceType ([object[]]@($engine,$engineDigest))
  $ownerProperty=$runspaceType.GetProperty('IsInitializedOnOwnerThread',$flags)
  Assert-True ($null -ne $ownerProperty -and $ownerProperty.GetValue($nativeRunspace,$null) -eq $true) 'PACKAGED_NATIVE_RUNSPACE_REAL_SOURCE'
  $codecMethod=Get-MethodExact $runspaceType 'VerifyDormantBindingCodec'
  $null=$codecMethod.Invoke($nativeRunspace.PSObject.BaseObject,$null)
  Assert-True ($ownerProperty.GetValue($nativeRunspace,$null) -eq $true) 'PACKAGED_NATIVE_RUNSPACE_REAL_CODEC'
  $sequenceMethod=Get-MethodExact $runspaceType 'VerifyDormantSequenceRefusal'
  $null=$sequenceMethod.Invoke($nativeRunspace.PSObject.BaseObject,$null)
  Assert-True ($ownerProperty.GetValue($nativeRunspace,$null) -eq $true) 'PACKAGED_NATIVE_RUNSPACE_DORMANT_SEQUENCE_REFUSAL'

} finally {
  if ($null -ne $nativeRunspace) { $nativeRunspace.Dispose() }
}
Assert-True ($ownerProperty.GetValue($nativeRunspace,$null) -eq $false) 'PACKAGED_NATIVE_RUNSPACE_DISPOSED'
$ht=$assembly.GetType('ViaImmediateNativeHostPaths',$true)
$resolveHost=$ht.GetMethod('ReadExisting',[Reflection.BindingFlags]'Static,NonPublic,Public')
$cd=Join-Path $env:RUNNER_TEMP ('VIA-host-context-'+[Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($cd)
try {
  $cfg=Join-Path $cd 'computer.json'; $ec=Join-Path $cd 'MEL-Computer-Companion.ps1'
  [IO.File]::Copy($engine,$ec)
  $device='fixture:device-01'
  [IO.File]::WriteAllText($cfg,'{"computer_id":"fixture:device-01","remote_access_enabled":false}')
  $context=$resolveHost.Invoke($null,(Get-ClrArguments ([object[]]@($cd,$device))))
  $rj=Join-Path $cd 'result-fixture_device-01.bin'
  foreach($pair in @(@('MelDirectory',$cd),@('ComputerId',$device),@('ConfigPath',$cfg),
      @('EnginePath',$ec),@('ResultJournal',$rj),@('SignedReceiptJournal',($rj+'.signed')),@('LanePath',($rj+'.lane-lock')))) {
    Assert-True ($ht.GetField($pair[0],$flags).GetValue($context) -ceq $pair[1]) ('PACKAGED_HOST_CONTEXT_'+$pair[0])
  }
  Assert-True (@([IO.Directory]::GetFileSystemEntries($cd)).Count -eq 2) 'PACKAGED_HOST_CONTEXT_NO_CREATION'
  foreach($case in @('wrong-device','missing-config','lane-directory')) {
    $expected='IMMEDIATE_HOST_DEVICE_MISMATCH'; $id=$device
    if($case -eq 'wrong-device'){$id='other-device'}
    if($case -eq 'missing-config'){[IO.File]::Move($cfg,$cfg+'.fixture');$expected='IMMEDIATE_HOST_FILE_MISSING'}
    if($case -eq 'lane-directory'){[void][IO.Directory]::CreateDirectory($rj+'.lane-lock');$expected='IMMEDIATE_HOST_FILE_PATH'}
    $denied=$false
    try { $null=$resolveHost.Invoke($null,(Get-ClrArguments ([object[]]@($cd,$id)))) }
    catch {if($_.Exception.GetBaseException().Message -cne $expected){throw};$denied=$true}
    finally {
      if($case -eq 'missing-config'){[IO.File]::Move($cfg+'.fixture',$cfg)}
      if($case -eq 'lane-directory'){[IO.Directory]::Delete($rj+'.lane-lock')}
    }
    Assert-True $denied ('PACKAGED_HOST_CONTEXT_'+$case)
  }
  Assert-True (@([IO.Directory]::GetFileSystemEntries($cd)).Count -eq 2) 'PACKAGED_HOST_CONTEXT_REJECTIONS_NO_CREATION'
  $rh=New-Internal $runspaceType ([object[]]@($ec,$engineDigest))
  try {
    $inspect=Get-MethodExact $runspaceType 'InspectDormantHostContext'
    $marker=Join-Path $cd 'via-local-slot-unreconciled.v1'
    $intent=$rj+'.intent'
    foreach($case in @('clear','marker','both','clear-again')) {
      if($case -eq 'marker'){[IO.File]::WriteAllText($marker,'fixture')}
      if($case -eq 'both'){[IO.File]::WriteAllText($intent,'fixture')}
      if($case -eq 'clear-again'){[IO.File]::Delete($marker);[IO.File]::Delete($intent)}
      $state=$inspect.Invoke($rh.PSObject.BaseObject,(Get-ClrArguments ([object[]]@($context))))
      Assert-True ($state.Length -eq 2 -and $state[0] -eq ($case -in @('marker','both')) -and
        $state[1] -eq ($case -eq 'both')) ('PACKAGED_HOST_RUNSPACE_'+$case)
      Assert-True (-not [IO.File]::Exists($rj+'.lane-lock')) ('PACKAGED_HOST_RUNSPACE_NO_LANE_'+$case)
    }
    $proof=Get-MethodExact $runspaceType 'VerifyDormantHostProofMaterial'
    $receipt=Join-Path $cd 'via-local-action-receipt-public.json'
    $attest=Join-Path $cd 'via-local-action-attestation-public.json'
    foreach($case in @('zero-pin','shared-pin','missing-receipt','missing-attestation','attestation-directory','unapproved-document')) {
      $argsProof=[object[]]@($context,('a'*64),('1'*64),('2'*64),('3'*64),('4'*64),('5'*64),('6'*64))
      $expected='IMMEDIATE_HOST_PROOF_MISSING'
      if($case -eq 'zero-pin'){$argsProof[1]='0'*64;$expected='IMMEDIATE_HOST_PROOF_PIN'}
      if($case -eq 'shared-pin'){$argsProof[2]=$argsProof[4];$argsProof[3]=$argsProof[5];$expected='IMMEDIATE_HOST_PROOF_PIN'}
      if($case -in @('missing-attestation','attestation-directory','unapproved-document')){[IO.File]::WriteAllText($receipt,'fixture')}
      if($case -eq 'attestation-directory'){[void][IO.Directory]::CreateDirectory($attest);$expected='IMMEDIATE_HOST_PROOF_PATH'}
      if($case -eq 'unapproved-document'){[IO.File]::WriteAllText($attest,'fixture');$expected='LOCAL_RECEIPT_PUBLIC_PIN_MISMATCH'}
      $denied=$false
      try {$null=$proof.Invoke($rh.PSObject.BaseObject,(Get-ClrArguments $argsProof))}
      catch {if($_.Exception.GetBaseException().Message -cne $expected){throw};$denied=$true}
      finally {
        if([IO.File]::Exists($receipt)){[IO.File]::Delete($receipt)}
        if([IO.File]::Exists($attest)){[IO.File]::Delete($attest)}
        if([IO.Directory]::Exists($attest)){[IO.Directory]::Delete($attest)}
      }
      Assert-True $denied ('PACKAGED_HOST_PROOF_'+$case)
      Assert-True (@([IO.Directory]::GetFileSystemEntries($cd)).Count -eq 2) ('PACKAGED_HOST_PROOF_NO_CREATION_'+$case)
    }

    $observe=Get-MethodExact $runspaceType 'ReadDormantObservedTarget'
    foreach($hwnd in @([IntPtr]::Zero,[IntPtr](-1))) {
      $denied=$false
      try {$null=$observe.Invoke($rh.PSObject.BaseObject,(Get-ClrArguments ([object[]]@($context,$hwnd))))}
      catch {if($_.Exception.GetBaseException().Message -cne 'VIA_LOCAL_OBSERVATION_WINDOW'){throw};$denied=$true}
      Assert-True $denied ('PACKAGED_HOST_OBSERVATION_INVALID_'+$hwnd.ToInt64())
    }
    $decode=$runspaceType.GetMethod('DecodeObservedTarget',[Reflection.BindingFlags]'Static,NonPublic,Public')
    if($null -eq $decode){throw 'PACKAGED_HOST_TARGET_CODEC_MISSING'}
    $fields=[ordered]@{hwnd='123';pid='456';thread='789';session='1';creation_filetime='123456';image_sha256=('a'*64);title_sha256=('b'*64)}
    $target=$decode.Invoke($null,(Get-ClrArguments ([object[]]@($fields))))
    $targetFlags=[Reflection.BindingFlags]'Instance,NonPublic,Public'
    foreach($pair in @(@('Window',123L),@('PID',456),@('Thread',789),@('Session',1),@('CreationFiletime',123456L),@('Process','notepad'),@('ImageHash',('a'*64)),@('TitleHash',('b'*64)))) {
      Assert-True ($target.GetType().GetField($pair[0],$targetFlags).GetValue($target) -ceq $pair[1]) ('PACKAGED_HOST_TARGET_'+$pair[0])
    }
    foreach($case in @('number','overflow','hash','extra')) {
      $bad=[ordered]@{};foreach($k in $fields.Keys){$bad[$k]=$fields[$k]}
      $expected='IMMEDIATE_HOST_TARGET_NUMBER'
      if($case -eq 'number'){$bad.hwnd='0123'}
      if($case -eq 'overflow'){$bad.pid='2147483648'}
      if($case -eq 'hash'){$bad.image_sha256='0'*64;$expected='IMMEDIATE_HOST_TARGET_HASH'}
      if($case -eq 'extra'){$bad.extra='fixture';$expected='IMMEDIATE_HOST_TARGET_FIELDS'}
      $denied=$false
      try {$null=$decode.Invoke($null,(Get-ClrArguments ([object[]]@($bad))))}
      catch {if($_.Exception.GetBaseException().Message -cne $expected){throw};$denied=$true}
      Assert-True $denied ('PACKAGED_HOST_TARGET_REJECT_'+$case)
    }
    Assert-True (@([IO.Directory]::GetFileSystemEntries($cd)).Count -eq 2) 'PACKAGED_HOST_OBSERVATION_NO_CREATION'

    # No dialog, consent file or live grant is created by these checks.
    $ct=$assembly.GetType('ViaLocalImmediateConsentStore',$true)
    $guard=$ct.GetMethod('RequireUnchangedAttendedTarget',[Reflection.BindingFlags]'Static,NonPublic,Public')
    $activation=$assembly.GetType('ViaLocalOnDemandActivation',$true)
    $intentMethod=$activation.GetMethod('Intent',[Reflection.BindingFlags]'Static,NonPublic,Public')
    $action='c'*64
    $binding=$intentMethod.Invoke($null,(Get-ClrArguments ([object[]]@($target,$action))))
    $targetType=$target.GetType()
    $factory=[System.Linq.Expressions.Expression]::Lambda(
        $guard.GetParameters()[2].ParameterType,
        [System.Linq.Expressions.Expression]::Constant($target.PSObject.BaseObject,$targetType),
        [System.Linq.Expressions.ParameterExpression[]]@()).Compile()
    $null=$guard.Invoke($null,(Get-ClrArguments ([object[]]@($action,$binding,$factory))))
    Assert-True $true 'PACKAGED_HOST_ATTENDED_TARGET_EXACT'
    foreach($field in @('Window','PID','Thread','Session','CreationFiletime','ImageHash','TitleHash')){
      $f=$targetType.GetField($field,$targetFlags)
      $saved=$f.GetValue($target)
      if($saved -is [string]){$changed='d'*64}
      elseif($saved -is [long]){$changed=[long]($saved+1)}
      else{$changed=[int]($saved+1)}
      $f.SetValue($target,$changed.PSObject.BaseObject)
      $denied=$false
      try {$null=$guard.Invoke($null,(Get-ClrArguments ([object[]]@($action,$binding,$factory))))}
      catch {if($_.Exception.GetBaseException().Message -cne 'LOCAL_CONSENT_TARGET_CHANGED'){throw};$denied=$true}
      finally {$f.SetValue($target,$saved.PSObject.BaseObject)}
      Assert-True $denied ('PACKAGED_HOST_ATTENDED_TARGET_CHANGED_'+$field)
    }
    $denied=$false
    try {$null=$guard.Invoke($null,(Get-ClrArguments ([object[]]@($action,$binding,$null))))}
    catch {if($_.Exception.GetBaseException().Message -cne 'LOCAL_CONSENT_OBSERVATION_REQUIRED'){throw};$denied=$true}
    Assert-True $denied 'PACKAGED_HOST_ATTENDED_NO_OBSERVATION'
    Assert-True (@([IO.Directory]::GetFileSystemEntries($cd)).Count -eq 2) 'PACKAGED_HOST_ATTENDED_NO_CREATION'

    $deadlineGuard=$ct.GetMethod('RequireApprovalWriteWindow',[Reflection.BindingFlags]'Static,NonPublic,Public')
    foreach($case in @(
        @('at-approval',1000L,61000L,1000L,$true),
        @('last-ms',1000L,61000L,60999L,$true),
        @('expired',1000L,61000L,61000L,$false),
        @('after-expiry',1000L,61000L,61001L,$false),
        @('rollback',1000L,61000L,999L,$false),
        @('too-long',1000L,61001L,2000L,$false),
        @('empty',1000L,1000L,1000L,$false),
        @('invalid-clock',0L,60000L,1L,$false)
    )){
      $ok=$true
      try {$null=$deadlineGuard.Invoke($null,(Get-ClrArguments ([object[]]@([long]$case[1],[long]$case[2],[long]$case[3]))))}
      catch {if($_.Exception.GetBaseException().Message -cne 'LOCAL_CONSENT_APPROVAL_EXPIRED'){throw};$ok=$false}
      Assert-True ($ok -eq $case[4]) ('PACKAGED_HOST_APPROVAL_DEADLINE_'+$case[0])
    }

    $remote=Get-MethodExact $runspaceType 'ReadDormantRemoteAccess'
    $config=Join-Path $cd 'computer.json'
    $savedConfig=[IO.File]::ReadAllText($config)
    $configData=$savedConfig|ConvertFrom-Json
    try {
      foreach($case in @('enabled','revoked','string','number','missing','reenabled')){
        $value=[ordered]@{computer_id=$configData.computer_id}
        if($case -in @('enabled','reenabled')){$value.remote_access_enabled=$true}
        if($case -eq 'revoked'){$value.remote_access_enabled=$false}
        if($case -eq 'string'){$value.remote_access_enabled='true'}
        if($case -eq 'number'){$value.remote_access_enabled=1}
        [IO.File]::WriteAllText($config,($value|ConvertTo-Json -Compress))
        $result=$remote.Invoke($rh.PSObject.BaseObject,(Get-ClrArguments ([object[]]@($context))))
        Assert-True ($result -eq ($case -in @('enabled','reenabled'))) ('PACKAGED_HOST_REMOTE_ACCESS_'+$case)
      }
    } finally {[IO.File]::WriteAllText($config,$savedConfig)}
    Assert-True (@([IO.Directory]::GetFileSystemEntries($cd)).Count -eq 2) 'PACKAGED_HOST_REMOTE_ACCESS_NO_CREATION'

    $appType=$assembly.GetType('MelApp',$true)
    $stage=$appType.GetMethod('ReadLocalActionProofSetupStage',[Reflection.BindingFlags]'Static,NonPublic,Public')
    $proofNames=@('via-local-status-public.json','via-local-action-receipt-public.json','via-local-action-attestation-public.json')
    foreach($case in @('empty','status','receipt','all','orphan','invalid')){
      try {
        $count=switch($case){'status'{1};'receipt'{2};'all'{3};default{0}}
        for($i=0;$i -lt $count;$i++){[IO.File]::WriteAllText((Join-Path $cd $proofNames[$i]),'untrusted-fixture')}
        if($case -eq 'orphan'){[IO.File]::WriteAllText((Join-Path $cd $proofNames[2]),'untrusted-fixture')}
        if($case -eq 'invalid'){[void][IO.Directory]::CreateDirectory((Join-Path $cd $proofNames[0]))}
        $want=switch($case){'empty'{'STATUS_MISSING'};'status'{'RECEIPT_MISSING'};'receipt'{'ATTESTATION_MISSING'};'all'{'PRESENT_UNVERIFIED'};'orphan'{'INCONSISTENT'};'invalid'{'INVALID_PATH'}}
        $got=$stage.Invoke($null,(Get-ClrArguments ([object[]]@($cd,$configData.computer_id))))
        Assert-True ($got -ceq $want) ('PACKAGED_LOCAL_PROOF_SETUP_'+$case)
      } finally {
        foreach($name in $proofNames){
          $file=Join-Path $cd $name
          if([IO.File]::Exists($file)){[IO.File]::Delete($file)}
          if([IO.Directory]::Exists($file)){[IO.Directory]::Delete($file)}
        }
      }
    }
    $proofMenu=$appType.GetMethod('BuildLocalActionProofSetupMenu',[Reflection.BindingFlags]'Static,NonPublic,Public').Invoke($null,$null)
    try {
      Assert-True ($proofMenu.DropDownItems.Count -eq 4) 'PACKAGED_LOCAL_PROOF_SETUP_MENU'
      Assert-True (-not $proofMenu.DropDownItems[2].Enabled -and -not $proofMenu.DropDownItems[3].Enabled) 'PACKAGED_LOCAL_PROOF_SETUP_NO_STARTUP_PROVISION'
    } finally {$proofMenu.Dispose()}
    Assert-True (@([IO.Directory]::GetFileSystemEntries($cd)).Count -eq 2) 'PACKAGED_LOCAL_PROOF_SETUP_NO_CREATION'

    $revokeMenu=$appType.GetMethod('BuildLocalActionConsentRevokeMenu',[Reflection.BindingFlags]'Static,NonPublic,Public').Invoke($null,$null)
    try {
      Assert-True ($revokeMenu.Text -ceq "LITE - revoquer le consentement local d'action") 'PACKAGED_LOCAL_CONSENT_REVOKE_MENU'
      Assert-True ($revokeMenu.Enabled -and $revokeMenu.DropDownItems.Count -eq 0) 'PACKAGED_LOCAL_CONSENT_REVOKE_INDEPENDENT_MENU'
      Assert-True (@([IO.Directory]::GetFileSystemEntries($cd)).Count -eq 2) 'PACKAGED_LOCAL_CONSENT_REVOKE_NO_STARTUP_WRITE'
    } finally {$revokeMenu.Dispose()}


  } finally { $rh.Dispose() }

} finally { [IO.Directory]::Delete($cd,$true) }

# Extract only the existing lock-acquisition function from the staged engine.
# Never dot-source or launch the complete production script or EXE.
$tokens=$null
$parseErrors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile($engine,[ref]$tokens,[ref]$parseErrors)
if ($parseErrors.Count -ne 0) { throw 'PACKAGED_ENGINE_PARSE_FAILED' }
$definitions=@($ast.FindAll({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Enter-ViaExecutionCycle'},$true))
if ($definitions.Count -ne 1) { throw 'PACKAGED_ENGINE_LANE_FUNCTION_MISSING' }
. ([scriptblock]::Create($definitions[0].Extent.Text))
$root=Join-Path $env:RUNNER_TEMP ('VIA-packaged-lane-'+[Guid]::NewGuid().ToString('N'))
$lease=$null
$other=$null
try {
  [void][IO.Directory]::CreateDirectory($root)
  $store=Join-Path $root 'evidence'
  [void][IO.Directory]::CreateDirectory($store)
  $script:ResultJournal=Join-Path $root 'isolated-result.bin'
  $lane=$script:ResultJournal+'.lane-lock'
  $journal=New-Internal $journalType ([object[]]@($store,$lane,('4'*64)))
  $provision=Get-MethodExact $journalType 'ProvisionRevisionLedger'
  $next=Get-MethodExact $journalType 'NextRevision'
  $recordAdmission=Get-MethodExact $journalType 'RecordAdmission'
  $recordTerminal=Get-MethodExact $journalType 'RecordTerminal'
  $read=Get-MethodExact $journalType 'ReadTerminal'
  $lease=Enter-ViaExecutionCycle
  Assert-True ($lease -is [IO.FileStream]) 'REAL_ENGINE_LOCK_HANDLE'
  $other=Enter-ViaExecutionCycle
  Assert-True ($null -eq $other) 'SAME_ENGINE_LOCK_EXCLUDES_SECOND_ACQUISITION'
  (Invoke-Internal $provision $journal ([object[]]@($lease))) | Out-Null
  $revision=[long](Invoke-Internal $next $journal ([object[]]@($lease)))
  Assert-True ($revision -eq 1) 'NATIVE_JOURNAL_ACCEPTS_ACTUAL_ENGINE_HANDLE'
  $intent=New-Internal $bindingType ([object[]]@(('b'*64),[int]1,('c'*64),('d'*64),('e'*64),('f'*32),('1'*64),('2'*64),$revision))
  (Invoke-Internal $recordAdmission $journal ([object[]]@($lease,$intent))) | Out-Null
  $terminalRevision=[long](Invoke-Internal $next $journal ([object[]]@($lease)))
  Assert-True ($terminalRevision -eq 2) 'ADMISSION_DURABLE_BEFORE_SYNTHETIC_TERMINAL'
  $evidence=[Text.Encoding]::ASCII.GetBytes('isolated fixture only; no command executed')
  $argsForTerminal=New-Object 'object[]' 4
  $argsForTerminal[0]=$lease
  $argsForTerminal[1]=$intent
  $argsForTerminal[2]=$terminalRevision
  $argsForTerminal[3]=$evidence
  (Invoke-Internal $recordTerminal $journal $argsForTerminal) | Out-Null
  Assert-True ((Invoke-Internal $next $journal ([object[]]@($lease))) -eq 3) 'TERMINAL_REVISION_COMMITTED_UNDER_SAME_HANDLE'
  $lease.Dispose()
  Expect-Rejection { (Invoke-Internal $next $journal ([object[]]@($lease))) } 'DISPOSED_HANDLE_CANNOT_ALLOCATE'
  $lease=$null
  # Read-only historical lookup needs no new lock or action grant.
  $query=New-Internal $queryType ([object[]]@(('a'*64),('b'*64),[int]1,('c'*64),('d'*64),('e'*64)))
  $terminal=Invoke-Internal $read $journal ([object[]]@($query,('1'*64),('2'*64)))
  $returnedRevision=$terminal.GetType().GetField('Revision',$flags).GetValue($terminal)
  Assert-True ($returnedRevision -eq 2) 'HISTORICAL_READ_WITHOUT_EXECUTION_GRANT'
  $copyMethod=Get-MethodExact ($terminal.GetType()) 'CopyEvidence'
  $returnedEvidence=Invoke-Internal $copyMethod $terminal ([object[]]@())
  Assert-True ([Convert]::ToBase64String($returnedEvidence) -ceq [Convert]::ToBase64String($evidence)) 'EXACT_SYNTHETIC_EVIDENCE_ROUNDTRIP'
  $lease=Enter-ViaExecutionCycle
  Assert-True ($lease -is [IO.FileStream]) 'ENGINE_CAN_REACQUIRE_AFTER_RELEASE'
  Assert-True ((Invoke-Internal $next $journal ([object[]]@($lease))) -eq 3) 'LOOKUP_DID_NOT_ADVANCE_REVISION'
  # Exercise the new producer-mode adapter from the exact packaged assembly
  # under the original engine handle; fixture bytes are NOT real evidence.
  $producerType=$assembly.GetType('ViaLocalActionJournal+ProducerAdmission',$true)
  $begin=$producerType.GetMethod('Begin',[Reflection.BindingFlags]'Static,NonPublic,Public')
  if ($null -eq $begin) { throw 'PACKAGED_PRODUCER_BEGIN_MISSING' }
  $complete=Get-MethodExact $producerType 'Complete'
  $producerStore=Join-Path $root 'producer-evidence'
  $pj=New-ProducerJournalFixture $producerStore $lane 'packaged-producer-fixture' ('1'*64) ('2'*64) ('5'*64) $lease
  $prepare=Get-MethodExact $journalType 'PrepareProducerTerminal'
  $beginArgs=[object[]]@($pj,$lease,('b'*64),[int]1,('c'*64),('d'*64),('e'*64),('f'*32),('1'*64),('2'*64))
  $producer=$begin.Invoke($null,(Get-ClrArguments $beginArgs))
  Assert-True ((Invoke-Internal $next $pj ([object[]]@($lease))) -eq 2) 'PACKAGED_PRODUCER_DURABLE_ADMISSION'
  $blocked=$false
  try { $begin.Invoke($null,(Get-ClrArguments $beginArgs)) | Out-Null }
  catch {
    $cause=$_.Exception.GetBaseException()
    if ($cause -isnot [InvalidOperationException] -or $cause.Message -cne 'LOCAL_PRODUCER_UNRESOLVED_ADMISSION') { throw }
    $blocked=$true
  }
  Assert-True $blocked 'PACKAGED_PRODUCER_BLOCKS_SECOND_ADMISSION'
  $terminalArgs=New-Object 'object[]' 1
  $terminalArgs[0]=$evidence
  Assert-True ((Invoke-Internal $complete $producer $terminalArgs) -eq 2) 'PACKAGED_PRODUCER_DURABLE_TERMINAL'
  $lease.Dispose()
  $lease=$null
  $canonicalArgs=[object[]]@($query,('1'*64),('2'*64),[int]42,[int]1,[long]1796820000)
  $canonical=Invoke-Internal $prepare $pj $canonicalArgs
  $sha256=[Security.Cryptography.SHA256]::Create()
  try { $hash=[BitConverter]::ToString($sha256.ComputeHash($evidence)).Replace('-','').ToLowerInvariant() }
  finally { $sha256.Dispose() }
  $expected=(@('via.companion.local-action-receipt.v1',('a'*64),('b'*64),'1',('c'*64),('d'*64),('e'*64),'TERMINAL_DURABLE','false',$hash,'2','42','1',('1'*64),('2'*64),'LOCAL_ONLY','1796820000') -join "`n")+"`n"
  Assert-True ([Text.Encoding]::ASCII.GetString($canonical) -ceq $expected) 'PACKAGED_PRODUCER_CANONICAL_FROM_JOURNAL'
  $lease=Enter-ViaExecutionCycle
  Assert-True ((Invoke-Internal $next $pj ([object[]]@($lease))) -eq 3) 'PACKAGED_PRODUCER_CANONICAL_NO_REVISION_WRITE'
  # Connect the actual packaged PowerShell codec to the packaged native
  # admission and terminal journal with the original engine handle.
  # Synthetic authority only; no external action and no pipe started.
  foreach ($name in @('Get-ViaLocalBindingDigest','Get-ViaLocalImmediateActivationBinding')) {
    $def=@($ast.FindAll({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq $name},$true))
    if ($def.Count -ne 1) { throw "PACKAGED_V2_ENGINE_FUNCTION_MISSING:$name" }
    . ([scriptblock]::Create($def[0].Extent.Text))
  }
  $fields=[ordered]@{
    hwnd='12345';pid='42';thread='43';session='1';creation_filetime='134000000000000000'
    image_sha256=('1'*64);title_sha256=('2'*64);action_id=('a'*64);attempt='1'
    observed_unix_ms='1796820000000';valid_until_unix_ms='1796820005000'
    grant_evidence_sha256='068b2e33b4767f51ac93d369eb29bbf10ec8ab1e42b16a3b62395f265c701305'
    client_sha256=('e'*64);native_sha256=('f'*64);engine_sha256=('3'*64)
    foreground_hwnd='54321';foreground_pid='51';foreground_thread='52';foreground_creation_filetime='134000000000000100'
  }
  $bound=Get-ViaLocalImmediateActivationBinding $fields ('b'*32)
  Assert-True ($bound.context_sha256 -ceq '4017d399c06993271e4adb743c36458e185892ffcb6cf1b1ee15ff5785a307f7') 'PACKAGED_V2_THREE_LANGUAGE_CONTEXT'
  $consentType=$assembly.GetType('ViaLocalOnDemandActivation+Consent',$true)
  $consent=New-Internal $consentType ([object[]]@())
  $consentFields=@{ApprovalId=('4'*64);OwnerHash=('5'*64);DeviceHash=('6'*64);ActionId=$fields.action_id
    PayloadHash=$bound.payload_sha256;TargetHash=$bound.target_sha256;Attempt=[int]1
    Approved=[long]1796819990000;Expires=[long]1796820020000;ClientHash=$fields.client_sha256
    NativeHash=$fields.native_sha256;EngineHash=$fields.engine_sha256;Revision=[long]8}
  foreach ($name in $consentFields.Keys) { $consentType.GetField($name,$flags).SetValue($consent,$consentFields[$name].PSObject.BaseObject) }
  $beginFields=$producerType.GetMethod('BeginPreparedFields',[Reflection.BindingFlags]'Static,NonPublic,Public')
  if ($null -eq $beginFields) { throw 'PACKAGED_V2_BEGIN_FIELDS_MISSING' }
  $v2Store=Join-Path $root 'producer-v2-evidence'
  $v2j=New-ProducerJournalFixture $v2Store $lane 'packaged-v2-fixture' $fields.native_sha256 $fields.engine_sha256 ('7'*64) $lease
  $v2args=New-Object 'object[]' 10
  $v2args[0]=$v2j;$v2args[1]=$lease;$v2args[2]=[string[]]@($bound.fields.Values)
  $v2args[3]='b'*32;$v2args[4]=$consent;$v2args[5]='5'*64;$v2args[6]='6'*64
  # BeginPreparedFields also takes revision, current time and context.
  $v2args[7]=[long]8;$v2args[8]=[long]1796820000100;$v2args[9]=$bound.context_sha256
  $v2producer=$beginFields.Invoke($null,(Get-ClrArguments $v2args))
  Assert-True ((Invoke-Internal $next $v2j ([object[]]@($lease))) -eq 2) 'PACKAGED_V2_PS_TO_NATIVE_ADMISSION'
  Assert-True ((Invoke-Internal $complete $v2producer $terminalArgs) -eq 2) 'PACKAGED_V2_NATIVE_COMPLETE'
  $v2query=New-Internal $queryType ([object[]]@(('d'*64),$fields.action_id,[int]1,$bound.payload_sha256,$bound.target_sha256,$bound.context_sha256))
  $v2canonical=Invoke-Internal $prepare $v2j ([object[]]@($v2query,$fields.native_sha256,$fields.engine_sha256,[int]42,[int]1,[long]1796820000))
  $v2lines=[Text.Encoding]::ASCII.GetString($v2canonical).Split([char]10)
  Assert-True ($v2lines[6] -ceq $bound.context_sha256 -and $v2lines[7] -ceq 'TERMINAL_DURABLE' -and $v2lines[10] -ceq '2') 'PACKAGED_V2_EXACT_TERMINAL'
  Assert-True ((Invoke-Internal $next $v2j ([object[]]@($lease))) -eq 3) 'PACKAGED_V2_NO_RECEIPT_WRITE'
  # Full marker-to-native adapter in an independent fixture, only in a
  # nonzero Windows session. No real input, peer, signing or owner grant.
  foreach ($name in @('New-ViaLocalPreflightNonce','Get-ViaLocalPreflightState','Seal-ViaLocalImmediatePreflight',
      'Consume-ViaLocalImmediatePreflight','Enter-ViaLocalImmediatePreparedLane','Get-ViaLocalImmediatePreparedLane','Close-ViaLocalImmediatePreparedLane','New-ViaLocalPendingBinding','Start-ViaLocalImmediateProducerAdmission','Close-ViaLocalImmediateProducer','Get-ViaLocalImmediateTerminalEvidence','Complete-ViaLocalImmediateProducerObservation','Get-ViaLocalImmediateSignedReceipt','Get-ViaLocalImmediateAfterAttestation','Get-ViaLocalImmediateReadyAttestation','Invoke-ViaLocalImmediateProducerEffect','Invoke-ViaLocalImmediatePreparedSequence','Open-ViaLocalImmediatePreparedJournal','Test-ViaLocalImmediateBridgeScope','New-ViaLocalImmediateObservedPreparation',
      'Test-ViaLocalSlotQuarantined','Test-ViaExecutionIntentPending','Save-CommandResult','Assert-LocalRemoteAccess')) {
    $def=@($ast.FindAll({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq $name},$true))
    if ($def.Count -ne 1) { throw "PACKAGED_MARKER_FUNCTION_MISSING:$name" }
    . ([scriptblock]::Create($def[0].Extent.Text))
  }
  # No native observation or consent-store access on invalid arguments,
  # invalid pins, or active STOP; preserve the caller's existing lane.
  $observedStop=[Threading.ManualResetEvent]::new($true)
  try {
    $observedType=$assembly.GetType('ViaLocalImmediateConsentStore',$true)
    $script:observedCalls=0
    $observedScope=[Func[bool]]{ $script:observedCalls++; return $true }
    $priorPreflight=$script:ViaLocalPreflight
    foreach ($case in @('zero-window','wrong-type','bad-pin','same-pin','stop')) {
      $w=[IntPtr]::new(1);$nt=$observedType;$client='c'*64;$native='d'*64;$enginePin='e'*64
      $expected='VIA_IMMEDIATE_OBSERVED_PREPARATION_ARGUMENT'
      switch ($case) {
        'zero-window' {$w=[IntPtr]::Zero}
        'wrong-type' {$nt=[string]}
        'bad-pin' {$client='0'*64;$expected='VIA_IMMEDIATE_OBSERVED_PREPARATION_PINS'}
        'same-pin' {$enginePin=$native;$expected='VIA_IMMEDIATE_OBSERVED_PREPARATION_SCOPE'}
        'stop' {$expected='VIA_IMMEDIATE_OBSERVED_PREPARATION_SCOPE'}
      }
      $denied=$false
      try { New-ViaLocalImmediateObservedPreparation $w ('a'*64) $nt $observedStop $observedScope $client $native $enginePin | Out-Null }
      catch {if ($_.Exception.Message -cne $expected) {throw};$denied=$true}
      Assert-True ($denied -and $script:observedCalls -eq 0 -and
        [object]::ReferenceEquals($priorPreflight,$script:ViaLocalPreflight) -and -not $lease.SafeFileHandle.IsClosed) ('PACKAGED_OBSERVED_PREPARATION_'+$case)
    }
  } finally { $observedStop.Dispose() }
  # Local scope is checked without a real peer, grant or native effect.
  $bridgeStop=[Threading.ManualResetEvent]::new($true)
  try {
    $script:bridgeScopeCalls=0
    $bridgeScope=[Func[bool]]{ $script:bridgeScopeCalls++; return $true }
    Assert-True (-not (Test-ViaLocalImmediateBridgeScope $bridgeStop $bridgeScope)) 'PACKAGED_BRIDGE_STOP_REFUSAL'
    Assert-True ($script:bridgeScopeCalls -eq 0) 'PACKAGED_BRIDGE_STOP_NO_CALLBACK'
    Assert-True (-not (Test-ViaLocalImmediateBridgeScope $null $bridgeScope)) 'PACKAGED_BRIDGE_MISSING_STOP'
  } finally { $bridgeStop.Dispose() }
  $script:ViaLocalPreflight=$null
  $bridgeNonce=New-ViaLocalPreflightNonce
  $bridgeContext='a'*64
  $script:ViaLocalPreflight.binding=[pscustomobject]@{context_sha256=$bridgeContext}
  # Wrong retained identity must not release another caller's original lane.
  $bridgeRejected=$false
  try { Invoke-ViaLocalImmediatePreparedSequence -RetainedLane $null -NativeNonce $bridgeNonce -ExpectedContextHash $bridgeContext }
  catch { if ($_.Exception.Message -cne 'VIA_IMMEDIATE_RETAINED_LANE_STATE') { throw };$bridgeRejected=$true }
  Assert-True ($bridgeRejected -and -not $lease.SafeFileHandle.IsClosed) 'PACKAGED_BRIDGE_REJECT_WITHOUT_LANE'
  $script:ViaLocalPreflight=$null
  # Verify the effect entry point refuses absent admission/consent before
  # even evaluating a live host predicate; never call a real native action.
  $script:effectScopeCalls=0
  $effectScope=[Func[bool]]{ $script:effectScopeCalls++; return $false }
  $effectThread=[Threading.Thread]::CurrentThread.ManagedThreadId
  $effectFixture=[pscustomobject]@{closed=$false;owner_thread=$effectThread;producer_attempted=$true;producer_terminal_attempted=$false;producer_handle=$v2producer;consent_lease=$null;lease=$lease}
  foreach ($effectCase in @('no-consent','wrong-thread','closed','not-admitted','terminal-attempted','no-scope')) {
    $effectFixture.owner_thread=$effectThread;$effectFixture.closed=$false
    $effectFixture.producer_attempted=$true;$effectFixture.producer_terminal_attempted=$false
    $effectFixture.consent_lease=$null;$callback=$effectScope
    if ($effectCase -ne 'no-consent') { $effectFixture.consent_lease=[object]::new() }
    switch ($effectCase) {
      'wrong-thread' { $effectFixture.owner_thread=$effectThread+1 }
      'closed' { $effectFixture.closed=$true }
      'not-admitted' { $effectFixture.producer_attempted=$false }
      'terminal-attempted' { $effectFixture.producer_terminal_attempted=$true }
      'no-scope' { $callback=$null }
    }
    $effectDenied=$false
    try { Invoke-ViaLocalImmediateProducerEffect $effectFixture 'fixture-sequence' 'fixture-request' $callback | Out-Null }
    catch { if ($_.Exception.Message -cne 'VIA_IMMEDIATE_EFFECT_ADMISSION_REQUIRED') { throw };$effectDenied=$true }
    Assert-True ($effectDenied -and $script:effectScopeCalls -eq 0 -and -not $lease.SafeFileHandle.IsClosed) ('PACKAGED_EFFECT_VETO_'+$effectCase)
  }
  # Exercise cleanup even when the CI runner has no interactive session.
  # The existing lane contains synthetic evidence only.
  $cleanupThread=[Threading.Thread]::CurrentThread.ManagedThreadId
  $cleanup=[pscustomobject]@{lease=$lease;consent_lease=$null;producer_handle=$v2producer;closed=$false;owner_thread=($cleanupThread+1)}
  $cleanupDenied=$false
  try { Close-ViaLocalImmediateProducer $cleanup }
  catch { if ($_.Exception.Message -cne 'VIA_IMMEDIATE_CLOSE_THREAD_OR_STATE') { throw };$cleanupDenied=$true }
  Assert-True ($cleanupDenied -and -not $cleanup.closed -and -not $lease.SafeFileHandle.IsClosed) 'PACKAGED_CLOSE_WRONG_OWNER_PRESERVES_LANE'
  $cleanup.owner_thread=$cleanupThread
  $cleanup.consent_lease='invalid-consent-type'
  $cleanupDenied=$false
  try { Close-ViaLocalImmediateProducer $cleanup }
  catch { if ($_.Exception.Message -cne 'VIA_IMMEDIATE_CLOSE_CONSENT_TYPE') { throw };$cleanupDenied=$true }
  Assert-True ($cleanupDenied -and -not $cleanup.closed -and -not $lease.SafeFileHandle.IsClosed) 'PACKAGED_CLOSE_INVALID_CONSENT_PRESERVES_LANE'
  $cleanup.consent_lease=$null
  # Capture the handle before disposal: .NET Framework FileStream may no
  # longer expose SafeFileHandle through its property after disposal.
  $originalHandle=$lease.SafeFileHandle
  Close-ViaLocalImmediateProducer $cleanup
  Assert-True ($cleanup.closed -and $null -eq $cleanup.lease -and
    $null -eq $cleanup.producer_handle -and $null -eq $cleanup.consent_lease) 'PACKAGED_CLOSE_STATE_CLEARED'
  Assert-True ($originalHandle.IsClosed -and -not $lease.CanRead -and -not $lease.CanWrite) 'PACKAGED_CLOSE_ORIGINAL_HANDLE_CLOSED'
  Close-ViaLocalImmediateProducer $cleanup
  Assert-True ($cleanup.closed -and $originalHandle.IsClosed -and
    $null -eq $cleanup.producer_handle) 'PACKAGED_CLOSE_IDEMPOTENT'
  $lease=Enter-ViaExecutionCycle
  Assert-True ($lease -is [IO.FileStream]) 'PACKAGED_CLOSE_LANE_REACQUIRED'

  $session=[Diagnostics.Process]::GetCurrentProcess()
  try { $sessionId=$session.SessionId } finally { $session.Dispose() }
  if ($sessionId -gt 0) {
    $lease.Dispose();$lease=$null
    $MelDir=Join-Path $root 'prepared-v2-fixture'
    [void][IO.Directory]::CreateDirectory($MelDir)
    $ComputerId='isolated-packaged-v2'
    $script:ResultJournal=Join-Path $MelDir 'result.bin'
    $script:SignedReceiptJournal=$script:ResultJournal+'.signed'
    $marker=Join-Path $MelDir 'via-local-slot-unreconciled.v1'
    $preparedStore=Join-Path $MelDir 'producer'
    $lease=Enter-ViaExecutionCycle
    $preparedJournal=New-ProducerJournalFixture $preparedStore ($script:ResultJournal+'.lane-lock') $ComputerId $fields.native_sha256 $fields.engine_sha256 ('8'*64) $lease
    $lease.Dispose();$lease=$null
    $script:ViaLocalPreflight=$null
    $nonce=New-ViaLocalPreflightNonce
    $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $inv=[Globalization.CultureInfo]::InvariantCulture
    $fields.session=$sessionId.ToString($inv)
    $fields.observed_unix_ms=$now.ToString($inv)
    $fields.valid_until_unix_ms=($now+5000).ToString($inv)
    $bound=Get-ViaLocalImmediateActivationBinding $fields $nonce
    $approved=[long]($now-1000);$expires=[long]($now+10000)
    $approval=Get-ViaLocalBindingDigest @('via.local-action.activation-owner-consent.v2',('4'*64),('5'*64),('6'*64),
      $fields.action_id,'1',$bound.payload_sha256,$bound.target_sha256,$approved.ToString($inv),$expires.ToString($inv),
      $fields.client_sha256,$fields.native_sha256,$fields.engine_sha256,'8','LOCAL_ONLY','ATTENDED_SINGLE_ACTIVATION')
    $fields.grant_evidence_sha256=Get-ViaLocalBindingDigest @('via.local-action.activation-consent-evidence.v2',$approval,$nonce,
      $fields.observed_unix_ms,$fields.valid_until_unix_ms,'LOCAL_ONLY')
    $consentType.GetField('TargetHash',$flags).SetValue($consent,$bound.target_sha256)
    $consentType.GetField('Approved',$flags).SetValue($consent,$approved)
    $consentType.GetField('Expires',$flags).SetValue($consent,$expires)
    $sealed=Seal-ViaLocalImmediatePreflight $fields $nonce
    $retained=Enter-ViaLocalImmediatePreparedLane $nonce $sealed.context_sha256
    $lease=$retained.lease
    $original=$lease.SafeFileHandle
    $second=Enter-ViaExecutionCycle
    if ($null -ne $second) { $second.Dispose(); throw 'PACKAGED_RETAINED_SECOND_LANE' }
    Assert-True (-not $original.IsClosed) 'PACKAGED_RETAINED_BEFORE_EXCLUSIVE'
    $wrong=$false
    try { Get-ViaLocalImmediatePreparedLane $retained $nonce ('9'*64) | Out-Null }
    catch { if ($_.Exception.Message -cne 'VIA_IMMEDIATE_RETAINED_LANE_STATE') { throw };$wrong=$true }
    Assert-True $wrong 'PACKAGED_RETAINED_WRONG_CONTEXT'
    $journalStop=[Threading.ManualResetEvent]::new($true)
    try {
      $script:journalScopeCalls=0
      $journalScope=[Func[bool]]{ $script:journalScopeCalls++; return $true }
      foreach ($case in @('wrong-context','wrong-type','stop')) {
        $context=$sealed.context_sha256;$nt=$observedType
        $expected='VIA_IMMEDIATE_JOURNAL_SCOPE'
        if ($case -eq 'wrong-context') { $context='9'*64;$expected='VIA_IMMEDIATE_RETAINED_LANE_STATE' }
        if ($case -eq 'wrong-type') { $nt=[string] }
        $denied=$false
        try { Open-ViaLocalImmediatePreparedJournal $retained $nt $nonce $context $preparedStore $journalStop $journalScope | Out-Null }
        catch { if ($_.Exception.Message -cne $expected) { throw };$denied=$true }
        Assert-True ($denied -and $script:journalScopeCalls -eq 0 -and
          [object]::ReferenceEquals($lease.SafeFileHandle,$original) -and -not $original.IsClosed -and
          -not [IO.File]::Exists($marker)) ('PACKAGED_PREPARED_JOURNAL_'+$case)
      }
    } finally { $journalStop.Dispose() }
    # Positive existing-store open in the isolated test directory only.
    # No consent creation, producer admission, pipe or native input.
    if ([Environment]::UserInteractive -and [Threading.Thread]::CurrentThread.ApartmentState -eq [Threading.ApartmentState]::STA) {
      $ConfigPath=Join-Path $MelDir 'fixture-scope.json'
      [IO.File]::WriteAllText($ConfigPath,'{"remote_access_enabled":true}',[Text.UTF8Encoding]::new($false))
      $Headless=$false
      $script:MelExitRequested=$false
      $script:LocalStatusRemoteHalted=$false
      $journalStop=[Threading.ManualResetEvent]::new($false)
      try {
        $script:journalScopeCalls=0
        $journalScope=[Func[bool]]{ $script:journalScopeCalls++; return $true }
        $revisionBefore=Invoke-Internal $next $preparedJournal ([object[]]@($lease))
        $opened=Open-ViaLocalImmediatePreparedJournal $retained $observedType $nonce $sealed.context_sha256 $preparedStore $journalStop $journalScope
        Assert-True ($opened.GetType() -eq $journalType -and $script:journalScopeCalls -eq 2) 'PACKAGED_PREPARED_JOURNAL_EXISTING_OPEN'
        Assert-True ((Invoke-Internal $next $opened ([object[]]@($lease))) -eq $revisionBefore -and
          [object]::ReferenceEquals($lease.SafeFileHandle,$original) -and -not $original.IsClosed -and
          -not [IO.File]::Exists($marker)) 'PACKAGED_PREPARED_JOURNAL_READ_ONLY_EXACT_LANE'
        $wrongDirectory=$false
        $missing=Join-Path $MelDir 'absent-producer'
        try { Open-ViaLocalImmediatePreparedJournal $retained $observedType $nonce $sealed.context_sha256 $missing $journalStop $journalScope | Out-Null }
        catch { if ($_.Exception.Message -cne 'VIA_IMMEDIATE_JOURNAL_DIRECTORY') { throw };$wrongDirectory=$true }
        Assert-True ($wrongDirectory -and -not [IO.Directory]::Exists($missing) -and -not $original.IsClosed) 'PACKAGED_PREPARED_JOURNAL_NO_PROVISION'
      } finally {
        $journalStop.Dispose()
        $script:MelExitRequested=$true
        $script:LocalStatusRemoteHalted=$true
        $Headless=$true
      }
    } else { Write-Host 'PACKAGED_PREPARED_JOURNAL_POSITIVE_SKIPPED_NONINTERACTIVE' }


    $missingReady=$false
    try { New-ViaLocalPendingBinding $fields $nonce $sealed.context_sha256 -Immediate -RetainedLane $retained | Out-Null }
    catch { if ($_.Exception.Message -cne 'VIA_IMMEDIATE_RETAINED_READY_REQUIRED') { throw };$missingReady=$true }
    Assert-True ($missingReady -and -not [IO.File]::Exists($marker) -and -not $original.IsClosed) 'PACKAGED_RETAINED_NO_MARKER_BEFORE_READY'
    # Synthetic lifecycle fixture only: the existing native sequence tests
    # below independently reject admission without an authenticated READY.
    # This flag exercises handle transfer; it does not sign or admit anything.
    $script:ViaLocalPreflight.ready_attempted=$true
    $script:ViaLocalPreflight.ready_completed=$true
    $prepared=New-ViaLocalPendingBinding $fields $nonce $sealed.context_sha256 -Immediate -RetainedLane $retained
    $lease=$prepared.lease
    Assert-True ([object]::ReferenceEquals($lease.SafeFileHandle,$original) -and
      $retained.transferred -and $retained.closed -and $null -eq $retained.lease) 'PACKAGED_RETAINED_EXACT_HANDLE_TRANSFER'
    Close-ViaLocalImmediatePreparedLane $retained
    Assert-True (-not $original.IsClosed) 'PACKAGED_RETAINED_TRANSFER_CLEANUP_PRESERVES_PRODUCER'
    $before=[Convert]::ToBase64String([IO.File]::ReadAllBytes($marker))
    $admissionSequenceType=$assembly.GetType('ViaLocalImmediateActionSequenceGuard',$true)
    $admissionRequestType=$assembly.GetType('ViaLocalImmediateActionRequestV2',$true)
    $admissionSequence=New-Internal $admissionSequenceType ([object[]]@())
    $admissionRequest=New-Internal $admissionRequestType ([object[]]@(
      'via.companion.local-action.immediate-request.v2','TRY_ONCE',('d'*64),
      $fields.action_id,[int]1,$sealed.payload_sha256,$sealed.target_sha256,$sealed.context_sha256,
      $nonce,[int]$PID,[int]$sessionId,[long]134000000000000000,
      $fields.client_sha256,$fields.native_sha256,$fields.engine_sha256,[long]8,'',[long]$now
    ))
    $denied=$false
    try { Start-ViaLocalImmediateProducerAdmission $prepared $preparedJournal $admissionSequence $admissionRequest $sealed.context_sha256 | Out-Null }
    catch {
      $cause=$_.Exception.GetBaseException()
      if ($cause -isnot [InvalidOperationException] -or $cause.Message -cne 'IMMEDIATE_V2_PREPARED_ADMISSION_STATE') { throw }
      $denied=$true
    }
    Assert-True $denied 'PACKAGED_V2_ADMISSION_REQUIRES_SIGNED_READY'
    Assert-True ($null -eq $prepared.consent_lease -and $null -eq $prepared.producer_handle -and
      (Invoke-Internal $next $preparedJournal ([object[]]@($lease))) -eq 1) 'PACKAGED_V2_ADMISSION_REFUSAL_NO_LEASE_OR_WRITE'
    Assert-True ([Convert]::ToBase64String([IO.File]::ReadAllBytes($marker)) -ceq $before) 'PACKAGED_V2_ADMISSION_REFUSAL_MARKER_UNCHANGED'
    $denied=$false
    try { Start-ViaLocalImmediateProducerAdmission $prepared $preparedJournal $admissionSequence $admissionRequest $sealed.context_sha256 | Out-Null }
    catch { if ($_.Exception.Message -cne 'VIA_IMMEDIATE_PRODUCER_ALREADY_ATTEMPTED') { throw };$denied=$true }
    Assert-True $denied 'PACKAGED_V2_MARKER_HANDOFF_ONE_USE'
    # Fixture-only synthetic admission for downstream terminal evidence tests.
    # This direct native primitive is not available from the production PS handoff.
    $fixtureArgs=New-Object 'object[]' 10
    $fixtureArgs[0]=$preparedJournal;$fixtureArgs[1]=$lease
    $fixtureArgs[2]=[string[]]@($prepared.binding.activation_fields.Values);$fixtureArgs[3]=$nonce
    $fixtureArgs[4]=$consent;$fixtureArgs[5]='5'*64;$fixtureArgs[6]='6'*64
    $fixtureArgs[7]=[long]8;$fixtureArgs[8]=[long]([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds());$fixtureArgs[9]=$sealed.context_sha256
    $actualProducer=$beginFields.Invoke($null,(Get-ClrArguments $fixtureArgs))
    $prepared.producer_handle=$actualProducer
    Assert-True ((Invoke-Internal $next $preparedJournal ([object[]]@($lease))) -eq 2) 'PACKAGED_V2_ACTUAL_MARKER_TO_BEGIN'
    # Synthetic foreground source for the isolated adapter test only.
    # The production helper uses the real existing double observation.
    function Get-ViaLocalActivationAfterObservation([System.Collections.IDictionary]$Expected) {
      $observed=[ordered]@{}
      foreach ($name in @('hwnd','pid','thread','session','creation_filetime','image_sha256','title_sha256')) {
        $observed[$name]=[string]$Expected[$name]
      }
      $observed.observed_unix_ms=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds().ToString([Globalization.CultureInfo]::InvariantCulture)
      return $observed
    }
    $started=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    Assert-True ((Complete-ViaLocalImmediateProducerObservation $prepared $started) -eq 2) 'PACKAGED_V2_ACTUAL_MARKER_TO_TYPED_COMPLETE'
    $denied=$false
    try { Complete-ViaLocalImmediateProducerObservation $prepared $started | Out-Null }
    catch { if ($_.Exception.Message -cne 'VIA_IMMEDIATE_EFFECT_STATE') { throw };$denied=$true }
    Assert-True $denied 'PACKAGED_V2_EFFECT_HANDOFF_ONE_USE'
    Assert-True ([Convert]::ToBase64String([IO.File]::ReadAllBytes($marker)) -ceq $before) 'PACKAGED_V2_MARKER_NEVER_REMOVED'
    # Read-only historical consultation uses the same original marker even
    # after its freshness interval. The test verifier is synthetic only.
    $historyQuery=New-Internal $queryType ([object[]]@(('d'*64),$fields.action_id,[int]1,$sealed.payload_sha256,$sealed.target_sha256,$sealed.context_sha256))
    $historyMethod=Get-MethodExact $journalType 'ReadVerifiedPreparedTerminal'
    $historyVerifierType=$historyMethod.GetParameters()[5].ParameterType
    $effectType=$assembly.GetType('ViaLocalActivationEffect',$true)
    $verifyEffect=$effectType.GetMethod('Verify',[Reflection.BindingFlags]'Static,NonPublic,Public')
    $retainedFields=[string[]]@($prepared.binding.activation_fields.Values)
    $retainedNonce=[string]$prepared.binding.native_nonce

    # Construct the completed V2 receipt from the original packaged producer,
    # before releasing its actual engine lane. No signing or external action.
    $requestType=$assembly.GetType('ViaLocalImmediateActionRequestV2',$true)
    $receiptRequest=New-Internal $requestType ([object[]]@(
      'via.companion.local-action.immediate-request.v2','TRY_ONCE',('d'*64),
      $fields.action_id,[int]1,$sealed.payload_sha256,$sealed.target_sha256,$sealed.context_sha256,
      $retainedNonce,[int]$PID,[int]$sessionId,[long]134000000000000000,
      $fields.client_sha256,$fields.native_sha256,$fields.engine_sha256,[long]8,'',[long]$started
    ))
    $prepareReceipt=Get-MethodExact $producerType 'PrepareCompletedImmediateReceipt'
    $receiptArgs=New-Object 'object[]' 5
    $receiptArgs[0]=$receiptRequest;$receiptArgs[1]=$retainedFields;$receiptArgs[2]=$retainedNonce
    $receiptArgs[3]=[long]1;$receiptArgs[4]=[long]([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
    $durableReceipt=Invoke-Internal $prepareReceipt $actualProducer $receiptArgs
    $receiptType=$durableReceipt.GetType()
    Assert-True ($receiptType.GetField('Outcome',$flags).GetValue($durableReceipt) -ceq 'completed' -and
      $receiptType.GetField('Revision',$flags).GetValue($durableReceipt) -eq 2) 'PACKAGED_V2_DURABLE_COMPLETED_RECEIPT'
    $evidenceHash=$receiptType.GetField('EvidenceSha256',$flags).GetValue($durableReceipt)
    Assert-True ($evidenceHash -cmatch '^[0-9a-f]{64}$' -and
      $receiptType.GetField('EffectSha256',$flags).GetValue($durableReceipt) -ceq $evidenceHash) 'PACKAGED_V2_RECEIPT_EFFECT_DIGEST'
    Assert-True ((Invoke-Internal $next $preparedJournal ([object[]]@($lease))) -eq 3) 'PACKAGED_V2_RECEIPT_READBACK_NO_REVISION_WRITE'

    # A real prepared producer with a non-pending native sequence must fail
    # before opening any receipt key. Never provision production key names.
    $sequenceType=$assembly.GetType('ViaLocalImmediateActionSequenceGuard',$true)
    $emptySequence=New-Internal $sequenceType ([object[]]@())
    $signDenied=$false
    try {
      Get-ViaLocalImmediateSignedReceipt $prepared $emptySequence $receiptRequest $fields.client_sha256 ('1'*64) ('2'*64) ('3'*64) ('4'*64) ([long]1) | Out-Null
    } catch {
      $cause=$_.Exception.GetBaseException()
      if ($cause -isnot [InvalidOperationException] -or $cause.Message -cne 'IMMEDIATE_V2_TERMINAL_REQUEST_NOT_PENDING') { throw }
      $signDenied=$true
    }
    Assert-True $signDenied 'PACKAGED_V2_SIGN_HANDOFF_REQUIRES_PENDING_SEQUENCE'
    $signDenied=$false
    try {
      Get-ViaLocalImmediateSignedReceipt $prepared $emptySequence $receiptRequest ('9'*64) ('1'*64) ('2'*64) ('3'*64) ('4'*64) ([long]1) | Out-Null
    } catch {
      if ($_.Exception.Message -cne 'VIA_IMMEDIATE_SIGN_BINDING') { throw }
      $signDenied=$true
    }
    Assert-True $signDenied 'PACKAGED_V2_SIGN_HANDOFF_REJECTS_CLIENT_SUBSTITUTION'
    Assert-True ([Convert]::ToBase64String([IO.File]::ReadAllBytes($marker)) -ceq $before) 'PACKAGED_V2_SIGN_HANDOFF_MARKER_UNCHANGED'

    # A fixture-only observation must never reach the attestation key when
    # the exact AFTER request was not accepted by the native sequence.
    $afterDenied=$false
    try {
      Get-ViaLocalImmediateAfterAttestation $prepared $emptySequence $receiptRequest $fields.client_sha256 ('1'*64) ('2'*64) ('3'*64) ('4'*64) ('5'*64) ('6'*64) | Out-Null
    } catch {
      $cause=$_.Exception.GetBaseException()
      if ($cause -isnot [InvalidOperationException] -or $cause.Message -cne 'IMMEDIATE_V2_AFTER_PRODUCER_SIGN_STATE') { throw }
      $afterDenied=$true
    }
    Assert-True $afterDenied 'PACKAGED_V2_AFTER_HANDOFF_REQUIRES_SIGNED_PRODUCER'
    Assert-True ([Convert]::ToBase64String([IO.File]::ReadAllBytes($marker)) -ceq $before) 'PACKAGED_V2_AFTER_HANDOFF_MARKER_UNCHANGED'



    $fixtureVerifier={
      param($candidate)
      $verifyArgs=New-Object 'object[]' 3
      $verifyArgs[0]=$candidate.PSObject.BaseObject
      $verifyArgs[1]=$retainedFields
      $verifyArgs[2]=$retainedNonce
      return [bool]$verifyEffect.Invoke($null,$verifyArgs)
    }.GetNewClosure()
    $historyVerifier=[Management.Automation.LanguagePrimitives]::ConvertTo($fixtureVerifier,$historyVerifierType)
    $markerHash=(Get-FileHash -LiteralPath $marker -Algorithm SHA256).Hash.ToLowerInvariant()
    Close-ViaLocalImmediateProducer $prepared
    $lease=$null
    Assert-True ($prepared.closed -and $null -eq $prepared.lease -and
      $null -eq $prepared.consent_lease -and $null -eq $prepared.producer_handle) 'PACKAGED_V2_CLOSE_RELEASES_HANDLES'
    Close-ViaLocalImmediateProducer $prepared
    Assert-True ([Convert]::ToBase64String([IO.File]::ReadAllBytes($marker)) -ceq $before) 'PACKAGED_V2_CLOSE_PRESERVES_MARKER'
    $releasedLane=Enter-ViaExecutionCycle
    try { Assert-True ($releasedLane -is [IO.FileStream]) 'PACKAGED_V2_CLOSE_RELEASES_ENGINE_LANE' }
    finally { if ($null -ne $releasedLane) { $releasedLane.Dispose() } }
    $history=Get-ViaLocalImmediateTerminalEvidence $preparedJournal $historyQuery $historyVerifier $markerHash $fields.native_sha256 $fields.engine_sha256
    Assert-True ($history.GetType().GetField('Revision',$flags).GetValue($history) -eq 2) 'PACKAGED_V2_HISTORICAL_MARKER_TO_NATIVE_RECEIPT'
    $denied=$false
    try { Get-ViaLocalImmediateTerminalEvidence $preparedJournal $historyQuery $historyVerifier ('9'*64) $fields.native_sha256 $fields.engine_sha256 | Out-Null }
    catch { if ($_.Exception.Message -cne 'VIA_IMMEDIATE_HISTORY_MARKER_PIN') { throw };$denied=$true }
    Assert-True $denied 'PACKAGED_V2_HISTORICAL_MARKER_PIN_MISMATCH'
    Assert-True ([Convert]::ToBase64String([IO.File]::ReadAllBytes($marker)) -ceq $before) 'PACKAGED_V2_HISTORICAL_MARKER_UNCHANGED'
    # No callback or path supplied by the client: native source reads the
    # exact DPAPI marker written by this packaged PowerShell engine.
    $typedRead=Get-MethodExact $journalType 'ReadImmediateMarkerTerminal'
    $typedArgs=[object[]]@($markerHash,$ComputerId,[int]$PID,[int]$sessionId,$fields.client_sha256,$historyQuery,$fields.native_sha256,$fields.engine_sha256)
    $typedTerminal=Invoke-Internal $typedRead $preparedJournal $typedArgs
    Assert-True ($typedTerminal.GetType().GetField('Revision',$flags).GetValue($typedTerminal) -eq 2) 'PACKAGED_V2_TYPED_NATIVE_MARKER_RECEIPT'
    $statusType=$assembly.GetType('ViaLocalStatusIpc',$true)
    $typedSource=$statusType.GetMethod('CreateImmediateMarkerReceiptSource',[Reflection.BindingFlags]'Static,NonPublic,Public')
    if ($null -eq $typedSource) { throw 'PACKAGED_TYPED_RECEIPT_SOURCE_MISSING' }
    $sourceArgs=[object[]]@($preparedJournal,$markerHash,$ComputerId,[int]$PID,[int]$sessionId,$fields.client_sha256,$fields.native_sha256,$fields.engine_sha256)
    $source=$typedSource.Invoke($null,(Get-ClrArguments $sourceArgs))
    $reply=$source.Invoke($historyQuery.PSObject.BaseObject)
    Assert-True ($reply.GetType().GetField('EvidenceHash',$flags).GetValue($reply) -ceq $typedTerminal.GetType().GetField('EvidenceHash',$flags).GetValue($typedTerminal)) 'PACKAGED_V2_TYPED_RECEIPT_SOURCE_EXACT'
    Assert-True ([Convert]::ToBase64String([IO.File]::ReadAllBytes($marker)) -ceq $before) 'PACKAGED_V2_TYPED_RECEIPT_MARKER_UNCHANGED'

    # Separate sealed preflight fixture: no production key, no action and no
    # native sequence accepted. Failure must discard the retained preflight.
    $readyNonce=New-ViaLocalPreflightNonce
    $readyFields=[ordered]@{}
    foreach ($name in $fields.Keys) { $readyFields[$name]=$fields[$name] }
    $readyNow=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $readyFields.observed_unix_ms=$readyNow.ToString($inv)
    $readyFields.valid_until_unix_ms=($readyNow+5000).ToString($inv)
    $null=Seal-ViaLocalImmediatePreflight $readyFields $readyNonce
    $readyDenied=$false
    try {
      Get-ViaLocalImmediateReadyAttestation $readyNonce $emptySequence $receiptRequest $fields.client_sha256 ('1'*64) ('2'*64) ('3'*64) ('4'*64) ('5'*64) ('6'*64) | Out-Null
    } catch {
      $cause=$_.Exception.GetBaseException()
      if ($cause -isnot [InvalidOperationException] -or $cause.Message -cne 'IMMEDIATE_V2_READY_SIGN_STATE') { throw }
      $readyDenied=$true
    }
    Assert-True $readyDenied 'PACKAGED_V2_READY_HANDOFF_REQUIRES_ACCEPTED_BEFORE'
    Assert-True ($null -eq $script:ViaLocalPreflight) 'PACKAGED_V2_READY_FAILURE_DISCARDS_PREFLIGHT'
    Assert-True ([Convert]::ToBase64String([IO.File]::ReadAllBytes($marker)) -ceq $before) 'PACKAGED_V2_READY_HANDOFF_MARKER_UNCHANGED'



  } else {
    Write-Host 'PACKAGED_V2_MARKER_ADAPTER_INTERACTIVE_CASE_SKIPPED_SESSION_ZERO'
  }
  Write-Host 'PACKAGED_PRODUCER_RECEIPT_BINDING_PASS=5'
  Write-Host 'PACKAGED_ENGINE_LANE_JOURNAL_INTEROP_PASS=10'
  Write-Host 'Isolated fixture only: no producer, endpoint, pairing, actual action or signature authorized.'
} finally {
  if ($null -ne $other) { $other.Dispose() }
  if ($null -ne $lease) { $lease.Dispose() }
  if ([IO.Directory]::Exists($root)) { [IO.Directory]::Delete($root,$true) }
}
