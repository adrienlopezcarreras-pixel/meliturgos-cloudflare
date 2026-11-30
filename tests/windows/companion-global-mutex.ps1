$ErrorActionPreference = 'Stop'
$root = Join-Path $env:TEMP ('mel-global-mutex-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $root | Out-Null
$source = Join-Path $root 'MutexProbe.cs'
$exe = Join-Path $root 'MutexProbe.exe'
$ownerOut = Join-Path $root 'owner.txt'
$probe = @'
using System;
using System.Threading;
class MutexProbe {
  static int Main(string[] args) {
    bool created = false;
    try {
      using (var mutex = new Mutex(true, @"Global\MEL.Companion.Desktop.v2", out created)) {
        if (args.Length > 0 && args[0] == "owner") {
          Console.WriteLine(created ? "OWNER" : "BLOCKED");
          Console.Out.Flush();
          if (!created) return 2;
          Thread.Sleep(5000);
          mutex.ReleaseMutex();
          return 0;
        }
        if (args.Length > 0 && args[0] == "recover") {
          Console.WriteLine(created ? "OWNER_RECOVERED" : "STILL_BLOCKED");
          if (!created) return 4;
          mutex.ReleaseMutex();
          return 0;
        }
        Console.WriteLine(created ? "UNEXPECTED_OWNER" : "BLOCKED");
        return created ? 3 : 0;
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
$owner = Start-Process -FilePath $exe -ArgumentList 'owner' -PassThru -RedirectStandardOutput $ownerOut
try {
  $deadline = [Diagnostics.Stopwatch]::StartNew()
  while (-not (Test-Path $ownerOut) -or (Get-Content -Raw $ownerOut) -notmatch 'OWNER') {
    if ($deadline.ElapsedMilliseconds -gt 10000) { throw 'GLOBAL_MUTEX_OWNER_NOT_READY' }
    Start-Sleep -Milliseconds 50
    if ($owner.HasExited) { throw 'GLOBAL_MUTEX_OWNER_EXITED_EARLY' }
  }
  $second = & $exe 'probe' 2>&1
  if ($LASTEXITCODE -ne 0 -or ($second -join '') -notmatch '^BLOCKED$') {
    throw ('GLOBAL_MUTEX_SECOND_PROCESS_NOT_BLOCKED:' + ($second -join ' '))
  }
  if ($owner.HasExited) { throw 'GLOBAL_MUTEX_OWNER_EXITED_BEFORE_PROBE' }
  Stop-Process -Id $owner.Id -Force
  Wait-Process -Id $owner.Id -Timeout 5
  $recovered = & $exe 'recover' 2>&1
  if ($LASTEXITCODE -ne 0 -or ($recovered -join '') -notmatch '^OWNER_RECOVERED
    throw ('GLOBAL_MUTEX_RESTART_RECOVERY_FAILED:' + ($recovered -join ' '))
  }
  Write-Output 'GLOBAL_MUTEX_CROSS_PROCESS_EXCLUSION_OK'
  Write-Output 'GLOBAL_MUTEX_ABANDONED_OWNER_RECOVERY_OK'
} finally {
  if ($owner -and -not $owner.HasExited) { Stop-Process -Id $owner.Id -Force -ErrorAction SilentlyContinue }
  try { Wait-Process -Id $owner.Id -Timeout 5 -ErrorAction SilentlyContinue } catch {}
  Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}
) {
    throw ('GLOBAL_MUTEX_RESTART_RECOVERY_FAILED:' + ($recovered -join ' '))
  }
  Write-Output 'GLOBAL_MUTEX_CROSS_PROCESS_EXCLUSION_OK'
  Write-Output 'GLOBAL_MUTEX_ABANDONED_OWNER_RECOVERY_OK'
} finally {
  if ($owner -and -not $owner.HasExited) { Stop-Process -Id $owner.Id -Force -ErrorAction SilentlyContinue }
  try { Wait-Process -Id $owner.Id -Timeout 5 -ErrorAction SilentlyContinue } catch {}
  Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}
