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
$root = Select-DefenderReviewRoot $driveRoots $excludedPaths ([guid]::NewGuid().ToString('N'))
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
New-Item -ItemType Directory -Path $root | Out-Null
try {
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
    Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction Stop
}
