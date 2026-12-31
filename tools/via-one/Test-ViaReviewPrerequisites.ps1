# VIA ONE 6.0.13. Observation only. Supply absolute local paths to public files.
# No arguments: inspect the names (never the values) of the 64-bit policy.
# Exit 0 means the requested observations completed, even for an absent policy.
# Exit 2 means a read failed or a supplied file failed a check.
[CmdletBinding(PositionalBinding = $false)]
param(
    [string] $EnginePath,
    [string] $ApprovalModulePath
)

Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'

function Read-ViaPolicyNames {
    $base = $null
    $key = $null
    try {
        if (-not [Environment]::Is64BitOperatingSystem) { throw 'REGISTRY_VIEW' }
        $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey(
            [Microsoft.Win32.RegistryHive]::LocalMachine,
            [Microsoft.Win32.RegistryView]::Registry64)
        $key = $base.OpenSubKey('SOFTWARE\MEL\WindowsSigning\VIA_HOST_ONLY', $false)
        if ($null -eq $key) {
            return [ordered]@{ state = 'ABSENT'; owner_pin = $false; review_pin = $false; ledger = $false }
        }
        $names = $key.GetValueNames()
        $owner = $names -contains 'OwnerPublicKeySha256'
        $review = $names -contains 'IndependentReviewSha256'
        $ledger = $names -contains 'LedgerDirectory'
        $state = 'PARTIAL'
        if ($owner -and $review -and $ledger) { $state = 'NAMES_PRESENT' }
        return [ordered]@{ state = $state; owner_pin = $owner; review_pin = $review; ledger = $ledger }
    } finally {
        if ($null -ne $key) { $key.Dispose() }
        if ($null -ne $base) { $base.Dispose() }
    }
}

function Test-ViaLocalFile {
    param([string] $FilePath, [string] $Extension)
    if ($FilePath -cnotmatch '^[A-Za-z]:\\' -or
        $FilePath.Substring(3) -match '[:/\x00-\x1f*?"<>|]' -or
        [IO.Path]::GetExtension($FilePath) -ine $Extension) { return $false }

    $root = $FilePath.Substring(0, 3)
    $drive = [IO.DriveInfo]::new($root)
    if ($drive.DriveType -ne [IO.DriveType]::Fixed) { return $false }
    # Force the native FileSystem provider, independent of custom PSDrive names.
    $native = 'Microsoft.PowerShell.Core\FileSystem::'
    $cursor = $root
    $parts = $FilePath.Substring(3).Split([char]'\')
    foreach ($part in $parts) {
        if (-not $part -or $part -match '[. ]$' -or
            $part -match '^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9]) *(\.|$)') { return $false }
        $cursor = [IO.Path]::Combine($cursor, $part)
        if ([IO.File]::GetAttributes($cursor) -band [IO.FileAttributes]::ReparsePoint) { return $false }
    }
    $item = Microsoft.PowerShell.Management\Get-Item -LiteralPath ($native + $FilePath)
    return ($item -is [IO.FileInfo] -and $item.FullName -ceq $FilePath -and -not $item.LinkType)
}

function Read-ViaFileStatus {
    param([string] $FilePath, [string] $Extension, [string] $ExpectedHash)
    $stream = $null
    $sha = $null
    try {
        if (-not (Test-ViaLocalFile $FilePath $Extension)) { return 'INVALID_PATH' }
        $stream = [IO.File]::Open($FilePath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
        $sha = [Security.Cryptography.SHA256]::Create()
        $before = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '')
        if ($before -ine $ExpectedHash) { return 'HASH_MISMATCH' }
        if ($Extension -eq '.mjs') { return 'HASH_MATCH' }

        # Only the exact public engine is passed to the OS for verification.
        $target = 'Microsoft.PowerShell.Core\FileSystem::' + $FilePath
        $sig = Microsoft.PowerShell.Security\Get-AuthenticodeSignature -LiteralPath $target
        $stream.Position = 0
        $after = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '')
        if ($after -cne $before -or -not (Test-ViaLocalFile $FilePath $Extension)) { return 'CHANGED' }
        if ($sig.Status -ne 'Valid' -or $null -eq $sig.SignerCertificate) { return 'UNTRUSTED' }
        $cert = $sig.SignerCertificate
        $der = [BitConverter]::ToString($sha.ComputeHash($cert.RawData)).Replace('-', '')
        if ($cert.Thumbprint -ine 'A2F7896DFA10AFB78D3AC0854AA25AA80D4EDE00' -or
            $der -ine '19b70ba6913560e8e54ec46329399552c546bc9b7ce28e83c66d29d9946591fd') {
            return 'PUBLISHER_MISMATCH'
        }
        return 'VALID_PINNED'
    } catch {
        return 'ERROR'
    } finally {
        if ($null -ne $sha) { $sha.Dispose() }
        if ($null -ne $stream) { $stream.Dispose() }
    }
}

$report = [ordered]@{
    schema = 'via.one.review-prerequisites.v1'
    scope = 'OBSERVATION_ONLY'
    policy64 = [ordered]@{ state = 'UNAVAILABLE'; owner_pin = $null; review_pin = $null; ledger = $null }
    engine = 'NOT_CHECKED'
    approval_module = 'NOT_CHECKED'
}
if ([Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) {
    try { $report.policy64 = Read-ViaPolicyNames } catch { $report.policy64.state = 'UNAVAILABLE' }
    if ($PSBoundParameters.ContainsKey('EnginePath')) {
        $report.engine = Read-ViaFileStatus $EnginePath '.ps1' '28f3b170acee74c6ba0165a948c98662da98741d73da8ae3b419dcb0c88f413f'
    }
    if ($PSBoundParameters.ContainsKey('ApprovalModulePath')) {
        # Observation only: public module at 4c3f976da, not an authorization to sign.
        $report.approval_module = Read-ViaFileStatus $ApprovalModulePath '.mjs' '4018a8069bd6bcf9d41acc38f8ce7ef828b9c181563d26ce3527bc0472c6bb36'
    }
}
Microsoft.PowerShell.Utility\ConvertTo-Json -InputObject $report -Depth 3 -Compress
if ($report.policy64.state -eq 'UNAVAILABLE' -or
    $report.engine -notin @('NOT_CHECKED', 'VALID_PINNED') -or
    $report.approval_module -notin @('NOT_CHECKED', 'HASH_MATCH')) { exit 2 }
exit 0
