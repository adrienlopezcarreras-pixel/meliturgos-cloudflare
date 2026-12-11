[CmdletBinding()]
param([string]$ComputerId,[switch]$FixtureOnly)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
# Local read-only inventory. No command execution, journal retirement, receipt
# submission, permission change or replay. Do not output receipt contents.
function Get-ReceiptSummary($Receipt) {
    $id=$null; $kind='unknown'
    if ($null -ne $Receipt -and $null -ne $Receipt.PSObject.Properties['command_id'] -and
        $Receipt.command_id -is [string] -and
        $Receipt.command_id -cmatch '^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$') {
        $id=$Receipt.command_id
    }
    if ($null -ne $id -and $null -ne $Receipt.PSObject.Properties['result'] -and
        $null -ne $Receipt.result -and $null -ne $Receipt.result.PSObject.Properties['outputs'] -and
        $Receipt.result.outputs -is [array] -and $Receipt.result.outputs.Count -eq 1 -and
        $null -ne $Receipt.result.outputs[0] -and
        $null -ne $Receipt.result.outputs[0].PSObject.Properties['action']) {
        $action=$Receipt.result.outputs[0].action
        if ($action -is [string]) {
            if ($action -ceq 'ui.snapshot') {$kind='observation'}
            elseif ($action -ceq 'system.exec') {$kind='execution'}
            else {$kind='other_action'}
        }
    }
    [pscustomobject]@{command_id=$id;action_class=$kind}
}
function Read-HistoricalReceiptFile([IO.FileInfo]$File) {
    $stream=$null; $cipher=$null; $plain=$null; $hash=$null; $digest=$null
    $length=0L; $state='unreadable'; $id=$null; $kind='unknown'
    try {
        $File.Refresh()
        if (-not $File.Exists -or ($File.Attributes -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint))) {
            throw 'UNSAFE_RECEIPT'
        }
        $stream=[IO.FileStream]::new($File.FullName,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
        $length=$stream.Length
        if ($length -lt 1 -or $length -gt 1048576) {throw 'RECEIPT_SIZE_LIMIT'}
        $cipher=[byte[]]::new([int]$length)
        $offset=0
        while ($offset -lt $cipher.Length) {
            $count=$stream.Read($cipher,$offset,$cipher.Length-$offset)
            if ($count -le 0) {throw 'RECEIPT_INCOMPLETE'}
            $offset+=$count
        }
        $hash=[Security.Cryptography.SHA256]::Create()
        $digest=[BitConverter]::ToString($hash.ComputeHash($cipher)).Replace('-','').ToLowerInvariant()
        $plain=[Security.Cryptography.ProtectedData]::Unprotect($cipher,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
        if ($plain.Length -gt 1048576) {throw 'RECEIPT_PLAINTEXT_LIMIT'}
        $summary=Get-ReceiptSummary (ConvertFrom-Json -InputObject ([Text.Encoding]::UTF8.GetString($plain)) -ErrorAction Stop)
        $id=$summary.command_id; $kind=$summary.action_class
        if ($null -ne $id) {$state='identity_read'} else {$state='identity_unverified'}
    } catch { $state='unreadable'; $id=$null; $kind='unknown' }
    finally {
        if ($null -ne $stream) {$stream.Dispose()}
        if ($null -ne $hash) {$hash.Dispose()}
        if ($null -ne $cipher) {[Array]::Clear($cipher,0,$cipher.Length)}
        if ($null -ne $plain) {[Array]::Clear($plain,0,$plain.Length)}
    }
    [pscustomobject]@{state=$state;command_id=$id;action_class=$kind;sha256=$digest;length=$length;reconciliation_authorized=$false}
}
function Get-HistoricalInventory([string]$Directory,[string]$Id) {
    if ($Id -cnotmatch '^[A-Za-z0-9_.-]{1,128}$') {throw 'INVALID_COMPUTER_ID'}
    $root=[IO.DirectoryInfo]::new([IO.Path]::GetFullPath($Directory))
    if ($root.FullName -notmatch '^[A-Za-z]:\\' -or ([IO.DriveInfo]::new($root.Root.FullName)).DriveType -ne [IO.DriveType]::Fixed) {throw 'LOCAL_DIRECTORY_REQUIRED'}
    $part=$root
    while ($null -ne $part) {
        if (-not $part.Exists -or ($part.Attributes -band [IO.FileAttributes]::ReparsePoint)) {throw 'UNSAFE_DIRECTORY'}
        $part=$part.Parent
    }
    $prefix='result-'+$Id+'.bin.quarantine-'
    $files=@($root.EnumerateFileSystemInfos($prefix+'*',[IO.SearchOption]::TopDirectoryOnly) | Select-Object -First 65)
    if ($files.Count -gt 64) {throw 'HISTORICAL_INVENTORY_LIMIT'}
    foreach ($file in $files) {
        if ($file -isnot [IO.FileInfo] -or -not $file.Name.StartsWith($prefix,[StringComparison]::Ordinal) -or
            $file.Name.Substring($prefix.Length) -cnotmatch '^[a-f0-9]{32}$') {
            [pscustomobject]@{state='unexpected_entry';command_id=$null;action_class='unknown';sha256=$null;length=0;reconciliation_authorized=$false}
            continue
        }
        Read-HistoricalReceiptFile $file
    }
}
if ($FixtureOnly) {
    if ($ComputerId) {throw 'FIXTURE_ARGUMENT_CONFLICT'}
    $id='12345678-1234-1234-1234-123456789abc'
    $fixture=[pscustomobject]@{command_id=$id;result=[pscustomobject]@{outputs=@([pscustomobject]@{action='ui.snapshot';text='DO_NOT_REPORT'})}}
    $summary=Get-ReceiptSummary $fixture
    if ($summary.command_id -cne $id -or $summary.action_class -cne 'observation' -or
        ($summary | ConvertTo-Json -Compress) -match 'DO_NOT_REPORT') {throw 'HISTORICAL_INVENTORY_OBSERVATION_FAILED'}
    $fixture.result.outputs[0].action='system.exec'
    if ((Get-ReceiptSummary $fixture).action_class -cne 'execution') {throw 'HISTORICAL_INVENTORY_EXECUTION_FAILED'}
    $fixture.result.outputs=@($fixture.result.outputs[0],$fixture.result.outputs[0])
    if ((Get-ReceiptSummary $fixture).action_class -cne 'unknown') {throw 'HISTORICAL_INVENTORY_MULTIPLE_ACTIONS'}
    $fixture.command_id='malformed'
    if ($null -ne (Get-ReceiptSummary $fixture).command_id) {throw 'HISTORICAL_INVENTORY_INVALID_ID'}
    Write-Output 'WINDOWS_HISTORICAL_RECEIPT_INVENTORY_FIXTURES_OK'
    return
}
if (-not [Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -eq 0) {throw 'OWNER_INTERACTIVE_SESSION_REQUIRED'}
if ([string]::IsNullOrWhiteSpace($ComputerId)) {throw 'COMPUTER_ID_REQUIRED'}
Add-Type -AssemblyName System.Security
$items=@(Get-HistoricalInventory (Join-Path $env:LOCALAPPDATA 'MEL') $ComputerId)
[pscustomobject]@{schema='mel.historical-receipt-inventory.v1';computer_id=$ComputerId;receipts=$items;read_only=$true;reconciliation_authorized=$false;replay_fence_installed=$false} | ConvertTo-Json -Depth 4
