param([Parameter(Mandatory=$true)][string]$Log,[Parameter(Mandatory=$true)][string]$Output)
$ErrorActionPreference='Stop'
$buf=$null; $pos=0; $done=$false
foreach($line in Get-Content -LiteralPath $Log){
 if($line -match '^MELCAP BEGIN (\d+) (\d+) (\d+)$'){
  $w=[int]$Matches[1]; $h=[int]$Matches[2]; $n=[int]$Matches[3]; if($w -lt 1 -or $h -lt 1 -or $w -gt 1024 -or $h -gt 1024 -or $n -ne 2*$w*$h){throw 'Invalid dimensions'}; $buf=New-Object byte[] $n; $pos=0; $done=$false
 } elseif($null -ne $buf -and $line -match '^MELCAP DATA (\d+) ([0-9a-fA-F]+)$'){
  $offset=[int]$Matches[1]; $hex=$Matches[2]; if($offset -ne $pos -or $hex.Length%2 -ne 0 -or $hex.Length -gt 64 -or $pos+$hex.Length/2 -gt $n){throw 'Invalid chunk'}; for($i=0;$i -lt $hex.Length;$i+=2){$buf[$pos]=[Convert]::ToByte($hex.Substring($i,2),16);$pos++}
 } elseif($null -ne $buf -and $line -match '^MELCAP END (\d+)$'){
  if([int]$Matches[1] -ne $n -or $pos -ne $n){throw 'Incomplete capture'}; $done=$true; break
 }
}
if(!$done){throw 'No complete capture'}
[IO.File]::WriteAllBytes($Output,$buf); Write-Output "CAPTURE $w $h $n"