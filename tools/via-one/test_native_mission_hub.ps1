# Exercise the exact signed VIA binary's in-memory mission state machine.
# Never touch FirefoxPort.Hub, registry, named pipe, tabs or live accounts.
[CmdletBinding()]
param(
 [Parameter(Mandatory=$true)][string]$Candidate,
 [Parameter(Mandatory=$true)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ExpectedSha,
 [Parameter(Mandatory=$true)][string]$WorkRoot,
 [ValidateSet('4.2.2','4.2.8')][string]$ExpectedAddon='4.2.2'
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
$versionField=$t.GetField('ExpectedAddon',[Reflection.BindingFlags]'Static,NonPublic')
Check ($null -ne $versionField -and $versionField.GetRawConstantValue() -ceq $ExpectedAddon) 'Native mission protocol version mismatch'
$flags=[Reflection.BindingFlags]'Instance,NonPublic,Public'
$ctor=$t.GetConstructor($flags,$null,[type[]]@([Func[long]]),$null)
$script:clock=1000000L
$clockFn=[Func[long]]{return [long]$script:clock}
function NewHub {$ctor.Invoke([object[]]@($clockFn))}
function Call($hub,[string]$name,[object[]]$args2){
 $method=$t.GetMethod($name,$flags)
 Check ($null -ne $method) "Missing method $name"
 for($i=0;$i -lt $args2.Length;$i++){if($null -ne $args2[$i]){$args2[$i]=$args2[$i].PSObject.BaseObject}}
 $method.Invoke($hub,$args2)
}
function Exchange($hub,[hashtable]$request,[string]$addon=$ExpectedAddon){
 $request.addon=$addon
 $json=ConvertTo-Json -InputObject $request -Compress -Depth 6
 (Call $hub 'ExchangeNative' @([string]$json))|ConvertFrom-Json
}
function Status($hub){Exchange $hub @{op='mission.status'}}
function Read($hub,[int]$id){(Call $hub 'Snapshot' @()).missions|Where-Object {$_.id -eq $id}}
function Launch($hub,[int]$id,[int]$max=2,[bool]$transfer=$false,[bool]$collect=$true){
 $previous=[string](Read $hub $id).run
 $null=Call $hub 'Launch' @($id,'VIA synthetic fixture',[int]2,$max,$transfer,$previous,$collect)
 Read $hub $id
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
$h=NewHub
Check (!(Call $h 'ReadyForDisplay' @())) 'Cold hub unexpectedly ready'
Refuse {Launch $h 1}
Check (!(Exchange $h @{op='mission.status'} '0.0.0').ok) 'Unknown addon accepted'
$otherAddon=if($ExpectedAddon -eq '4.2.8'){'4.2.2'}else{'4.2.8'}
Check (!(Exchange $h @{op='mission.status'} $otherAddon).ok) 'Incompatible mission addon accepted'
Check ((Status $h).canCollect) 'Current addon not recognized'
$results.Add('cold-start-and-version-gate')
$job=Launch $h 1
$owner='a'*32;$echo='b'*64;$path='/c/via-fixture-001';$proof='c'*64
$base=@{id=1;run=$job.run;owner=$owner;tab=101;path=$path;echo=$echo}
function Send($hub,[string]$op,[hashtable]$base,[hashtable]$over=@{}){
 $r=$base.Clone();$r.op=$op;foreach($k in $over.Keys){$r[$k]=$over[$k]};Exchange $hub $r
}
$res=Send $h 'mission.reserve' $base
Check ($res.ok -and $res.token) 'Reservation failed'
$base.token=$res.token
Check (!(Send $h 'mission.reserve' $base).ok) 'Duplicate reservation accepted'
Check (!(Send $h 'mission.take' $base @{owner=('d'*32)}).ok) 'Wrong owner accepted'
Check (!(Send $h 'mission.take' $base @{token=('e'*32)}).ok) 'Wrong token accepted'
$take=Send $h 'mission.take' $base
Check ($take.ok -and $take.prompt -ceq 'VIA synthetic fixture' -and $take.collect) 'Prompt not delivered once'
Check (!(Send $h 'mission.take' $base).ok) 'Prompt delivered twice'
$results.Add('single-reservation-owner-token-single-take')
Check (!(Send $h 'mission.ack' $base @{path='/untrusted'}).ok) 'Bad conversation path accepted'
Check (!(Send $h 'mission.ack' $base @{echo='invalid'}).ok) 'Bad echo accepted'
Check (!(Send $h 'mission.ack' $base @{tab=102}).ok) 'Wrong tab accepted'
Check ((Send $h 'mission.ack' $base).ok) 'Valid acknowledgement refused'
Check (!(Send $h 'mission.ack' $base).ok) 'Duplicate acknowledgement accepted'
$results.Add('ack-path-digest-tab-and-replay')
$job2=Launch $h 2
$b2=@{id=2;run=$job2.run;owner=('f'*32);tab=101;path='/c/via-fixture-002';echo=$echo}
$b2.token=(Send $h 'mission.reserve' $b2).token
Check (!(Send $h 'mission.take' $b2).ok) 'Same tab claimed by two jobs'
$b2.tab=102
Check ((Send $h 'mission.take' $b2).ok) 'Second isolated tab refused'
Check (!(Send $h 'mission.ack' $b2 @{path=$path}).ok) 'Same conversation claimed twice'
Check ((Send $h 'mission.ack' $b2).ok) 'Independent acknowledgement refused'
$results.Add('cross-mission-tab-and-path-isolation')
$next=@{length=100;proof=$proof;mode='transfer';summary=('x'*100)}
Check (!(Send $h 'mission.next' $base $next).ok) 'Unauthorized transfer accepted'
$next.mode='follow'
Check (!(Send $h 'mission.next' $base @{length=79;proof=$proof;mode='follow'}).ok) 'Short reply accepted'
$n=Send $h 'mission.next' $base $next
Check ($n.ok -and $n.token -and $n.token -ne $base.token) 'Follow-up token unchanged'
Check (!(Send $h 'mission.take' $base).ok) 'Old token accepted'
$base.token=$n.token
Check ((Send $h 'mission.take' $base).prompt -ceq 'Continue') 'Incorrect follow-up'
Check ((Send $h 'mission.ack' $base).ok) 'Follow-up ack failed'
$n=Send $h 'mission.next' $base $next
Check ($n.ok -and $n.finished -and (Read $h 1).state -eq 'paused') 'Repeated reply did not stop'
$results.Add('transfer-denied-follow-token-rotation-repeat-proof-stop')
Check ((Send $h 'mission.finish' $b2 @{result='VIA synthetic result'}).ok) 'Finish refused'
Check ((Call $h 'Result' @([int]2,[string]$job2.rootRun,$false)) -ceq 'VIA synthetic result') 'Result missing'
Refuse {Call $h 'Result' @([int]2,'wrong-root',$false)}
$null=Call $h 'Result' @([int]2,[string]$job2.rootRun,$true)
Refuse {Call $h 'Result' @([int]2,[string]$job2.rootRun,$false)}
$results.Add('result-exact-root-and-erase')
$job3=Launch $h 3 0
$b3=@{id=3;run=$job3.run;owner=$owner;tab=103;path='/c/via-fixture-003';echo=$echo}
$b3.token=(Send $h 'mission.reserve' $b3).token
Check ((Send $h 'mission.take' $b3).ok -and (Send $h 'mission.ack' $b3).ok) 'Third mission setup failed'
$n=Send $h 'mission.next' $b3 @{length=100;proof=$proof;mode='follow'}
Check ($n.ok -and $n.finished -and (Read $h 3).state -eq 'done' -and (Read $h 3).count -eq 0) 'Zero relance limit ignored'
$results.Add('zero-follow-up-limit')
$h=NewHub;$null=Status $h;$job=Launch $h 1
$script:clock+=120001
Check ((Read $h 1).state -eq 'paused' -and !(Call $h 'ReadyForDisplay' @())) 'Pending expiry failed'
$null=Status $h;$job=Launch $h 2
$b=@{id=2;run=$job.run;owner=$owner;tab=121}
$b.token=(Send $h 'mission.reserve' $b).token
$script:clock+=60001
Check ((Read $h 2).state -eq 'uncertain' -and !(Send $h 'mission.take' $b).ok) 'Expired reservation delivered'
$results.Add('pending-and-reservation-expiry')
$null=Status $h;$job=Launch $h 3
$null=Call $h 'StopAll' @()
Check ((Read $h 3).state -eq 'stopped') 'Grouped stop failed'
Check (!(Send $h 'mission.reserve' @{id=3;run=$job.run;owner=$owner}).ok) 'Stopped job reserved'
$job=Launch $h 3
$null=Call $h 'Disconnect' @()
Check ((Read $h 3).state -eq 'stopped' -and !(Call $h 'ReadyForDisplay' @())) 'Disconnect did not stop'
$results.Add('stop-and-disconnect-invalidate-pending')
$receipt=[pscustomobject]@{CandidateSha256=$ExpectedSha;ExpectedAddon=$ExpectedAddon;IsolatedMissionHub=$true;LiveFirefoxActions=$false;Tests=$results.ToArray();Passed=$results.Count}
$receipt|ConvertTo-Json -Depth 4|Set-Content -LiteralPath (Join-Path $WorkRoot 'receipt.json') -Encoding UTF8
$receipt|ConvertTo-Json -Depth 4 -Compress
if($results.Count -ne 9){throw 'Incomplete mission hub acceptance'}
