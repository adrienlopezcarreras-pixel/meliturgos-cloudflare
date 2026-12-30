# Owner-operated local review signature, only for the exact clean private CI build.
# Does not install, execute or approve VIA, change protection or export credentials.
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$root=Join-Path $env:LOCALAPPDATA 'VIA-PrivateReview\6.0.13-51863522267\via-green-ci-51961050162-local-sign-r1'
$expected='a811245ded053e585f4ceff08bc08f91bb1681d3ac2b56e68547b8ba41a70703'
$xpi='4c70b0f123d55ae40f9df990bccb59d78b15bcd4717a0a6da8d4aff2c761e4b4'
$thumb='65137AB5DD46893F01B4995DA97B0443AB442849'
function Sha($p){(Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant()}
function AssertDefender {
    $mp=Get-MpComputerStatus
    if(!$mp.RealTimeProtectionEnabled -or !$mp.OnAccessProtectionEnabled -or !$mp.AntivirusEnabled){throw 'DEFENDER_NOT_ACTIVE'}
}
AssertDefender
# Collision is intentional: the queued Companion operation must not sign twice.
if(Test-Path -LiteralPath $root){throw 'OUTPUT_EXISTS: inspect the existing Companion operation; do not overwrite'}
New-Item -ItemType Directory -Path $root -ErrorAction Stop | Out-Null
& gh run download 51961050162 --repo adrienlopezcarreras-pixel/gamedev-private-builds --name VIA-6.0.13-SIGNED-ENGINE-UNSIGNED-HOST-REVIEW --dir $root
if($LASTEXITCODE -ne 0){throw 'ARTIFACT_DOWNLOAD_FAILED'}
$zip=Join-Path $root 'unsigned-review.zip'
if((Sha $zip) -cne '5f8c95ebf55baee2f361d62bd2ed1df93f29e8bedf066822f79a110fe3d607f3'){throw 'ARCHIVE_HASH_MISMATCH'}
Add-Type -AssemblyName System.IO.Compression.FileSystem
$z=[IO.Compression.ZipFile]::OpenRead($zip)
try{if($z.Entries.Count -ne 1 -or $z.Entries[0].FullName -cne 'VIA-6.0.13-signed-engine-unsigned-host.exe'){throw 'ARCHIVE_CONTENT_MISMATCH'}}finally{$z.Dispose()}
[IO.Compression.ZipFile]::ExtractToDirectory($zip,(Join-Path $root 'unsigned'))
$src=Join-Path $root 'unsigned\VIA-6.0.13-signed-engine-unsigned-host.exe'
if((Sha $src) -cne $expected -or (Get-AuthenticodeSignature -LiteralPath $src).Status -ne 'NotSigned'){throw 'UNSIGNED_HOST_MISMATCH'}
$cert=Get-Item -LiteralPath "Cert:\CurrentUser\My\$thumb"
if(!$cert.HasPrivateKey -or $cert.NotBefore -gt (Get-Date) -or $cert.NotAfter -le (Get-Date) -or $cert.EnhancedKeyUsageList.ObjectId -notcontains '1.3.6.1.5.5.7.3.3'){throw 'CERT_NOT_VALID_FOR_SIGNING'}
$dest=Join-Path $root 'VIA-6.0.13-Green-4.2.4-local-signed-review.exe'
Copy-Item -LiteralPath $src -Destination $dest
if((Sha $dest) -cne $expected){throw 'COPY_MISMATCH'}
$s=Set-AuthenticodeSignature -LiteralPath $dest -Certificate $cert -HashAlgorithm SHA256
$v=Get-AuthenticodeSignature -LiteralPath $dest
if($s.Status -ne 'Valid' -or $v.Status -ne 'Valid' -or $v.SignerCertificate.Thumbprint -cne $thumb){throw 'HOST_SIGNATURE_NOT_VALID'}
$h=Sha $dest
$scan=Get-ChildItem (Join-Path $env:ProgramData 'Microsoft\Windows Defender\Platform') -Directory | Sort-Object Name -Descending | ForEach-Object {Join-Path $_.FullName 'MpCmdRun.exe'} | Where-Object {Test-Path -LiteralPath $_ -PathType Leaf} | Select-Object -First 1
if(!$scan){throw 'DEFENDER_SCANNER_MISSING'}
$v=Get-AuthenticodeSignature -LiteralPath $scan
if($v.Status -ne 'Valid' -or $v.SignerCertificate.Subject -notmatch 'Microsoft'){throw 'DEFENDER_SCANNER_NOT_VERIFIED'}
& $scan -Scan -ScanType 3 -File $dest
if($LASTEXITCODE -ne 0){throw 'DEFENDER_SCAN_FAILED'}
AssertDefender
if((Sha $dest) -cne $h -or (Sha $src) -cne $expected){throw 'FILE_CHANGED'}
$proof=[ordered]@{source_ci_run=51961050162;unsigned_sha256=$expected;signed_sha256=$h;signature='Valid';signer=$thumb;xpi_sha256=$xpi;local_review_only=$true;release_approved=$false;installed=$false;executed=$false;local_defender_scan='Clean'}
$proof|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $root 'local-authenticode-review-receipt.json') -Encoding UTF8
$proof|ConvertTo-Json
Write-Host 'VIA_LOCAL_REVIEW_SIGNED_AND_SCANNED - do not launch until end-to-end verification'
