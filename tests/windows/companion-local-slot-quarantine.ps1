$ErrorActionPreference='Stop'
# Production execution context: Companion helpers branch on the laboratory flag.
$script:CompanionContext=[pscustomobject]@{IsLaboratory=$false;RequiredServer=''}
Set-StrictMode -Version 2
$source=[IO.File]::ReadAllText((Join-Path $PSScriptRoot '..\..\assets\MEL-Computer-Companion.ps1'))
$tokens=$null; $errors=$null
$ast=[Management.Automation.Language.Parser]::ParseInput($source,[ref]$tokens,[ref]$errors)
if($errors.Count){throw 'LOCAL_SLOT_ENGINE_PARSE_FAILED'}
foreach($name in @('Test-ViaLocalSlotQuarantined','Poll-SignedProposalOnce','Process-Command','Assert-ActiveRemoteCommand')){
 $fn=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true)
 if(-not $fn){throw "MISSING_REAL_HELPER:$name"}
 . ([scriptblock]::Create($fn.Extent.Text))
}
function Assert($condition,[string]$message){if(-not $condition){throw $message}}
$MelDir=Join-Path ([IO.Path]::GetTempPath()) ('via-quarantine-'+[Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($MelDir)
$marker=Join-Path $MelDir 'via-local-slot-unreconciled.v1'
$script:ResultJournal=Join-Path $MelDir 'unused.bin'
$script:MelExitRequested=$false
$script:FlushCount=0
$script:SubmitCount=0
$script:NetworkCount=0
$script:ExecuteCount=0
$script:LastResult=$null
function Flush-SignedProposalReceipt {$script:FlushCount++;return $true}
function Assert-LocalRemoteAccess {}
function Complete-CommandAppCleanup([string]$commandId) {}
function Perform-Step($step,$commandId,$schema){$script:ExecuteCount++;throw 'UNEXPECTED_EXECUTION'}
function Submit-CommandResult($body){$script:SubmitCount++;$script:LastResult=$body;return $true}
function Invoke-RestMethod {$script:NetworkCount++;throw 'UNEXPECTED_NETWORK'}
function Invoke-WebRequest {$script:NetworkCount++;throw 'UNEXPECTED_NETWORK'}
function Invoke-MelJson {$script:NetworkCount++;throw 'UNEXPECTED_NETWORK'}
try {
 Assert (-not (Test-ViaLocalSlotQuarantined)) 'MISSING_MARKER_MUST_PRESERVE_LEGACY'
 [IO.File]::WriteAllBytes($marker,[byte[]]@())
 Assert (Test-ViaLocalSlotQuarantined) 'EMPTY_MARKER_STILL_MARKS_NATIVE_SLOT'
 Poll-SignedProposalOnce 0
 Assert ($script:FlushCount -eq 1 -and $script:NetworkCount -eq 0) 'SIGNED_POLL_MUST_FLUSH_WITHOUT_CLAIM'
 Process-Command @{id='fixture';plan=@{schema='synthetic';action='fixture';steps=@(@{action='fixture'})}}
 Assert ($script:SubmitCount -eq 1 -and $script:ExecuteCount -eq 1) 'GENERIC_COMMAND_MUST_REACH_THE_STEP'
 Assert ($script:LastResult.error_code -cne 'COMPUTER_LOCAL_SLOT_QUARANTINED') 'GENERIC_COMMAND_MUST_NOT_BE_SLOT_BLOCKED'
 $blocked=$false
 try {Assert-ActiveRemoteCommand 'fixture'} catch {if($_.Exception.Message -ceq 'COMPUTER_LOCAL_SLOT_QUARANTINED'){$blocked=$true}}
 Assert (-not $blocked) 'ACTIVE_COMMAND_MUST_NOT_FAIL_ON_MARKER'
 Assert ([IO.File]::Exists($marker)) 'GUARD_MUST_NOT_DELETE_MARKER'
 [IO.File]::Delete($marker)
 [void][IO.Directory]::CreateDirectory($marker)
 Assert (Test-ViaLocalSlotQuarantined) 'DIRECTORY_MARKER_MUST_BLOCK'
 [IO.Directory]::Delete($marker)
 $original=$MelDir
 $MelDir=Join-Path $original 'missing'
 Assert (Test-ViaLocalSlotQuarantined) 'MISSING_DIRECTORY_MUST_BLOCK'
 $MelDir=$original
 Assert (-not (Test-ViaLocalSlotQuarantined)) 'CLEAN_FIXTURE_REJECTED'
 # Verify order in the actual signed handler and main loop without injecting input.
 $signed=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Invoke-SignedProposal'},$true).Extent.Text
 Assert ($signed.IndexOf('SIGNED_PROPOSAL_LOCAL_SLOT_QUARANTINED') -lt 0) 'SIGNED_MUST_NOT_REFUSE_ON_SLOT_MARKER'
 $auth=$signed.IndexOf('$stage="server_authorize"')
 $execute=$signed.IndexOf('$stage="execute"')
 Assert ($auth -gt 0 -and $execute -gt $auth) 'SIGNED_AUTH_STILL_PRECEDES_EXECUTION'
 $flush=$source.LastIndexOf('if (-not (Flush-CommandResult))')
 $claim=$source.IndexOf('$reply = Invoke-MelJson -Path "/api/computer/v1/commands"', $flush)
 $release=$source.LastIndexOf('Release-CompanionQueueBlockers')
 Assert ($flush -ge 0 -and $release -gt 0 -and $release -lt $claim -and $claim -gt $flush) 'CLAIM_MUST_NOT_WAIT_ON_SLOT_OR_INTENT'
 Assert ($source.Substring($flush, $claim-$flush).IndexOf('local_slot_quarantined') -lt 0) 'POLL_MUST_NOT_SKIP_CLAIM_FOR_SLOT'
 Assert ($source.Substring($flush, $claim-$flush).IndexOf('execution_intent_pending') -lt 0) 'POLL_MUST_NOT_SKIP_CLAIM_FOR_INTENT'
 # Regression: signed claims cannot precede receipt settlement on either lane.
 $signedPoll=$source.LastIndexOf('Poll-SignedProposalOnce $proposalWait')
 $genericDrain=$source.LastIndexOf('$genericReceiptReady = Flush-CommandResult')
 $signedDrain=$source.LastIndexOf('$signedReceiptReady = if ($script:CompanionContext.IsLaboratory) { $true } else { Flush-SignedProposalReceipt }')
 $bothGate=$source.LastIndexOf('if (-not $genericReceiptReady -or -not $signedReceiptReady)')
 $postSignedDrain=$source.IndexOf('if (-not $script:CompanionContext.IsLaboratory -and -not (Flush-SignedProposalReceipt))', $signedPoll)
 Assert ($genericDrain -ge 0 -and $signedDrain -gt $genericDrain -and $bothGate -gt $signedDrain -and $signedPoll -gt $bothGate) 'BOTH_RECEIPTS_MUST_DRAIN_BEFORE_SIGNED_CLAIM'
 Assert ($postSignedDrain -gt $signedPoll -and $postSignedDrain -lt $claim) 'SIGNED_RECEIPT_MUST_DRAIN_BEFORE_GENERIC_CLAIM'
 Assert ($source.Substring($bothGate,$signedPoll-$bothGate).Contains('continue')) 'PENDING_RECEIPTS_MUST_SKIP_BOTH_CLAIMS'
 Assert ($source.Substring($postSignedDrain,$flush-$postSignedDrain).Contains('continue')) 'PENDING_SIGNED_RECEIPT_MUST_SKIP_GENERIC_CLAIM'
 Write-Host 'PASS actual PowerShell quarantine guards: receipt drain, both lanes, no claim or input, marker preserved'
}finally{[IO.Directory]::Delete($MelDir,$true)}
