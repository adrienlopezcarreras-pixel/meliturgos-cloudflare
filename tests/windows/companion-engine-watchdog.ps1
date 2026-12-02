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

# The real HTTP refresh decodes the script to a .NET string before saving.
# Verify the compiled native helper restores the BOM, preserves the exact
# published script bytes, and feeds the actual Windows PowerShell parser.
$encode=$appType.GetMethod('EncodeCompanionEngineScript',$flags)
$validate=$appType.GetMethod('ValidatePowerShellFile',$flags)
if($null -eq $encode -or $null -eq $validate){throw 'ENGINE_REFRESH_VALIDATOR_MISSING'}
# Reflection does not perform PowerShell's automatic PSObject unwrapping.
function Invoke-NativeStringMethod([Reflection.MethodInfo]$method,[string]$value) {
  $arguments=New-Object 'System.Object[]' 1
  $arguments[0]=$value.PSObject.BaseObject
  return ,($method.Invoke($null,$arguments))
}
$asset=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..\assets\MEL-Computer-Companion.ps1')).Path
$original=[System.IO.File]::ReadAllBytes($asset)
$decoded=[System.IO.File]::ReadAllText($asset)
[byte[]]$encoded=(Invoke-NativeStringMethod $encode $decoded)
[byte[]]$encodedWithBom=(Invoke-NativeStringMethod $encode (([string][char]0xFEFF)+$decoded))
if($encoded.Length -lt 3 -or $encoded[0] -ne 0xEF -or $encoded[1] -ne 0xBB -or $encoded[2] -ne 0xBF){
  throw 'ENGINE_REFRESH_UTF8_BOM_MISSING'
}
if([Convert]::ToBase64String($encoded) -cne [Convert]::ToBase64String($original) -or
   [Convert]::ToBase64String($encodedWithBom) -cne [Convert]::ToBase64String($original)){
  throw 'ENGINE_REFRESH_PUBLISHED_BYTES_CHANGED'
}
$fixtureRoot=Join-Path ([System.IO.Path]::GetTempPath()) ('MEL refresh '+[Guid]::NewGuid().ToString('N'))
try{
  [void][System.IO.Directory]::CreateDirectory($fixtureRoot)
  $valid=Join-Path $fixtureRoot "engine's candidate.ps1"
  [System.IO.File]::WriteAllBytes($valid,$encoded)
  if(-not [bool](Invoke-NativeStringMethod $validate $valid)){throw 'ENGINE_REFRESH_VALID_SCRIPT_REJECTED'}
  $invalid=Join-Path $fixtureRoot 'invalid.ps1'
  [System.IO.File]::WriteAllBytes($invalid,[byte[]](Invoke-NativeStringMethod $encode 'function Broken {'))
  if([bool](Invoke-NativeStringMethod $validate $invalid)){throw 'ENGINE_REFRESH_INVALID_SCRIPT_ACCEPTED'}
  Write-Host 'PASS: native refresh restores the exact UTF-8 BOM script and rejects invalid PowerShell syntax.'
}finally{
  Remove-Item -LiteralPath $fixtureRoot -Recurse -Force -ErrorAction SilentlyContinue
}
