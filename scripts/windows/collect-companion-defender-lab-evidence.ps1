# Lab-only candidate evidence collector; never executes the candidate.
# A returned record is not a release approval or proof of malware absence.
param(
    [Parameter(Mandatory=$true)][string]$Candidate,
    [Parameter(Mandatory=$true)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ExpectedSha256
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
function Assert-Protection {
    $s = Get-MpComputerStatus
    if (-not $s.AMServiceEnabled -or -not $s.AntivirusEnabled -or
        -not $s.RealTimeProtectionEnabled -or $s.DefenderSignaturesOutOfDate) {
        throw 'DEFENDER_PROTECTION_UNAVAILABLE_OR_STALE'
    }
    return $s
}
function Read-CandidateHash {
    $f = Get-Item -LiteralPath $Candidate -Force
    if ($f.PSIsContainer -or $f.Extension -ine '.exe') { throw 'CANDIDATE_NOT_EXE' }
    $node = $f
    while ($null -ne $node) {
        if ($node.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'CANDIDATE_REDIRECTED' }
        $node = if ($node -is [IO.FileInfo]) { $node.Directory } else { $node.Parent }
    }
    $h = (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash
    if ($h -ine $ExpectedSha256) { throw 'CANDIDATE_HASH_MISMATCH' }
    return $h.ToLowerInvariant()
}
$before = Assert-Protection
# Establish the detection baseline before opening the candidate at all.
$start = Get-Date
$previous = @(Get-MpThreatDetection | ForEach-Object { [string]$_.DetectionID })
$hash = Read-CandidateHash
$path = (Get-Item -LiteralPath $Candidate).FullName
Start-MpScan -ScanType CustomScan -ScanPath $path
$after = Assert-Protection
$observations = @(Get-MpThreatDetection | Where-Object {
    ([string]$_.DetectionID -notin $previous) -or
    ($_.InitialDetectionTime -ge $start)
})
if ($observations.Count -gt 0) { throw 'DEFENDER_DETECTION_DURING_REVIEW' }
if (@(Get-MpThreat | Where-Object { $_.IsActive }).Count -gt 0) {
    throw 'DEFENDER_ACTIVE_THREAT'
}
if ((Read-CandidateHash) -cne $hash) { throw 'CANDIDATE_CHANGED' }
# A scan can report asynchronously. This observation is deliberately incomplete;
# independently correlate completion and event records before any approval.
$final = Assert-Protection
$late = @(Get-MpThreatDetection | Where-Object {
    ([string]$_.DetectionID -notin $previous) -or
    ($_.InitialDetectionTime -ge $start)
})
if ($late.Count -gt 0) { throw 'DEFENDER_DETECTION_DURING_REVIEW' }
if (@(Get-MpThreat | Where-Object { $_.IsActive }).Count -gt 0) { throw 'DEFENDER_ACTIVE_THREAT' }
[ordered]@{
    schema = 'via.companion.lab-defender-observation.v1'
    candidate_sha256 = $hash
    scan_requested_utc = $start.ToUniversalTime().ToString('o')
    observed_utc = [DateTime]::UtcNow.ToString('o')
    signature_version_before = $before.AntivirusSignatureVersion
    signature_version_after = $after.AntivirusSignatureVersion
    signature_version_final = $final.AntivirusSignatureVersion
    new_detection_count = $observations.Count
    scan_completion_independently_verified = $false
    release_approved = $false
} | ConvertTo-Json
