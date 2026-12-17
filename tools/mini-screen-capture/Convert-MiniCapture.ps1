param([Parameter(Mandatory=$true)][string]$InputFile,[Parameter(Mandatory=$true)][string]$OutputFile,[Parameter(Mandatory=$true)][ValidateRange(1,1024)][int]$Width,[Parameter(Mandatory=$true)][ValidateRange(1,1024)][int]$Height,[switch]$BigEndian)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
$b=[IO.File]::ReadAllBytes($InputFile)
if($b.Length -ne (2*$Width*$Height)){throw 'Invalid RGB565 frame length'}
$img=New-Object System.Drawing.Bitmap($Width,$Height)
try { for($y=0;$y -lt $Height;$y++){for($x=0;$x -lt $Width;$x++){ $i=2*($y*$Width+$x); if($BigEndian){$v=([int]$b[$i] -shl 8) -bor $b[$i+1]}else{$v=([int]$b[$i+1] -shl 8) -bor $b[$i]}; $r=($v -shr 11) -band 31; $g=($v -shr 5) -band 63; $bl=$v -band 31; $img.SetPixel($x,$y,[Drawing.Color]::FromArgb(($r -shl 3) -bor ($r -shr 2),($g -shl 2) -bor ($g -shr 4),($bl -shl 3) -bor ($bl -shr 2))) }}; $img.Save($OutputFile,[Drawing.Imaging.ImageFormat]::Png) } finally {$img.Dispose()}
