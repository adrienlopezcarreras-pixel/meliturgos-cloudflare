[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$HeadSha,
    [Parameter(Mandatory=$true)][string]$EvidencePath
)
$ErrorActionPreference = 'Stop'
# Only a detached PR checkout on a hosted Windows runner; no installed PC,
# no release credentials, no package execution or change of protection.
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_OS -cne 'Windows' -or
    $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:GITHUB_EVENT_NAME -cne 'pull_request' -or
    $env:GITHUB_REPOSITORY -cnotmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$' -or
    $HeadSha -cnotmatch '^[0-9a-f]{40}$' -or $env:GITHUB_SHA -cnotmatch '^[0-9a-f]{40}$') {
    throw 'DEFENDER_REVIEW_HOST_OR_SOURCE_UNPROVEN'
}
$sourceSha = (git rev-parse HEAD).Trim()
if ($LASTEXITCODE -ne 0 -or $sourceSha -cne $env:GITHUB_SHA) { throw 'DEFENDER_REVIEW_CHECKOUT_MISMATCH' }
if ([string]::IsNullOrWhiteSpace($env:GH_TOKEN)) { throw 'DEFENDER_REVIEW_ACTIONS_READ_TOKEN_MISSING' }

# Use the exact same exclusion predicate as the scanner. Loading a single
# function AST does not execute the scanner or modify Defender preferences.
$scannerPath = Join-Path $PSScriptRoot 'scan-release-defender.ps1'
$tokens = $null; $parseErrors = $null
$scannerAst = [System.Management.Automation.Language.Parser]::ParseFile($scannerPath,[ref]$tokens,[ref]$parseErrors)
if ($parseErrors.Count -ne 0) { throw 'DEFENDER_REVIEW_SCANNER_PARSE_FAILED' }
$exclusionFunction = $scannerAst.FindAll({param($n)
    $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Test-ExcludedPath'
},$false)
if (@($exclusionFunction).Count -ne 1) { throw 'DEFENDER_REVIEW_EXCLUSION_PREDICATE_MISSING' }
. ([scriptblock]::Create($exclusionFunction[0].Extent.Text))

function Select-DefenderReviewRoot([string[]]$DriveRoots, [string[]]$ExcludedPaths, [string]$Suffix) {
    if ($Suffix -cnotmatch '^[a-f0-9]{32}$') { throw 'DEFENDER_REVIEW_ROOT_SUFFIX_INVALID' }
    foreach ($drive in @($DriveRoots | Sort-Object -Unique)) {
        if ($drive -cnotmatch '^[A-Za-z]:\\$') { throw 'DEFENDER_REVIEW_FIXED_DRIVE_INVALID' }
        $candidate = [IO.Path]::Combine($drive, ('mel-defender-review-' + $Suffix))
        if (Test-ExcludedPath $candidate $ExcludedPaths) { continue }
        return $candidate
    }
    Write-Host ('DEFENDER_REVIEW_REJECTED_FIXED_ROOT_COUNT=' + @($DriveRoots | Sort-Object -Unique).Count)
    throw 'DEFENDER_REVIEW_NO_NONEXCLUDED_FIXED_VOLUME'
}

# Only if every built-in fixed volume is excluded: create one new VHDX
# in the hosted runner's scratch directory. DiskPart is used ONLY to create
# the backing file. Initialization/formatting is fenced to the disk derived
# from that exact newly mounted image; never select an existing physical disk.
# The path exclusion predicate and actual two Defender scans remain unchanged.
function New-DefenderReviewScratchVolume([string]$ImagePath,[string]$DiskPartScript) {
    if (!$reviewPrincipal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or
        (Test-Path -LiteralPath $ImagePath) -or (Test-Path -LiteralPath $DiskPartScript) -or
        $ImagePath -notmatch '^[A-Za-z]:\\[^"\r\n]+\.vhdx$') {
        throw 'DEFENDER_REVIEW_VHD_CREATE_REFUSED'
    }
    # Neither a partition, disk number nor a format command is given to DiskPart.
    [IO.File]::WriteAllText($DiskPartScript,('create vdisk file="' + $ImagePath + '" maximum=1024 type=expandable' + "`r`n"),[Text.Encoding]::ASCII)
    $null = & (Join-Path $env:SystemRoot 'System32\diskpart.exe') /s $DiskPartScript
    if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $ImagePath -PathType Leaf)) {
        throw 'DEFENDER_REVIEW_VHD_CREATE_FAILED'
    }
    $imageFile = Get-Item -LiteralPath $ImagePath -Force
    if ($imageFile.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'DEFENDER_REVIEW_VHD_PATH_REFUSED' }
    $image = Mount-DiskImage -ImagePath $ImagePath -NoDriveLetter -PassThru -ErrorAction Stop
    if (!$image.Attached -or $image.ImagePath -ine $ImagePath) { throw 'DEFENDER_REVIEW_VHD_MOUNT_UNPROVEN' }
    $disks = @(Get-DiskImage -ImagePath $ImagePath -ErrorAction Stop | Get-Disk -ErrorAction Stop)
    if ($disks.Count -ne 1) { throw 'DEFENDER_REVIEW_VHD_DISK_AMBIGUOUS' }
    $disk = $disks[0]
    if ($disk.IsBoot -ne $false -or $disk.IsSystem -ne $false -or $disk.IsOffline -ne $false -or $disk.IsReadOnly -ne $false -or
        [string]::IsNullOrWhiteSpace([string]$disk.UniqueId) -or $disk.PartitionStyle -ne 'RAW' -or [string]$disk.BusType -notin @('File Backed Virtual','FileBackedVirtual') -or
        $disk.Size -lt 1000MB -or $disk.Size -gt 1025MB) { throw 'DEFENDER_REVIEW_VHD_DISK_NOT_FRESH' }
    # Re-resolve the exact mounted image, not a numerically guessed disk.
    $again = @(Get-DiskImage -ImagePath $ImagePath -ErrorAction Stop | Get-Disk -ErrorAction Stop)
    if ($again.Count -ne 1 -or $again[0].Number -ne $disk.Number -or $again[0].UniqueId -ne $disk.UniqueId) {
        throw 'DEFENDER_REVIEW_VHD_DISK_CHANGED'
    }
    Initialize-Disk -InputObject $again[0] -PartitionStyle GPT -Confirm:$false -ErrorAction Stop | Out-Null
    $initialized = @(Get-DiskImage -ImagePath $ImagePath -ErrorAction Stop | Get-Disk -ErrorAction Stop)
    if ($initialized.Count -ne 1 -or $initialized[0].Number -ne $disk.Number -or $initialized[0].UniqueId -ne $disk.UniqueId -or
        $initialized[0].IsBoot -ne $false -or $initialized[0].IsSystem -ne $false -or $initialized[0].PartitionStyle -ne 'GPT') {
        throw 'DEFENDER_REVIEW_VHD_INITIALIZATION_UNPROVEN'
    }
    $partition = New-Partition -InputObject $initialized[0] -UseMaximumSize -AssignDriveLetter -ErrorAction Stop
    if ($partition.DriveLetter -notmatch '^[A-Za-z]$' -or $partition.DiskNumber -ne $disk.Number) {
        throw 'DEFENDER_REVIEW_VHD_PARTITION_UNPROVEN'
    }
    # Format only the partition object returned from this fresh virtual disk.
    $volume = Format-Volume -Partition $partition -FileSystem NTFS -NewFileSystemLabel 'MEL-Defender-CI' -Confirm:$false -ErrorAction Stop
    if ($volume.FileSystem -ne 'NTFS' -or $volume.DriveLetter -ne $partition.DriveLetter -or
        $volume.HealthStatus -ne 'Healthy') { throw 'DEFENDER_REVIEW_VHD_FORMAT_UNPROVEN' }
    $drive = [IO.DriveInfo]::new(([string]$volume.DriveLetter + ':\'))
    if ($drive.DriveType -ne [IO.DriveType]::Fixed -or !$drive.IsReady) { throw 'DEFENDER_REVIEW_VHD_NOT_FIXED_READY' }
    return $drive.RootDirectory.FullName
}

# Choose a fresh directory on a fixed, ready local volume; hosted runners may
# exclude C:\ entirely. Never remove an exclusion or use an excluded volume.
# The scanner independently rechecks exclusions immediately before its scans.
$preference = Get-MpPreference -ErrorAction Stop
$excludedPaths = @($preference.ExclusionPath | Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_) })
$driveRoots = @([IO.DriveInfo]::GetDrives() | Where-Object {
    $_.DriveType -eq [IO.DriveType]::Fixed -and $_.IsReady
} | ForEach-Object { $_.RootDirectory.FullName })
# Aggregate diagnostics only; never print raw exclusions or change protection.
$reviewPrincipal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
Write-Host ('DEFENDER_REVIEW_PREFLIGHT_ADMIN=' + $reviewPrincipal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))
Write-Host ('DEFENDER_REVIEW_READY_FIXED_ROOT_COUNT=' + @($driveRoots).Count)
Write-Host ('DEFENDER_REVIEW_PATH_EXCLUSION_ENTRY_COUNT=' + @($excludedPaths).Count)
$root = $null
$rootCreated = $false
$vhdFolder = $null
$vhdImage = $null
$vhdFolderCreated = $false
try {
    try {
        $root = Select-DefenderReviewRoot $driveRoots $excludedPaths ([guid]::NewGuid().ToString('N'))
    } catch {
        if ($_.Exception.Message -cne 'DEFENDER_REVIEW_NO_NONEXCLUDED_FIXED_VOLUME') { throw }
        $tempRoot = [IO.Path]::GetFullPath($env:RUNNER_TEMP)
        if ($tempRoot -notmatch '^[A-Za-z]:\\' -or !(Test-Path -LiteralPath $tempRoot -PathType Container)) {
            throw 'DEFENDER_REVIEW_VHD_RUNNER_TEMP_INVALID'
        }
        $vhdFolder = Join-Path $tempRoot ('mel-defender-vhd-' + [guid]::NewGuid().ToString('N'))
        if (Test-Path -LiteralPath $vhdFolder) { throw 'DEFENDER_REVIEW_VHD_FOLDER_EXISTS' }
        New-Item -ItemType Directory -Path $vhdFolder -ErrorAction Stop | Out-Null
        $vhdFolderCreated = $true
        $vhdImage = Join-Path $vhdFolder 'scan.vhdx'
        $reviewDrive = New-DefenderReviewScratchVolume $vhdImage (Join-Path $vhdFolder 'create-vhd.txt')
        # Re-read Defender preferences after mounting and select only the
        # exact fixed virtual volume. If it is excluded, refuse the scan.
        $preferencesAfterMount = Get-MpPreference -ErrorAction Stop
        $excludedAfterMount = @($preferencesAfterMount.ExclusionPath | Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_) })
        $root = Select-DefenderReviewRoot @($reviewDrive) $excludedAfterMount ([guid]::NewGuid().ToString('N'))
        Write-Host 'DEFENDER_REVIEW_NEW_VIRTUAL_VOLUME_READY'
    }
    Write-Host "DEFENDER_REVIEW_SELECTED_VOLUME=$([IO.Path]::GetPathRoot($root))"


function Get-ActionsJson([string]$Endpoint) {
    $raw = & gh api $Endpoint
    if ($LASTEXITCODE -ne 0) { throw 'DEFENDER_REVIEW_ACTIONS_LOOKUP_FAILED' }
    return (($raw -join "`n") | ConvertFrom-Json)
}
# Reuse the canonical build's actual immutable artifact rather than compiling
# another package. Both the PR head and the exact virtual merge SHA must match.
$repo = $env:GITHUB_REPOSITORY
$deadline = [DateTime]::UtcNow.AddMinutes(25)
$artifact = $null; $buildRun = $null; $version = $null
while ([DateTime]::UtcNow -lt $deadline) {
    $runs = Get-ActionsJson "repos/$repo/actions/runs?head_sha=$HeadSha&event=pull_request&per_page=100"
    $candidates = @($runs.workflow_runs | Where-Object {
        $_.name -ceq 'windows-release-build' -and $_.head_sha -ceq $HeadSha -and $_.event -ceq 'pull_request'
    })
    foreach ($run in $candidates) {
        if ($run.status -cne 'completed' -or $run.conclusion -cne 'success') { continue }
        $items = Get-ActionsJson "repos/$repo/actions/runs/$($run.id)/artifacts?per_page=100"
        foreach ($item in @($items.artifacts)) {
            $nameMatch = [regex]::Match([string]$item.name, ('^MEL-Windows-pull_request-([0-9]+\.[0-9]+\.[0-9]+)-' + $sourceSha + '\z'))
            if ($item.expired -ne $false -or -not $nameMatch.Success) { continue }
            if ($null -ne $artifact) { throw 'DEFENDER_REVIEW_ARTIFACT_AMBIGUOUS' }
            $artifact = $item; $buildRun = $run; $version = $nameMatch.Groups[1].Value
        }
    }
    if ($null -ne $artifact) { break }
    Start-Sleep -Seconds 15
}
if ($null -eq $artifact -or $null -eq $buildRun) { throw 'DEFENDER_REVIEW_EXACT_BUILD_ARTIFACT_NOT_AVAILABLE' }
Write-Host "DEFENDER_REVIEW_BUILD_RUN=$($buildRun.id)"
Write-Host "DEFENDER_REVIEW_ARTIFACT=$($artifact.id)"
Write-Host "DEFENDER_REVIEW_SOURCE=$sourceSha"

# The selected fresh root is independently rechecked by the scanner.
if (Test-Path -LiteralPath $root) { throw 'DEFENDER_REVIEW_ROOT_EXISTS' }
New-Item -ItemType Directory -Path $root -ErrorAction Stop | Out-Null
$rootCreated = $true
    $packageDir = Join-Path $root 'download'
    $stage = Join-Path $root 'stage'
    New-Item -ItemType Directory -Path $packageDir | Out-Null
    New-Item -ItemType Directory -Path $stage | Out-Null
    & gh run download $buildRun.id --repo $repo --name $artifact.name --dir $packageDir
    if ($LASTEXITCODE -ne 0) { throw 'DEFENDER_REVIEW_ARTIFACT_DOWNLOAD_FAILED' }
    # Neither the verifier nor the scan needs API credentials.
    Remove-Item Env:GH_TOKEN -ErrorAction SilentlyContinue
    $archive = Join-Path $packageDir "MEL-Windows-$version.zip"
    $metaPath = Join-Path $packageDir "MEL-Windows-$version.release.json"
    $meta = Get-Content -Raw -Encoding UTF8 -LiteralPath $metaPath | ConvertFrom-Json
    if ($meta.signed -isnot [bool] -or $meta.signed -ne $false -or
        $meta.source_sha -cne $sourceSha -or $meta.version -cne $version) { throw 'DEFENDER_REVIEW_PACKAGE_NOT_EXACT_UNSIGNED' }
    & (Join-Path $PSScriptRoot '..\verify-windows-release.ps1') -PackageDir $packageDir -Version $version -SourceSha $sourceSha
    Expand-Archive -LiteralPath $archive -DestinationPath $stage
    $before = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($before -cne $meta.package_sha256) { throw 'DEFENDER_REVIEW_PACKAGE_HASH_MISMATCH' }
    & (Join-Path $PSScriptRoot 'scan-release-defender.ps1') -StagePath $stage -ArchivePath $archive -SourceSha $sourceSha -Version $version -EvidencePath $EvidencePath
    $receipt = Get-Content -LiteralPath $EvidencePath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($receipt.result -cne 'CLEAN' -or $receipt.source_sha -cne $sourceSha -or
        $receipt.package.archive_sha256 -cne $before -or @($receipt.scans).Count -ne 2 -or
        @($receipt.authenticode).Count -ne 0) { throw 'DEFENDER_REVIEW_RECEIPT_MISMATCH' }
    # Revalidate the actual archive after both scans.
    & (Join-Path $PSScriptRoot '..\verify-windows-release.ps1') -PackageDir $packageDir -Version $version -SourceSha $sourceSha
    $review = [ordered]@{
        schema = 'mel.windows-defender-unsigned-review.v1'
        source_sha = $sourceSha
        pr_head_sha = $HeadSha
        build_run_id = [long]$buildRun.id
        build_artifact_id = [long]$artifact.id
        package_sha256 = $before
        scan_receipt_sha256 = (Get-FileHash -LiteralPath $EvidencePath -Algorithm SHA256).Hash.ToLowerInvariant()
        signed = $false
        review_only = $true
        release_approved = $false
    }
    [IO.File]::WriteAllText(($EvidencePath + '.review.json'), (ConvertTo-Json -InputObject $review -Depth 4), [Text.UTF8Encoding]::new($false))
    Write-Output 'DEFENDER_UNSIGNED_REVIEW_SCAN_PASS'
    Write-Output "DEFENDER_UNSIGNED_REVIEW_PACKAGE_SHA256=$before"
} finally {
    Remove-Item Env:GH_TOKEN -ErrorAction SilentlyContinue
    # Created exclusively in this isolated job, never a preexisting path.
    try {
        if ($rootCreated) { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction Stop }
    } finally {
        if ($vhdFolderCreated) {
            # Detach only our exact VHD image and only then remove the
            # create-once backing directory. No existing disk is detached.
            if ($null -ne $vhdImage -and (Test-Path -LiteralPath $vhdImage -PathType Leaf)) {
                $mounted = Get-DiskImage -ImagePath $vhdImage -ErrorAction Stop
                if ($mounted.Attached) { Dismount-DiskImage -ImagePath $vhdImage -ErrorAction Stop | Out-Null }
                if ((Get-DiskImage -ImagePath $vhdImage -ErrorAction Stop).Attached) { throw 'DEFENDER_REVIEW_VHD_DETACH_UNPROVEN' }
            }
            Remove-Item -LiteralPath $vhdFolder -Recurse -Force -ErrorAction Stop
        }
    }
}
