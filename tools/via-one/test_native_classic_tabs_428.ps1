# Native ClassicTabs contract on a signed candidate. Synthetic six-tab inventory.
# Never touch FirefoxPort.Hub, the real profile, registry, named pipe or chat.
[CmdletBinding()]
param(
 [Parameter(Mandatory=$true)][string]$Candidate,
 [Parameter(Mandatory=$true)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ExpectedSha,
 [Parameter(Mandatory=$true)][string]$WorkRoot,
 [ValidateSet('4.2.8')][string]$ExpectedAddon='4.2.8'
)
$ErrorActionPreference='Stop'
function Check($condition,[string]$message){if(!$condition){throw $message}}
$Candidate=[IO.Path]::GetFullPath($Candidate)
Check ((Get-FileHash -LiteralPath $Candidate).Hash -ieq $ExpectedSha) 'Binary digest mismatch'
Check ((Get-AuthenticodeSignature -LiteralPath $Candidate).Status -eq 'Valid') 'Invalid Authenticode'
Check (!(Test-Path -LiteralPath $WorkRoot)) 'Use a fresh private directory'
$null=New-Item -ItemType Directory -Path $WorkRoot
$asm=[Reflection.Assembly]::LoadFrom($Candidate)
$t=$asm.GetType('MissionHub',$true)
$ct=$asm.GetType('ClassicTabs',$true)
$flags=[Reflection.BindingFlags]'Instance,NonPublic,Public'
$ctor=$t.GetConstructor($flags,$null,[type[]]@([Func[long]]),$null)
$script:clock=1000000L
$clockFn=[Func[long]]{return [long]$script:clock}
$h=$ctor.Invoke([object[]]@($clockFn))
$classic=$t.GetField('Classic',$flags).GetValue($h)
Add-Type -AssemblyName System.Web.Extensions
$serializer=New-Object Web.Script.Serialization.JavaScriptSerializer
function Exchange([hashtable]$request){
 $request.addon=$ExpectedAddon
 $json=ConvertTo-Json -InputObject $request -Compress -Depth 8
 $t.GetMethod('ExchangeNative',$flags).Invoke($h,[object[]]@($json.PSObject.BaseObject))|ConvertFrom-Json
}
function Snapshot {$ct.GetMethod('Snapshot',$flags).Invoke($classic,@())}
function Queue([string]$action,[string]$key,[int]$wait=4,[int]$max=5,[string]$message='VIA_TEST'){
 $json=ConvertTo-Json @{action=$action;key=$key;wait=$wait;max=$max;message=$message} -Compress
 $d=$serializer.DeserializeObject($json)
 $null=$ct.GetMethod('Queue',$flags).Invoke($classic,[object[]]@(,$d.PSObject.BaseObject))
}
function Refuse([scriptblock]$action){
 $denied=$false
 try{$null=& $action}catch{
  $ex=$_.Exception;while($ex.InnerException){$ex=$ex.InnerException}
  if($ex -is [InvalidOperationException]){$denied=$true}else{throw}
 }
 Check $denied 'Expected native refusal'
}
$results=[Collections.Generic.List[string]]::new()
$defects=[Collections.Generic.List[string]]::new()
$tabs=@(1..6|ForEach-Object{@{id=100+$_;key=('fixture-tab-'+$_);title=('Test '+$_);phase='idle';active=($_ -eq 1);managed=($_ -eq 6);count=0;testRead='ok'}})
function Poll([object[]]$items=$tabs){Exchange @{op='classic.poll';items=$items}}
function Reply([string]$receipt,[int]$total,[int]$done){Exchange @{op='classic.result';receipt=$receipt;total=$total;done=$done}}
Refuse {Queue 'start' 'all'}
Check ((Poll).ok -and (Snapshot).items.Length -eq 6) 'Expected six-tab inventory'
Check ((Snapshot).items[5].managed) 'Managed tab flag lost'
$results.Add('six-tab-inventory-and-cold-refusal')
$dupe=@($tabs)+@($tabs[0].Clone())
Check (!(Poll $dupe).ok -and (Snapshot).items.Length -eq 6) 'Duplicate inventory accepted'
$bad=@($tabs[0].Clone());$bad[0].key='short'
Check (!(Poll $bad).ok -and (Snapshot).items.Length -eq 6) 'Bad tab key accepted'
$results.Add('duplicate-and-invalid-inventory-refused')
Refuse {Queue 'sendNow' 'all'}
Refuse {Queue 'start' $tabs[5].key}
Refuse {Queue 'start' 'not-a-real-key'}
Refuse {Queue 'start' 'all' 1}
Refuse {Queue 'start' 'all' 4 10001}
Refuse {Queue 'start' 'all' 4 5 ('x'*301)}
$results.Add('managed-tab-and-invalid-actions-refused')
Queue 'start' 'all'
Refuse {Queue 'start' 'all'}
$c=(Poll).command
Check ($c.action -eq 'start' -and @($c.targets).Count -eq 5 -and $c.settings.wait -eq 4000 -and $c.settings.max -eq 5) 'Group target/settings mismatch'
Check (!(@($c.targets.key) -contains $tabs[5].key)) 'Managed tab targeted'
Check ($null -eq (Poll).command -and (Snapshot).busy) 'Command delivered twice or lost pending receipt'
Check (!(Reply 'wrong-receipt' 5 5).ok -and (Snapshot).busy) 'Wrong receipt accepted'
Check (!(Reply $c.receipt 5 6).ok -and (Snapshot).busy) 'Impossible done accepted'
Check ((Reply $c.receipt 5 4).ok -and !(Snapshot).busy) 'Partial confirmation refused'
Check ((Snapshot).message -like '4 / 5*') 'Partial outcome hidden'
Check (!(Reply $c.receipt 5 4).ok) 'Receipt replay accepted'
$results.Add('group-delivery-once-and-partial-confirmation')
# 4.2.8 requires manual send to carry the current settings, never defaults.
Queue 'sendNow' $tabs[0].key 7 3 'VIA-428-EXPLICIT'
$manual=(Poll).command
Check ($manual.action -ceq 'sendNow' -and @($manual.targets).Count -eq 1 -and $manual.targets[0].key -ceq $tabs[0].key) 'Manual send target mismatch'
Check ($manual.settings.message -ceq 'VIA-428-EXPLICIT' -and $manual.settings.wait -eq 7000 -and $manual.settings.max -eq 3) 'Manual send lost explicit settings'
Check ((Reply $manual.receipt 1 1).ok -and $null -eq (Poll).command) 'Manual send receipt not one-shot'
$results.Add('manual-send-explicit-settings-and-single-target')

Queue 'start' 'all';$first=(Poll).command
Queue 'stop' 'all';$stop=(Poll).command
Check ($stop.action -eq 'stop' -and $stop.receipt -ne $first.receipt) 'Stop did not supersede command'
Check (!(Reply $first.receipt 5 5).ok -and (Reply $stop.receipt 5 5).ok) 'Superseded receipt accepted'
$results.Add('stop-preempts-and-invalidates-old-receipt')
Queue 'resume' $tabs[0].key;$cmd=(Poll).command
Check ($cmd.targets.Count -eq 1 -and $cmd.targets[0].key -eq $tabs[0].key) 'Single-target resume not isolated'
$script:clock+=50001
Check (!(Snapshot).busy -and !(Reply $cmd.receipt 1 1).ok -and $null -eq (Poll).command) 'Unconfirmed command replayed after expiry'
$results.Add('receipt-expiry-no-automatic-retry')
$script:clock+=75001
Check ((Snapshot).items.Length -eq 0) 'Stale tab inventory retained'
Refuse {Queue 'start' 'all'}
$null=Poll
Queue 'start' 'all';$null=(Poll).command
$null=$ct.GetMethod('Reset',$flags).Invoke($classic,@())
Check (!(Snapshot).busy -and (Snapshot).items.Length -eq 0) 'Reset did not clear state'
$results.Add('stale-inventory-and-reset')
# Defect probe: snapshot the receipt from the isolated object, not the live pipe.
$null=Poll;Queue 'start' 'all'
$internalReceipt=[string]$ct.GetField('receipt',$flags).GetValue($classic)
if((Reply $internalReceipt 5 5).ok){$defects.Add('premature-receipt-before-poll-accepted')}
else{
 Check ((Snapshot).busy -and (Poll).command.receipt -eq $internalReceipt) 'Rejected premature receipt changed command'
 Check ((Reply $internalReceipt 5 5).ok) 'Real delivery confirmation then refused'
 $results.Add('premature-receipt-rejected')
}
Queue 'start' 'all';$cmd=(Poll).command
if((Reply $cmd.receipt 1 1).ok){$defects.Add('receipt-total-not-bound-to-five-targets')}
else{
 Check ((Snapshot).busy -and (Reply $cmd.receipt 5 5).ok) 'Incorrect total changed command'
 $results.Add('receipt-exact-target-count')
}
$receipt=[pscustomobject]@{CandidateSha256=$ExpectedSha;AddonVersion=$ExpectedAddon;SyntheticTabs=6;LiveFirefoxActions=$false;Tests=$results.ToArray();Passed=$results.Count;Nonconformities=$defects.ToArray()}
$receipt|ConvertTo-Json -Depth 5|Set-Content -LiteralPath (Join-Path $WorkRoot 'receipt.json') -Encoding UTF8
$receipt|ConvertTo-Json -Depth 5 -Compress
if($defects.Count -gt 0){throw 'ClassicTabs receipt nonconformity'}
if($results.Count+$defects.Count -ne 10){throw 'Incomplete ClassicTabs acceptance'}
