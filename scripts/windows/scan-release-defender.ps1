[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$StagePath,
    [Parameter(Mandatory=$true)][string]$ArchivePath,
    [Parameter(Mandatory=$true)][string]$SourceSha,
    [Parameter(Mandatory=$true)][string]$Version,
    [Parameter(Mandatory=$true)][string]$EvidencePath,
    [switch]$RequireAuthenticode
)

$ErrorActionPreference = 'Stop'
$logName = 'Microsoft-Windows-Windows Defender/Operational'
$scanTimeoutMinutes = 25

# Windows-hosted runners can briefly lose the Defender WMI provider after a
# signature-update RPC failure. Retry only that transient provider-load error;
# every other error remains fatal, and no protection/signature gate is waived.
function Get-DefenderComputerStatus {
    for ($attempt = 1; $attempt -le 10; $attempt++) {
        try {
            return Get-MpComputerStatus -ErrorAction Stop
        } catch {
            $detail = ([string]$_.Exception.Message) + ' ' + ([string]$_.FullyQualifiedErrorId)
            if ($detail -notmatch '(?i)provider load failure|0x80041013') { throw }
            if ($attempt -ge 10) { throw 'WINDOWS_DEFENDER_STATUS_PROVIDER_UNAVAILABLE' }
            Write-Warning ("WINDOWS_DEFENDER_STATUS_PROVIDER_RETRY:" + $attempt)
            Start-Sleep -Seconds 2
        }
    }
    throw 'WINDOWS_DEFENDER_STATUS_PROVIDER_UNAVAILABLE'
}

function Wait-DefenderProtectionRecovery {
    for ($attempt = 1; $attempt -le 5; $attempt++) {
        $status = Get-DefenderComputerStatus
        $state = [ordered]@{
            AMServiceEnabled = [bool]$status.AMServiceEnabled
            AntivirusEnabled = [bool]$status.AntivirusEnabled
            AntispywareEnabled = [bool]$status.AntispywareEnabled
            RealTimeProtectionEnabled = [bool]$status.RealTimeProtectionEnabled
            OnAccessProtectionEnabled = [bool]$status.OnAccessProtectionEnabled
        }
        $ready = $state.AMServiceEnabled -and $state.AntivirusEnabled -and
            $state.AntispywareEnabled -and $state.RealTimeProtectionEnabled -and
            $state.OnAccessProtectionEnabled
        Write-Host ('WINDOWS_DEFENDER_POST_RPC_PROTECTION_STATE:' + (ConvertTo-Json -Compress -InputObject $state))
        if ($ready) { return $status }
        if ($attempt -lt 5) {
            Write-Warning ("WINDOWS_DEFENDER_PROTECTION_RECOVERY_RETRY:" + $attempt)
            Start-Sleep -Seconds 2
        }
    }
    throw 'WINDOWS_DEFENDER_PROTECTION_NOT_FULLY_ENABLED_AFTER_RPC'
}

# Retry only known transient Defender provider/RPC failures and installer contention. An unknown
# update error is not retried; the caller still enforces the <=24h signature
# freshness rule before allowing either scan.
function Update-DefenderSignatures {
    $busyCount = 0
    for ($attempt = 1; $attempt -le 3; $attempt++) {
        try {
            # Count installer contention separately across all RPC attempts.
            # CIM can wrap the installer HRESULT in FullyQualifiedErrorId.
            while ($true) {
                try {
                    Update-MpSignature -ErrorAction Stop | Out-Null
                    return $true
                } catch {
                    $detail = ([string]$_.Exception.Message) + ' ' + ([string]$_.FullyQualifiedErrorId)
                    if ($detail -notmatch '(?i)0x80070652(?![0-9a-f])' -and
                        $_.Exception.HResult -ne -2147023278) { throw }
                    if ($busyCount -ge 5) {
                        Write-Warning 'WINDOWS_DEFENDER_INSTALL_BUSY_EXHAUSTED'
                        return $false
                    }
                    $delay = @(10, 20, 30, 45, 60)[$busyCount]
                    $busyCount++
                    Write-Warning "WINDOWS_DEFENDER_INSTALL_BUSY_RETRY:$busyCount"
                    Start-Sleep -Seconds $delay
                    $null = Wait-DefenderProtectionRecovery
                }
            }
        } catch {
            $detail = ([string]$_.Exception.Message) + ' ' + ([string]$_.FullyQualifiedErrorId)
            $transient = $detail -match '(?i)provider load failure|RPC server is unavailable|0x80041013|0x800706ba|0x800706be'
            if (-not $transient) {
                $hresult = '0x{0:X8}' -f ([int64]$_.Exception.HResult -band 0xffffffffL)
                $exceptionType = [string]$_.Exception.GetType().FullName
                $fullyQualifiedId = ([string]$_.FullyQualifiedErrorId -replace '[^A-Za-z0-9_.-]', '_')
                if ($fullyQualifiedId.Length -gt 120) { $fullyQualifiedId = $fullyQualifiedId.Substring(0,120) }
                Write-Warning ("WINDOWS_DEFENDER_SIGNATURE_UPDATE_FAILED_UNCLASSIFIED HRESULT=$hresult TYPE=$exceptionType FQID=$fullyQualifiedId")
                return $false
            }
            if ($attempt -ge 3) {
                Write-Warning 'WINDOWS_DEFENDER_SIGNATURE_UPDATE_RETRIES_EXHAUSTED'
                return $false
            }
            Write-Warning ("WINDOWS_DEFENDER_SIGNATURE_UPDATE_RETRY:" + $attempt)
            Start-Sleep -Seconds 2
            $null = Wait-DefenderProtectionRecovery
        }
    }
    return $false
}

function Get-FileInventory([string]$Root) {
    $rootPath = [IO.Path]::GetFullPath($Root).TrimEnd('\')
    # Release archives are flat. Do not follow junctions, symbolic links or
    # alternate stage trees when recording the files that will be scanned.
    $rootItem = Get-Item -LiteralPath $rootPath -Force
    if (($rootItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw 'WINDOWS_DEFENDER_STAGE_REPARSE_POINT'
    }
    $files = @(Get-ChildItem -LiteralPath $rootPath -Force | Sort-Object FullName)
    if ($files.Count -eq 0) { throw 'WINDOWS_DEFENDER_EMPTY_RELEASE_STAGE' }
    if ($files.Count -gt 256) { throw 'WINDOWS_DEFENDER_STAGE_INVENTORY_LIMIT' }
    $total = [int64]0
    foreach ($file in $files) {
        if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw 'WINDOWS_DEFENDER_STAGE_NONREGULAR_ENTRY'
        }
        if ($file.Name -cnotmatch '^[A-Za-z0-9_.-]+$' -or
            $file.Name.Length -gt 128 -or $file.Name.EndsWith('.')) {
            throw 'WINDOWS_DEFENDER_STAGE_INVALID_NAME'
        }
        $total += $file.Length
        if ($file.Length -gt 64MB -or $total -gt 256MB) { throw 'WINDOWS_DEFENDER_STAGE_INVENTORY_LIMIT' }
    }
    @($files | ForEach-Object {
        [pscustomobject]@{
            name = $_.Name
            length = [int64]$_.Length
            sha256 = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        }
    })
}

# The signer's status is read from the extracted stage. Before claiming that it
# belongs to the archive, require identical names, sizes and hashes for every
# entry, including release-manifest.json. Never extract untrusted ZIP members.
function Assert-ArchiveMatchesStage([string]$Archive, [object[]]$Inventory) {
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $expected = [Collections.Generic.Dictionary[string,object]]::new([StringComparer]::OrdinalIgnoreCase)
    if ($Inventory.Count -lt 1 -or $Inventory.Count -gt 256) { throw 'WINDOWS_DEFENDER_STAGE_INVENTORY_LIMIT' }
    foreach ($file in $Inventory) {
        if ($expected.ContainsKey($file.name)) { throw 'WINDOWS_DEFENDER_STAGE_DUPLICATE_ENTRY' }
        $expected.Add($file.name,$file)
    }
    $zip = [IO.Compression.ZipFile]::OpenRead($Archive)
    try {
        if ($zip.Entries.Count -ne $expected.Count) { throw 'WINDOWS_DEFENDER_ARCHIVE_INVENTORY_MISMATCH' }
        $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        $total = [int64]0
        foreach ($entry in $zip.Entries) {
            $name = $entry.FullName
            if ($name -cnotmatch '^[A-Za-z0-9_.-]+$' -or $name.Length -gt 128 -or
                $name.EndsWith('.') -or !$seen.Add($name) -or !$expected.ContainsKey($name)) {
                throw 'WINDOWS_DEFENDER_ARCHIVE_INVENTORY_MISMATCH'
            }
            $file = $expected[$name]
            if ($file.name -cne $name -or $entry.Length -ne $file.length) {
                throw 'WINDOWS_DEFENDER_ARCHIVE_INVENTORY_MISMATCH'
            }
            $total += $entry.Length
            if ($entry.Length -gt 64MB -or $total -gt 256MB) { throw 'WINDOWS_DEFENDER_ARCHIVE_INVENTORY_LIMIT' }
            $stream = $entry.Open()
            try { $hash = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash.ToLowerInvariant() }
            finally { $stream.Dispose() }
            if ($hash -cne $file.sha256) { throw 'WINDOWS_DEFENDER_ARCHIVE_STAGE_HASH_MISMATCH' }
        }
    } finally { $zip.Dispose() }
}

function Get-EventDataMap($Event) {
    [xml]$xml = $Event.ToXml()
    $data = @{}
    foreach ($node in @($xml.SelectNodes("//*[local-name()='EventData']/*[local-name()='Data']"))) {
        $name = [string]$node.GetAttribute('Name')
        if ([string]::IsNullOrWhiteSpace($name)) { continue }
        $data[$name] = [string]$node.InnerText
    }
    return $data
}

# An event log can legitimately return no matching records immediately
# after Start-MpScan. Treat only that precise condition as an empty poll;
# provider, access and query failures remain fatal.
function Get-DefenderScanEvents([datetime]$StartTime) {
    try {
        return @(Get-WinEvent -FilterHashtable @{
            LogName = $logName
            Id = @(1000,1001,1002,1006,1007,1008,1116,1117)
            StartTime = $StartTime
        } -ErrorAction Stop)
    } catch {
        $detail = ([string]$_.Exception.Message) + ' ' + ([string]$_.FullyQualifiedErrorId)
        if ($detail -match '(?i)NoMatchingEventsFound|No events were found') {
            return @()
        }
        throw
    }
}

function Test-ExcludedPath([string]$Candidate, [string[]]$ExcludedPaths) {
    $candidatePath = [IO.Path]::GetFullPath($Candidate).TrimEnd('\')
    foreach ($entry in $ExcludedPaths) {
        if ([string]::IsNullOrWhiteSpace($entry)) { continue }
        $pathEntry = $entry.Trim().Trim('"')
        # Defender contextual syntax is base-path\:{restrictions}. Treat every
        # well-formed suffix as unconditional on its base path: restrictions
        # can only narrow an exclusion, so this never permits an excluded path.
        # Do not interpret scan type, trigger or process conditions.
        $contextual = [regex]::Match($pathEntry, '^(?<base>.+\\):\{[^{}\r\n]+\}\z')
        if ($contextual.Success) { $pathEntry = $contextual.Groups['base'].Value }
        $expanded = [Environment]::ExpandEnvironmentVariables($pathEntry)
        if ($expanded.IndexOfAny([char[]]'*?') -ge 0) { throw 'WINDOWS_DEFENDER_AMBIGUOUS_PATH_EXCLUSION' }
        # Ordinary absolute DOS paths only. Never resolve a relative path,
        # unknown variable, device alias, UNC path, ADS or malformed context
        # against the caller's working directory; refuse without raw details.
        if ($expanded -notmatch '^[A-Za-z]:\\' -or
            $expanded.Substring(2) -match '[:%{}"/\r\n]') {
            throw 'WINDOWS_DEFENDER_UNINTERPRETABLE_PATH_EXCLUSION'
        }
        try {
            $excludedPath = [IO.Path]::GetFullPath($expanded).TrimEnd('\')
        } catch {
            throw 'WINDOWS_DEFENDER_UNINTERPRETABLE_PATH_EXCLUSION'
        }
        if ($candidatePath.Equals($excludedPath, [StringComparison]::OrdinalIgnoreCase) -or
            $candidatePath.StartsWith($excludedPath + '\', [StringComparison]::OrdinalIgnoreCase) -or
            $excludedPath.StartsWith($candidatePath + '\', [StringComparison]::OrdinalIgnoreCase)) {
            return $true
        }
    }
    return $false
}

# Defender extension exclusions are global. A CLEAN receipt must cover every
# exact staged file and the ZIP, not just executables and PowerShell scripts.
# Keep the original three required suffixes even if an unusual stage omits one.
function Assert-NoReleaseExtensionExclusion([object[]]$Inventory, [string]$Archive, [string[]]$ExcludedExtensions) {
    $names = @($Inventory | ForEach-Object { [string]$_.name }) +
        @([IO.Path]::GetFileName($Archive), 'required.exe', 'required.zip', 'required.ps1')
    foreach ($entry in $ExcludedExtensions) {
        if ([string]::IsNullOrWhiteSpace($entry)) { continue }
        $extension = $entry.Trim()
        # The documented extension list accepts a literal extension with an
        # optional leading dot. Unknown formats must not silently pass.
        if ($extension -cnotmatch '^\.?[A-Za-z0-9_-]+\z') {
            throw 'WINDOWS_DEFENDER_UNINTERPRETABLE_EXTENSION_EXCLUSION'
        }
        $suffix = '.' + $extension.TrimStart('.')
        foreach ($name in $names) {
            if ($name.EndsWith($suffix, [StringComparison]::OrdinalIgnoreCase)) {
                throw 'WINDOWS_DEFENDER_RELEASE_EXTENSION_EXCLUDED'
            }
        }
    }
}

# Defender event 1000 includes Scan Resources (Microsoft Defender Antivirus
# event documentation). A different scan may start in the same time window.
# Accept only one explicit file/folder resource matching this exact target.
# Unknown forms and ambiguous/multi-resource records remain unproved.
function Test-DefenderScanResource([string]$Resource, [string]$TargetPath, [bool]$IsDirectory) {
    $match = [regex]::Match($Resource, '^(folder|file):(_| )?([A-Za-z]:\\[^\r\n;*?]+)\z', [Text.RegularExpressions.RegexOptions]::IgnoreCase)
    if (-not $match.Success) { return $false }
    $kind = $match.Groups[1].Value
    if (($IsDirectory -and $kind -ine 'folder') -or (-not $IsDirectory -and $kind -ine 'file')) { return $false }
    try {
        $resourcePath = [IO.Path]::GetFullPath($match.Groups[3].Value)
        $expectedPath = [IO.Path]::GetFullPath($TargetPath)
        if ($IsDirectory) {
            $resourcePath = $resourcePath.TrimEnd('\')
            $expectedPath = $expectedPath.TrimEnd('\')
        }
        return $resourcePath.Equals($expectedPath, [StringComparison]::OrdinalIgnoreCase)
    } catch { return $false }
}

function Find-DefenderScanStart($Events, [datetime]$StartedAt, [string]$TargetPath, [bool]$IsDirectory) {
    $targetStarts = @()
    foreach ($event in @($Events | Where-Object { $_.Id -eq 1000 -and $_.TimeCreated -ge $StartedAt })) {
        $eventData = Get-EventDataMap $event
        if (-not (Test-DefenderScanResource ([string]$eventData['Scan Resources']) $TargetPath $IsDirectory)) { continue }
        $id = [guid]::Empty
        if (-not [guid]::TryParse([string]$eventData['Scan ID'], [ref]$id) -or $id -eq [guid]::Empty) {
            throw 'WINDOWS_DEFENDER_TARGET_SCAN_ID_INVALID'
        }
        $targetStarts += [pscustomobject]@{ event = $event; scan_id = [string]$eventData['Scan ID'] }
    }
    if ($targetStarts.Count -gt 1) { throw 'WINDOWS_DEFENDER_TARGET_SCAN_AMBIGUOUS' }
    if ($targetStarts.Count -eq 1) { return $targetStarts[0] }
    return $null
}

function Invoke-VerifiedDefenderScan([string]$TargetPath, [string]$Label) {
    $isDirectory = Test-Path -LiteralPath $TargetPath -PathType Container
    $scanStartedAt = [DateTime]::Now
    Start-MpScan -ScanType CustomScan -ScanPath $TargetPath -ErrorAction Stop | Out-Null

    $deadline = [DateTime]::Now.AddMinutes($scanTimeoutMinutes)
    $scanId = $null
    $scanStartRecord = $null
    $scanEndRecord = $null
    $scanResult = $null

    while ([DateTime]::Now -lt $deadline) {
        $events = @(Get-DefenderScanEvents -StartTime ($scanStartedAt.AddSeconds(-2)))

        $match = Find-DefenderScanStart $events $scanStartedAt $TargetPath $isDirectory
        if ($null -ne $match) {
            if ($null -ne $scanStartRecord -and $scanStartRecord.RecordId -ne $match.event.RecordId) {
                throw "WINDOWS_DEFENDER_TARGET_SCAN_CHANGED:$Label"
            }
            $scanStartRecord = $match.event
            $scanId = $match.scan_id
        }

        if ($scanId) {
            $related = @()
            foreach ($event in $events) {
                if ($event.Id -notin @(1001,1002) -or $event.RecordId -le $scanStartRecord.RecordId -or
                    $event.TimeCreated -lt $scanStartRecord.TimeCreated) { continue }
                $eventData = Get-EventDataMap $event
                if ([string]$eventData['Scan ID'] -eq $scanId) { $related += $event }
            }
            $related = @($related | Sort-Object TimeCreated)
            $cancelled = @($related | Where-Object { $_.Id -eq 1002 } | Select-Object -First 1)
            if ($cancelled.Count -gt 0) { throw "WINDOWS_DEFENDER_SCAN_CANCELLED:$Label" }
            $completed = @($related | Where-Object { $_.Id -eq 1001 })
            if ($completed.Count -gt 1) { throw "WINDOWS_DEFENDER_TARGET_SCAN_COMPLETION_AMBIGUOUS:$Label" }
            if ($completed.Count -gt 0) {
                $scanEndRecord = $completed[0]
                $scanResult = 'COMPLETED'
                $threatEvents = @($events | Where-Object {
                    $_.Id -in @(1006,1007,1008,1116,1117) -and
                    $_.TimeCreated -ge $scanStartedAt -and
                    $_.TimeCreated -le $scanEndRecord.TimeCreated
                })
                if ($threatEvents.Count -gt 0) { throw "WINDOWS_DEFENDER_THREAT_EVENT:$Label" }
                break
            }
        }
        Start-Sleep -Seconds 2
    }

    if ($scanResult -ne 'COMPLETED' -or -not $scanId -or $null -eq $scanStartRecord -or $null -eq $scanEndRecord) {
        throw "WINDOWS_DEFENDER_SCAN_COMPLETION_UNPROVEN:$Label"
    }

    [pscustomobject]@{
        target = $Label
        scan_id = $scanId
        started_utc = $scanStartRecord.TimeCreated.ToUniversalTime().ToString('o')
        completed_utc = $scanEndRecord.TimeCreated.ToUniversalTime().ToString('o')
        start_record_id = [long]$scanStartRecord.RecordId
        completion_record_id = [long]$scanEndRecord.RecordId
        status = $scanResult
    }
}

if ($SourceSha -cnotmatch '\A[0-9a-f]{40}\z') { throw 'WINDOWS_DEFENDER_SOURCE_SHA_INVALID' }
if ($Version -cnotmatch '\A[0-9]+\.[0-9]+\.[0-9]+\z') { throw 'WINDOWS_DEFENDER_VERSION_INVALID' }

$stage = (Resolve-Path -LiteralPath $StagePath -ErrorAction Stop).Path
$archive = (Resolve-Path -LiteralPath $ArchivePath -ErrorAction Stop).Path
if (-not (Test-Path -LiteralPath $stage -PathType Container)) { throw 'WINDOWS_DEFENDER_STAGE_MISSING' }
if (-not (Test-Path -LiteralPath $archive -PathType Leaf) -or [IO.Path]::GetExtension($archive) -ine '.zip') {
    throw 'WINDOWS_DEFENDER_ARCHIVE_MISSING'
}

$stageInventoryBefore = Get-FileInventory $stage
$archiveHashBefore = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
$archiveBytes = [int64](Get-Item -LiteralPath $archive).Length
if ($archiveBytes -le 0) { throw 'WINDOWS_DEFENDER_ARCHIVE_EMPTY' }
Assert-ArchiveMatchesStage $archive $stageInventoryBefore

$preference = Get-MpPreference -ErrorAction Stop
$excludedPaths = @($preference.ExclusionPath | Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_) })
Assert-NoReleaseExtensionExclusion $stageInventoryBefore $archive @($preference.ExclusionExtension)
$stageExclusions = @($excludedPaths | Where-Object { Test-ExcludedPath $stage @([string]$_) })
$archiveExclusions = @($excludedPaths | Where-Object { Test-ExcludedPath $archive @([string]$_) })
if ($stageExclusions.Count -gt 0 -or $archiveExclusions.Count -gt 0) {
    # Diagnostic only: retain the fail-closed gate and report the exact runner
    # exclusion intersection so the build path can be moved without weakening Defender.
    Write-Host ('WINDOWS_DEFENDER_EXCLUSION_DIAGNOSTIC:' + (ConvertTo-Json -Compress -InputObject @{
        stage = $stage
        archive = $archive
        stage_exclusions = $stageExclusions
        archive_exclusions = $archiveExclusions
    }))
    throw 'WINDOWS_DEFENDER_RELEASE_PATH_EXCLUDED'
}

$before = Get-DefenderComputerStatus
if ($before.AMServiceEnabled -ne $true -or $before.AntivirusEnabled -ne $true -or
    $before.AntispywareEnabled -ne $true -or $before.RealTimeProtectionEnabled -ne $true -or
    $before.OnAccessProtectionEnabled -ne $true) {
    throw 'WINDOWS_DEFENDER_PROTECTION_NOT_FULLY_ENABLED'
}

$signatureUpdateSucceeded = Update-DefenderSignatures
if (-not $signatureUpdateSucceeded) {
    Write-Warning 'WINDOWS_DEFENDER_SIGNATURE_UPDATE_FAILED; requiring fresh installed signatures'
}
$status = Get-DefenderComputerStatus
$signatureUpdated = $status.AntivirusSignatureLastUpdated
$signatureCurrent = $null -ne $signatureUpdated -and
    -not [string]::IsNullOrWhiteSpace([string]$status.AntivirusSignatureVersion) -and
    $status.AntivirusSignatureAge -le 1 -and
    $signatureUpdated.ToUniversalTime() -ge [DateTime]::UtcNow.AddHours(-24) -and
    $status.AMServiceEnabled -eq $true -and $status.AntivirusEnabled -eq $true -and
    $status.AntispywareEnabled -eq $true -and $status.RealTimeProtectionEnabled -eq $true -and
    $status.OnAccessProtectionEnabled -eq $true
if (-not $signatureCurrent) {
    if (-not $signatureUpdateSucceeded) {
        throw 'WINDOWS_DEFENDER_SIGNATURE_UPDATE_FAILED_AND_SIGNATURE_NOT_CURRENT'
    }
    throw 'WINDOWS_DEFENDER_SIGNATURE_OR_PROTECTION_NOT_CURRENT'
}
if (-not $signatureUpdateSucceeded) {
    Write-Host 'WINDOWS_DEFENDER_CACHED_SIGNATURE_ACCEPTED_WITHIN_24H'
}

$scanResults = @()
$scanResults += Invoke-VerifiedDefenderScan -TargetPath $stage -Label 'unpacked-release-stage'
$scanResults += Invoke-VerifiedDefenderScan -TargetPath $archive -Label 'final-release-archive'

$stageInventoryAfter = Get-FileInventory $stage
$stageBeforeJson = ConvertTo-Json -InputObject $stageInventoryBefore -Depth 4 -Compress
$stageAfterJson = ConvertTo-Json -InputObject $stageInventoryAfter -Depth 4 -Compress
if ($stageBeforeJson -cne $stageAfterJson) { throw 'WINDOWS_DEFENDER_STAGE_CHANGED_DURING_SCAN' }
$archiveHashAfter = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
if ($archiveHashAfter -cne $archiveHashBefore) { throw 'WINDOWS_DEFENDER_ARCHIVE_CHANGED_DURING_SCAN' }
Assert-ArchiveMatchesStage $archive $stageInventoryAfter

$authenticode = @()
if ($RequireAuthenticode) {
    $signedTargets = @(
        Get-ChildItem -LiteralPath $stage -Filter '*.exe' -File
        Get-ChildItem -LiteralPath $stage -Filter '*.ps1' -File
    )
    if (-not ($signedTargets | Where-Object { $_.Name -ceq 'MEL-Companion.exe' })) {
        throw 'WINDOWS_DEFENDER_SIGNED_COMPANION_EXE_MISSING'
    }
    foreach ($file in $signedTargets) {
        $signature = Get-AuthenticodeSignature -LiteralPath $file.FullName
        if ($signature.Status -ne 'Valid' -or $null -eq $signature.SignerCertificate) {
            throw "WINDOWS_DEFENDER_AUTHENTICODE_INVALID:$($file.Name)"
        }
        $authenticode += [pscustomobject]@{
            name = $file.Name
            thumbprint = $signature.SignerCertificate.Thumbprint.ToUpperInvariant()
        }
    }
}

# The package and stage must still be identical to the scanned bytes after
# signature inspection (no later file substitution may enter the receipt).
$finalInventory = Get-FileInventory $stage
$finalInventoryJson = ConvertTo-Json -InputObject $finalInventory -Depth 4 -Compress
if ($finalInventoryJson -cne $stageBeforeJson) { throw 'WINDOWS_DEFENDER_STAGE_CHANGED_DURING_SCAN' }
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant() -cne $archiveHashBefore) {
    throw 'WINDOWS_DEFENDER_ARCHIVE_CHANGED_DURING_SCAN'
}

$evidence = [ordered]@{
    schema = 'mel.windows-defender-release-scan.v1'
    source_sha = $SourceSha.ToLowerInvariant()
    version = $Version
    result = 'CLEAN'
    defender = [ordered]@{
        service_enabled = [bool]$status.AMServiceEnabled
        antivirus_enabled = [bool]$status.AntivirusEnabled
        antispyware_enabled = [bool]$status.AntispywareEnabled
        realtime_protection_enabled = [bool]$status.RealTimeProtectionEnabled
        on_access_protection_enabled = [bool]$status.OnAccessProtectionEnabled
        engine_version = [string]$status.AMEngineVersion
        signature_version = [string]$status.AntivirusSignatureVersion
        signature_updated_utc = $signatureUpdated.ToUniversalTime().ToString('o')
    }
    package = [ordered]@{
        archive_name = [IO.Path]::GetFileName($archive)
        archive_bytes = $archiveBytes
        archive_sha256 = $archiveHashAfter
        stage_file_count = $stageInventoryAfter.Count
        stage_inventory_sha256 = (Get-FileHash -InputStream ([IO.MemoryStream]::new([Text.Encoding]::UTF8.GetBytes($stageAfterJson))) -Algorithm SHA256).Hash.ToLowerInvariant()
    }
    scans = $scanResults
    authenticode = $authenticode
    completed_utc = [DateTime]::UtcNow.ToString('o')
}
$evidenceFullPath = [IO.Path]::GetFullPath($EvidencePath)
$evidenceDirectory = Split-Path -Parent $evidenceFullPath
New-Item -ItemType Directory -Force -Path $evidenceDirectory | Out-Null
$evidenceJson = ConvertTo-Json -InputObject $evidence -Depth 6
[IO.File]::WriteAllText($evidenceFullPath, $evidenceJson, [Text.UTF8Encoding]::new($false))
Write-Output 'WINDOWS_DEFENDER_RELEASE_SCAN_PASS'
Write-Output "WINDOWS_DEFENDER_SCAN_COUNT=$($scanResults.Count)"
Write-Output "WINDOWS_DEFENDER_ARCHIVE_SHA256=$archiveHashAfter"
