param([string]$Source = (Join-Path $PSScriptRoot '..\scripts\windows\scan-release-defender.ps1'),
      [string]$ReviewSource = (Join-Path $PSScriptRoot '..\scripts\windows\qualify-defender-review-package.ps1'))
$ErrorActionPreference = 'Stop'
# Extract functions from the exact scanner source; never execute the top-level
# Defender scan/update. Only the event provider is replaced in this fixture.
$tokens = $null; $errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path -LiteralPath $Source).Path,[ref]$tokens,[ref]$errors)
if ($errors.Count -ne 0) { throw ('DEFENDER_PARSE_FAILED ' + ($errors -join ';')) }
foreach ($name in @('Get-FileInventory','Assert-ArchiveMatchesStage','Get-EventDataMap','Test-ExcludedPath','Assert-NoReleaseExtensionExclusion','Test-DefenderScanResource','Find-DefenderScanStart','Invoke-VerifiedDefenderScan')) {
    $function = $ast.FindAll({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq $name},$false)
    if (@($function).Count -ne 1) { throw "DEFENDER_FUNCTION_MISSING:$name" }
    . ([scriptblock]::Create($function[0].Extent.Text))
}
$script:passCount = 0
function Check($condition, [string]$label) {
    if (-not $condition) { throw "FAIL:$label" }
    $script:passCount++
    Write-Output "PASS:$label"
}
function Expect-Failure([scriptblock]$Block,[string]$Expected) {
    $failure = $null
    try { $null = & $Block } catch { $failure = $_.Exception.Message }
    Check ($null -ne $failure -and $failure.Contains($Expected)) $Expected
}
function Event([int]$Id,[long]$RecordId,[datetime]$Time,[string]$ScanId,[string]$Resource) {
    $event = [pscustomobject]@{ Id=$Id; RecordId=$RecordId; TimeCreated=$Time; ScanId=$ScanId; Resource=$Resource }
    $event | Add-Member -MemberType ScriptMethod -Name ToXml -Value {
        '<Event><EventData><Data Name="Scan ID">' + [Security.SecurityElement]::Escape($this.ScanId) +
        '</Data><Data Name="Scan Resources">' + [Security.SecurityElement]::Escape($this.Resource) + '</Data></EventData></Event>'
    }
    return $event
}
$target = 'C:\lab\stage'
$zip = 'C:\lab\package.zip'
Check (Test-DefenderScanResource 'folder:_C:\LAB\stage\' $target $true) 'folder exact canonical'
Check (Test-DefenderScanResource 'file: C:\lab\package.zip' $zip $false) 'file exact'
Check (-not (Test-DefenderScanResource 'folder:_C:\lab\stage-other' $target $true)) 'sibling refused'
Check (-not (Test-DefenderScanResource 'folder:_C:\lab' $target $true)) 'ancestor refused'
Check (-not (Test-DefenderScanResource 'folder:_C:\lab\stage\child' $target $true)) 'child refused'
Check (-not (Test-DefenderScanResource 'file:_C:\lab\stage' $target $true)) 'resource type refused'
Check (-not (Test-DefenderScanResource 'folder:_C:\lab\stage;folder:_C:\other' $target $true)) 'multi-target refused'
Check (-not (Test-DefenderScanResource '' $target $true)) 'absent refused'
$time = [DateTime]::Now
$foreignId = '{11111111-1111-1111-1111-111111111111}'
$targetId = '{22222222-2222-2222-2222-222222222222}'
$foreign = Event 1000 10 $time $foreignId 'folder:_C:\other'
$mine = Event 1000 11 $time $targetId 'folder:_C:\lab\stage'
Check ((Find-DefenderScanStart @($foreign,$mine) $time $target $true).scan_id -ceq $targetId) 'concurrent foreign scan not selected'
Check ($null -eq (Find-DefenderScanStart @($foreign) $time $target $true)) 'foreign only not proven'
Check ($null -eq (Find-DefenderScanStart @($mine) ($time.AddSeconds(1)) $target $true)) 'stale event refused'
Expect-Failure { Find-DefenderScanStart @($mine,(Event 1000 12 $time $foreignId 'folder:_C:\lab\stage')) $time $target $true } 'WINDOWS_DEFENDER_TARGET_SCAN_AMBIGUOUS'
Expect-Failure { Find-DefenderScanStart @((Event 1000 12 $time 'invalid' 'folder:_C:\lab\stage')) $time $target $true } 'WINDOWS_DEFENDER_TARGET_SCAN_ID_INVALID'
# Real execution of the polling function with a stub for its three OS inputs.
# No Microsoft Defender cmdlet runs in this test, even when installed.
function Start-MpScan { param($ScanType,$ScanPath,$ErrorAction) $script:started = [DateTime]::Now }
function Get-DefenderScanEvents {
    param([datetime]$StartTime)
    $resource = 'file:_' + $script:fixturePath
    $t = $script:started
    $events = @((Event 1000 10 $t $foreignId 'file:_C:\other.zip'),
                (Event 1001 11 $t $foreignId ''),
                (Event 1000 12 $t $targetId $resource),
                (Event 1001 9 ($t.AddSeconds(-1)) $targetId ''),
                (Event 1001 13 $t $targetId ''))
    if ($script:mode -eq 'cancel') { $events += Event 1002 14 $t $targetId '' }
    if ($script:mode -eq 'duplicate') { $events += Event 1001 14 $t $targetId '' }
    return $events
}
$scanTimeoutMinutes = 1
$script:fixturePath = $zip # no real filesystem effect; Test-Path false = file
$script:mode = 'success'
$receipt = Invoke-VerifiedDefenderScan $zip 'test-package'
Check ($receipt.scan_id -ceq $targetId -and $receipt.start_record_id -eq 12 -and $receipt.completion_record_id -eq 13) 'full polling selects exact start and fresh matching completion'
$script:mode = 'cancel'
Expect-Failure { Invoke-VerifiedDefenderScan $zip 'test-package' } 'WINDOWS_DEFENDER_SCAN_CANCELLED'
$script:mode = 'duplicate'
Expect-Failure { Invoke-VerifiedDefenderScan $zip 'test-package' } 'WINDOWS_DEFENDER_TARGET_SCAN_COMPLETION_AMBIGUOUS'
# Test the new volume selection against the actual scanner exclusion predicate.
# Neither AST extraction nor these pure path checks touches disks or Defender.
$tokens = $null; $errors = $null
$reviewAst = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path -LiteralPath $ReviewSource).Path,[ref]$tokens,[ref]$errors)
if ($errors.Count -ne 0) { throw 'DEFENDER_REVIEW_SCRIPT_PARSE_FAILED' }
$select = $reviewAst.FindAll({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Select-DefenderReviewRoot'},$false)
if (@($select).Count -ne 1) { throw 'DEFENDER_REVIEW_SELECTION_FUNCTION_MISSING' }
. ([scriptblock]::Create($select[0].Extent.Text))
$suffix = '0123456789abcdef0123456789abcdef'
Check ((Select-DefenderReviewRoot @('C:\','D:\') @('C:\','D:\a') $suffix) -ceq ('D:\mel-defender-review-' + $suffix)) 'whole C excluded, D outside excluded workspace selected'
Check ((Select-DefenderReviewRoot @('C:\','D:\') @('C:\mel-defender-review-other') $suffix) -ceq ('C:\mel-defender-review-' + $suffix)) 'nonintersecting sibling allowed'
Expect-Failure { Select-DefenderReviewRoot @('C:\','D:\') @('C:\','D:\') $suffix } 'DEFENDER_REVIEW_NO_NONEXCLUDED_FIXED_VOLUME'
Expect-Failure { Select-DefenderReviewRoot @('C:\','D:\') @('C:\*') $suffix } 'WINDOWS_DEFENDER_AMBIGUOUS_PATH_EXCLUSION'

# Context restrictions are deliberately ignored, not interpreted as permission
# to scan an otherwise excluded path. Only an unambiguous base is normalized.
Check (Test-ExcludedPath 'C:\stage\inner' @('C:\stage\:{ScanTrigger:OnAccess}')) 'contextual ancestor remains excluded on demand'
Check (Test-ExcludedPath 'C:\stage' @('C:\stage\child.exe\:{PathType:file,Process:"C:\Program Files*\tool.exe"}')) 'contextual descendant remains excluded regardless of process wildcard'
Check (-not (Test-ExcludedPath 'C:\stage' @('C:\sibling\:{ScanType:quick}'))) 'disjoint absolute contextual base does not block candidate'
Check (Test-ExcludedPath 'C:\stage' @('C:\:{ScanType:full}')) 'contextual drive root remains excluded'
Check ((Select-DefenderReviewRoot @('C:\','D:\') @('C:\:{ScanType:quick}') $suffix) -ceq ('D:\mel-defender-review-' + $suffix)) 'whole contextual volume blocked conservatively'
Expect-Failure { Test-ExcludedPath 'C:\stage' @('C:\*\:{ScanTrigger:OnAccess}') } 'WINDOWS_DEFENDER_AMBIGUOUS_PATH_EXCLUSION'
Expect-Failure { Test-ExcludedPath 'C:\stage' @('C:\other\:{ScanTrigger:OnAccess') } 'WINDOWS_DEFENDER_UNINTERPRETABLE_PATH_EXCLUSION'
Expect-Failure { Test-ExcludedPath 'C:\stage' @('relative\folder') } 'WINDOWS_DEFENDER_UNINTERPRETABLE_PATH_EXCLUSION'
Expect-Failure { Test-ExcludedPath 'C:\stage' @('\\server\share') } 'WINDOWS_DEFENDER_UNINTERPRETABLE_PATH_EXCLUSION'
Expect-Failure { Test-ExcludedPath 'C:\stage' @('%MEL_DEFINITELY_UNSET_QUALIFICATION_VAR%\folder') } 'WINDOWS_DEFENDER_UNINTERPRETABLE_PATH_EXCLUSION'
Expect-Failure { Test-ExcludedPath 'C:\stage' @('C:\other:stream') } 'WINDOWS_DEFENDER_UNINTERPRETABLE_PATH_EXCLUSION'

# Use representative names from the actual flat release inventory. The
# archive and all staged extensions must be protected, even non-executables.
$extensionInventory = @('MEL-Companion.exe','Install-MEL.cmd','module.PSM1','tool.py','bridge.mjs','MEL-portrait.png','MEL-Companion-MCP-README.md','release-manifest.json' | ForEach-Object { [pscustomobject]@{name=$_} })
$extensionArchive = 'C:\fixture\MEL-Windows-2.3.25.zip'
foreach ($ext in @('cmd','.PY','psm1','.mjs','png','md','json','zip','.EXE','ps1')) {
    Expect-Failure { Assert-NoReleaseExtensionExclusion $extensionInventory $extensionArchive @($ext) } 'WINDOWS_DEFENDER_RELEASE_EXTENSION_EXCLUDED'
}
Assert-NoReleaseExtensionExclusion $extensionInventory $extensionArchive @('tmp','.csv')
Check $true 'unrelated literal extensions allowed'
foreach ($ext in @('*.py','p?','C:\path','.tar.gz')) {
    Expect-Failure { Assert-NoReleaseExtensionExclusion $extensionInventory $extensionArchive @($ext) } 'WINDOWS_DEFENDER_UNINTERPRETABLE_EXTENSION_EXCLUSION'
}
# Exercise real ZIP and filesystem bytes, not a Defender provider fixture.
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
function New-TestZip([string]$Path,[string[]]$Names,[string[]]$Contents) {
    $z = [IO.Compression.ZipFile]::Open($Path,[IO.Compression.ZipArchiveMode]::Create)
    try {
        for ($i=0; $i -lt $Names.Count; $i++) {
            $stream = $z.CreateEntry($Names[$i]).Open()
            try {
                $bytes = [Text.Encoding]::UTF8.GetBytes($Contents[$i])
                $stream.Write($bytes,0,$bytes.Length)
            } finally { $stream.Dispose() }
        }
    } finally { $z.Dispose() }
}
$fixtureRoot = Join-Path ([IO.Path]::GetTempPath()) ('mel-defender-bind-' + [guid]::NewGuid().ToString('N'))
$stage = Join-Path $fixtureRoot 'stage'
New-Item -ItemType Directory -Path $stage -Force | Out-Null
try {
    [IO.File]::WriteAllText((Join-Path $stage 'MEL-Companion.exe'),'abc',[Text.UTF8Encoding]::new($false))
    [IO.File]::WriteAllText((Join-Path $stage 'release-manifest.json'),'{}',[Text.UTF8Encoding]::new($false))
    $inventory = Get-FileInventory $stage
    $p = Join-Path $fixtureRoot 'match.zip'
    New-TestZip $p @('release-manifest.json','MEL-Companion.exe') @('{}','abc')
    Assert-ArchiveMatchesStage $p $inventory
    Check $true 'exact stage and ZIP bytes match independent of entry order'
    $p = Join-Path $fixtureRoot 'changed.zip'
    New-TestZip $p @('release-manifest.json','MEL-Companion.exe') @('{}','xyz')
    Expect-Failure { Assert-ArchiveMatchesStage $p $inventory } 'WINDOWS_DEFENDER_ARCHIVE_STAGE_HASH_MISMATCH'
    $p = Join-Path $fixtureRoot 'extra.zip'
    New-TestZip $p @('release-manifest.json','MEL-Companion.exe','extra.ps1') @('{}','abc','x')
    Expect-Failure { Assert-ArchiveMatchesStage $p $inventory } 'WINDOWS_DEFENDER_ARCHIVE_INVENTORY_MISMATCH'
    $p = Join-Path $fixtureRoot 'case.zip'
    New-TestZip $p @('release-manifest.json','mel-companion.exe') @('{}','abc')
    Expect-Failure { Assert-ArchiveMatchesStage $p $inventory } 'WINDOWS_DEFENDER_ARCHIVE_INVENTORY_MISMATCH'
    $p = Join-Path $fixtureRoot 'duplicate.zip'
    New-TestZip $p @('MEL-Companion.exe','MEL-Companion.exe') @('abc','abc')
    Expect-Failure { Assert-ArchiveMatchesStage $p $inventory } 'WINDOWS_DEFENDER_ARCHIVE_INVENTORY_MISMATCH'
    $p = Join-Path $fixtureRoot 'nested.zip'
    New-TestZip $p @('release-manifest.json','sub/MEL-Companion.exe') @('{}','abc')
    Expect-Failure { Assert-ArchiveMatchesStage $p $inventory } 'WINDOWS_DEFENDER_ARCHIVE_INVENTORY_MISMATCH'
    New-Item -ItemType Directory -Path (Join-Path $stage 'unexpected-directory') | Out-Null
    Expect-Failure { Get-FileInventory $stage } 'WINDOWS_DEFENDER_STAGE_NONREGULAR_ENTRY'
} finally { Remove-Item -LiteralPath $fixtureRoot -Recurse -Force }
Expect-Failure { Select-DefenderReviewRoot @() @() $suffix } 'DEFENDER_REVIEW_NO_NONEXCLUDED_FIXED_VOLUME'
# A fresh mounted volume is evaluated by the same conservative exclusion
# predicate. No broadening of the original path gate or policy mutation.
Check ((Select-DefenderReviewRoot @('E:\') @('C:\','D:\') $suffix) -ceq ('E:\mel-defender-review-' + $suffix)) 'new virtual volume outside existing exclusions selected'
Expect-Failure { Select-DefenderReviewRoot @('E:\') @('C:\','D:\','E:\') $suffix } 'DEFENDER_REVIEW_NO_NONEXCLUDED_FIXED_VOLUME'
$mount = $reviewAst.FindAll({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'New-DefenderReviewScratchVolume'},$false)
Check (@($mount).Count -eq 1 -and $mount[0].Extent.Text -match 'Get-DiskImage' -and $mount[0].Extent.Text -match 'VHD_DISK_NOT_FRESH' -and $mount[0].Extent.Text -match 'VHD_INITIALIZATION_UNPROVEN') 'scratch volume operations fenced to fresh virtual image'
Check ($reviewAst.Extent.Text -notmatch '(?im)^\s*(?:Set-MpPreference|Add-MpPreference|Remove-MpPreference|Clear-Disk)\b' -and $reviewAst.Extent.Text -match 'Dismount-DiskImage -ImagePath \$vhdImage') 'no Defender policy mutation or broad disk cleanup'

# Test the production retry loop in child scope without touching real protection.
& {
    $def = $ast.Find({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Update-DefenderSignatures'},$false)
    . ([scriptblock]::Create($def.Extent.Text))
    function Start-Sleep([int]$Seconds) { $state.wait += $Seconds }
    function Wait-DefenderProtectionRecovery { $state.verifications++ }
    function Update-MpSignature {
        $state.calls++
        $failure = $state.errors[$state.calls-1]
        if ($failure) { throw $failure }
    }
    $busy = 'HRESULT_0x80070652_Update-MpSignature'
    $state = @{calls=0; wait=0; verifications=0; errors=@('0x800706ba',$busy,$busy,$null)}
    Check ((Update-DefenderSignatures) -and $state.calls -eq 4 -and $state.wait -eq 32 -and $state.verifications -eq 3) 'RPC then installer contention recovers'
    $state = @{calls=0; wait=0; verifications=0; errors=(@($busy)*6)}
    Check (-not (Update-DefenderSignatures) -and $state.calls -eq 6 -and $state.wait -eq 165 -and $state.verifications -eq 5) 'persistent busy is bounded'
    $state = @{calls=0; wait=0; verifications=0; errors=@('0x800706520')}
    Check (-not (Update-DefenderSignatures) -and $state.calls -eq 1 -and $state.wait -eq 0) 'unknown error is not retried'
}
if ($script:passCount -ne 61) { throw "DEFENDER_TEST_COUNT_UNEXPECTED:$script:passCount" }
Write-Output "DEFENDER_CORRELATION_TESTS_PASS=$script:passCount"
