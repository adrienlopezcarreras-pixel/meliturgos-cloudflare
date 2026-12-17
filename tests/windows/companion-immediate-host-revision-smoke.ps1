param([string]$Engine=(Join-Path $PSScriptRoot '..\..\assets\MEL-Computer-Companion.ps1'))
$ErrorActionPreference='Stop'
$tokens=$null;$errors=$null
$ast=[System.Management.Automation.Language.Parser]::ParseFile([IO.Path]::GetFullPath($Engine),[ref]$tokens,[ref]$errors)
if($errors.Count -ne 0){throw 'engine parse failed'}
$fn=$ast.Find({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Invoke-ViaLocalImmediateObservedSequence'},$true)
if($null -eq $fn){throw 'function missing'}
. ([scriptblock]::Create($fn.Extent.Text))
$script:scopeCalls=0;$script:prepareCalls=0
function Test-ViaLocalImmediateBridgeScope {$script:scopeCalls++;return $false}
function New-ViaLocalImmediateObservedPreparation {$script:prepareCalls++;throw 'fixture forbids preparation'}
$arguments=@{OwnerSid='fixture';ProducerDirectory=[IO.Path]::GetTempPath();AttestationX=('1'*64);AttestationY=('2'*64);ReceiptX=('3'*64);ReceiptY=('4'*64);StatusX=('5'*64);StatusY=('6'*64)}
foreach($head in @(-1L,1L,3L,([long]::MaxValue-2),([long]::MaxValue-1),[long]::MaxValue)){
 $caught=$false
 try{Invoke-ViaLocalImmediateObservedSequence -LastJournalRevision $head @arguments}catch{if($_.Exception.Message -ne 'VIA_IMMEDIATE_HOST_ARGUMENT'){throw};$caught=$true}
 if(!$caught -or $script:scopeCalls -ne 0 -or $script:prepareCalls -ne 0){throw 'early refusal failed'}
}
Write-Output 'EARLY_INVALID_HEAD_REFUSAL_PASS=6'
foreach($head in @(0L,2L,([long]::MaxValue-3))){
 $caught=$false
 try{Invoke-ViaLocalImmediateObservedSequence -LastJournalRevision $head @arguments}catch{if($_.Exception.Message -ne 'VIA_IMMEDIATE_HOST_SCOPE'){throw};$caught=$true}
 if(!$caught){throw 'scope guard missing'}
}
if($script:scopeCalls -ne 3 -or $script:prepareCalls -ne 0){throw 'scope invariant failed'}
Write-Output 'VALID_HEAD_DORMANT_SCOPE_REFUSAL_PASS=3'
# Path.IsPathRooted accepts C:relative and \relative on Windows.
# Refuse ambiguous, UNC and device paths before scope or preparation.
foreach($path in @('C:relative','\relative','/relative','\\server\share','\\?\C:\fixture','relative','')){
 $bad=@{}+$arguments
 $bad.ProducerDirectory=$path
 $caught=$false
 try{Invoke-ViaLocalImmediateObservedSequence -LastJournalRevision 0 @bad}catch{if($_.Exception.Message -ne 'VIA_IMMEDIATE_HOST_ARGUMENT'){throw};$caught=$true}
 if(!$caught -or $script:scopeCalls -ne 3 -or $script:prepareCalls -ne 0){throw "early producer path refusal failed: $path"}
}
Write-Output 'EARLY_NONLOCAL_OR_AMBIGUOUS_PATH_REFUSAL_PASS=7'

# Invalid proof pins must never reach scope checks or prepare a retained lane.
foreach($kind in @('zero','uppercase','short','duplicate-pair')){
 $bad=@{}+$arguments
 switch($kind){
  'zero' {$bad.ReceiptX='0'*64}
  'uppercase' {$bad.ReceiptX='A'*64}
  'short' {$bad.StatusY='1'*63}
  'duplicate-pair' {$bad.ReceiptX=$bad.AttestationX;$bad.ReceiptY=$bad.AttestationY}
 }
 $caught=$false
 try{Invoke-ViaLocalImmediateObservedSequence -LastJournalRevision 0 @bad}catch{if($_.Exception.Message -ne 'VIA_IMMEDIATE_HOST_PROOF_PIN'){throw};$caught=$true}
 if(!$caught -or $script:scopeCalls -ne 3 -or $script:prepareCalls -ne 0){throw "proof pin early refusal failed: $kind"}
}
Write-Output 'EARLY_PROOF_PIN_REFUSAL_PASS=4'

# Synthetic call trace only: no named pipe, real journal, key or consent is opened.
function Test-ViaLocalImmediateBridgeScope {return $true}
function New-ViaLocalImmediateObservedPreparation {
 $script:trace+= 'prepare'
 if($script:scenario -eq 'prepare-failure'){throw 'fixture-prepare-failure'}
 return [pscustomobject]@{retained_lane=$script:lane;native_nonce='fixture-nonce';context_sha256='fixture-context';consent_revision=2}
}
function Open-ViaLocalImmediatePreparedJournal {
 if(![object]::ReferenceEquals($args[0],$script:lane) -or $args[2] -ne 'fixture-nonce' -or $args[3] -ne 'fixture-context'){throw 'journal lane/context not preserved'}
 $script:trace+= 'open'
 if($script:scenario -eq 'journal-failure'){throw 'fixture-journal-failure'}
 return $script:journal
}
function Invoke-ViaLocalImmediatePreparedSequence {
 if(![object]::ReferenceEquals($args[0],$script:lane) -or ![object]::ReferenceEquals($args[1],$script:journal) -or $args[2] -ne 'fixture-nonce' -or $args[3] -ne 'fixture-context' -or $args[4] -ne 2){throw 'sequence lane/journal/context not preserved'}
 $script:trace+= 'sequence'
 if($script:scenario -eq 'sequence-failure'){throw 'fixture-sequence-failure'}
}
function Close-ViaLocalImmediatePreparedLane {
 if(![object]::ReferenceEquals($args[0],$script:lane)){throw 'wrong lane closed'}
 $script:trace+= 'close'
}
$cases=@(
 @{scenario='prepare-failure'; trace='prepare'; error='fixture-prepare-failure'},
 @{scenario='journal-failure'; trace='prepare,open,close'; error='fixture-journal-failure'},
 @{scenario='sequence-failure'; trace='prepare,open,sequence,close'; error='fixture-sequence-failure'},
 @{scenario='success'; trace='prepare,open,sequence,close'; error=''}
)
foreach($case in $cases){
 $script:scenario=$case.scenario
 $script:trace=@()
 $script:lane=New-Object object
 $script:journal=New-Object object
 $caught=''
 try{Invoke-ViaLocalImmediateObservedSequence -LastJournalRevision 0 @arguments}catch{$caught=$_.Exception.Message}
 if($caught -cne $case.error -or ($script:trace -join ',') -cne $case.trace){throw "retained host trace failed: $($case.scenario) error=$caught trace=$($script:trace -join ',')"}
}
Write-Output 'RETAINED_HOST_CLEANUP_NO_REPLAY_PASS=4'
