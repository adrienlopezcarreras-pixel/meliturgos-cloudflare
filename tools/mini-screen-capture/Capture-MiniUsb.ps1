param([string]$Port='COM3',[int]$TimeoutSeconds=45,[switch]$BigEndian)
$ErrorActionPreference='Stop'
$root=$PSScriptRoot; $stamp=Get-Date -Format yyyyMMdd-HHmmss-fff; $log=Join-Path $root "$stamp.log"; $raw=Join-Path $root "$stamp.raw"; $png=Join-Path $root "$stamp.png"
$p=New-Object IO.Ports.SerialPort($Port,115200); $p.ReadTimeout=500; $p.DtrEnable=$false; $p.RtsEnable=$false; $writer=$null; $ended=$false
try{$p.Open(); $writer=New-Object IO.StreamWriter($log); $clock=[Diagnostics.Stopwatch]::StartNew(); while($clock.Elapsed.TotalSeconds -lt $TimeoutSeconds){try{$line=$p.ReadLine().TrimEnd("`r"); if($line -match '^MELCAP (BEGIN|DATA|END) '){$writer.WriteLine($line); if($line -match '^MELCAP END '){$ended=$true;break}}}catch [TimeoutException]{}}}finally{if($writer){$writer.Dispose()};$p.Dispose()}
if(!$ended){throw 'Capture timeout'}
$result=& "$root\Receive-MiniCapture.ps1" -Log $log -Output $raw
if($result -notmatch '^CAPTURE (\d+) (\d+) (\d+)$'){throw 'Invalid receiver result'}
& "$root\Convert-MiniCapture.ps1" -InputFile $raw -OutputFile $png -Width ([int]$Matches[1]) -Height ([int]$Matches[2]) -BigEndian:$BigEndian
Get-Item $png | Select-Object FullName,Length