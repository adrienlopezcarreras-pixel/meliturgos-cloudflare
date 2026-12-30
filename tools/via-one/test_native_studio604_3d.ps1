# Native Studio604 Blender/Godot proof with disposable synthetic inputs.
# No main window, installation, real game/project launch or release approval.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$Candidate,
    [Parameter(Mandatory=$true)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ExpectedSha,
    [Parameter(Mandatory=$true)][string]$WorkRoot,
    [Parameter(Mandatory=$true)][string]$Blender,
    [Parameter(Mandatory=$true)][string]$Godot
)
$ErrorActionPreference='Stop'
function Check($condition,[string]$message){if(-not $condition){throw $message}}
function LocalExe([string]$path,[string]$pattern){
    Check ([IO.Path]::IsPathRooted($path) -and !$path.StartsWith('\\') -and
        [IO.Path]::GetFileName($path) -match $pattern -and [IO.File]::Exists($path)) 'Invalid local tool'
    [IO.Path]::GetFullPath($path)
}
$Candidate=[IO.Path]::GetFullPath($Candidate)
Check ([IO.File]::Exists($Candidate)) 'Candidate missing'
Check ((Get-FileHash -LiteralPath $Candidate -Algorithm SHA256).Hash -ieq $ExpectedSha) 'Candidate hash mismatch'
Check ((Get-AuthenticodeSignature -LiteralPath $Candidate).Status -eq 'Valid') 'Candidate Authenticode not valid'
$Blender=LocalExe $Blender '^blender\.exe$'
$Godot=LocalExe $Godot '^godot.*\.exe$'
$WorkRoot=[IO.Path]::GetFullPath($WorkRoot)
Check (!$WorkRoot.StartsWith('\\') -and !(Test-Path -LiteralPath $WorkRoot)) 'Use a new private local test directory'
$null=New-Item -ItemType Directory -Path $WorkRoot
$utf8=[Text.UTF8Encoding]::new($false)
$blend=[IO.Path]::Combine($WorkRoot,'fixture.blend')
$fixtureScript=[IO.Path]::Combine($WorkRoot,'create-fixture.py')
[IO.File]::WriteAllText($fixtureScript,@'
import bpy, sys
assert bpy.context.scene.camera is not None
bpy.ops.wm.save_as_mainfile(filepath=sys.argv[-1])
'@,$utf8)
& $Blender --background --factory-startup --disable-autoexec --python-exit-code 1 --python $fixtureScript -- $blend
Check ($LASTEXITCODE -eq 0 -and [IO.File]::Exists($blend)) 'Blender fixture failed'
$project=[IO.Path]::Combine($WorkRoot,'project.godot')
$scene=[IO.Path]::Combine($WorkRoot,'main.tscn')
[IO.File]::WriteAllText($project,@'
config_version=5
[application]
config/name="VIA Synthetic Fixture"
run/main_scene="res://main.tscn"
'@,$utf8)
[IO.File]::WriteAllText($scene,"[gd_scene format=3]`n[node name=`"Fixture`" type=`"Node`"]`n",$utf8)
$inputHashes=@{blend=(Get-FileHash -LiteralPath $blend).Hash;project=(Get-FileHash -LiteralPath $project).Hash;scene=(Get-FileHash -LiteralPath $scene).Hash}
Add-Type -AssemblyName System.Drawing
$asm=[Reflection.Assembly]::LoadFrom($Candidate)
$t=$asm.GetType('Studio604',$true)
$execute=$t.GetMethod('Execute',[Reflection.BindingFlags]'Static,NonPublic,Public')
Check ($null -ne $execute) 'Native Execute missing'
function Native([string]$action,[string]$program,[string]$src){
    $execute.Invoke($null,[object[]]@($action.PSObject.BaseObject,$program.PSObject.BaseObject,$src.PSObject.BaseObject,''))
}
$sorties=[IO.Path]::Combine([Environment]::GetFolderPath('Personal'),'VIA ONE','Sorties')
function ExistingDirs {if([IO.Directory]::Exists($sorties)){[IO.Directory]::GetDirectories($sorties)}}
function ImageInfo([string]$path){
    $im=[Drawing.Bitmap]::new($path)
    try{
        $colors=@{}
        foreach($x in @(0,[int]($im.Width/4),[int]($im.Width/2),[int]($im.Width*3/4),($im.Width-1))){
            foreach($y in @(0,[int]($im.Height/4),[int]($im.Height/2),[int]($im.Height*3/4),($im.Height-1))){
                $colors[$im.GetPixel($x,$y).ToArgb()]=$true
            }
        }
        [pscustomobject]@{width=$im.Width;height=$im.Height;sampled_colors=$colors.Count}
    }finally{$im.Dispose()}
}
function RunCase([string]$action,[string]$program,[string]$src,[string]$ext){
    $previous=@(ExistingDirs)
    $sw=[Diagnostics.Stopwatch]::StartNew()
    $out=[string](Native $action $program $src)
    $sw.Stop()
    $dir=[IO.Path]::GetDirectoryName($out)
    Check ([IO.File]::Exists($out) -and [IO.Path]::GetFileName($out) -ceq "$action.$ext" -and
        [IO.Path]::GetDirectoryName($dir) -ieq $sorties -and $dir -notin $previous) 'Unexpected native output'
    $info=$null
    if($ext -eq 'png'){
        $info=ImageInfo $out
        if($action -eq 'blender'){
            Check ($info.width -eq 960 -and $info.height -eq 540 -and $info.sampled_colors -gt 1) 'Blender preview contract'
        }else{
            Check ($info.width -eq 512 -and $info.height -eq 288 -and $info.sampled_colors -gt 1) 'Godot resize contract'
        }
    }else{
        $lines=[IO.File]::ReadAllLines($out)
        Check ($lines.Count -eq 3 -and $lines[0] -match '^4\.' -and $lines[1] -ceq 'VIA Synthetic Fixture' -and $lines[2] -ceq 'res://main.tscn') 'Godot project inspection contract'
        $info=[pscustomobject]@{version=$lines[0];project=$lines[1];main_scene=$lines[2]}
    }
    # Preserve only this newly-generated directory, including native scripts.
    $hash=(Get-FileHash -LiteralPath $out).Hash
    $savedDir=[IO.Path]::Combine($WorkRoot,"native-$action")
    Check (!(Test-Path -LiteralPath $savedDir)) 'Test output exists'
    Move-Item -LiteralPath $dir -Destination $savedDir
    $saved=[IO.Path]::Combine($savedDir,"$action.$ext")
    Check ((Get-FileHash -LiteralPath $saved).Hash -eq $hash) 'Output readback mismatch'
    [pscustomobject]@{action=$action;seconds=[math]::Round($sw.Elapsed.TotalSeconds,2);info=$info;sha256=$hash;output=$saved}
}
$render=RunCase 'blender' $Blender $blend 'png'
$renderHash=(Get-FileHash -LiteralPath $render.output).Hash
$resize=RunCase 'godot' $Godot $render.output 'png'
$inspect=RunCase 'inspect' $Godot $project 'txt'
function Refuse([string]$name,[string]$action,[string]$program,[string]$src){
    $before=@(ExistingDirs);$rejected=$false
    try{$null=Native $action $program $src}
    catch{
        $ex=$_.Exception
        while($null -ne $ex.InnerException){$ex=$ex.InnerException}
        if($ex -is [IO.IOException] -or $ex -is [IO.InvalidDataException]){$rejected=$true}else{throw}
    }
    Check ($rejected -and (($before|Sort-Object)-join [char]0) -ceq ((@(ExistingDirs)|Sort-Object)-join [char]0)) "Expected refusal failed: $name"
    $name
}
$negative=@((Refuse 'wrong-blend-format' 'blender' $Blender $project),(Refuse 'wrong-godot-format' 'godot' $Godot $blend),(Refuse 'wrong-program' 'inspect' $Blender $project))
Check ((Get-FileHash -LiteralPath $blend).Hash -eq $inputHashes.blend -and
    (Get-FileHash -LiteralPath $project).Hash -eq $inputHashes.project -and
    (Get-FileHash -LiteralPath $scene).Hash -eq $inputHashes.scene -and
    (Get-FileHash -LiteralPath $render.output).Hash -eq $renderHash) 'Fixture changed'
$proof=[pscustomobject]@{candidate_sha256=$ExpectedSha.ToLowerInvariant();native_method='Studio604.Execute';results=@($render,$resize,$inspect);refused=$negative;source_unchanged=$true;main_started=$false;installed=$false;game_executed=$false;physical_ui_qualified=$false;release_approved=$false}
$json=$proof|ConvertTo-Json -Depth 7
[IO.File]::WriteAllText([IO.Path]::Combine($WorkRoot,'studio-proof.json'),$json,$utf8)
$json
