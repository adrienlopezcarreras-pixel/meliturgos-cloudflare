param([string]$Root)
$ErrorActionPreference='Stop'
function Get-ClrArguments([object[]]$Arguments){
  $plain=New-Object 'object[]' $Arguments.Length
  for($i=0;$i -lt $Arguments.Length;$i++){if($null -ne $Arguments[$i]){$plain[$i]=$Arguments[$i].PSObject.BaseObject}}
  return ,$plain
}
$flags=[Reflection.BindingFlags]'Static,Instance,Public,NonPublic'
$asm=[Reflection.Assembly]::Load([IO.File]::ReadAllBytes((Join-Path $Root 'MEL-Companion-controls.exe')))
$rt=$asm.GetType('ViaImmediateNativeEngineRunspace',$true)
$ht=$asm.GetType('ViaImmediateNativeHostPaths',$true)
$native=$asm.GetType('MelNative',$true)
$dir=Join-Path $Root ('live-observed-'+[Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($dir)
$trace=Join-Path $Root 'live-target-qualification-v4.log'
$hostRun=$null;$stage='CONTEXT'
try {
  $engine=Join-Path $dir 'MEL-Computer-Companion.ps1'
  [IO.File]::Copy((Join-Path $Root 'assets\MEL-Computer-Companion.ps1'),$engine)
  [IO.File]::WriteAllText((Join-Path $dir 'computer.json'),'{"computer_id":"fixture-live-observation"}')
  $ctx=$ht.GetMethod('ReadExisting',$flags).Invoke($null,(Get-ClrArguments ([object[]]@($dir,'fixture-live-observation'))))
  $stage='RUNSPACE'
  $hash=(Get-FileHash -LiteralPath $engine).Hash.ToLowerInvariant()
  $hostRun=$rt.GetConstructors($flags)[0].Invoke((Get-ClrArguments ([object[]]@($engine,$hash))))
  $stage='FOREGROUND'
  $hwnd=[IntPtr]$native.GetMethod('GetForegroundWindow',$flags).Invoke($null,$null)
  $session=[Diagnostics.Process]::GetCurrentProcess().SessionId
  $windows=@(Get-Process notepad -ErrorAction SilentlyContinue|Where-Object {$_.SessionId -eq $session -and $_.MainWindowHandle -ne [IntPtr]::Zero})
  'NOTEPAD_WINDOWS='+$windows.Count
  $w=@($windows|Where-Object {$_.MainWindowHandle -eq $hwnd})
  if($w.Count -ne 1){throw 'FOREGROUND_NOT_EXACT_NOTEPAD'}
  $stage='OBSERVE'
  $target=$rt.GetMethod('ReadDormantObservedTarget',$flags).Invoke($hostRun.PSObject.BaseObject,(Get-ClrArguments ([object[]]@($ctx,$hwnd))))
  $tt=$target.GetType()
  foreach($pair in @(@('Window',$hwnd.ToInt64()),@('PID',$w[0].Id),@('Session',$session),@('Process','notepad'),@('CreationFiletime',$w[0].StartTime.ToUniversalTime().ToFileTimeUtc()))){
    if($tt.GetField($pair[0],$flags).GetValue($target) -cne $pair[1]){throw ('TARGET_MISMATCH_'+$pair[0])}
    'PASS LIVE_NOTEPAD_'+$pair[0]
  }
  $stage='DORMANT'
  $rt.GetMethod('VerifyDormantSequenceRefusal',$flags).Invoke($hostRun.PSObject.BaseObject,$null)|Out-Null
  if(@([IO.Directory]::GetFileSystemEntries($dir)).Count -ne 2){throw 'UNEXPECTED_CREATION'}
  [IO.File]::WriteAllText($trace,'LITE_REAL_NOTEPAD_OBSERVATION_PASS')
  'LITE_REAL_NOTEPAD_OBSERVATION_PASS'
} catch {
  [IO.File]::WriteAllText($trace,('FAIL '+$stage+' '+$_.Exception.GetBaseException().Message))
  throw
} finally {
  if($hostRun){$hostRun.Dispose()}
  [IO.Directory]::Delete($dir,$true)
}