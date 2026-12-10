[CmdletBinding()]
param([switch]$FixtureOnly)
$ErrorActionPreference='Stop'

# Local owner-facing shortcut utility. No silent mode, no permission changes,
# no launch, no network, no elevation, no replacement of existing shortcuts.
function Assert-LocalDirectory([IO.DirectoryInfo]$Directory) {
    $part=$Directory
    while ($null -ne $part) {
        if (-not $part.Exists -or ($part.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'PORTABLE_DIRECTORY_NOT_ELIGIBLE'
        }
        $part=$part.Parent
    }
}
function Get-LocalPortablePath([string]$Path) {
    if ([string]::IsNullOrWhiteSpace($Path) -or $Path -notmatch '^[A-Za-z]:\\[^:]+$') {
        throw 'PORTABLE_LOCAL_PATH_REQUIRED'
    }
    $full=[IO.Path]::GetFullPath($Path)
    if ([IO.Path]::GetExtension($full) -ine '.exe') { throw 'PORTABLE_EXE_REQUIRED' }
    $root=[IO.Path]::GetPathRoot($full)
    if ([IO.DriveInfo]::new($root).DriveType -ne [IO.DriveType]::Fixed) { throw 'PORTABLE_FIXED_DRIVE_REQUIRED' }
    $windows=[IO.Path]::GetFullPath($env:WINDIR).TrimEnd([char]92)+[char]92
    if ($full.StartsWith($windows,[StringComparison]::OrdinalIgnoreCase)) { throw 'PORTABLE_SYSTEM_PATH_REJECTED' }
    $leaf=[IO.Path]::GetFileNameWithoutExtension($full)
    if ($leaf -in @('powershell','pwsh','cmd','wscript','cscript','mshta','rundll32','regsvr32','mmc','WindowsTerminal','OpenConsole','regedit','taskmgr','msiexec','runas','MEL-Companion','MEL-Computer-Companion')) {
        throw 'PORTABLE_SENSITIVE_TARGET_REJECTED'
    }
    $file=[IO.FileInfo]::new($full)
    if (-not $file.Exists -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'PORTABLE_FILE_NOT_ELIGIBLE' }
    Assert-LocalDirectory $file.Directory
    return $full
}
function Get-ShortcutDestination([string]$Programs,[string]$Target) {
    $name=[IO.Path]::GetFileNameWithoutExtension($Target)
    if ($name.Length -gt 100 -or $name -match '[\p{Cc}\p{Cf}]' -or
        $name.EndsWith('.') -or $name.EndsWith(' ')) { throw 'PORTABLE_NAME_NOT_ELIGIBLE' }
    return (Join-Path $Programs ($name+'.lnk'))
}
function Assert-Rejected([scriptblock]$Operation,[string]$Expected) {
    try { & $Operation | Out-Null } catch {
        if ($_.Exception.Message -eq $Expected) { return }
        throw
    }
    throw "PORTABLE_FIXTURE_UNEXPECTED_ACCEPT:$Expected"
}
if ($FixtureOnly) {
    $root=Join-Path ([IO.Path]::GetTempPath()) ('mel-portable-registration-fixture-'+[guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory($root)
    try {
        $exe=Join-Path $root 'VIA Fixture.exe'
        [IO.File]::WriteAllBytes($exe,[byte[]]@(0))
        if ((Get-LocalPortablePath $exe) -cne $exe) { throw 'PORTABLE_FIXTURE_PATH_MISMATCH' }
        if ((Get-ShortcutDestination $root $exe) -cne (Join-Path $root 'VIA Fixture.lnk')) { throw 'PORTABLE_FIXTURE_DESTINATION_MISMATCH' }
        Assert-Rejected { Get-LocalPortablePath ($exe+':stream.exe') } 'PORTABLE_LOCAL_PATH_REQUIRED'
        Assert-Rejected { Get-LocalPortablePath 'relative.exe' } 'PORTABLE_LOCAL_PATH_REQUIRED'
        Assert-Rejected { Get-LocalPortablePath '\\server\share\app.exe' } 'PORTABLE_LOCAL_PATH_REQUIRED'
        Assert-Rejected { Get-LocalPortablePath (Join-Path $root 'missing.exe') } 'PORTABLE_FILE_NOT_ELIGIBLE'
        Assert-Rejected { Get-LocalPortablePath (Join-Path $root 'pwsh.exe') } 'PORTABLE_SENSITIVE_TARGET_REJECTED'
        if (@(Get-ChildItem -LiteralPath $root -Filter '*.lnk').Count -ne 0) { throw 'PORTABLE_FIXTURE_WROTE_SHORTCUT' }
        Write-Output 'COMPANION_PORTABLE_REGISTRATION_FIXTURE_OK'
    } finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    return
}

if (-not [Environment]::UserInteractive -or [Threading.Thread]::CurrentThread.ApartmentState -ne [Threading.ApartmentState]::STA) {
    throw 'PORTABLE_INTERACTIVE_STA_REQUIRED'
}
Add-Type -AssemblyName System.Windows.Forms
$dialog=New-Object Windows.Forms.OpenFileDialog
try {
    $dialog.Title='Choisir une application portable a inscrire au menu Demarrer'
    $dialog.Filter='Applications Windows (*.exe)|*.exe'
    $dialog.CheckFileExists=$true
    $dialog.Multiselect=$false
    $dialog.RestoreDirectory=$true
    if ($dialog.ShowDialog() -ne [Windows.Forms.DialogResult]::OK) { return }
    $target=Get-LocalPortablePath $dialog.FileName
} finally { $dialog.Dispose() }

$programs=[Environment]::GetFolderPath([Environment+SpecialFolder]::Programs)
if ([string]::IsNullOrWhiteSpace($programs)) { throw 'PORTABLE_START_MENU_UNAVAILABLE' }
$programs=[IO.Path]::GetFullPath($programs)
if ($programs -notmatch '^[A-Za-z]:\\[^:]+$' -or
    [IO.DriveInfo]::new([IO.Path]::GetPathRoot($programs)).DriveType -ne [IO.DriveType]::Fixed) {
    throw 'PORTABLE_START_MENU_NOT_LOCAL'
}
Assert-LocalDirectory ([IO.DirectoryInfo]::new($programs))
$destination=Get-ShortcutDestination $programs $target
if (Test-Path -LiteralPath $destination) { throw 'PORTABLE_SHORTCUT_ALREADY_EXISTS' }
$question=@('Ajouter uniquement ce raccourci au menu Demarrer ?','',$target,'','Aucun programme ne sera lance. Les autorisations COMPANION ne seront pas modifiees. Si le pilotage general du catalogue est deja autorise, cette application peut devenir eligible.') -join ([Environment]::NewLine)
if ([Windows.Forms.MessageBox]::Show($question,'Inscription locale d une application',
    [Windows.Forms.MessageBoxButtons]::YesNo,[Windows.Forms.MessageBoxIcon]::Question,
    [Windows.Forms.MessageBoxDefaultButton]::Button2) -ne [Windows.Forms.DialogResult]::Yes) { return }
if ((Get-LocalPortablePath $target) -cne $target) { throw 'PORTABLE_TARGET_CHANGED' }
Assert-LocalDirectory ([IO.DirectoryInfo]::new($programs))
$temp=Join-Path $programs ('.mel-shortcut-'+[guid]::NewGuid().ToString('N')+'.lnk')
$shell=$null
$link=$null
try {
    $shell=New-Object -ComObject WScript.Shell
    $link=$shell.CreateShortcut($temp)
    $link.TargetPath=$target
    $link.Arguments=''
    $link.WorkingDirectory=[IO.Path]::GetDirectoryName($target)
    $link.Description='Raccourci local choisi par le proprietaire'
    $link.Save()
    if ([Runtime.InteropServices.Marshal]::IsComObject($link)) {
        [void][Runtime.InteropServices.Marshal]::ReleaseComObject($link)
    }
    $link=$null
    [IO.File]::Move($temp,$destination)
    Write-Output 'COMPANION_PORTABLE_SHORTCUT_CREATED'
} finally {
    foreach ($object in @($link,$shell)) {
        if ($null -ne $object -and [Runtime.InteropServices.Marshal]::IsComObject($object)) {
            [void][Runtime.InteropServices.Marshal]::ReleaseComObject($object)
        }
    }
    if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
}
