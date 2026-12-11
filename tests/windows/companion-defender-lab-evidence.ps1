# Tests use synthetic text fixtures and mocked Defender cmdlets only.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$collector = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'scripts\windows\collect-companion-defender-lab-evidence.ps1'
$root = Join-Path ([IO.Path]::GetTempPath()) ('via-defender-contract-'+[guid]::NewGuid().ToString('N'))
[void](New-Item -ItemType Directory -Path $root)
$fixture = Join-Path $root 'fixture.exe'
$state = @{ mode='clean'; reads=0; scans=0; statusReads=0 }
function Get-MpComputerStatus {
    $state.statusReads++
    if ($state.mode -eq 'missing-status') { return }
    $status = [pscustomobject]@{
        AMServiceEnabled = $true
        AntivirusEnabled = ($state.mode -ne 'disabled')
        RealTimeProtectionEnabled = ($state.mode -ne 'disabled' -and -not ($state.mode -eq 'late-disabled' -and $state.statusReads -ge 3))
        DefenderSignaturesOutOfDate = ($state.mode -eq 'stale')
        AntivirusSignatureVersion = 'fixture'
    }
    switch ($state.mode) {
        'null-stale' { $status.DefenderSignaturesOutOfDate = $null }
        'string-enabled' { $status.RealTimeProtectionEnabled = 'False' }
        'missing-property' { $status.PSObject.Properties.Remove('DefenderSignaturesOutOfDate') }
        'empty-version' { $status.AntivirusSignatureVersion = ' ' }
        'multiple-status' { $status; $status; return }
    }
    $status
}
function Get-MpThreatDetection {
    $state.reads++
    if (($state.mode -eq 'detection' -and $state.reads -ge 2) -or
        ($state.mode -eq 'late-detection' -and $state.reads -ge 3)) {
        [pscustomobject]@{ DetectionID='fixture-new'; InitialDetectionTime=(Get-Date) }
    }
}
function Get-MpThreat {
    if ($state.mode -eq 'active' -or ($state.mode -eq 'new-active' -and $state.scans -gt 0)) { [pscustomobject]@{ IsActive=$true } }
}
function Start-MpScan {
    param([string]$ScanType,[string]$ScanPath)
    if ($ScanType -ne 'CustomScan' -or $ScanPath -ne $fixture) { throw 'UNEXPECTED_SCAN_TARGET' }
    $state.scans++
    if ($state.mode -eq 'changed') { [IO.File]::AppendAllText($fixture,'changed') }
    if ($state.mode -eq 'scan-failed') { throw 'FIXTURE_SCAN_ERROR' }
}
function Reset-Fixture([string]$mode) {
    $state.mode=$mode; $state.reads=0; $state.scans=0; $state.statusReads=0
    [IO.File]::WriteAllText($fixture,'not an executable; synthetic fixture')
}
function Expect-Rejection([string]$mode,[string]$expected,[bool]$scanExpected=$true) {
    Reset-Fixture $mode
    $pin=(Get-FileHash -LiteralPath $fixture -Algorithm SHA256).Hash
    if ($mode -eq 'wrong-hash') { $pin='0'*64 }
    $caught=$null
    try { $null = & $collector -Candidate $fixture -ExpectedSha256 $pin }
    catch { $caught=$_.Exception.Message }
    if ($caught -cne $expected) { throw "TEST_EXPECTED_REJECTION:$mode : $caught" }
    if (($state.scans -gt 0) -ne $scanExpected) { throw "TEST_UNEXPECTED_SCAN:$mode" }
    Write-Host "PASS: $mode"
}
try {
    Reset-Fixture 'clean'
    $pin=(Get-FileHash -LiteralPath $fixture -Algorithm SHA256).Hash
    $record=(& $collector -Candidate $fixture -ExpectedSha256 $pin) | ConvertFrom-Json
    if ($record.release_approved -ne $false -or
        $record.scan_completion_independently_verified -ne $false -or
        $record.new_detection_count -ne 0 -or
        $record.candidate_sha256 -cne $pin.ToLowerInvariant() -or $state.scans -ne 1) {
        throw 'TEST_CLEAN_OBSERVATION_OVERCLAIM'
    }
    Write-Host 'PASS: clean observation remains unapproved'
    Expect-Rejection 'disabled' 'DEFENDER_PROTECTION_UNAVAILABLE_OR_STALE' $false
    Expect-Rejection 'stale' 'DEFENDER_PROTECTION_UNAVAILABLE_OR_STALE' $false
    Expect-Rejection 'wrong-hash' 'CANDIDATE_HASH_MISMATCH' $false
    Expect-Rejection 'detection' 'DEFENDER_DETECTION_DURING_REVIEW'
    Expect-Rejection 'late-detection' 'DEFENDER_DETECTION_DURING_REVIEW'
    Expect-Rejection 'late-disabled' 'DEFENDER_PROTECTION_UNAVAILABLE_OR_STALE'
    Expect-Rejection 'active' 'DEFENDER_ACTIVE_THREAT' $false
    Expect-Rejection 'new-active' 'DEFENDER_ACTIVE_THREAT'
    foreach ($mode in @('missing-status','null-stale','string-enabled','missing-property','empty-version','multiple-status')) {
        Expect-Rejection $mode 'DEFENDER_PROTECTION_UNAVAILABLE_OR_STALE' $false
    }
    Expect-Rejection 'changed' 'CANDIDATE_HASH_MISMATCH'
    Expect-Rejection 'scan-failed' 'FIXTURE_SCAN_ERROR'
    Write-Host 'DEFENDER_LAB_CONTRACT: 17/17'
} finally { Remove-Item -LiteralPath $root -Recurse -Force }
