param(
  [string]$RepositoryRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
)

$ErrorActionPreference = 'Stop'
$enginePath = Join-Path $RepositoryRoot 'assets\MEL-Computer-Companion.ps1'
if (-not (Test-Path -LiteralPath $enginePath -PathType Leaf)) { throw 'RESULT_JOURNAL_ENGINE_MISSING' }

$tokens = $null
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($enginePath,[ref]$tokens,[ref]$parseErrors)
if ($parseErrors.Count -ne 0) { throw 'RESULT_JOURNAL_ENGINE_PARSE_FAILED' }

$saveAst = $ast.Find({
  param($node)
  $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Save-CommandResult'
},$true)
$flushAst = $ast.Find({
  param($node)
  $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Flush-CommandResult'
},$true)
if (-not $saveAst -or -not $flushAst) { throw 'RESULT_JOURNAL_FUNCTIONS_MISSING' }

$saveSource = $saveAst.Extent.Text
$flushSource = $flushAst.Extent.Text
$root = Join-Path ([IO.Path]::GetTempPath()) ('mel-result-journal-ipc-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($root)
$journal = Join-Path $root 'pending-result.bin'
$payloadPath = Join-Path $root 'expected-result.json'
$writerPath = Join-Path $root 'writer-process.ps1'
$ackPath = Join-Path $root 'acknowledger-process.ps1'
$writerPidPath = Join-Path $root 'writer.pid'
$ackPidPath = Join-Path $root 'acknowledger.pid'
$powerShellExe = Join-Path $PSHOME 'powershell.exe'

try {
  if (-not (Test-Path -LiteralPath $powerShellExe -PathType Leaf)) { throw 'RESULT_JOURNAL_WINDOWS_POWERSHELL_MISSING' }

  $expected = @{
    command_id = 'ipc-dpapi-' + [guid]::NewGuid().ToString('N')
    ok = $true
    result = @{ marker = 'MEL_RESULT_JOURNAL_INTERPROCESS_DPAPI_OK'; sequence = 1 }
  }
  $expectedJson = $expected | ConvertTo-Json -Depth 8 -Compress
  [IO.File]::WriteAllText($payloadPath,$expectedJson,[Text.UTF8Encoding]::new($false))

  $writerPrefix = @'
param([string]$Journal,[string]$PayloadPath,[string]$WriterPidPath)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$script:ResultJournal = $Journal
function Invoke-MelJson {
  param([string]$Path,[string]$Method,$Body)
  throw 'SIMULATED_NETWORK_OUTAGE'
}
'@
  $writerBody = @'

$payload = Get-Content -LiteralPath $PayloadPath -Raw -Encoding UTF8 | ConvertFrom-Json
Save-CommandResult -body $payload -Journal $Journal
$originalCipher = [Convert]::ToBase64String([IO.File]::ReadAllBytes($Journal))
$duplicateRejected = $false
try { Save-CommandResult -body @{command_id='overwrite-fixture';ok=$false} -Journal $Journal }
catch { if ($_.Exception.Message -ne 'COMPUTER_RESULT_PENDING_ALREADY') { throw }; $duplicateRejected = $true }
if (-not $duplicateRejected) { throw 'RESULT_JOURNAL_DUPLICATE_ACCEPTED' }
if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($Journal)) -cne $originalCipher) { throw 'RESULT_JOURNAL_DUPLICATE_CHANGED_CIPHERTEXT' }
if (@(Get-ChildItem -LiteralPath (Split-Path -Parent $Journal) -Filter '*.tmp' -File).Count -ne 0) { throw 'RESULT_JOURNAL_TEMP_FILE_LEFT_BEHIND' }
if (Flush-CommandResult) { throw 'RESULT_JOURNAL_NETWORK_OUTAGE_WAS_NOT_SIMULATED' }
if (-not [IO.File]::Exists($Journal)) { throw 'RESULT_JOURNAL_DELETED_WITHOUT_ACK' }
$cipher = [IO.File]::ReadAllBytes($Journal)
if ($cipher.Length -lt 16) { throw 'RESULT_JOURNAL_CIPHERTEXT_TOO_SHORT' }

# The JSON acknowledgement must be a boolean, never a coerced string or number.
function Invoke-MelJson {
  param([string]$Path,[string]$Method,$Body)
  return @{ok=$script:MalformedAck}
}
foreach ($invalid in @($null,$false,'true',1)) {
  $script:MalformedAck=$invalid
  if (Flush-CommandResult) { throw 'RESULT_JOURNAL_MALFORMED_ACK_ACCEPTED' }
  if (-not [IO.File]::Exists($Journal)) { throw 'RESULT_JOURNAL_DELETED_AFTER_MALFORMED_ACK' }
  if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($Journal)) -cne [Convert]::ToBase64String($cipher)) { throw 'RESULT_JOURNAL_CHANGED_AFTER_MALFORMED_ACK' }
}

if (@(Get-ChildItem -LiteralPath (Split-Path -Parent $Journal) -Filter ((Split-Path -Leaf $Journal) + '.*.tmp') -Force).Count -ne 0) { throw 'RESULT_JOURNAL_TEMP_FILE_LEFT_AFTER_SAVE' }
$duplicateRejected = $false
try { Save-CommandResult -body @{command_id='overwrite-fixture'} -Journal $Journal }
catch { if ($_.Exception.Message -ne 'COMPUTER_RESULT_PENDING_ALREADY') { throw }; $duplicateRejected = $true }
if (-not $duplicateRejected) { throw 'RESULT_JOURNAL_OVERWRITE_ACCEPTED' }
if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($Journal)) -cne [Convert]::ToBase64String($cipher)) { throw 'RESULT_JOURNAL_CHANGED_ON_DUPLICATE_SAVE' }
$asText = [Text.Encoding]::UTF8.GetString($cipher)
if ($asText.Contains('MEL_RESULT_JOURNAL_INTERPROCESS_DPAPI_OK')) { throw 'RESULT_JOURNAL_STORED_AS_PLAINTEXT' }
[IO.File]::WriteAllText($WriterPidPath,[string]$PID)
Write-Output 'RESULT_JOURNAL_PERSISTED_AFTER_NETWORK_OUTAGE'
'@
  [IO.File]::WriteAllText($writerPath,$writerPrefix + [Environment]::NewLine + $saveSource + [Environment]::NewLine + $flushSource + $writerBody,[Text.UTF8Encoding]::new($false))

  $ackPrefix = @'
param([string]$Journal,[string]$PayloadPath,[string]$AcknowledgerPidPath)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$script:ResultJournal = $Journal
function Invoke-MelJson {
  param([string]$Path,[string]$Method,$Body)
  if ($Path -cne '/api/computer/v1/result') { throw 'RESULT_JOURNAL_ACK_PATH_INVALID' }
  if ($Method -cne 'POST') { throw 'RESULT_JOURNAL_ACK_METHOD_INVALID' }
  $expected = Get-Content -LiteralPath $PayloadPath -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($Body.command_id -cne $expected.command_id -or
      $Body.ok -ne $true -or
      $Body.result.marker -cne 'MEL_RESULT_JOURNAL_INTERPROCESS_DPAPI_OK' -or
      [int]$Body.result.sequence -ne 1) {
    throw 'RESULT_JOURNAL_ACK_PAYLOAD_MISMATCH'
  }
  return @{ ok = $true; acknowledged = $true }
}
'@
  $ackBody = @'

if (-not [IO.File]::Exists($Journal)) { throw 'RESULT_JOURNAL_MISSING_BEFORE_REPLAY' }
if (-not (Flush-CommandResult)) { throw 'RESULT_JOURNAL_REPLAY_NOT_ACKNOWLEDGED' }
if ([IO.File]::Exists($Journal)) { throw 'RESULT_JOURNAL_NOT_DELETED_AFTER_ACK' }
[IO.File]::WriteAllText($AcknowledgerPidPath,[string]$PID)
Write-Output 'RESULT_JOURNAL_ACKNOWLEDGED_AND_REMOVED_BY_NEW_PROCESS'
'@
  [IO.File]::WriteAllText($ackPath,$ackPrefix + [Environment]::NewLine + $flushSource + $ackBody,[Text.UTF8Encoding]::new($false))


  # Isolate Process-Command with synthetic callbacks: no Windows action is run.
  $processAst = $ast.Find({
    param($node)
    $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Process-Command'
  },$true)
  if (-not $processAst) { throw 'RESULT_JOURNAL_PROCESS_FUNCTION_MISSING' }
  $cleanupAst = $ast.Find({
    param($node)
    $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Complete-CommandAppCleanup'
  },$true)
  if (-not $cleanupAst) { throw 'RESULT_JOURNAL_CLEANUP_FUNCTION_MISSING' }
  . ([scriptblock]::Create($cleanupAst.Extent.Text))
  $quarantineAst = $ast.Find({
    param($node)
    $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Test-ViaLocalSlotQuarantined'
  },$true)
  if (-not $quarantineAst) { throw 'LOCAL_SLOT_QUARANTINE_FUNCTION_MISSING' }
  $MelDir = $root
  . ([scriptblock]::Create($quarantineAst.Extent.Text))
  . ([scriptblock]::Create($processAst.Extent.Text))
  # Synthetic commands do not own applications; the real cleanup function
  # must return without inspecting or closing any process.
  $script:CommandAppCleanup = $null
  if ($null -ne (Complete-CommandAppCleanup 'synthetic-no-apps')) {
    throw 'RESULT_JOURNAL_UNEXPECTED_CLEANUP_RECEIPT'
  }
  $script:ResultJournal = Join-Path $root 'never-created-result.bin'
  $script:ResultSubmitCalls = @()
  $script:SimulateStorageFailure = $true
  $script:SimulateExecutionFailure = $false
  function Perform-Step($step,$commandId,$schema) {
    if ($script:SimulateExecutionFailure) { throw 'SYNTHETIC_EXECUTION_FAILURE' }
    return @{ action='synthetic'; marker='completed' }
  }
  function Active-Window { return $null }
  function Submit-CommandResult($body) {
    $script:ResultSubmitCalls += ,$body
    if ($script:SimulateStorageFailure) { throw 'SYNTHETIC_STORAGE_FAILURE' }
    return $true
  }
  $fixture = @{id='synthetic-journal-failure'; plan=@{schema='synthetic';steps=@(@{action='synthetic'})}}
  $storageFailureObserved = $false
  try { Process-Command $fixture } catch {
    if ($_.Exception.Message -ne 'SYNTHETIC_STORAGE_FAILURE') { throw }
    $storageFailureObserved = $true
  }
  if (-not $storageFailureObserved -or $script:ResultSubmitCalls.Count -ne 1 -or $script:ResultSubmitCalls[0].ok -ne $true) {
    throw 'RESULT_JOURNAL_STORAGE_FAILURE_MISCLASSIFIED_AS_EXECUTION_FAILURE'
  }
  if ([IO.File]::Exists($script:ResultJournal)) { throw 'RESULT_JOURNAL_SYNTHETIC_FILE_UNEXPECTED' }
  $script:ResultSubmitCalls = @()
  $script:SimulateStorageFailure = $false
  $script:SimulateExecutionFailure = $true
  Process-Command $fixture
  if ($script:ResultSubmitCalls.Count -ne 1 -or $script:ResultSubmitCalls[0].ok -ne $false -or
      $script:ResultSubmitCalls[0].error_code -cne 'SYNTHETIC_EXECUTION_FAILURE') {
    throw 'RESULT_JOURNAL_GENUINE_EXECUTION_FAILURE_NOT_REPORTED'
  }
  Write-Host 'PASS: storage failure after successful execution is not reclassified; genuine execution failure is reported.'

  $writerOutput = @(& $powerShellExe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $writerPath -Journal $journal -PayloadPath $payloadPath -WriterPidPath $writerPidPath 2>&1)
  if ($LASTEXITCODE -ne 0) { $writerOutput | ForEach-Object { Write-Host $_ }; throw "RESULT_JOURNAL_WRITER_PROCESS_FAILED:$LASTEXITCODE" }
  if (-not ($writerOutput -join [Environment]::NewLine).Contains('RESULT_JOURNAL_PERSISTED_AFTER_NETWORK_OUTAGE')) { throw 'RESULT_JOURNAL_WRITER_MARKER_MISSING' }
  if (-not [IO.File]::Exists($journal)) { throw 'RESULT_JOURNAL_NOT_PERSISTED' }

  $ackOutput = @(& $powerShellExe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $ackPath -Journal $journal -PayloadPath $payloadPath -AcknowledgerPidPath $ackPidPath 2>&1)
  if ($LASTEXITCODE -ne 0) { $ackOutput | ForEach-Object { Write-Host $_ }; throw "RESULT_JOURNAL_ACK_PROCESS_FAILED:$LASTEXITCODE" }
  if (-not ($ackOutput -join [Environment]::NewLine).Contains('RESULT_JOURNAL_ACKNOWLEDGED_AND_REMOVED_BY_NEW_PROCESS')) { throw 'RESULT_JOURNAL_ACK_MARKER_MISSING' }

  $writerPid = [int](Get-Content -LiteralPath $writerPidPath -Raw)
  $ackPid = [int](Get-Content -LiteralPath $ackPidPath -Raw)
  if ($writerPid -le 0 -or $ackPid -le 0 -or $writerPid -eq $ackPid -or $writerPid -eq $PID -or $ackPid -eq $PID) {
    throw 'RESULT_JOURNAL_INTERPROCESS_IDENTITY_NOT_PROVEN'
  }
  if ([IO.File]::Exists($journal)) { throw 'RESULT_JOURNAL_REMAINS_AFTER_ACK' }

  Write-Host "PASS: DPAPI result journal survives a simulated network outage and is acknowledged/deleted by a distinct PowerShell process (writer=$writerPid, acknowledger=$ackPid)."
  # Verify the original encrypted bytes survive quarantine and that mismatched
  # acknowledgements never release the active journal.
  Add-Type -AssemblyName System.Security
  . ([scriptblock]::Create($saveSource))
  . ([scriptblock]::Create($flushSource))
  $ComputerId = 'pc-quarantine-fixture'
  $script:ResultJournal = Join-Path $root 'terminal-fixture.bin'
  Save-CommandResult -body @{command_id='terminal-fixture';ok=$true;result=@{marker='PRIVATE_TERMINAL_FIXTURE'}}
  $cipherBefore = [Convert]::ToBase64String([IO.File]::ReadAllBytes($script:ResultJournal))
  $script:RecoveryAck = @{ok=$true;disposition='quarantine_terminal_receipt';command_id='wrong';computer_id=$ComputerId;executed=$null;verified=$false}
  function Invoke-MelJson {
    param([string]$Path,[string]$Method,$Body)
    if ($Body.receipt_recovery -cne 'quarantine-v1') { throw 'RECOVERY_OPT_IN_MISSING' }
    return $script:RecoveryAck
  }
  if (Flush-CommandResult) { throw 'WRONG_COMMAND_RECOVERY_ACCEPTED' }
  if (-not [IO.File]::Exists($script:ResultJournal)) { throw 'WRONG_COMMAND_REMOVED_JOURNAL' }
  $script:RecoveryAck.command_id='terminal-fixture'
  $script:RecoveryAck.computer_id='wrong-pc'
  if (Flush-CommandResult) { throw 'WRONG_DEVICE_RECOVERY_ACCEPTED' }
  if (-not [IO.File]::Exists($script:ResultJournal)) { throw 'WRONG_DEVICE_REMOVED_JOURNAL' }
  $script:RecoveryAck.computer_id=$ComputerId
  $script:RecoveryAck.disposition='unknown-disposition'
  if (Flush-CommandResult) { throw 'UNKNOWN_DISPOSITION_ACCEPTED' }
  $script:RecoveryAck.disposition='quarantine_terminal_receipt'
  foreach ($invalidVerified in @($null,$true,'false',0)) {
    $script:RecoveryAck.verified=$invalidVerified
    if (Flush-CommandResult) { throw 'CONTRADICTORY_VERIFICATION_ACCEPTED' }
  }
  $script:RecoveryAck.verified=$false
  $script:RecoveryAck.executed=$true
  if (Flush-CommandResult) { throw 'CONTRADICTORY_EXECUTION_ACCEPTED' }
  $script:RecoveryAck.Remove('executed')
  if (Flush-CommandResult) { throw 'MISSING_EXECUTION_DISPOSITION_ACCEPTED' }
  $script:RecoveryAck.executed=$null
  foreach ($invalidDisposition in @($null,'',$false,1)) {
    $script:RecoveryAck.disposition=$invalidDisposition
    if (Flush-CommandResult) { throw 'MALFORMED_DISPOSITION_ACCEPTED' }
  }
  if (-not [IO.File]::Exists($script:ResultJournal)) { throw 'MALFORMED_ACK_REMOVED_JOURNAL' }
  if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($script:ResultJournal)) -cne $cipherBefore) { throw 'MALFORMED_ACK_CHANGED_CIPHERTEXT' }
  $script:RecoveryAck.disposition='quarantine_terminal_receipt'
  # Exercise the actual JSON response shape, not only a Hashtable test double.
  $script:RecoveryAck = $script:RecoveryAck | ConvertTo-Json -Compress | ConvertFrom-Json
  if (Flush-CommandResult) { throw 'TERMINAL_RECOVERY_RELEASED_UNCERTAIN_EXECUTION' }
  if ($script:CommandQueueState -cne 'receipt_pending') { throw 'TERMINAL_RECOVERY_STATE_WRONG' }
  if ([IO.File]::Exists($script:ResultJournal)) { throw 'ACTIVE_JOURNAL_NOT_RELEASED' }
  $archived = @(Get-ChildItem -LiteralPath $root -Filter 'terminal-fixture.bin.quarantine-*' -File)
  if ($archived.Count -ne 1) { throw 'QUARANTINE_FILE_COUNT_INVALID' }
  if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($archived[0].FullName)) -cne $cipherBefore) { throw 'QUARANTINE_CIPHERTEXT_CHANGED' }
  # A fresh queue state must not forget the durable archive. Transport must
  # not be contacted again while evidence exists, even with no active file.
  function Invoke-MelJson { throw 'QUARANTINE_TRANSPORT_MUST_NOT_BE_CALLED' }
  $script:CommandQueueState = 'starting'
  if (Flush-CommandResult) { throw 'HISTORICAL_GENERIC_QUARANTINE_IGNORED' }
  if ($script:CommandQueueState -cne 'receipt_pending') { throw 'HISTORICAL_GENERIC_STATE_WRONG' }
  if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($archived[0].FullName)) -cne $cipherBefore) { throw 'HISTORICAL_GENERIC_EVIDENCE_CHANGED' }
  Write-Host 'PASS: terminal receipt quarantine preserves exact DPAPI ciphertext, rejects mismatched acknowledgements and vetoes subsequent claims.'
  # An exact read-only terminal observation is archived, not quarantined.
  $script:ResultJournal = Join-Path $root 'observation-fixture.bin'
  $obsId='00000000-0000-0000-0000-000000000001'
  $script:OwnedExecutionIntent=@{schema='via.execution-intent.v1';device_id=$ComputerId;lane='generic';request_id=$obsId;token=('a'*32)}
  Save-CommandResult $script:OwnedExecutionIntent ($script:ResultJournal+'.intent')
  Save-CommandResult @{command_id=$obsId;ok=$false;result=@{outputs=@(@{action='ui.snapshot'})}}
  $obsCipher=[Convert]::ToBase64String([IO.File]::ReadAllBytes($script:ResultJournal))
  $script:RecoveryAck=@{ok=$true;disposition='archive_expired_observation';command_id=$obsId;computer_id='wrong';executed=$null;verified=$false}
  function Invoke-MelJson {
    param([string]$Path,[string]$Method,$Body)
    if($Body.receipt_recovery -cne 'observation-archive-v1'){throw 'OBSERVATION_OPT_IN_MISSING'}
    return $script:RecoveryAck
  }
  if(Flush-CommandResult){throw 'OBSERVATION_WRONG_DEVICE_ACCEPTED'}
  $script:RecoveryAck.computer_id=$ComputerId
  $script:OwnedExecutionIntent.request_id='wrong'
  if(Flush-CommandResult){throw 'OBSERVATION_WRONG_INTENT_ACCEPTED'}
  $script:OwnedExecutionIntent.request_id=$obsId
  # Restart before the first authenticated archive acknowledgement.
  $durableIntent=$script:OwnedExecutionIntent
  $script:OwnedExecutionIntent=$null
  $script:LastGenericReceiptAckId=$null
  $intentPath=$script:ResultJournal+'.intent'
  $intentCipher=[IO.File]::ReadAllBytes($intentPath)
  [IO.File]::Delete($intentPath)
  if(Flush-CommandResult){throw 'OBSERVATION_MISSING_DURABLE_INTENT_ACCEPTED'}
  $wrongIntent=$durableIntent.Clone()
  $wrongIntent.request_id='different-request'
  Save-CommandResult $wrongIntent $intentPath
  if(Flush-CommandResult){throw 'OBSERVATION_WRONG_DURABLE_INTENT_ACCEPTED'}
  [IO.File]::WriteAllBytes($intentPath,$intentCipher)
  if(!(Flush-CommandResult)){throw 'OBSERVATION_ARCHIVE_BLOCKED'}
  if($script:OwnedExecutionIntent.request_id -cne $obsId){throw 'OBSERVATION_RESTART_ACTIVE_INTENT_NOT_RESTORED'}
  if($script:LastGenericReceiptAckId -cne $obsId -or [IO.File]::Exists($script:ResultJournal)){throw 'OBSERVATION_ACK_MISSING'}
  $obsArchive=@(Get-ChildItem -LiteralPath $root -Filter 'observation-fixture.bin.observation-archived-*' -File)
  if($obsArchive.Count -ne 1 -or [Convert]::ToBase64String([IO.File]::ReadAllBytes($obsArchive[0].FullName)) -cne $obsCipher){throw 'OBSERVATION_EVIDENCE_CHANGED'}
  if(@(Get-ChildItem -LiteralPath $root -Filter 'observation-fixture.bin.quarantine-*').Count -ne 0){throw 'OBSERVATION_QUARANTINED'}
  $completeAst=$ast.Find({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Complete-ViaExecutionIntent'},$true)
  . ([scriptblock]::Create($completeAst.Extent.Text))
  # Simulate a process restart after the archive move and before retirement.
  $script:OwnedExecutionIntent=$null
  $script:LastGenericReceiptAckId=$null
  $validRecoveryAck=@{ok=$true;schema='mel.historical-observation-check.v1';command_id=$obsId;computer_id=$ComputerId;terminal_observation=$true;executed=$null;verified=$false;clearance_granted=$false}
  function Invoke-MelJson {
    param([string]$Path,[string]$Method,$Body)
    if ($Path -cne '/api/computer/v1/result' -or $Method -cne 'POST' -or $Body.Count -ne 2 -or
        $Body.command_id -cne $obsId -or $Body.receipt_recovery -cne 'historical-observation-check-v1') {throw 'OBSERVATION_RESTART_PRIVATE_PAYLOAD_SENT'}
    return $script:RecoveryAck
  }
  $script:RecoveryAck=@{ok=$true}
  if(Flush-CommandResult){throw 'OBSERVATION_RESTART_LEGACY_ACK_ACCEPTED'}
  if(-not [IO.File]::Exists($script:ResultJournal+'.intent')){throw 'OBSERVATION_RESTART_INTENT_LOST'}
  $script:RecoveryAck=$validRecoveryAck.Clone()
  $script:RecoveryAck.computer_id='wrong'
  if(Flush-CommandResult){throw 'OBSERVATION_RESTART_WRONG_DEVICE_ACCEPTED'}
  $script:RecoveryAck=$validRecoveryAck
  if(!(Flush-CommandResult)){throw 'OBSERVATION_RESTART_RECOVERY_FAILED'}
  if($script:LastGenericReceiptAckId -cne $obsId){throw 'OBSERVATION_RESTART_ACK_MISSING'}
  Complete-ViaExecutionIntent
  if([IO.File]::Exists($script:ResultJournal+'.intent')){throw 'OBSERVATION_INTENT_REMAINS'}
  if([Convert]::ToBase64String([IO.File]::ReadAllBytes($obsArchive[0].FullName)) -cne $obsCipher){throw 'OBSERVATION_RESTART_EVIDENCE_CHANGED'}
  if(!(Flush-CommandResult)){throw 'OBSERVATION_ARCHIVE_BLOCKS_FUTURE_CLAIM'}
  Write-Host 'PASS: terminal read-only observation archived byte-identically, matching intent reconciled, no quarantine.'
  # Recover an exact legacy observation only after independent server proof.
  $script:ResultJournal=Join-Path $root 'legacy-observation.bin'
  $legacyPath=$script:ResultJournal+'.quarantine-'+('f'*32)
  $legacyIntent=@{schema='via.execution-intent.v1';device_id=$ComputerId;lane='generic';request_id=$obsId;token=('e'*32)}
  Save-CommandResult @{command_id=$obsId;ok=$false;result=@{outputs=@(@{action='ui.snapshot';text='PRIVATE_LEGACY_FIXTURE'})}} $legacyPath
  $legacyCipher=[Convert]::ToBase64String([IO.File]::ReadAllBytes($legacyPath))
  $script:OwnedExecutionIntent=$null
  $script:LastGenericReceiptAckId=$null
  $script:LegacyProofCalls=0
  $script:LegacyProof=@{ok=$true;schema='mel.historical-observation-check.v1';command_id=$obsId;computer_id=$ComputerId;terminal_observation=$true;executed=$null;verified=$false;clearance_granted=$false}
  function Invoke-MelJson {
    param([string]$Path,[string]$Method,$Body)
    $script:LegacyProofCalls++
    if ($Path -cne '/api/computer/v1/result' -or $Method -cne 'POST' -or $Body.Count -ne 2 -or
        $Body.command_id -cne $obsId -or $Body.receipt_recovery -cne 'historical-observation-check-v1') {throw 'LEGACY_PROOF_PAYLOAD_INVALID'}
    return $script:LegacyProof
  }
  if (Flush-CommandResult) {throw 'LEGACY_WITHOUT_INTENT_ACCEPTED'}
  if ($script:LegacyProofCalls -ne 0) {throw 'LEGACY_WITHOUT_INTENT_SENT'}
  Save-CommandResult $legacyIntent ($script:ResultJournal+'.intent')
  $otherArchive=$script:ResultJournal+'.quarantine-'+('d'*32)
  # Different encrypted receipts cannot be dismissed as duplicates.
  Save-CommandResult @{command_id=$obsId;ok=$false;result=@{outputs=@(@{action='ui.snapshot';text='DISTINCT_FIXTURE'})}} $otherArchive
  $otherCipher=[Convert]::ToBase64String([IO.File]::ReadAllBytes($otherArchive))
  if (Flush-CommandResult) {throw 'LEGACY_DISTINCT_ARCHIVES_ACCEPTED'}
  if ($script:LegacyProofCalls -ne 0) {throw 'LEGACY_DISTINCT_ARCHIVES_SENT'}
  if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($otherArchive)) -cne $otherCipher) {throw 'LEGACY_DISTINCT_ARCHIVE_CHANGED'}
  [IO.File]::Delete($otherArchive) # fixture only
  [IO.File]::Copy($legacyPath,$otherArchive)
  foreach ($case in @(
    @{field='computer_id';value='wrong'},
    @{field='command_id';value='wrong'},
    @{field='terminal_observation';value='true'},
    @{field='verified';value=$true},
    @{field='clearance_granted';value=$true},
    @{field='executed';value=$false}
  )) {
    $oldValue=$script:LegacyProof[$case.field]
    $script:LegacyProof[$case.field]=$case.value
    if (Flush-CommandResult) {throw 'LEGACY_BAD_PROOF_ACCEPTED'}
    foreach ($candidate in @($legacyPath,$otherArchive)) {
      if (![IO.File]::Exists($candidate) -or [Convert]::ToBase64String([IO.File]::ReadAllBytes($candidate)) -cne $legacyCipher) {throw 'LEGACY_BAD_PROOF_CHANGED_EVIDENCE'}
    }
    $script:LegacyProof[$case.field]=$oldValue
  }
  $script:LegacyProof.Remove('executed')
  if (Flush-CommandResult) {throw 'LEGACY_MISSING_EXECUTED_ACCEPTED'}
  $script:LegacyProof.executed=$null
  $script:LegacyProof=$script:LegacyProof | ConvertTo-Json -Compress | ConvertFrom-Json
  if (!(Flush-CommandResult)) {throw 'LEGACY_EXACT_OBSERVATION_BLOCKED'}
  $legacyArchive=$script:ResultJournal+'.observation-archived-'+$legacyIntent.token
  if ([IO.File]::Exists($legacyPath) -or [IO.File]::Exists($otherArchive) -or ![IO.File]::Exists($legacyArchive) -or
      [Convert]::ToBase64String([IO.File]::ReadAllBytes($legacyArchive)) -cne $legacyCipher) {throw 'LEGACY_ARCHIVE_EVIDENCE_CHANGED'}
  $copies=@(Get-ChildItem -LiteralPath $root -Filter 'legacy-observation.bin.observation-duplicate-*' -File)
  if ($copies.Count -ne 1 -or [Convert]::ToBase64String([IO.File]::ReadAllBytes($copies[0].FullName)) -cne $legacyCipher) {throw 'LEGACY_DUPLICATE_EVIDENCE_CHANGED'}
  # Crash after reclassification, before the durable intent is retired.
  $script:OwnedExecutionIntent=$null
  $script:LastGenericReceiptAckId=$null
  $callsBefore=$script:LegacyProofCalls
  $validProof=$script:LegacyProof
  $script:LegacyProof=@{ok=$true}
  if (Flush-CommandResult) {throw 'LEGACY_RESTART_AMBIGUOUS_ACK_ACCEPTED'}
  if (![IO.File]::Exists($script:ResultJournal+'.intent')) {throw 'LEGACY_RESTART_INTENT_LOST'}
  $script:LegacyProof=$validProof
  if (!(Flush-CommandResult) -or $script:LegacyProofCalls -ne ($callsBefore+2)) {throw 'LEGACY_RESTART_READONLY_PROOF_FAILED'}
  if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($legacyArchive)) -cne $legacyCipher) {throw 'LEGACY_RESTART_EVIDENCE_CHANGED'}
  Complete-ViaExecutionIntent
  if ([IO.File]::Exists($script:ResultJournal+'.intent') -or !(Flush-CommandResult)) {throw 'LEGACY_RECONCILIATION_NOT_RETIRED'}
  Write-Host 'PASS: historical observation reclassified only with exact durable intent and read-only server proof; bytes preserved.'
  # Exercise the real signed receipt reader with DPAPI fixtures, no real network.
  $signedAst = $ast.Find({
    param($node)
    $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Flush-SignedProposalReceipt'
  },$true)
  if (-not $signedAst) { throw 'SIGNED_RECEIPT_FUNCTION_MISSING' }
  . ([scriptblock]::Create($signedAst.Extent.Text))
  $script:SignedReceiptJournal = Join-Path $root 'signed-fixture.bin'
  $script:SignedNetworkCalls = 0
  function Assert-LocalRemoteAccess {}
  function Invoke-MelJson {
    param([string]$Path,[string]$Method,$Body,[int]$TimeoutSec)
    $script:SignedNetworkCalls++
    if ($Path -cne '/api/computer/v1/proposals/receipt') { throw 'UNEXPECTED_SIGNED_RECEIPT_ROUTE' }
    return $script:SignedAck
  }
  $signedBody = @{schema='vi.companion.receipt.v1';request_id=('a'*32);signature=('b'*64);computer_id=$ComputerId;issued_at=[DateTimeOffset]::UtcNow.ToUnixTimeSeconds();executed=$true}
  foreach ($kind in @('corrupt','expired','wrong-device')) {
    if ($kind -eq 'corrupt') { [IO.File]::WriteAllBytes($script:SignedReceiptJournal,[byte[]]@(1,2,3)) }
    else {
      $fixtureBody = $signedBody.Clone()
      if ($kind -eq 'expired') { $fixtureBody.issued_at -= 301 }
      else { $fixtureBody.computer_id='other-device' }
      Save-CommandResult $fixtureBody $script:SignedReceiptJournal
    }
    $before = [Convert]::ToBase64String([IO.File]::ReadAllBytes($script:SignedReceiptJournal))
    foreach ($attempt in @(1,2)) {
      $script:SignedReceiptRetryAt=[DateTime]::MinValue
      if (Flush-SignedProposalReceipt) { throw "UNCERTAIN_SIGNED_RECEIPT_RELEASED:$kind" }
      if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($script:SignedReceiptJournal)) -cne $before) { throw "SIGNED_EVIDENCE_CHANGED:$kind" }
    }
    [IO.File]::Delete($script:SignedReceiptJournal) # fixture cleanup only
  }
  if ($script:SignedNetworkCalls -ne 0) { throw 'UNCERTAIN_SIGNED_RECEIPT_SENT' }
  Save-CommandResult $signedBody $script:SignedReceiptJournal
  $before = [Convert]::ToBase64String([IO.File]::ReadAllBytes($script:SignedReceiptJournal))
  $signedArchive = $script:SignedReceiptJournal + '.acked-' + $signedBody.request_id + '.bin'
  foreach ($invalid in @($null,$false,'true',1)) {
    $script:SignedAck = @{status='acknowledged';request_id=$signedBody.request_id;executed=$invalid}
    $script:SignedReceiptRetryAt=[DateTime]::MinValue
    if (Flush-SignedProposalReceipt) { throw 'MALFORMED_SIGNED_ACK_ACCEPTED' }
    if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($script:SignedReceiptJournal)) -cne $before) { throw 'MALFORMED_SIGNED_ACK_CHANGED_EVIDENCE' }
    if ([IO.File]::Exists($signedArchive)) { throw 'MALFORMED_ACK_CREATED_ARCHIVE' }
  }
  $script:SignedAck = @{status='acknowledged';request_id=$signedBody.request_id;executed=$true} | ConvertTo-Json -Compress | ConvertFrom-Json
  $script:SignedReceiptRetryAt=[DateTime]::MinValue
  if (-not (Flush-SignedProposalReceipt) -or [IO.File]::Exists($script:SignedReceiptJournal)) { throw 'VALID_SIGNED_ACK_NOT_SETTLED' }
  Write-Host 'PASS: signed uncertain receipts retain ciphertext and block claims; strict boolean ACK required.'
  # Archive must exist with exact original ciphertext and strict ACK fields.
  $archivedCipher = [IO.File]::ReadAllBytes($signedArchive)
  $archivePlain = [Security.Cryptography.ProtectedData]::Unprotect($archivedCipher,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  $record = [Text.Encoding]::UTF8.GetString($archivePlain) | ConvertFrom-Json
  if ($record.schema -cne 'via.signed-receipt-ack-archive.v1' -or
      $record.computer_id -cne $ComputerId -or $record.request_id -cne $signedBody.request_id -or
      $record.receipt_ciphertext_b64 -cne $before -or $record.ack_status -cne 'acknowledged' -or
      $record.ack_executed -isnot [bool] -or !$record.ack_executed) { throw 'SIGNED_ARCHIVE_EVIDENCE_MISMATCH' }
  # Simulate crash after durable archive but before active cleanup. Same
  # receipt can be acknowledged again, never execute a Windows action.
  [IO.File]::WriteAllBytes($script:SignedReceiptJournal,[Convert]::FromBase64String($before))
  $script:SignedReceiptRetryAt=[DateTime]::MinValue
  if (!(Flush-SignedProposalReceipt) -or [IO.File]::Exists($script:SignedReceiptJournal)) {
    throw 'EXACT_EXISTING_ARCHIVE_NOT_RECOVERED'
  }
  if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($signedArchive)) -cne [Convert]::ToBase64String($archivedCipher)) {
    throw 'EXISTING_SIGNED_ARCHIVE_REWRITTEN'
  }
  # Expired but already archived ACK: model the crash window, retaining the
  # original DPAPI bytes. No network request or action is allowed.
  $expiredBody=$signedBody.Clone()
  $expiredBody.request_id='9'*32
  $expiredBody.issued_at-=301
  Save-CommandResult $expiredBody $script:SignedReceiptJournal
  $expiredCipher=[Convert]::ToBase64String([IO.File]::ReadAllBytes($script:SignedReceiptJournal))
  $expiredArchive=$script:SignedReceiptJournal+'.acked-'+$expiredBody.request_id+'.bin'
  $expiredRecord=[ordered]@{
    schema='via.signed-receipt-ack-archive.v1'
    computer_id=$ComputerId
    request_id=$expiredBody.request_id
    receipt_ciphertext_b64=$expiredCipher
    ack_status='acknowledged'
    ack_executed=$true
  }
  Save-CommandResult $expiredRecord $expiredArchive
  $expiredArchiveBefore=[Convert]::ToBase64String([IO.File]::ReadAllBytes($expiredArchive))
  $callsBefore=$script:SignedNetworkCalls
  $script:SignedReceiptRetryAt=[DateTime]::MinValue
  if (!(Flush-SignedProposalReceipt) -or [IO.File]::Exists($script:SignedReceiptJournal)) {
    throw 'EXPIRED_ARCHIVED_ACK_NOT_RECONCILED'
  }
  if ($script:SignedNetworkCalls -ne $callsBefore -or
      $script:LastSignedReceiptAckId -cne $expiredBody.request_id -or
      [Convert]::ToBase64String([IO.File]::ReadAllBytes($expiredArchive)) -cne $expiredArchiveBefore) {
    throw 'EXPIRED_ARCHIVED_ACK_CHANGED_EVIDENCE_OR_NETWORK'
  }
  Write-Host 'PASS: expired exact archived ACK reconciles locally without network or replay.'
  # The same request id with different receipt ciphertext is not the same
  # archived evidence, even when the ACK fields match.
  Save-CommandResult $signedBody $script:SignedReceiptJournal
  $different = [Convert]::ToBase64String([IO.File]::ReadAllBytes($script:SignedReceiptJournal))
  if ($different -ceq $before) { throw 'DPAPI_FIXTURE_NOT_DISTINCT' }
  $script:SignedReceiptRetryAt=[DateTime]::MinValue
  if (Flush-SignedProposalReceipt) { throw 'CONFLICTING_SIGNED_ARCHIVE_ACCEPTED' }
  if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($script:SignedReceiptJournal)) -cne $different -or
      [Convert]::ToBase64String([IO.File]::ReadAllBytes($signedArchive)) -cne [Convert]::ToBase64String($archivedCipher)) {
    throw 'CONFLICTING_SIGNED_ARCHIVE_CHANGED_EVIDENCE'
  }
  [IO.File]::Delete($script:SignedReceiptJournal) # isolated fixture only
  foreach ($obstruction in @('corrupt','directory')) {
    $fixtureBody = $signedBody.Clone()
    $fixtureBody.request_id = if ($obstruction -ceq 'corrupt') { 'c'*32 } else { 'd'*32 }
    $fixtureArchive = $script:SignedReceiptJournal + '.acked-' + $fixtureBody.request_id + '.bin'
    if ($obstruction -ceq 'corrupt') { [IO.File]::WriteAllBytes($fixtureArchive,[byte[]]@(1,2,3)) }
    else { [void][IO.Directory]::CreateDirectory($fixtureArchive) }
    Save-CommandResult $fixtureBody $script:SignedReceiptJournal
    $pending = [Convert]::ToBase64String([IO.File]::ReadAllBytes($script:SignedReceiptJournal))
    $script:SignedAck = @{status='acknowledged';request_id=$fixtureBody.request_id;executed=$true}
    $script:SignedReceiptRetryAt=[DateTime]::MinValue
    if (Flush-SignedProposalReceipt) { throw "OBSTRUCTED_SIGNED_ARCHIVE_ACCEPTED:$obstruction" }
    if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($script:SignedReceiptJournal)) -cne $pending) {
      throw 'OBSTRUCTED_SIGNED_ARCHIVE_LOST_PENDING_EVIDENCE'
    }
    if ($obstruction -ceq 'corrupt') {
      if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($fixtureArchive)) -cne 'AQID') { throw 'CORRUPT_ARCHIVE_REWRITTEN' }
    } elseif (![IO.Directory]::Exists($fixtureArchive)) { throw 'ARCHIVE_DIRECTORY_REMOVED' }
    [IO.File]::Delete($script:SignedReceiptJournal) # isolated fixture only
  }
  $script:SignedAck = @{status='acknowledged';request_id=$signedBody.request_id;executed=$true}
  Write-Host 'PASS: exact signed ciphertext and ACK are archived before cleanup; retry readback is idempotent and conflicting/obstructed archives preserve pending evidence.'
  # Legacy invalid receipts and ambiguous filesystem states must veto claims.
  $legacyInvalid = $script:SignedReceiptJournal + '.invalid'
  [IO.File]::WriteAllBytes($legacyInvalid,[byte[]]@(7,8,9))
  $legacyBytes = [Convert]::ToBase64String([IO.File]::ReadAllBytes($legacyInvalid))
  $callsBefore = $script:SignedNetworkCalls
  foreach ($attempt in @(1,2)) {
    if (Flush-SignedProposalReceipt) { throw 'LEGACY_SIGNED_QUARANTINE_IGNORED' }
    if ($script:SignedReceiptDeliveryState -cne 'quarantined') { throw 'LEGACY_SIGNED_STATE_WRONG' }
    if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($legacyInvalid)) -cne $legacyBytes) { throw 'LEGACY_SIGNED_EVIDENCE_CHANGED' }
  }
  # Even a new valid receipt cannot silently release the old uncertainty.
  Save-CommandResult $signedBody $script:SignedReceiptJournal
  if (Flush-SignedProposalReceipt) { throw 'LEGACY_SIGNED_QUARANTINE_RELEASED_BY_NEW_RECEIPT' }
  if (-not [IO.File]::Exists($script:SignedReceiptJournal)) { throw 'NEW_SIGNED_EVIDENCE_REMOVED' }
  [IO.File]::Delete($legacyInvalid) # fixture cleanup, not a production recovery path
  [IO.File]::Delete($script:SignedReceiptJournal)
  [void][IO.Directory]::CreateDirectory($legacyInvalid)
  if (Flush-SignedProposalReceipt) { throw 'LEGACY_SIGNED_DIRECTORY_IGNORED' }
  [IO.Directory]::Delete($legacyInvalid)
  [void][IO.Directory]::CreateDirectory($script:SignedReceiptJournal)
  if (Flush-SignedProposalReceipt) { throw 'SIGNED_JOURNAL_DIRECTORY_IGNORED' }
  [IO.Directory]::Delete($script:SignedReceiptJournal)
  $cleanSignedPath = $script:SignedReceiptJournal
  $script:SignedReceiptJournal = Join-Path (Join-Path $root 'missing-parent') 'receipt.bin'
  if (Flush-SignedProposalReceipt) { throw 'SIGNED_MISSING_PARENT_IGNORED' }
  $script:SignedReceiptJournal = $cleanSignedPath
  if (-not (Flush-SignedProposalReceipt)) { throw 'CLEAN_SIGNED_PATH_BLOCKED' }
  if ($script:SignedNetworkCalls -ne $callsBefore) { throw 'AMBIGUOUS_SIGNED_PATH_SENT_NETWORK' }
  $script:ResultJournal = Join-Path $root 'generic-path-fixture.bin'
  [void][IO.Directory]::CreateDirectory($script:ResultJournal)
  if (Flush-CommandResult) { throw 'GENERIC_JOURNAL_DIRECTORY_IGNORED' }
  [IO.Directory]::Delete($script:ResultJournal)
  $cleanGenericPath = $script:ResultJournal
  $script:ResultJournal = Join-Path (Join-Path $root 'missing-parent') 'generic.bin'
  if (Flush-CommandResult) { throw 'GENERIC_MISSING_PARENT_IGNORED' }
  $script:ResultJournal = $cleanGenericPath
  if (-not (Flush-CommandResult)) { throw 'CLEAN_GENERIC_PATH_BLOCKED' }
  if ($script:SignedNetworkCalls -ne $callsBefore) { throw 'AMBIGUOUS_GENERIC_PATH_SENT_NETWORK' }
  Write-Host 'PASS: historical signed quarantine and ambiguous paths veto both lanes without deleting evidence or calling network.'
  # Use actual native receipt writer + archive reader with synthetic key and
  # acknowledged transport fixture. No Windows action, no key retrieval.
  foreach ($name in @('Send-SignedProposalReceipt','Read-ViaAcknowledgedSignedReceipt')) {
    $node=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq $name},$true)
    if (!$node) { throw "NATIVE_CANDIDATE_FUNCTION_MISSING:$name" }
    . ([scriptblock]::Create($node.Extent.Text))
  }
  $script:SignedReceiptJournal=Join-Path $root 'candidate-fixture.bin'
  $script:SignedProposalReceiptDiagnostics=$true
  $fixtureKey=[byte[]](1..32)
  $wrongKey=[byte[]](33..64)
  $candidateId='e'*32
  $script:SignedAck=@{status='acknowledged';request_id=$candidateId;executed=$true}
  $script:SignedReceiptRetryAt=[DateTime]::MinValue
  if (!(Send-SignedProposalReceipt $candidateId 'completed' $fixtureKey 'matched')) { throw 'NATIVE_CANDIDATE_WRITER_FAILED' }
  $candidatePath=$script:SignedReceiptJournal+'.acked-'+$candidateId+'.bin'
  $candidateCipher=[Convert]::ToBase64String([IO.File]::ReadAllBytes($candidatePath))
  $callsBefore=$script:SignedNetworkCalls
  $candidate=Read-ViaAcknowledgedSignedReceipt $candidateId $fixtureKey
  if ($candidate.native_request_id -cne $candidateId -or $candidate.status -cne 'completed' -or
      $candidate.executed -isnot [bool] -or !$candidate.executed -or $candidate.local_verification -cne 'matched' -or
      $candidate.archive_sha256 -cnotmatch '^[0-9a-f]{64}$' -or $candidate.receipt_sha256 -cnotmatch '^[0-9a-f]{64}$') { throw 'NATIVE_CANDIDATE_READBACK_INVALID' }
  $rejected=$false
  try { Read-ViaAcknowledgedSignedReceipt $candidateId $wrongKey | Out-Null }
  catch { if ($_.Exception.Message -cne 'VIA_NATIVE_CANDIDATE_SIGNATURE') { throw }; $rejected=$true }
  if (!$rejected) { throw 'NATIVE_CANDIDATE_WRONG_KEY_ACCEPTED' }
  $rejected=$false
  try { Read-ViaAcknowledgedSignedReceipt ('f'*32) $fixtureKey | Out-Null } catch { $rejected=$true }
  if (!$rejected) { throw 'NATIVE_CANDIDATE_ABSENT_ACCEPTED' }
  if ($script:SignedNetworkCalls -ne $callsBefore -or [Convert]::ToBase64String([IO.File]::ReadAllBytes($candidatePath)) -cne $candidateCipher) { throw 'NATIVE_CANDIDATE_READ_CHANGED_EVIDENCE_OR_NETWORK' }
  $failedId='f'*32
  $script:SignedAck=@{status='acknowledged';request_id=$failedId;executed=$false}
  $script:SignedReceiptRetryAt=[DateTime]::MinValue
  if (!(Send-SignedProposalReceipt $failedId 'failed' $fixtureKey '' 'SIGNED_PROPOSAL_CURSOR_CHANGED')) { throw 'NATIVE_FAILED_CANDIDATE_WRITER_FAILED' }
  $failedCandidate=Read-ViaAcknowledgedSignedReceipt $failedId $fixtureKey
  if ($failedCandidate.status -cne 'failed' -or $failedCandidate.executed -isnot [bool] -or $failedCandidate.executed) { throw 'NATIVE_FAILED_CANDIDATE_RELABELED' }
  Write-Host 'PASS: authentic native ACK candidate verified read-only; wrong key and missing archive rejected; failed outcome not relabeled.'
  # Exercise the actual pre-action intent helpers, with no Windows action.
  foreach ($name in @('Test-ViaExecutionIntentPending','Start-ViaExecutionIntent','Complete-ViaExecutionIntent')) {
    $node = $ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true)
    if (-not $node) { throw "EXECUTION_INTENT_FUNCTION_MISSING:$name" }
    . ([scriptblock]::Create($node.Extent.Text))
  }
  $script:ResultJournal = Join-Path $root 'intent-fixture.bin'
  $script:OwnedExecutionIntent = $null
  $intentPath = $script:ResultJournal + '.intent'
  if (Test-ViaExecutionIntentPending) { throw 'CLEAN_INTENT_PATH_BLOCKED' }
  Start-ViaExecutionIntent 'generic' 'intent-one'
  $intentBytes = [Convert]::ToBase64String([IO.File]::ReadAllBytes($intentPath))
  $rejected = $false
  try { Start-ViaExecutionIntent 'signed' ('b'*32) } catch { if ($_.Exception.Message -cne 'EXECUTION_INTENT_PENDING') { throw }; $rejected = $true }
  if (-not $rejected) { throw 'SECOND_LANE_INTENT_ACCEPTED' }
  $script:LastSignedReceiptAckId = 'intent-one'
  $script:LastGenericReceiptAckId = 'wrong'
  Complete-ViaExecutionIntent
  if (-not (Test-ViaExecutionIntentPending)) { throw 'MISMATCHED_INTENT_ACK_RELEASED' }
  $oldOwner = $script:OwnedExecutionIntent
  $script:OwnedExecutionIntent = $null # simulate loss of in-memory ownership
  $script:LastGenericReceiptAckId = 'intent-one'
  Complete-ViaExecutionIntent
  if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($intentPath)) -cne $intentBytes) { throw 'ORPHAN_INTENT_EVIDENCE_CHANGED' }
  $script:OwnedExecutionIntent = $oldOwner # fixture only, not a recovery path
  Complete-ViaExecutionIntent
  if (Test-ViaExecutionIntentPending) { throw 'MATCHING_INTENT_ACK_NOT_RETIRED' }
  Start-ViaExecutionIntent 'signed' ('c'*32)
  $script:LastSignedReceiptAckId = ('c'*32)
  Complete-ViaExecutionIntent
  if (Test-ViaExecutionIntentPending) { throw 'SIGNED_INTENT_ACK_NOT_RETIRED' }
  Write-Host 'PASS: shared pre-action intent denies second lane, preserves orphan evidence and requires exact owned acknowledgement.'
  # A normal ACK must not remove its only durable receipt before the
  # independently owned intent is retired. A mismatch preserves both files.
  $script:ResultJournal = Join-Path $root 'intent-ack-order-fixture.bin'
  $script:OwnedExecutionIntent = $null
  $intentPath = $script:ResultJournal + '.intent'
  Start-ViaExecutionIntent 'generic' 'ack-order-fixture'
  Save-CommandResult @{command_id='ack-order-fixture';ok=$true;result=@{marker='ack-order'}}
  $ackOrderIntent = $script:OwnedExecutionIntent.Clone()
  $script:OwnedExecutionIntent.token = ('f'*32)
  function Invoke-MelJson {
    param([string]$Path,[string]$Method,$Body)
    if ($Path -cne '/api/computer/v1/result' -or $Method -cne 'POST' -or $Body.command_id -cne 'ack-order-fixture') { throw 'ACK_ORDER_UNEXPECTED_REQUEST' }
    return @{ok=$true}
  }
  if (Flush-CommandResult) { throw 'ACK_ORDER_MISMATCH_ACCEPTED' }
  if (![IO.File]::Exists($intentPath) -or ![IO.File]::Exists($script:ResultJournal)) { throw 'ACK_ORDER_EVIDENCE_LOST' }
  $script:OwnedExecutionIntent = $ackOrderIntent
  if (!(Flush-CommandResult) -or [IO.File]::Exists($intentPath) -or [IO.File]::Exists($script:ResultJournal)) { throw 'ACK_ORDER_NOT_RETIRED' }
  Write-Host 'PASS: acknowledged generic journal survives intent mismatch and is retired only after exact owned intent.'
  # Signed ACK cleanup must preserve the receipt if intent retirement fails.
  # This is isolated DPAPI fixture data, not a Windows action or replay.
  $script:ResultJournal = Join-Path $root 'signed-intent-order-fixture.bin'
  $script:SignedReceiptJournal = $script:ResultJournal + '.signed'
  $script:OwnedExecutionIntent = $null
  $intentPath = $script:ResultJournal + '.intent'
  $orderId = '8'*32
  Start-ViaExecutionIntent 'signed' $orderId
  $orderIntent = $script:OwnedExecutionIntent.Clone()
  $orderBody = $signedBody.Clone()
  $orderBody.request_id = $orderId
  $orderBody.issued_at = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
  Save-CommandResult $orderBody $script:SignedReceiptJournal
  $orderCipher = [Convert]::ToBase64String([IO.File]::ReadAllBytes($script:SignedReceiptJournal))
  $orderArchive = $script:SignedReceiptJournal + '.acked-' + $orderId + '.bin'
  $script:OwnedExecutionIntent.token = '7'*32
  $script:SignedAck = @{status='acknowledged';request_id=$orderId;executed=$true}
  # The generic ACK-order fixture above replaces the transport mock.
  # Restore an isolated signed-only transport with strict route and ID checks.
  function Invoke-MelJson {
    param([string]$Path,[string]$Method,$Body,[int]$TimeoutSec)
    $script:SignedNetworkCalls++
    if ($Path -cne '/api/computer/v1/proposals/receipt' -or $Method -cne 'POST' -or
        $Body.request_id -cne $orderId) { throw 'SIGNED_INTENT_ORDER_UNEXPECTED_REQUEST' }
    return $script:SignedAck
  }
  $firstOrderCalls = $script:SignedNetworkCalls
  $script:SignedReceiptRetryAt = [DateTime]::MinValue
  if (Flush-SignedProposalReceipt) { throw 'SIGNED_INTENT_ORDER_MISMATCH_ACCEPTED' }
  if ($script:SignedNetworkCalls -ne ($firstOrderCalls + 1)) { throw 'SIGNED_INTENT_ORDER_ACK_NOT_ATTEMPTED' }
  if (![IO.File]::Exists($intentPath) -or ![IO.File]::Exists($orderArchive) -or
      [Convert]::ToBase64String([IO.File]::ReadAllBytes($script:SignedReceiptJournal)) -cne $orderCipher) {
    throw 'SIGNED_INTENT_ORDER_EVIDENCE_LOST'
  }
  $script:OwnedExecutionIntent = $orderIntent
  $script:SignedReceiptRetryAt = [DateTime]::MinValue
  $orderCalls = $script:SignedNetworkCalls
  if (!(Flush-SignedProposalReceipt) -or [IO.File]::Exists($intentPath) -or
      [IO.File]::Exists($script:SignedReceiptJournal) -or ![IO.File]::Exists($orderArchive) -or
      $script:SignedNetworkCalls -ne $orderCalls) { throw 'SIGNED_INTENT_ORDER_NOT_RECONCILED' }
  Write-Host 'PASS: signed intent retirement precedes active receipt deletion; validated archive retained and no second network ACK.'
  # Restart recovery requires exact already-recorded server proof AND
  # matching encrypted local receipt/intent. A wrong proof changes no bytes.
  $script:ResultJournal = Join-Path $root 'recorded-observation-restart.bin'
  $script:OwnedExecutionIntent = $null
  $recordId = '12345678-1234-1234-1234-123456789abc'
  Start-ViaExecutionIntent 'generic' $recordId
  $recordToken = $script:OwnedExecutionIntent.token
  $recordIntentPath = $script:ResultJournal + '.intent'
  Save-CommandResult @{command_id=$recordId;ok=$true;result=@{outputs=@(@{action='ui.snapshot'})}}
  $recordCipher = [Convert]::ToBase64String([IO.File]::ReadAllBytes($script:ResultJournal))
  $recordIntentCipher = [Convert]::ToBase64String([IO.File]::ReadAllBytes($recordIntentPath))
  $script:OwnedExecutionIntent = $null
  function Invoke-MelJson {
    param([string]$Path,[string]$Method,$Body)
    if ($Path -cne '/api/computer/v1/result' -or $Method -cne 'POST' -or
        $Body.command_id -cne $recordId -or $Body.receipt_recovery -cne 'observation-archive-v1') { throw 'RECORDED_PROOF_UNEXPECTED_REQUEST' }
    return $script:RecordedProof
  }
  $goodProof=@{ok=$true;already_recorded=$true;schema='mel.recorded-observation-ack.v1';command_id=$recordId;computer_id=$ComputerId;terminal_observation=$true;clearance_granted=$false}
  $badProof=$goodProof.Clone()
  $badProof.computer_id='wrong-device'
  foreach ($proof in @(@{ok=$true},$badProof)) {
    $script:RecordedProof=$proof
    if (Flush-CommandResult) { throw 'RECORDED_OBSERVATION_BAD_PROOF_ACCEPTED' }
    if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($recordIntentPath)) -cne $recordIntentCipher -or
        [Convert]::ToBase64String([IO.File]::ReadAllBytes($script:ResultJournal)) -cne $recordCipher) { throw 'RECORDED_OBSERVATION_EVIDENCE_CHANGED' }
  }
  $script:RecordedProof=$goodProof
  if (!(Flush-CommandResult) -or [IO.File]::Exists($recordIntentPath) -or [IO.File]::Exists($script:ResultJournal) -or
      [Convert]::ToBase64String([IO.File]::ReadAllBytes($script:ResultJournal+'.observation-recorded-'+$recordToken)) -cne $recordCipher) { throw 'RECORDED_OBSERVATION_RESTART_NOT_RECONCILED' }
  Write-Host 'PASS: exact recorded observation recovered after restart; original ciphertext archived, no action replay.'

  # A crash before creating the observation receipt can leave only an intent.
  # Recover exactly a terminal expired observation, not an uncertain action.
  $script:ResultJournal = Join-Path $root 'orphan-observation-intent.bin'
  $script:OwnedExecutionIntent = $null
  $orphanId = '12345678-1234-1234-1234-123456789abd'
  Start-ViaExecutionIntent 'generic' $orphanId
  $orphanToken = $script:OwnedExecutionIntent.token
  $orphanPath = $script:ResultJournal + '.intent'
  $orphanCipher = [Convert]::ToBase64String([IO.File]::ReadAllBytes($orphanPath))
  $orphanArchive = $script:ResultJournal + '.observation-intent-archived-' + $orphanToken
  $script:OwnedExecutionIntent = $null
  $script:OrphanProofCalls = 0
  function Invoke-MelJson {
    param([string]$Path,[string]$Method,$Body)
    $script:OrphanProofCalls++
    if ($Path -cne '/api/computer/v1/result' -or $Method -cne 'POST' -or
        $Body.command_id -cne $orphanId -or $Body.receipt_recovery -cne 'historical-observation-terminal-v2' -or
        $Body.Count -ne 2) { throw 'ORPHAN_PROOF_UNEXPECTED_REQUEST' }
    if ($script:OrphanNetworkUnavailable) { throw 'ORPHAN_SIMULATED_NETWORK_OUTAGE' }
    return $script:OrphanProof
  }
  $goodOrphanProof=@{ok=$true;schema='mel.historical-observation-terminal.v2';command_id=$orphanId;computer_id=$ComputerId;terminal_observation=$true;terminal_kind='expired';executed=$null;verified=$false;clearance_granted=$false}
  $wrongDevice=$goodOrphanProof.Clone();$wrongDevice.computer_id='wrong-device'
  $wrongCommand=$goodOrphanProof.Clone();$wrongCommand.command_id='12345678-1234-1234-1234-123456789abe'
  $clearance=$goodOrphanProof.Clone();$clearance.clearance_granted=$true
  $missingExecuted=$goodOrphanProof.Clone();$missingExecuted.Remove('executed')
  $wrongKind=$goodOrphanProof.Clone();$wrongKind.terminal_kind='running'
  foreach ($proof in @(@{ok=$true},$wrongDevice,$wrongCommand,$clearance,$missingExecuted,$wrongKind)) {
    $script:OrphanProof=$proof
    if (Flush-CommandResult) { throw 'ORPHAN_OBSERVATION_BAD_PROOF_ACCEPTED' }
    if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($orphanPath)) -cne $orphanCipher -or
        [IO.File]::Exists($orphanArchive)) { throw 'ORPHAN_OBSERVATION_EVIDENCE_CHANGED' }
  }
  $script:OrphanProof=$goodOrphanProof
  $script:OrphanNetworkUnavailable=$true
  if (Flush-CommandResult) { throw 'ORPHAN_NETWORK_OUTAGE_ACCEPTED' }
  if ($script:CommandQueueState -cne 'journal_delivery_failed' -or
      [Convert]::ToBase64String([IO.File]::ReadAllBytes($orphanPath)) -cne $orphanCipher -or
      [IO.File]::Exists($orphanArchive)) { throw 'ORPHAN_NETWORK_OUTAGE_CHANGED_EVIDENCE' }
  $script:OrphanNetworkUnavailable=$false
  # Oversized input cannot be decrypted or sent to the server.
  $beforeOversized=$script:OrphanProofCalls
  [IO.File]::WriteAllBytes($orphanPath,(New-Object 'byte[]' 65537))
  if (Flush-CommandResult) { throw 'ORPHAN_OVERSIZED_INTENT_ACCEPTED' }
  if ($script:OrphanProofCalls -ne $beforeOversized -or [IO.FileInfo]::new($orphanPath).Length -ne 65537) { throw 'ORPHAN_OVERSIZED_INTENT_TOUCHED' }
  [IO.File]::WriteAllBytes($orphanPath,[Convert]::FromBase64String($orphanCipher))
  if (!(Flush-CommandResult) -or (Test-ViaExecutionIntentPending) -or
      [Convert]::ToBase64String([IO.File]::ReadAllBytes($orphanArchive)) -cne $orphanCipher) { throw 'ORPHAN_OBSERVATION_NOT_RECONCILED' }
  $callsAfter=$script:OrphanProofCalls
  if (!(Flush-CommandResult) -or $script:OrphanProofCalls -ne $callsAfter) { throw 'ORPHAN_OBSERVATION_ARCHIVE_REBLOCKED' }
  Write-Host 'PASS: terminal expired observation orphan intent archived byte-identically; no action replay or result upload.'
  # A separate already recorded observation also has an immutable terminal
  # server state, without sending a result or executing any fixture action.
  Start-ViaExecutionIntent 'generic' $orphanId
  $recordedOrphanPath=$script:ResultJournal+'.intent'
  $recordedOrphanArchive=$script:ResultJournal+'.observation-intent-archived-'+$script:OwnedExecutionIntent.token
  $recordedOrphanCipher=[Convert]::ToBase64String([IO.File]::ReadAllBytes($recordedOrphanPath))
  $script:OwnedExecutionIntent=$null
  $script:OrphanProof=$goodOrphanProof.Clone()
  $script:OrphanProof.terminal_kind='recorded'
  if (!(Flush-CommandResult) -or (Test-ViaExecutionIntentPending) -or
      [Convert]::ToBase64String([IO.File]::ReadAllBytes($recordedOrphanArchive)) -cne $recordedOrphanCipher) { throw 'RECORDED_ORPHAN_NOT_RECONCILED' }
  Write-Host 'PASS: recorded read-only observation orphan intent archived; no result upload or action replay.'
  # A separate PowerShell process must be unable to enter while the parent
  # owns the exclusive handle, then enter after disposal without unlinking.
  $gateAst = $ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Enter-ViaExecutionCycle'},$true)
  if (-not $gateAst) { throw 'EXECUTION_CYCLE_FUNCTION_MISSING' }
  . ([scriptblock]::Create($gateAst.Extent.Text))
  $script:ResultJournal = Join-Path $root 'cycle-fixture.bin'
  $gatePath = $script:ResultJournal + '.lane-lock'
  $gateChild = Join-Path $root 'cycle-child.ps1'
  $gatePrefix = @'
param([string]$Journal,[string]$Expected)
$ErrorActionPreference = 'Stop'
$script:ResultJournal = $Journal
'@
  $gateBody = @'

$gate = Enter-ViaExecutionCycle
try {
  if ($Expected -eq 'busy' -and $null -ne $gate) { throw 'CYCLE_CONCURRENT_ADMISSION' }
  if ($Expected -eq 'free' -and $null -eq $gate) { throw 'CYCLE_RELEASE_NOT_OBSERVED' }
  Write-Output ("CYCLE_CHILD_OK:" + $Expected)
} finally { if ($null -ne $gate) { $gate.Dispose() } }
'@
  [IO.File]::WriteAllText($gateChild,$gatePrefix + [Environment]::NewLine + $gateAst.Extent.Text + $gateBody,[Text.UTF8Encoding]::new($false))
  $parentGate = Enter-ViaExecutionCycle
  if ($null -eq $parentGate) { throw 'CYCLE_PARENT_ADMISSION_FAILED' }
  try {
    $childOutput = @(& $powerShellExe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $gateChild -Journal $script:ResultJournal -Expected busy 2>&1)
    if ($LASTEXITCODE -ne 0 -or -not ($childOutput -contains 'CYCLE_CHILD_OK:busy')) { throw "CYCLE_CHILD_BUSY_FAILED:$childOutput" }
  } finally { $parentGate.Dispose() }
  $childOutput = @(& $powerShellExe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $gateChild -Journal $script:ResultJournal -Expected free 2>&1)
  if ($LASTEXITCODE -ne 0 -or -not ($childOutput -contains 'CYCLE_CHILD_OK:free')) { throw "CYCLE_CHILD_FREE_FAILED:$childOutput" }
  if (-not [IO.File]::Exists($gatePath)) { throw 'CYCLE_LOCK_FILE_UNLINKED' }
  [IO.File]::Delete($gatePath) # isolated fixture cleanup
  [void][IO.Directory]::CreateDirectory($gatePath)
  $badGate = Enter-ViaExecutionCycle
  if ($null -ne $badGate) { $badGate.Dispose(); throw 'CYCLE_DIRECTORY_ACCEPTED' }
  [IO.Directory]::Delete($gatePath)
  Write-Host 'PASS: exclusive execution cycle blocks a distinct process, releases on disposal, preserves lock path and denies directories.'

  # Exercise the new native binding primitive using actual DPAPI and lane lock,
  # without invoking any action, remote call, or terminal reconciliation.
  & {
    foreach ($name in @('Get-ViaLocalBindingDigest','Get-ViaLocalActivationBinding','Get-ViaLocalImmediateActivationBinding','Seal-ViaLocalImmediatePreflight','Consume-ViaLocalImmediatePreflight','New-ViaLocalPreflightNonce','Get-ViaLocalPreflightState','Seal-ViaLocalPreflight','Consume-ViaLocalPreflight','New-ViaLocalPendingBinding','Test-ViaExecutionIntentPending','Test-ViaLocalSlotQuarantined','Save-CommandResult','Enter-ViaExecutionCycle')) {
      $fn=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true)
      if (-not $fn) { throw "LOCAL_BINDING_FUNCTION_MISSING:$name" }
      . ([scriptblock]::Create($fn.Extent.Text))
    }
    $MelDir=Join-Path $root 'native-binding'
    [void][IO.Directory]::CreateDirectory($MelDir)
    $ComputerId='native-binding-fixture'
    $script:ResultJournal=Join-Path $MelDir 'result-native.bin'
    $script:SignedReceiptJournal=$script:ResultJournal+'.signed'
    $marker=Join-Path $MelDir 'via-local-slot-unreconciled.v1'
    $fields=[ordered]@{
      hwnd='12345';pid='42';thread='43';session='1';creation_filetime='134000000000000000'
      image_sha256=('1'*64);title_sha256=('2'*64);action_id=('a'*64);attempt='1'
      slot_id=('c'*64);slot_revision='7';slot_until_unix_ms='1796820030000'
      observed_unix_ms='1796820000000';valid_until_unix_ms='1796820005000'
      grant_evidence_sha256=('d'*64);client_sha256=('e'*64);native_sha256=('f'*64);engine_sha256=('3'*64)
      foreground_hwnd='54321';foreground_pid='51';foreground_thread='52';foreground_creation_filetime='134000000000000100'
    }
    $vector=Get-ViaLocalActivationBinding $fields ('b'*32)
    if ($vector.payload_sha256 -cne '18820c410fd4e8818af1ec0ad40c05b31575eb1952f13e7ce4bb2c4dc2bae3cc' -or
        $vector.target_sha256 -cne '055f2f29464da24f8696e9467dca608801f185a59b1c8b527c6d1cf892dffa68' -or
        $vector.context_sha256 -cne 'b291f9e53832c5c22ac834ecd6daaff5a935679f0f848ac4e0c8d50b1ba4ba18' -or
        (Get-ViaLocalActivationBinding $fields ('c'*32)).context_sha256 -ceq $vector.context_sha256) { throw 'LOCAL_BINDING_LITE_VECTOR' }
    Write-Host 'PASS: exact LITE activation vectors and nonce-bound context.'
    # V2: exact independent Go/C# vector, no reservation fields.
    $v2=[ordered]@{}
    foreach ($key in $fields.Keys) {
      if ($key -cnotin @('slot_id','slot_revision','slot_until_unix_ms')) { $v2[$key]=$fields[$key] }
    }
    $v2.grant_evidence_sha256='068b2e33b4767f51ac93d369eb29bbf10ec8ab1e42b16a3b62395f265c701305'
    $vector2=Get-ViaLocalImmediateActivationBinding $v2 ('b'*32)
    if ($vector2.payload_sha256 -cne $vector.payload_sha256 -or $vector2.target_sha256 -cne $vector.target_sha256 -or
        $vector2.context_sha256 -cne '4017d399c06993271e4adb743c36458e185892ffcb6cf1b1ee15ff5785a307f7') { throw 'IMMEDIATE_V2_VECTOR' }
    Write-Host 'PASS V2_PS_GO_CSHARP_VECTOR'
    $refused=$false
    try { Get-ViaLocalImmediateActivationBinding $fields ('b'*32) | Out-Null }
    catch { if ($_.Exception.Message -cne 'VIA_IMMEDIATE_BINDING_ARGUMENT') { throw }; $refused=$true }
    if (-not $refused) { throw 'IMMEDIATE_V2_LEGACY_ACCEPTED' }
    Write-Host 'PASS V2_PS_REJECT_SLOT_FIELDS'
    $v2.attempt='2'
    $refused=$false
    try { Get-ViaLocalImmediateActivationBinding $v2 ('b'*32) | Out-Null }
    catch { if ($_.Exception.Message -cne 'VIA_IMMEDIATE_BINDING_CONTEXT') { throw }; $refused=$true }
    if (-not $refused) { throw 'IMMEDIATE_V2_SECOND_ATTEMPT_ACCEPTED' }
    $v2.attempt='1'
    Write-Host 'PASS V2_PS_REJECT_SECOND_ATTEMPT'
    $script:ViaLocalPreflight=$null
    $now2=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $v2.observed_unix_ms=$now2.ToString([Globalization.CultureInfo]::InvariantCulture)
    $v2.valid_until_unix_ms=($now2+5000).ToString([Globalization.CultureInfo]::InvariantCulture)
    $nonce2=New-ViaLocalPreflightNonce
    $proof2=Seal-ViaLocalImmediatePreflight $v2 $nonce2
    $refused=$false
    try { Seal-ViaLocalImmediatePreflight $v2 $nonce2 | Out-Null }
    catch { if ($_.Exception.Message -cne 'VIA_LOCAL_PREFLIGHT_ALREADY_SEALED') { throw }; $refused=$true }
    if (-not $refused) { throw 'IMMEDIATE_V2_DOUBLE_SEAL' }
    Write-Host 'PASS V2_PS_DOUBLE_SEAL_REFUSED'
    $refused=$false
    try { Consume-ViaLocalImmediatePreflight $v2 $nonce2 ('f'*64) | Out-Null }
    catch { if ($_.Exception.Message -cne 'VIA_LOCAL_PREFLIGHT_BINDING_MISMATCH') { throw }; $refused=$true }
    if (-not $refused) { throw 'IMMEDIATE_V2_WRONG_CONTEXT_ACCEPTED' }
    Write-Host 'PASS V2_PS_WRONG_CONTEXT_REFUSED'
    $consumed2=Consume-ViaLocalImmediatePreflight $v2 $nonce2 $proof2.context_sha256
    if ($consumed2.context_sha256 -cne $proof2.context_sha256 -or [IO.File]::Exists($marker)) { throw 'IMMEDIATE_V2_CONSUME' }
    Write-Host 'PASS V2_PS_CONSUME_NO_MARKER'
    $refused=$false
    try { Consume-ViaLocalImmediatePreflight $v2 $nonce2 $proof2.context_sha256 | Out-Null }
    catch { if ($_.Exception.Message -cne 'VIA_LOCAL_PREFLIGHT_UNKNOWN_OR_EXPIRED') { throw }; $refused=$true }
    if (-not $refused) { throw 'IMMEDIATE_V2_REPLAY_ACCEPTED' }
    Write-Host 'PASS V2_PS_REPLAY_REFUSED'

    $script:ViaLocalPreflight=$null
    $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $fields.observed_unix_ms=$now.ToString([Globalization.CultureInfo]::InvariantCulture)
    $fields.valid_until_unix_ms=($now+5000).ToString([Globalization.CultureInfo]::InvariantCulture)
    $fields.slot_until_unix_ms=($now+30000).ToString([Globalization.CultureInfo]::InvariantCulture)
    $nonce=New-ViaLocalPreflightNonce
    $fields.action_id=('A'*64)
    $refused=$false
    try { Seal-ViaLocalPreflight $fields $nonce | Out-Null }
    catch { if ($_.Exception.Message -cne 'VIA_LOCAL_BINDING_HASH_INVALID') { throw }; $refused=$true }
    if (-not $refused -or [IO.File]::Exists($marker)) { throw 'LOCAL_BINDING_BAD_HASH_ACCEPTED' }
    $fields.action_id=('a'*64)
    $proof=Seal-ViaLocalPreflight $fields $nonce
    if ([IO.File]::Exists($marker)) { throw 'LOCAL_PREFLIGHT_WROTE_MARKER' }
    $refused=$false
    try { Consume-ViaLocalPreflight $fields ('f'*32) $proof.context_sha256 | Out-Null }
    catch { if ($_.Exception.Message -cne 'VIA_LOCAL_PREFLIGHT_UNKNOWN_OR_EXPIRED') { throw }; $refused=$true }
    if (-not $refused) { throw 'LOCAL_PREFLIGHT_SUBSTITUTED_NONCE_ACCEPTED' }
    $refused=$false
    try { Consume-ViaLocalPreflight $fields $nonce ('f'*64) | Out-Null }
    catch { if ($_.Exception.Message -cne 'VIA_LOCAL_PREFLIGHT_BINDING_MISMATCH') { throw }; $refused=$true }
    if (-not $refused) { throw 'LOCAL_PREFLIGHT_SUBSTITUTED_CONTEXT_ACCEPTED' }
    $verified=Consume-ViaLocalPreflight $fields $nonce $proof.context_sha256
    if ($verified.context_sha256 -cne $proof.context_sha256 -or [IO.File]::Exists($marker)) { throw 'LOCAL_PREFLIGHT_PURE_CONSUME_FAILED' }
    $refused=$false
    try { Consume-ViaLocalPreflight $fields $nonce $proof.context_sha256 | Out-Null }
    catch { if ($_.Exception.Message -cne 'VIA_LOCAL_PREFLIGHT_UNKNOWN_OR_EXPIRED') { throw }; $refused=$true }
    if (-not $refused) { throw 'LOCAL_PREFLIGHT_NONCE_REUSED' }
    Write-Host 'PASS: preflight never writes marker, substituted nonce/context rejected, exact nonce consumed once.'
    $busy=Enter-ViaExecutionCycle
    if ($null -eq $busy) { throw 'LOCAL_BINDING_FIXTURE_LANE_MISSING' }
    try {
      $refused=$false
      try { New-ViaLocalPendingBinding $fields $nonce $proof.context_sha256 | Out-Null }
      catch { if ($_.Exception.Message -cne 'VIA_LOCAL_BINDING_LANE_BUSY') { throw }; $refused=$true }
      if (-not $refused -or [IO.File]::Exists($marker)) { throw 'LOCAL_BINDING_BUSY_ACCEPTED' }
    } finally { $busy.Dispose() }
    Save-CommandResult @{fixture=$true} $script:SignedReceiptJournal
    $refused=$false
    try { New-ViaLocalPendingBinding $fields $nonce $proof.context_sha256 | Out-Null }
    catch { if ($_.Exception.Message -cne 'VIA_LOCAL_BINDING_PENDING') { throw }; $refused=$true }
    if (-not $refused -or [IO.File]::Exists($marker)) { throw 'LOCAL_BINDING_PENDING_ACCEPTED' }
    [IO.File]::Delete($script:SignedReceiptJournal) # isolated fixture
    $process=[Diagnostics.Process]::GetCurrentProcess()
    try { $sessionId=$process.SessionId } finally { $process.Dispose() }
    $fields.session=([Math]::Max(1,$sessionId)).ToString([Globalization.CultureInfo]::InvariantCulture)
    if ($sessionId -le 0) {
      $refused=$false
      try { New-ViaLocalPendingBinding $fields $nonce $proof.context_sha256 | Out-Null }
      catch { if ($_.Exception.Message -cne 'VIA_LOCAL_BINDING_SESSION') { throw }; $refused=$true }
      if (-not $refused -or [IO.File]::Exists($marker)) { throw 'LOCAL_BINDING_SESSION_ZERO_ACCEPTED' }
      Write-Host 'PASS: native binding rejects bad hashes, busy lane, pending receipt and session zero; positive interactive case not exercised.'
    } else {
      $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
      $fields.observed_unix_ms=$now.ToString([Globalization.CultureInfo]::InvariantCulture)
      $fields.valid_until_unix_ms=($now+5000).ToString([Globalization.CultureInfo]::InvariantCulture)
      $fields.slot_until_unix_ms=($now+30000).ToString([Globalization.CultureInfo]::InvariantCulture)
      $nonce=New-ViaLocalPreflightNonce
      $proof=Seal-ViaLocalPreflight $fields $nonce
      if ([IO.File]::Exists($marker)) { throw 'LOCAL_PREFLIGHT_WROTE_MARKER' }
      $prepared=New-ViaLocalPendingBinding $fields $nonce $proof.context_sha256
      try {
        $record=$prepared.binding
        if ($record.action_id -cne ('a'*64) -or $record.attempt -ne 1 -or $record.native_nonce -cnotmatch '\A[0-9a-f]{32}\z' -or
            $record.state -cne 'PREPARED_UNCERTAIN_NO_REPLAY' -or -not (Test-ViaLocalSlotQuarantined)) { throw 'LOCAL_BINDING_READBACK_INVALID' }
        if ((Get-ViaLocalActivationBinding $record.activation_fields $record.native_nonce).context_sha256 -cne $record.context_sha256) { throw 'LOCAL_BINDING_NONCE_NOT_PERSISTED' }
        $other=Enter-ViaExecutionCycle
        if ($null -ne $other) { $other.Dispose(); throw 'LOCAL_BINDING_LOST_LANE' }
        $before=[Convert]::ToBase64String([IO.File]::ReadAllBytes($marker))
      } finally { $prepared.lease.Dispose() }
      $refused=$false
      try { New-ViaLocalPendingBinding $fields $nonce $proof.context_sha256 | Out-Null }
      catch { if ($_.Exception.Message -cne 'VIA_LOCAL_BINDING_QUARANTINED') { throw }; $refused=$true }
      if (-not $refused -or [Convert]::ToBase64String([IO.File]::ReadAllBytes($marker)) -cne $before) { throw 'LOCAL_BINDING_REPLAY_OR_CHANGE' }
      Write-Host 'PASS: native binding persists before handoff, holds actual lane, preserves marker and refuses retry.'
    }
    # A separate isolated V2 store; do not adopt, delete or rewrite the V1 marker.
    $MelDir=Join-Path $root 'native-binding-v2'
    [void][IO.Directory]::CreateDirectory($MelDir)
    $script:ResultJournal=Join-Path $MelDir 'result-native.bin'
    $script:SignedReceiptJournal=$script:ResultJournal+'.signed'
    $marker2=Join-Path $MelDir 'via-local-slot-unreconciled.v1'
    $v2.session=([Math]::Max(1,$sessionId)).ToString([Globalization.CultureInfo]::InvariantCulture)
    $now2=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $v2.observed_unix_ms=$now2.ToString([Globalization.CultureInfo]::InvariantCulture)
    $v2.valid_until_unix_ms=($now2+5000).ToString([Globalization.CultureInfo]::InvariantCulture)
    $nonce2=New-ViaLocalPreflightNonce
    $proof2=Seal-ViaLocalImmediatePreflight $v2 $nonce2
    $busy2=Enter-ViaExecutionCycle
    if ($null -eq $busy2) { throw 'IMMEDIATE_V2_FIXTURE_LANE_MISSING' }
    try {
      $refused=$false
      try { New-ViaLocalPendingBinding $v2 $nonce2 $proof2.context_sha256 -Immediate | Out-Null }
      catch { if ($_.Exception.Message -cne 'VIA_LOCAL_BINDING_LANE_BUSY') { throw }; $refused=$true }
      if (-not $refused -or [IO.File]::Exists($marker2)) { throw 'IMMEDIATE_V2_BUSY_ACCEPTED' }
    } finally { $busy2.Dispose() }
    Write-Host 'PASS V2_PS_REAL_LANE_BUSY'
    if ($sessionId -le 0) {
      $refused=$false
      try { New-ViaLocalPendingBinding $v2 $nonce2 $proof2.context_sha256 -Immediate | Out-Null }
      catch { if ($_.Exception.Message -cne 'VIA_LOCAL_BINDING_SESSION') { throw }; $refused=$true }
      if (-not $refused -or [IO.File]::Exists($marker2)) { throw 'IMMEDIATE_V2_SESSION_ZERO' }
      Write-Host 'PASS V2_PS_SESSION_ZERO_DENIED'
    } else {
      $prepared2=New-ViaLocalPendingBinding $v2 $nonce2 $proof2.context_sha256 -Immediate
      try {
        $record2=$prepared2.binding
        if ($record2.schema -cne 'via.native-local-pending-binding.v2' -or
            $record2.state -cne 'PREPARED_UNCERTAIN_NO_REPLAY' -or $record2.context_sha256 -cne $proof2.context_sha256 -or
            $record2.native_nonce -cne $nonce2 -or $record2.activation_fields.Keys -contains 'slot_id' -or
            -not (Test-ViaLocalSlotQuarantined)) { throw 'IMMEDIATE_V2_DURABLE_BINDING' }
        if ((Get-ViaLocalImmediateActivationBinding $record2.activation_fields $record2.native_nonce).context_sha256 -cne $record2.context_sha256) { throw 'IMMEDIATE_V2_READBACK' }
        $other=Enter-ViaExecutionCycle
        if ($null -ne $other) { $other.Dispose(); throw 'IMMEDIATE_V2_LANE_LOST' }
        $before2=[Convert]::ToBase64String([IO.File]::ReadAllBytes($marker2))
      } finally { $prepared2.lease.Dispose() }
      Write-Host 'PASS V2_PS_DURABLE_BINDING_AND_LANE'
      $refused=$false
      try { New-ViaLocalPendingBinding $v2 $nonce2 $proof2.context_sha256 -Immediate | Out-Null }
      catch { if ($_.Exception.Message -cne 'VIA_LOCAL_BINDING_QUARANTINED') { throw }; $refused=$true }
      if (-not $refused -or [Convert]::ToBase64String([IO.File]::ReadAllBytes($marker2)) -cne $before2) { throw 'IMMEDIATE_V2_REPLAY_OR_CHANGE' }
      Write-Host 'PASS V2_PS_MARKER_PRESERVED'
    }

  }

  # Execute the actual engine loop in a child scope with synthetic callbacks.
  # No real network, no input, no supervision service and no real sleep.
  & {
    $loops = @($ast.FindAll({param($n)
      $n -is [Management.Automation.Language.WhileStatementAst] -and
      $n.Extent.Text.StartsWith('while (-not $script:MelExitRequested) {',[StringComparison]::Ordinal)
    },$true))
    if ($loops.Count -eq 0) { throw 'DEMAND_EXECUTION_LOOP_MISSING' }
    $loopScript = [scriptblock]::Create($loops[-1].Extent.Text)
    $script:ResultJournal = Join-Path $root 'demand-cycle-fixture.bin'
    $demandPath = $script:ResultJournal + '.lane-lock'
    $script:ProposalWakeSocket = @{State=[System.Net.WebSockets.WebSocketState]::Closed}
    # The loop AST is executed without the preceding production initialization.
    # Recreate the real throttle baseline so the first access-recovery probe runs.
    $script:CompanionAccessRecoveryAt = [DateTime]::MinValue
    $script:SignedProposalActiveUntil = [DateTime]::MinValue
    $ParentPid = 0
    $Version = '1.5.49'
    $recoveryAst = $ast.Find({param($n)
      $n -is [Management.Automation.Language.FunctionDefinitionAst] -and
      $n.Name -eq 'Invoke-CompanionAccessRecovery'
    },$true)
    if (-not $recoveryAst) { throw 'DEMAND_RECOVERY_FUNCTION_MISSING' }
    . ([scriptblock]::Create($recoveryAst.Extent.Text))
    # The isolated loop also calls the VIA gate before each claim path.
    # Load the actual guard so a missing helper cannot masquerade as a retry.
    $script:CompanionContext = [pscustomobject]@{ IsLaboratory=$false; IsVia=$true }
    $claimGateAst = @($ast.FindAll({param($n)
      $n -is [Management.Automation.Language.FunctionDefinitionAst] -and
      $n.Name -ceq 'Test-ViaCompanionClaimBlocked'
    },$true))
    if ($claimGateAst.Count -ne 1) { throw 'DEMAND_CLAIM_GATE_NOT_UNIQUE' }
    . ([scriptblock]::Create($claimGateAst[0].Extent.Text))
    function Update-CompanionSupervision {}
    function Release-CompanionQueueBlockers {} # No live UI/queue blocker is present in this isolated loop fixture.
    function Invoke-ViaEnginePreviewOnce {} # No live peer in isolated loop fixtures.
    function Enter-ViaExecutionCycle {
      if ($script:DemandScenario -eq 'busy') { return $null }
      return [IO.FileStream]::new($demandPath,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
    }
    # Isolate the polling-loop contract from the retry algorithm itself. The
    # native retry algorithm has its own real FileShare.None contention test;
    # this fixture supplies its exact terminal pre-admission result so the loop
    # can prove it never claims a command and releases before the outer wait.
    function Enter-ViaExecutionCycleWithRetry {
      $cycleId = [Guid]::NewGuid().ToString('N')
      $attemptIds = @(
        [Guid]::NewGuid().ToString('N'),[Guid]::NewGuid().ToString('N'),
        [Guid]::NewGuid().ToString('N'),[Guid]::NewGuid().ToString('N'),
        [Guid]::NewGuid().ToString('N')
      )
      if ($script:DemandScenario -eq 'busy') {
        return [pscustomobject]@{
          status='CONTENTION_RETRY_EXHAUSTED'; code='MAX2_CONTENTION_RETRY_EXHAUSTED'
          cycle_id=$cycleId; logical_operation_id=$cycleId
          attempts=5; attempt_ids=$attemptIds; lease=$null
        }
      }
      $lease = Enter-ViaExecutionCycle
      if ($null -eq $lease) {
        return [pscustomobject]@{
          status='UNAVAILABLE'; code='NATIVE_LOCK_UNAVAILABLE'
          cycle_id=$cycleId; logical_operation_id=$cycleId
          attempts=1; attempt_ids=@($attemptIds[0]); lease=$null
        }
      }
      return [pscustomobject]@{
        status='ACQUIRED'; code=$null; cycle_id=$cycleId; logical_operation_id=$cycleId
        attempts=1; attempt_ids=@($attemptIds[0]); lease=$lease
      }
    }
    function Flush-CommandResult {
      if ($script:DemandScenario -eq 'exception') { throw 'SYNTHETIC_CYCLE_FAILURE' }
      # Mirror the real flush vetoes: a pending owned intent or an unresolved
      # local quarantine must hold the lane just like an unacknowledged receipt.
      if ((Test-ViaExecutionIntentPending) -or (Test-ViaLocalSlotQuarantined)) { return $false }
      return ($script:DemandScenario -ne 'receipt')
    }
    function Flush-SignedProposalReceipt { return $true }
    function Complete-ViaExecutionIntent {}
    function Test-ViaExecutionIntentPending { return ($script:DemandScenario -eq 'intent') }
    function Test-ViaLocalSlotQuarantined { return ($script:DemandScenario -eq 'quarantine') }
    function Poll-SignedProposalOnce([int]$WaitMs) {}
    function Invoke-MelJson {
      param([string]$Path,[string]$Method,[object]$Body,[int]$TimeoutSec)
      if ($Path -eq '/api/computer/v1/access-recovery') {
        # The real loop performs one bounded recovery probe even when the
        # execution lane is busy. This is not a command claim or dispatch.
        $script:DemandRecoveryCalls++
        return @{ok=$true;schema='mel.companion.access-recovery.v1';release_blockers=$false;engine_update_required=$false}
      }
      if ($Path -eq '/api/computer/v1/commands') {
        $script:DemandClaims++
        return @{ok=$true;halted=($script:DemandScenario -eq 'halted');command=$null}
      }
      throw "DEMAND_TEST_UNEXPECTED_ENDPOINT:$Path"
    }
    function Publish-DevExecutorView {}
    function Start-ViaExecutionIntent { throw 'DEMAND_TEST_UNEXPECTED_INTENT' }
    function Process-Command { throw 'DEMAND_TEST_UNEXPECTED_EXECUTION' }
    function Wait-ProposalWake { throw 'DEMAND_TEST_UNEXPECTED_WAKE' }
    function Start-Sleep {
      param([int]$Milliseconds)
      $script:DemandWaits++
      $script:DemandDelay = $Milliseconds
      try {
        # Opening the same exclusive path succeeds only if the real cycle
        # disposed its handle before entering the delay.
        $probe = [IO.FileStream]::new($demandPath,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        $probe.Dispose()
        $script:DemandReleased = $true
      } finally { $script:MelExitRequested = $true }
    }
    foreach ($scenario in @('busy','receipt','intent','quarantine','halted','exception')) {
      $script:DemandScenario = $scenario
      $script:DemandWaits = 0
      $script:DemandDelay = 0
      $script:DemandClaims = 0
      $script:DemandRecoveryCalls = 0
      $script:CompanionAccessRecoveryAt = [DateTime]::MinValue
      $script:DemandReleased = $false
      $script:MelExitRequested = $false
      # The synthetic journal flush can veto these cases before the loop tests the gate.
      if ((Test-ViaCompanionClaimBlocked) -ne ($scenario -in @('intent','quarantine'))) {
        throw "DEMAND_CLAIM_GATE_FAILED:$scenario"
      }
      & $loopScript
      if ($scenario -eq 'halted' -and $script:CommandQueueState -cne 'halted') {
        throw "DEMAND_HALTED_STATE_FAILED:$script:CommandQueueState"
      }
      if ($scenario -eq 'busy' -and
          ($script:CommandQueueState -cne 'execution_cycle_contention_retry_exhausted' -or
           $script:LastExecutionCycleAcquisition.code -cne 'MAX2_CONTENTION_RETRY_EXHAUSTED' -or
           $script:LastExecutionCycleAcquisition.attempts -ne 5)) {
        throw 'DEMAND_RETRY_CONTRACT_MISSING_EXPLICIT_CONTENTION_TERMINAL'
      }
      $expectedDelay = if ($scenario -eq 'exception') { 3000 } else { 2000 }
      $expectedClaims = if ($scenario -eq 'halted') { 1 } else { 0 }
      if (-not $script:DemandReleased -or $script:DemandWaits -ne 1 -or
          $script:DemandDelay -ne $expectedDelay -or $script:DemandClaims -ne $expectedClaims -or
          $script:DemandRecoveryCalls -ne 1) {
        throw ("DEMAND_RETRY_CONTRACT_FAILED:{0}:released={1};waits={2};delay={3};claims={4};recovery={5}" -f $scenario,$script:DemandReleased,$script:DemandWaits,$script:DemandDelay,$script:DemandClaims,$script:DemandRecoveryCalls)
      }
    }
    Write-Host 'PASS: six real-loop retry paths release the exclusive lease before waiting; no uncertain execution or action replay.'
  }
  Write-Host 'COMPANION_RESULT_JOURNAL_INTERPROCESS_DPAPI_OK'
} finally {
  Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}
