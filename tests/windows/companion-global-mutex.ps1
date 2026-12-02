$ErrorActionPreference = 'Stop'
$root = Join-Path $env:TEMP ('mel-global-mutex-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $root | Out-Null
$source = Join-Path $root 'MutexProbe.cs'
$exe = Join-Path $root 'MutexProbe.exe'
$ownerOut = Join-Path $root 'owner.txt'
$mutexName = 'Global\MEL.Companion.Desktop.Test.' + [guid]::NewGuid().ToString('N')
$probe = @'
using System;
using System.Diagnostics;
using System.Threading;
class MutexProbe {
  static int Main(string[] args) {
    if (args.Length < 2) { Console.Error.WriteLine("MUTEX_NAME_REQUIRED"); return 11; }
    string name = args[1];
    bool created = false;
    bool owns = false;
    try {
      using (var mutex = new Mutex(false, name, out created)) {
        if (args[0] == "owner") {
          try { owns = mutex.WaitOne(0); }
          catch (AbandonedMutexException) { owns = true; }
          Console.WriteLine((owns ? "OWNER" : "BLOCKED") + ";pid=" + Process.GetCurrentProcess().Id + ";session=" + Process.GetCurrentProcess().SessionId + ";created=" + created);
          Console.Out.Flush();
          if (!owns) return 2;
          Thread.Sleep(15000);
          mutex.ReleaseMutex();
          return 0;
        }
        if (args[0] == "recover") {
          try { owns = mutex.WaitOne(0); }
          catch (AbandonedMutexException) { owns = true; }
          Console.WriteLine((owns ? "OWNER_RECOVERED" : "STILL_BLOCKED") + ";pid=" + Process.GetCurrentProcess().Id + ";session=" + Process.GetCurrentProcess().SessionId + ";created=" + created);
          if (!owns) return 4;
          mutex.ReleaseMutex();
          return 0;
        }
        try { owns = mutex.WaitOne(0); }
        catch (AbandonedMutexException) { owns = true; }
        Console.WriteLine((owns ? "UNEXPECTED_OWNER" : "BLOCKED") + ";pid=" + Process.GetCurrentProcess().Id + ";session=" + Process.GetCurrentProcess().SessionId + ";created=" + created);
        if (owns) mutex.ReleaseMutex();
        return owns ? 3 : 0;
      }
    } catch (Exception ex) {
      Console.Error.WriteLine("MUTEX_PROBE_ERROR:" + ex.GetType().Name + ":" + ex.Message);
      return 10;
    }
  }
}
'@
[IO.File]::WriteAllText($source, $probe, [Text.Encoding]::UTF8)
Add-Type -TypeDefinition $probe -Language CSharp -OutputAssembly $exe -OutputType ConsoleApplication
$owner = Start-Process -FilePath $exe -ArgumentList @('owner', $mutexName) -PassThru -RedirectStandardOutput $ownerOut
try {
  $deadline = [Diagnostics.Stopwatch]::StartNew()
  $ownerText = ''
  while ([string]::IsNullOrWhiteSpace($ownerText) -or $ownerText.Trim() -notmatch '^OWNER;') {
    if ($deadline.ElapsedMilliseconds -gt 10000) {
      $tail = if (Test-Path $ownerOut) { Get-Content -Raw $ownerOut -ErrorAction SilentlyContinue } else { '<no-owner-output-file>' }
      throw ('GLOBAL_MUTEX_OWNER_NOT_READY:' + [string]$tail)
    }
    Start-Sleep -Milliseconds 50
    if ($owner.HasExited) { throw 'GLOBAL_MUTEX_OWNER_EXITED_EARLY' }
    if (Test-Path $ownerOut) {
      $ownerText = [string](Get-Content -Raw $ownerOut -ErrorAction SilentlyContinue)
    }
  }
  $ownerDetails = $ownerText.Trim()
  $second = & $exe 'probe' $mutexName 2>&1
  $secondExit = $LASTEXITCODE
  if ($secondExit -ne 0 -or ($second -join '') -notmatch '^BLOCKED;') {
    throw ('GLOBAL_MUTEX_SECOND_PROCESS_NOT_BLOCKED:owner=' + $ownerDetails + ';second=' + ($second -join ' '))
  }
  if ($owner.HasExited) { throw 'GLOBAL_MUTEX_OWNER_EXITED_BEFORE_PROBE' }
  Stop-Process -Id $owner.Id -Force
  Wait-Process -Id $owner.Id -Timeout 5
  $recovered = & $exe 'recover' $mutexName 2>&1
  $recoveryExit = $LASTEXITCODE
  if ($recoveryExit -ne 0 -or ($recovered -join '') -notmatch '^OWNER_RECOVERED;') {
    throw ('GLOBAL_MUTEX_RESTART_RECOVERY_FAILED:' + ($recovered -join ' '))
  }
  Write-Output 'GLOBAL_MUTEX_CROSS_PROCESS_EXCLUSION_OK'
  Write-Output 'GLOBAL_MUTEX_ABANDONED_OWNER_RECOVERY_OK'
} finally {
  if ($owner -and -not $owner.HasExited) { Stop-Process -Id $owner.Id -Force -ErrorAction SilentlyContinue }
  try { Wait-Process -Id $owner.Id -Timeout 5 -ErrorAction SilentlyContinue } catch {}
  Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}
