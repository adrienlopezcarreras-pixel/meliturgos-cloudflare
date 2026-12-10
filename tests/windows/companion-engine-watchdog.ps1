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

# Signed payload transport must preserve exact bytes and reject invalid encoding.
$read=$appType.GetMethod('ReadEnginePayload',$flags)
$decode=$appType.GetMethod('DecodeEnginePayload',$flags)
$validate=$appType.GetMethod('ValidatePowerShellFile',$flags)
if($null -eq $read -or $null -eq $decode -or $null -eq $validate){throw 'ENGINE_REFRESH_VALIDATOR_MISSING'}
function Invoke-NativeStringMethod([Reflection.MethodInfo]$method,[string]$value) {
  $arguments=New-Object 'System.Object[]' 1
  $arguments[0]=$value.PSObject.BaseObject
  return ,($method.Invoke($null,$arguments))
}
function Read-FixturePayload([byte[]]$bytes,[long]$length) {
  $stream=[System.IO.MemoryStream]::new($bytes)
  try {
    $arguments=New-Object 'System.Object[]' 2
    $arguments[0]=$stream.PSObject.BaseObject
    $arguments[1]=$length.PSObject.BaseObject
    return ,([byte[]]$read.Invoke($null,$arguments))
  } finally { $stream.Dispose() }
}
function Decode-FixturePayload([byte[]]$bytes) {
  $arguments=New-Object 'System.Object[]' 1
  $arguments[0]=$bytes.PSObject.BaseObject
  return $decode.Invoke($null,$arguments)
}
function Assert-Rejected([scriptblock]$action,[string]$name,[type]$expected=[System.IO.InvalidDataException]) {
  try { & $action | Out-Null } catch {
    $failure=$_.Exception
    while($null -ne $failure){
      if($expected.IsInstanceOfType($failure)){return}
      $failure=$failure.InnerException
    }
    throw
  }
  throw $name
}
$asset=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..\assets\MEL-Computer-Companion.ps1')).Path
$original=[System.IO.File]::ReadAllBytes($asset)
$decoded=[System.IO.File]::ReadAllText($asset)
[byte[]]$encoded=Read-FixturePayload $original $original.Length
[byte[]]$chunked=Read-FixturePayload $original -1
if([Convert]::ToBase64String($encoded) -cne [Convert]::ToBase64String($original) -or
   [Convert]::ToBase64String($chunked) -cne [Convert]::ToBase64String($original)){
  throw 'ENGINE_REFRESH_PUBLISHED_BYTES_CHANGED'
}
if((Decode-FixturePayload $encoded) -cne $decoded){throw 'ENGINE_REFRESH_DECODE_CHANGED'}
Assert-Rejected { Read-FixturePayload $original ($original.Length+1) } 'ENGINE_REFRESH_TRUNCATION_ACCEPTED'
Assert-Rejected { Read-FixturePayload $original (4MB+1) } 'ENGINE_REFRESH_DECLARED_LIMIT_ACCEPTED'
$oversize=New-Object byte[] (4MB+1)
Assert-Rejected { Read-FixturePayload $oversize -1 } 'ENGINE_REFRESH_STREAM_LIMIT_ACCEPTED'
Assert-Rejected { Decode-FixturePayload ([byte[]](0x61,0x62,0x63)) } 'ENGINE_REFRESH_MISSING_BOM_ACCEPTED'
Assert-Rejected { Decode-FixturePayload ([byte[]](0xEF,0xBB,0xBF,0xC0,0xAF)) } 'ENGINE_REFRESH_BAD_UTF8_ACCEPTED' ([System.Text.DecoderFallbackException])
Write-Host 'PASS: native refresh exact transport, strict decoding, bounded length and five negative cases.'
# Bind external signed sidecar to the exact embedded source.
$matchBody=$appType.GetMethod('MatchesEmbeddedEngineBody',$flags)
if($null -eq $matchBody){throw 'ENGINE_EMBEDDED_BODY_VALIDATOR_MISSING'}
function Assert-EngineBody([string]$name,[byte[]]$body,[byte[]]$candidate,[bool]$expected) {
  $argsList=New-Object 'System.Object[]' 2
  $argsList[0]=$body.PSObject.BaseObject
  $argsList[1]=$candidate.PSObject.BaseObject
  if([bool]$matchBody.Invoke($null,$argsList) -ne $expected){throw ('ENGINE_EMBEDDED_BODY_CASE_FAILED:'+$name)}
  Write-Host ('PASS: '+$name)
}
[byte[]]$body=@(0xEF,0xBB,0xBF)+[Text.Encoding]::UTF8.GetBytes('$Version = "1.5.45"')
$nl=[string][char]13+[char]10
[byte[]]$signature=[Text.Encoding]::ASCII.GetBytes($nl+'# SIG # Begin signature block'+$nl+'# YWJj'+$nl+'# SIG # End signature block'+$nl)
[byte[]]$changed=@(0xEF,0xBB,0xBF)+[Text.Encoding]::UTF8.GetBytes('$Version = "1.5.45"; Write-Output 1')
Assert-EngineBody 'exact packaged engine' $body $body $true
Assert-EngineBody 'external appended signature envelope' $body ([byte[]]($body+$signature)) $true
Assert-EngineBody 'same version changed code' $body ([byte[]]($changed+$signature)) $false
Assert-EngineBody 'trailing code after signature' $body ([byte[]]($body+$signature+[Text.Encoding]::ASCII.GetBytes('Write-Output 1'))) $false
Assert-EngineBody 'duplicate signature block' $body ([byte[]]($body+$signature+$signature)) $false
Assert-EngineBody 'missing signature envelope' $body ([byte[]]($body+[Text.Encoding]::ASCII.GetBytes(' # comment'))) $false
Write-Host 'PASS: embedded engine body binding (6 synthetic cases, not Authenticode proof).'
$fixtureRoot=Join-Path ([System.IO.Path]::GetTempPath()) ('MEL refresh '+[Guid]::NewGuid().ToString('N'))
try{
  [void][System.IO.Directory]::CreateDirectory($fixtureRoot)
  $valid=Join-Path $fixtureRoot "engine's candidate.ps1"
  [System.IO.File]::WriteAllBytes($valid,$encoded)
  if(-not [bool](Invoke-NativeStringMethod $validate $valid)){throw 'ENGINE_REFRESH_VALID_SCRIPT_REJECTED'}
  $invalid=Join-Path $fixtureRoot 'invalid.ps1'
  [System.IO.File]::WriteAllBytes($invalid,[byte[]](@(0xEF,0xBB,0xBF)+[System.Text.Encoding]::UTF8.GetBytes('function Broken {')))
  if([bool](Invoke-NativeStringMethod $validate $invalid)){throw 'ENGINE_REFRESH_INVALID_SCRIPT_ACCEPTED'}
  Write-Host 'PASS: native refresh preserves the exact UTF-8 BOM script and rejects invalid PowerShell syntax.'
}finally{
  Remove-Item -LiteralPath $fixtureRoot -Recurse -Force -ErrorAction SilentlyContinue
}
