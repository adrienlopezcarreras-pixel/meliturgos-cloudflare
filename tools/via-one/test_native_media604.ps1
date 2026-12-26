# Native Studio604 acceptance with synthetic, silent inputs only.
# No main window, install, pairing, publish, or production project operation.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$Candidate,
    [Parameter(Mandatory=$true)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ExpectedSha,
    [Parameter(Mandatory=$true)][string]$WorkRoot,
    [Parameter(Mandatory=$true)][string]$FFmpeg,
    [Parameter(Mandatory=$true)][string]$FFprobe
)
$ErrorActionPreference='Stop'
function Check($condition,[string]$message){if(-not $condition){throw $message}}
function ExactLocal([string]$path,[string]$name){
    Check ([IO.Path]::IsPathRooted($path) -and !$path.StartsWith('\\') -and
        [IO.Path]::GetFileName($path) -ieq $name -and [IO.File]::Exists($path)) "Invalid local $name"
    [IO.Path]::GetFullPath($path)
}
$Candidate=[IO.Path]::GetFullPath($Candidate)
Check ([IO.File]::Exists($Candidate)) 'Candidate missing'
Check ((Get-FileHash -LiteralPath $Candidate -Algorithm SHA256).Hash -ieq $ExpectedSha) 'Candidate hash mismatch'
Check ((Get-AuthenticodeSignature -LiteralPath $Candidate).Status -eq 'Valid') 'Candidate Authenticode not valid'
$FFmpeg=ExactLocal $FFmpeg 'ffmpeg.exe'
$FFprobe=ExactLocal $FFprobe 'ffprobe.exe'
$WorkRoot=[IO.Path]::GetFullPath($WorkRoot)
Check (!$WorkRoot.StartsWith('\\') -and !(Test-Path -LiteralPath $WorkRoot)) 'Use a new private local test directory'
$null=New-Item -ItemType Directory -Path $WorkRoot
$video=[IO.Path]::Combine($WorkRoot,'silent-video.mp4')
$voice=[IO.Path]::Combine($WorkRoot,'silent-voice.wav')
& $FFmpeg -nostdin -hide_banner -loglevel error -n -f lavfi -i 'color=c=navy:s=320x240:r=10:d=1' -c:v libx264 -pix_fmt yuv420p $video
Check ($LASTEXITCODE -eq 0 -and [IO.File]::Exists($video)) 'Video fixture failed'
& $FFmpeg -nostdin -hide_banner -loglevel error -n -f lavfi -i 'anullsrc=r=44100:cl=mono' -t 1 -c:a pcm_s16le $voice
Check ($LASTEXITCODE -eq 0 -and [IO.File]::Exists($voice)) 'Silent audio fixture failed'
$hashes=@{video=(Get-FileHash -LiteralPath $video).Hash;voice=(Get-FileHash -LiteralPath $voice).Hash}
$asm=[Reflection.Assembly]::LoadFrom($Candidate)
$t=$asm.GetType('Studio604',$true)
$flags=[Reflection.BindingFlags]'Static,NonPublic,Public'
$execute=$t.GetMethod('Execute',$flags)
Check ($null -ne $execute) 'Native Execute missing'
# PowerShell 5.1 can wrap Join-Path / Get-Command results as PSObject.
# Explicitly pass underlying .NET strings to native reflection.
function Native([string]$action,[string]$program,[string]$src,[string]$track){
    $argv=[object[]]@($action.PSObject.BaseObject,$program.PSObject.BaseObject,
        $src.PSObject.BaseObject,$track.PSObject.BaseObject)
    $execute.Invoke($null,$argv)
}
$sorties=[IO.Path]::Combine([Environment]::GetFolderPath('Personal'),'VIA ONE','Sorties')
function ExistingDirs {
    if([IO.Directory]::Exists($sorties)){[IO.Directory]::GetDirectories($sorties)}
}
function Probe([string]$path){
    $raw=& $FFprobe -v error -show_entries stream=codec_type,codec_name,width,height,sample_rate,channels -show_entries format=duration -of json $path
    Check ($LASTEXITCODE -eq 0) 'ffprobe failed'
    ($raw | Out-String | ConvertFrom-Json)
}
function RunCase([string]$action,[string]$src,[string]$track,[string]$extension){
    $previous=@(ExistingDirs)
    $sw=[Diagnostics.Stopwatch]::StartNew()
    $out=[string](Native $action $FFmpeg $src $track)
    $sw.Stop()
    $dir=[IO.Path]::GetDirectoryName($out)
    Check ([IO.File]::Exists($out) -and [IO.Path]::GetFileName($out) -ceq "$action.$extension" -and
        [IO.Path]::GetDirectoryName($dir) -ieq $sorties -and $dir -notin $previous) 'Unexpected native output'
    $p=Probe $out
    $v=@($p.streams | Where-Object codec_type -eq 'video')
    $a=@($p.streams | Where-Object codec_type -eq 'audio')
    $duration=[double]::Parse([string]$p.format.duration,[Globalization.CultureInfo]::InvariantCulture)
    Check ($duration -ge 0.8 -and $duration -le 1.2) 'Unexpected duration'
    switch($action){
        'short' {Check ($v.Count -eq 1 -and $a.Count -eq 0 -and $v[0].codec_name -eq 'h264' -and $v[0].width -eq 720 -and $v[0].height -eq 1280) 'Short stream contract failed'}
        'audio' {Check ($v.Count -eq 0 -and $a.Count -eq 1 -and $a[0].codec_name -eq 'pcm_s16le' -and $a[0].sample_rate -eq '48000' -and $a[0].channels -eq 2) 'Audio stream contract failed'}
        'dub' {Check ($v.Count -eq 1 -and $a.Count -eq 1 -and $v[0].codec_name -eq 'h264' -and $a[0].codec_name -eq 'aac') 'Dub stream contract failed'}
    }
    # Preserve the exact native output in this isolated test directory.
    # Move only the verified newly-created file, never touch prior outputs.
    $hash=(Get-FileHash -LiteralPath $out).Hash
    $saved=[IO.Path]::Combine($WorkRoot,"$action.$extension")
    Check (!(Test-Path -LiteralPath $saved)) 'Test output exists'
    Move-Item -LiteralPath $out -Destination $saved
    Check ((Get-FileHash -LiteralPath $saved).Hash -eq $hash) 'Output readback mismatch'
    if(@([IO.Directory]::GetFileSystemEntries($dir)).Count -eq 0){[IO.Directory]::Delete($dir,$false)}
    [pscustomobject]@{action=$action;seconds=[math]::Round($sw.Elapsed.TotalSeconds,2);duration=$duration;streams=$p.streams;sha256=$hash;output=[IO.Path]::GetFileName($saved)}
}
$results=@( (RunCase 'short' $video '' 'mp4'),(RunCase 'audio' $voice '' 'wav'),(RunCase 'dub' $video $voice 'mp4') )
function Refuse([string]$name,[string]$action,[string]$program,[string]$src,[string]$track){
    $prior=@(ExistingDirs)
    $rejected=$false
    try { $null=Native $action $program $src $track }
    catch {
        $ex=$_.Exception
        while($null -ne $ex.InnerException){$ex=$ex.InnerException}
        if($ex -is [IO.IOException] -or $ex -is [IO.InvalidDataException]){$rejected=$true}else{throw}
    }
    Check ($rejected -and (($prior | Sort-Object) -join [char]0) -ceq ((@(ExistingDirs) | Sort-Object) -join [char]0)) "Expected refusal failed: $name"
    $name
}
$negative=@((Refuse 'wrong-format' 'short' $FFmpeg $voice ''),(Refuse 'wrong-program' 'short' $FFprobe $video ''),(Refuse 'wrong-voice-format' 'dub' $FFmpeg $video $video))
Check ((Get-FileHash -LiteralPath $video).Hash -eq $hashes.video -and (Get-FileHash -LiteralPath $voice).Hash -eq $hashes.voice) 'Fixture changed'
$proof=[pscustomobject]@{candidate_sha256=$ExpectedSha.ToLowerInvariant();native_method='Studio604.Execute';results=$results;refused=$negative;source_unchanged=$true;main_started=$false;installed=$false;physical_ui_qualified=$false;release_approved=$false}
$json=$proof | ConvertTo-Json -Depth 7
[IO.File]::WriteAllText([IO.Path]::Combine($WorkRoot,'media-proof.json'),$json,[Text.UTF8Encoding]::new($false))
$json
