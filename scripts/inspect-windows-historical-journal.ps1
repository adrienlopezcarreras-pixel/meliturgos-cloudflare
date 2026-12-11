[CmdletBinding()]
param([string]$ComputerId,[switch]$FixtureOnly)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
Add-Type -AssemblyName System.Security
# Owner-local read-only evidence inventory. No network, replay, clearance,
# installation or execution. Never output the decrypted result or signature.
function Get-ArchiveSummary([string]$Path,[string]$Kind,[string]$Device) {
    $record=[ordered]@{kind=$Kind;state='unreadable';cipher_sha256=$null;request_id=$null;result_category='unknown'}
    $stream=$null;$sha=$null;$cipher=$null;$plain=$null
    try {
        $attrs=[IO.File]::GetAttributes($Path)
        if ($attrs -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) {
            $record.state='unsafe_path';return [pscustomobject]$record
        }
        $stream=[IO.FileStream]::new($Path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
        if ($stream.Length -le 0 -or $stream.Length -gt 16777216) {
            $record.state='size_out_of_bounds';return [pscustomobject]$record
        }
        $cipher=New-Object byte[] ([int]$stream.Length)
        $offset=0
        while ($offset -lt $cipher.Length) {
            $n=$stream.Read($cipher,$offset,$cipher.Length-$offset)
            if ($n -le 0) {throw 'HISTORICAL_READ_INCOMPLETE'}
            $offset+=$n
        }
        $sha=[Security.Cryptography.SHA256]::Create()
        $record.cipher_sha256=[BitConverter]::ToString($sha.ComputeHash($cipher)).Replace('-','').ToLowerInvariant()
        $plain=[Security.Cryptography.ProtectedData]::Unprotect($cipher,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
        $body=[Text.Encoding]::UTF8.GetString($plain) | ConvertFrom-Json
        if ($null -eq $body -or $body -is [array]) {return [pscustomobject]$record}
        if ($Kind -ceq 'generic') {
            if (!$body.PSObject.Properties['command_id'] -or $body.command_id -isnot [string] -or
                $body.command_id -cnotmatch '^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$') {
                $record.state='identity_unverified';return [pscustomobject]$record
            }
            $record.request_id=$body.command_id
            $record.result_category='generic_other_or_unknown'
            if ($body.PSObject.Properties['result'] -and $null -ne $body.result -and
                $body.result.PSObject.Properties['outputs'] -and $body.result.outputs -is [array] -and
                $body.result.outputs.Count -eq 1 -and $null -ne $body.result.outputs[0] -and
                $body.result.outputs[0].PSObject.Properties['action'] -and
                $body.result.outputs[0].action -is [string] -and $body.result.outputs[0].action -ceq 'ui.snapshot') {
                $record.result_category='claimed_single_observation'
            }
        } elseif ($Kind -ceq 'signed') {
            if (!$body.PSObject.Properties['schema'] -or $body.schema -cne 'vi.companion.receipt.v1' -or
                !$body.PSObject.Properties['computer_id'] -or $body.computer_id -cne $Device -or
                !$body.PSObject.Properties['request_id'] -or $body.request_id -isnot [string] -or
                $body.request_id -cnotmatch '^[a-f0-9]{32}$') {
                $record.state='identity_unverified';return [pscustomobject]$record
            }
            $record.request_id=$body.request_id
            $record.result_category='signed_receipt_unverified'
        }
        $record.state='identity_observed'
        return [pscustomobject]$record
    } catch {return [pscustomobject]$record}
    finally {
        if ($null -ne $plain) {[Array]::Clear($plain,0,$plain.Length)}
        if ($null -ne $sha) {$sha.Dispose()}
        if ($null -ne $stream) {$stream.Dispose()}
    }
}
function Get-HistoricalJournalInventory([string]$Directory,[string]$Device) {
    if ($Device -cnotmatch '^[A-Za-z0-9_.-]{1,128}$') {throw 'HISTORICAL_DEVICE_ID_INVALID'}
    $dir=[IO.Path]::GetFullPath($Directory)
    $drive=[IO.Path]::GetPathRoot($dir)
    if ($drive -cnotmatch '^[A-Za-z]:\\$' -or ([IO.DriveInfo]::new($drive)).DriveType -ne [IO.DriveType]::Fixed) {throw 'HISTORICAL_ROOT_INVALID'}
    for ($part=[IO.DirectoryInfo]::new($dir);$null -ne $part;$part=$part.Parent) {
        if (!$part.Exists -or ($part.Attributes -band [IO.FileAttributes]::ReparsePoint)) {throw 'HISTORICAL_ROOT_INVALID'}
    }
    $leaf='result-'+$Device+'.bin'
    $records=New-Object 'System.Collections.Generic.List[object]'
    $count=0
    foreach ($entry in [IO.Directory]::EnumerateFileSystemEntries($dir,$leaf+'.quarantine-*',[IO.SearchOption]::TopDirectoryOnly)) {
        if (![IO.Path]::GetFileName($entry).StartsWith($leaf+'.quarantine-',[StringComparison]::OrdinalIgnoreCase)) {continue}
        $count++
        if ($count -gt 32) {throw 'HISTORICAL_INVENTORY_LIMIT'}
        [void]$records.Add((Get-ArchiveSummary $entry 'generic' $Device))
    }
    $signed=Join-Path $dir ($leaf+'.signed.invalid')
    try {
        [void][IO.File]::GetAttributes($signed)
        [void]$records.Add((Get-ArchiveSummary $signed 'signed' $Device))
    } catch {
        if ($_.Exception.GetBaseException() -isnot [IO.FileNotFoundException]) {throw 'HISTORICAL_SIGNED_INVENTORY_UNAVAILABLE'}
    }
    [pscustomobject]@{schema='mel.historical-journal-inspection.v1';entries=$records.ToArray();server_verified=$false;clearance_granted=$false;replay_attempted=$false}
}
if ($FixtureOnly) {
    if ($ComputerId) {throw 'HISTORICAL_FIXTURE_ARGUMENT_CONFLICT'}
    $root=Join-Path ([IO.Path]::GetTempPath()) ('mel-history-fixture-'+[guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory($root)
    try {
        $device='pc-fixture'
        $generic=Join-Path $root 'result-pc-fixture.bin.quarantine-fixture'
        $signed=Join-Path $root 'result-pc-fixture.bin.signed.invalid'
        $bad=Join-Path $root 'result-pc-fixture.bin.quarantine-bad'
        $other=Join-Path $root 'result-other-pc.bin.quarantine-fixture'
        $id='00000000-0000-0000-0000-000000000001'
        $nonce='a'*32
        foreach ($fixture in @(
            @{path=$generic;body=@{command_id=$id;result=@{outputs=@(@{action='ui.snapshot';text='PRIVATE_FIXTURE'})}}},
            @{path=$signed;body=@{schema='vi.companion.receipt.v1';computer_id=$device;request_id=$nonce;signature=('b'*64)}},
            @{path=$other;body=@{command_id=$id}}
        )) {
            $bytes=[Text.Encoding]::UTF8.GetBytes(($fixture.body | ConvertTo-Json -Depth 8 -Compress))
            [IO.File]::WriteAllBytes($fixture.path,[Security.Cryptography.ProtectedData]::Protect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))
        }
        [IO.File]::WriteAllBytes($bad,[byte[]]@(1,2,3))
        $before=@(Get-ChildItem -LiteralPath $root -File | Sort-Object Name | ForEach-Object {(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash}) -join ';'
        $report=Get-HistoricalJournalInventory $root $device
        $json=$report | ConvertTo-Json -Depth 5 -Compress
        if ($report.entries.Count -ne 3 -or $report.server_verified -or $report.clearance_granted -or $report.replay_attempted -or
            $json.Contains('PRIVATE_FIXTURE') -or $json.Contains(('b'*64))) {throw 'HISTORICAL_REPORT_INVALID'}
        $observed=@($report.entries | Where-Object {$_.request_id -ceq $id})
        if ($observed.Count -ne 1 -or $observed[0].result_category -cne 'claimed_single_observation') {throw 'HISTORICAL_OBSERVATION_CLASSIFICATION_FAILED'}
        $signedObserved=@($report.entries | Where-Object {$_.request_id -ceq $nonce})
        if ($signedObserved.Count -ne 1 -or $signedObserved[0].result_category -cne 'signed_receipt_unverified') {throw 'HISTORICAL_SIGNED_CLASSIFICATION_FAILED'}
        $unreadable=@($report.entries | Where-Object {$_.state -ceq 'unreadable'})
        if ($unreadable.Count -ne 1 -or $null -ne $unreadable[0].request_id) {throw 'HISTORICAL_CORRUPT_CLASSIFICATION_FAILED'}
        $after=@(Get-ChildItem -LiteralPath $root -File | Sort-Object Name | ForEach-Object {(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash}) -join ';'
        if ($before -cne $after) {throw 'HISTORICAL_EVIDENCE_CHANGED'}
        Write-Output 'WINDOWS_HISTORICAL_JOURNAL_FIXTURES_OK'
    } finally {Remove-Item -LiteralPath $root -Recurse -Force}
    return
}
if ([string]::IsNullOrWhiteSpace($ComputerId)) {throw 'HISTORICAL_DEVICE_ID_REQUIRED'}
Get-HistoricalJournalInventory (Join-Path $env:LOCALAPPDATA 'MEL') $ComputerId | ConvertTo-Json -Depth 5 -Compress
