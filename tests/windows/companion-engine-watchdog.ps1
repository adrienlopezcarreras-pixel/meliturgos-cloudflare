param(
  [Parameter(Mandatory=$true)]
  [string]$NativeAssembly
)
$ErrorActionPreference='Stop'
$resolved=(Resolve-Path -LiteralPath $NativeAssembly).Path
$assembly=[Reflection.Assembly]::LoadFrom($resolved)
$appType=$assembly.GetType('MelApp',$true,$false)
$flags=[Reflection.BindingFlags]::Static -bor [Reflection.BindingFlags]::NonPublic
$method=$appType.GetMethod('ShouldRecoverStalledCompanion',$flags)
if($null -eq $method){throw 'ENGINE_WATCHDOG_PREDICATE_MISSING'}

$now=[DateTime]::SpecifyKind([DateTime]::UtcNow,[DateTimeKind]::Utc)
$old=$now.AddSeconds(-120)
$recent=$now.AddSeconds(-89)
$expiredCooldown=$now.AddSeconds(-1)
$activeCooldown=$now.AddSeconds(5)

function Assert-WatchdogCase([string]$name,[bool]$expected,[object[]]$arguments) {
  $actual=[bool]$method.Invoke($null,$arguments)
  if($actual -ne $expected){throw ('ENGINE_WATCHDOG_CASE_FAILED:'+$name+':expected='+$expected+':actual='+$actual)}
  Write-Host ('PASS: '+$name)
}

Assert-WatchdogCase 'stale engine restarts after six reports and ninety seconds' $true @(
  $now,$old,6,$expiredCooldown,$true,$false,$false
)
Assert-WatchdogCase 'five stale reports are insufficient' $false @(
  $now,$old,5,$expiredCooldown,$true,$false,$false
)
Assert-WatchdogCase 'startup grace is respected' $false @(
  $now,$recent,6,$expiredCooldown,$true,$false,$false
)
Assert-WatchdogCase 'recovery cooldown is respected' $false @(
  $now,$old,6,$activeCooldown,$true,$false,$false
)
Assert-WatchdogCase 'an exited process is not watchdog-restarted' $false @(
  $now,$old,6,$expiredCooldown,$false,$false,$false
)
Assert-WatchdogCase 'owner exit suppresses watchdog restart' $false @(
  $now,$old,6,$expiredCooldown,$true,$true,$false
)
Assert-WatchdogCase 'engine refresh suppresses watchdog restart' $false @(
  $now,$old,6,$expiredCooldown,$true,$false,$true
)
Assert-WatchdogCase 'missing start timestamp fails closed' $false @(
  $now,[DateTime]::MinValue,6,$expiredCooldown,$true,$false,$false
)
Assert-WatchdogCase 'future start timestamp fails closed' $false @(
  $now,$now.AddSeconds(1),6,$expiredCooldown,$true,$false,$false
)
Write-Host 'PASS: native Companion stale-engine watchdog predicate (9 cases).'
