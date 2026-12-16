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