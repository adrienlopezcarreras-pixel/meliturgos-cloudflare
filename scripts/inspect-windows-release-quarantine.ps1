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
function Get-IntentIdentity($Intent,[string]$Device) {
    if ($null -eq $Intent -or $Intent -is [array]) {return $null}
    foreach ($key in @('schema','device_id','lane','request_id','token')) {
        if ($null -eq $Intent.PSObject.Properties[$key] -or $Intent.$key -isnot [string]) {return $null}
    }
    if ($Intent.schema -cne 'via.execution-intent.v1' -or $Intent.device_id -cne $Device -or
        $Intent.lane -cne 'generic' -or $Intent.request_id -cnotmatch '^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}[IO.FileInfo]$File,[string]$Lane='generic',[string]$Device='') {
    $stream=$null; $cipher=$null; $plain=$null; $hash=$null; $digest=$null
    $length=0L; $state='unreadable'; $id=$null; $kind='unknown'
    try {
        $File.Refresh()
        if (-not $File.Exists -or ($File.Attributes -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint))) {
            throw 'UNSAFE_RECEIPT'
        }
        $stream=[IO.FileStream]::new($File.FullName,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
        $length=$stream.Length
        if ($length -lt 1 -or $length -gt 1048576 -or ($Lane -ceq 'intent' -and $length -gt 65536)) {throw 'RECEIPT_SIZE_LIMIT'}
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
        $body=ConvertFrom-Json -InputObject ([Text.Encoding]::UTF8.GetString($plain)) -ErrorAction Stop
        if ($Lane -ceq 'intent') {
            $id=Get-IntentIdentity $body $Device
            if ($null -ne $id) {$kind='generic_intent'}
        } elseif ($Lane -ceq 'signed') {
            if ($null -ne $body -and $null -ne $body.PSObject.Properties['schema'] -and $body.schema -ceq 'vi.companion.receipt.v1' -and
                $null -ne $body.PSObject.Properties['computer_id'] -and $body.computer_id -ceq $Device -and
                $null -ne $body.PSObject.Properties['request_id'] -and $body.request_id -is [string] -and $body.request_id -cmatch '^[a-f0-9]{32}$') {
                $id=$body.request_id; $kind='signed_receipt_unverified'
            }
        } else {
            $summary=Get-ReceiptSummary $body
            $id=$summary.command_id; $kind=$summary.action_class
        }
        if ($null -ne $id) {$state='identity_read'} else {$state='identity_unverified'}
    } catch { $state='unreadable'; $id=$null; $kind='unknown' }
    finally {
        if ($null -ne $stream) {$stream.Dispose()}
        if ($null -ne $hash) {$hash.Dispose()}
        if ($null -ne $cipher) {[Array]::Clear($cipher,0,$cipher.Length)}
        if ($null -ne $plain) {[Array]::Clear($plain,0,$plain.Length)}
    }
    [pscustomobject]@{lane=$Lane;state=$state;command_id=$id;action_class=$kind;sha256=$digest;length=$length;reconciliation_authorized=$false}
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
            [pscustomobject]@{lane='generic';state='unexpected_entry';command_id=$null;action_class='unknown';sha256=$null;length=0;reconciliation_authorized=$false}
            continue
        }
        Read-HistoricalReceiptFile $file
    }
    $signed=Join-Path $root.FullName ('result-'+$Id+'.bin.signed.invalid')
    try {[void][IO.File]::GetAttributes($signed)} catch {
        if ($_.Exception.GetBaseException() -is [IO.FileNotFoundException]) {return}
        throw 'HISTORICAL_SIGNED_INVENTORY_UNAVAILABLE'
    }
    Read-HistoricalReceiptFile ([IO.FileInfo]::new($signed)) 'signed' $Id
}
# Local consistency only. No server proof, authority, retirement or replay.
function Get-IntentConsistency([string]$Directory,[string]$Device,[object[]]$Receipts) {
    $state='missing'; $matches=$false
    $path=Join-Path $Directory ('result-'+$Device+'.bin.intent')
    try {
        $null=[IO.File]::GetAttributes($path)
        $intent=Read-HistoricalReceiptFile ([IO.FileInfo]::new($path)) 'intent' $Device
        $state=$intent.state
        $generic=@($Receipts | Where-Object {$_.lane -ceq 'generic'})
        $matches=($intent.state -ceq 'identity_read' -and $generic.Count -eq 1 -and
            $generic[0].state -ceq 'identity_read' -and $generic[0].command_id -ceq $intent.command_id)
    } catch {
        if ($_.Exception.GetBaseException() -isnot [IO.FileNotFoundException]) {$state='unreadable'}
    }
    [pscustomobject]@{state=$state;single_generic_identity_matches=[bool]$matches;reconciliation_authorized=$false}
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
    Add-Type -AssemblyName System.Security
    $dir=Join-Path ([IO.Path]::GetTempPath()) ('mel-history-fixture-'+[guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory($dir)
    try {
        $device='pc-fixture'
        $nonce='a'*32
        $generic=Join-Path $dir ('result-pc-fixture.bin.quarantine-'+('c'*32))
        $signed=Join-Path $dir 'result-pc-fixture.bin.signed.invalid'
        $bad=Join-Path $dir ('result-pc-fixture.bin.quarantine-'+('d'*32))
        $other=Join-Path $dir ('result-other-pc.bin.quarantine-'+('e'*32))
        foreach ($entry in @(
            @{path=$generic;body=@{command_id=$id;result=@{outputs=@(@{action='ui.snapshot';text='PRIVATE_FIXTURE'})}}},
            @{path=$signed;body=@{schema='vi.companion.receipt.v1';computer_id=$device;request_id=$nonce;signature=('b'*64)}},
            @{path=$other;body=@{command_id=$id}}
        )) {
            $bytes=[Text.Encoding]::UTF8.GetBytes(($entry.body | ConvertTo-Json -Depth 8 -Compress))
            [IO.File]::WriteAllBytes($entry.path,[Security.Cryptography.ProtectedData]::Protect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))
        }
        [IO.File]::WriteAllBytes($bad,[byte[]]@(1,2,3))
        $intentPath=Join-Path $dir 'result-pc-fixture.bin.intent'
        $intentBody=@{schema='via.execution-intent.v1';device_id=$device;lane='generic';request_id=$id;token=('f'*32)}
        $intentBytes=[Text.Encoding]::UTF8.GetBytes(($intentBody | ConvertTo-Json -Compress))
        [IO.File]::WriteAllBytes($intentPath,[Security.Cryptography.ProtectedData]::Protect($intentBytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))
        $before=@(Get-ChildItem -LiteralPath $dir -File | Sort-Object Name | ForEach-Object {(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash}) -join ';'
        $items=@(Get-HistoricalInventory $dir $device)
        $json=$items | ConvertTo-Json -Depth 5 -Compress
        if ($items.Count -ne 3 -or $json.Contains('PRIVATE_FIXTURE') -or $json.Contains(('b'*64))) {throw 'HISTORICAL_NATIVE_INVENTORY_INVALID'}
        $observed=@($items | Where-Object {$_.command_id -ceq $id -and $_.lane -ceq 'generic'})
        if ($observed.Count -ne 1 -or $observed[0].action_class -cne 'observation') {throw 'HISTORICAL_NATIVE_OBSERVATION_FAILED'}
        $signedObserved=@($items | Where-Object {$_.command_id -ceq $nonce -and $_.lane -ceq 'signed'})
        if ($signedObserved.Count -ne 1 -or $signedObserved[0].action_class -cne 'signed_receipt_unverified') {throw 'HISTORICAL_NATIVE_SIGNED_FAILED'}
        $unreadable=@($items | Where-Object {$_.state -ceq 'unreadable'})
        if ($unreadable.Count -ne 1 -or $null -ne $unreadable[0].command_id) {throw 'HISTORICAL_NATIVE_CORRUPT_FAILED'}
        if (@($items | Where-Object {$_.reconciliation_authorized -isnot [bool] -or $_.reconciliation_authorized}).Count -ne 0) {throw 'HISTORICAL_NATIVE_AUTHORITY_INVALID'}
        $match=Get-IntentConsistency $dir $device $observed
        if (!$match.single_generic_identity_matches -or $match.reconciliation_authorized -or
            ($match | ConvertTo-Json -Compress).Contains(('f'*32))) {throw 'HISTORICAL_INTENT_MATCH_FAILED'}
        if ((Get-IntentConsistency $dir $device $items).single_generic_identity_matches) {throw 'HISTORICAL_MULTIPLE_INTENTS_ACCEPTED'}
        $wrong=@([pscustomobject]@{lane='generic';state='identity_read';command_id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'})
        if ((Get-IntentConsistency $dir $device $wrong).single_generic_identity_matches) {throw 'HISTORICAL_WRONG_INTENT_ACCEPTED'}
        if ((Get-IntentConsistency $dir 'other-device' @()).state -cne 'missing') {throw 'HISTORICAL_MISSING_INTENT_FAILED'}
        $intentObject=[pscustomobject]$intentBody
        $intentObject.token='invalid'
        if ($null -ne (Get-IntentIdentity $intentObject $device)) {throw 'HISTORICAL_INVALID_INTENT_ACCEPTED'}
        $after=@(Get-ChildItem -LiteralPath $dir -File | Sort-Object Name | ForEach-Object {(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash}) -join ';'
        if ($before -cne $after) {throw 'HISTORICAL_NATIVE_EVIDENCE_CHANGED'}
    } finally {Remove-Item -LiteralPath $dir -Recurse -Force}
    Write-Output 'WINDOWS_HISTORICAL_RECEIPT_INVENTORY_FIXTURES_OK'
    return
}
if (-not [Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -eq 0) {throw 'OWNER_INTERACTIVE_SESSION_REQUIRED'}
if ([string]::IsNullOrWhiteSpace($ComputerId)) {throw 'COMPUTER_ID_REQUIRED'}
Add-Type -AssemblyName System.Security
$directory=Join-Path $env:LOCALAPPDATA 'MEL'
$items=@(Get-HistoricalInventory $directory $ComputerId)
$intent=Get-IntentConsistency $directory $ComputerId $items
[pscustomobject]@{schema='mel.historical-receipt-inventory.v1';computer_id=$ComputerId;receipts=$items;intent_consistency=$intent;read_only=$true;reconciliation_authorized=$false;replay_fence_installed=$false} | ConvertTo-Json -Depth 4
 -or
        $Intent.token -cnotmatch '^[a-f0-9]{32}[IO.FileInfo]$File,[string]$Lane='generic',[string]$Device='') {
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
        $body=ConvertFrom-Json -InputObject ([Text.Encoding]::UTF8.GetString($plain)) -ErrorAction Stop
        if ($Lane -ceq 'signed') {
            if ($null -ne $body -and $null -ne $body.PSObject.Properties['schema'] -and $body.schema -ceq 'vi.companion.receipt.v1' -and
                $null -ne $body.PSObject.Properties['computer_id'] -and $body.computer_id -ceq $Device -and
                $null -ne $body.PSObject.Properties['request_id'] -and $body.request_id -is [string] -and $body.request_id -cmatch '^[a-f0-9]{32}$') {
                $id=$body.request_id; $kind='signed_receipt_unverified'
            }
        } else {
            $summary=Get-ReceiptSummary $body
            $id=$summary.command_id; $kind=$summary.action_class
        }
        if ($null -ne $id) {$state='identity_read'} else {$state='identity_unverified'}
    } catch { $state='unreadable'; $id=$null; $kind='unknown' }
    finally {
        if ($null -ne $stream) {$stream.Dispose()}
        if ($null -ne $hash) {$hash.Dispose()}
        if ($null -ne $cipher) {[Array]::Clear($cipher,0,$cipher.Length)}
        if ($null -ne $plain) {[Array]::Clear($plain,0,$plain.Length)}
    }
    [pscustomobject]@{lane=$Lane;state=$state;command_id=$id;action_class=$kind;sha256=$digest;length=$length;reconciliation_authorized=$false}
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
            [pscustomobject]@{lane='generic';state='unexpected_entry';command_id=$null;action_class='unknown';sha256=$null;length=0;reconciliation_authorized=$false}
            continue
        }
        Read-HistoricalReceiptFile $file
    }
    $signed=Join-Path $root.FullName ('result-'+$Id+'.bin.signed.invalid')
    try {[void][IO.File]::GetAttributes($signed)} catch {
        if ($_.Exception.GetBaseException() -is [IO.FileNotFoundException]) {return}
        throw 'HISTORICAL_SIGNED_INVENTORY_UNAVAILABLE'
    }
    Read-HistoricalReceiptFile ([IO.FileInfo]::new($signed)) 'signed' $Id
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
    Add-Type -AssemblyName System.Security
    $dir=Join-Path ([IO.Path]::GetTempPath()) ('mel-history-fixture-'+[guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory($dir)
    try {
        $device='pc-fixture'
        $nonce='a'*32
        $generic=Join-Path $dir ('result-pc-fixture.bin.quarantine-'+('c'*32))
        $signed=Join-Path $dir 'result-pc-fixture.bin.signed.invalid'
        $bad=Join-Path $dir ('result-pc-fixture.bin.quarantine-'+('d'*32))
        $other=Join-Path $dir ('result-other-pc.bin.quarantine-'+('e'*32))
        foreach ($entry in @(
            @{path=$generic;body=@{command_id=$id;result=@{outputs=@(@{action='ui.snapshot';text='PRIVATE_FIXTURE'})}}},
            @{path=$signed;body=@{schema='vi.companion.receipt.v1';computer_id=$device;request_id=$nonce;signature=('b'*64)}},
            @{path=$other;body=@{command_id=$id}}
        )) {
            $bytes=[Text.Encoding]::UTF8.GetBytes(($entry.body | ConvertTo-Json -Depth 8 -Compress))
            [IO.File]::WriteAllBytes($entry.path,[Security.Cryptography.ProtectedData]::Protect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))
        }
        [IO.File]::WriteAllBytes($bad,[byte[]]@(1,2,3))
        $before=@(Get-ChildItem -LiteralPath $dir -File | Sort-Object Name | ForEach-Object {(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash}) -join ';'
        $items=@(Get-HistoricalInventory $dir $device)
        $json=$items | ConvertTo-Json -Depth 5 -Compress
        if ($items.Count -ne 3 -or $json.Contains('PRIVATE_FIXTURE') -or $json.Contains(('b'*64))) {throw 'HISTORICAL_NATIVE_INVENTORY_INVALID'}
        $observed=@($items | Where-Object {$_.command_id -ceq $id -and $_.lane -ceq 'generic'})
        if ($observed.Count -ne 1 -or $observed[0].action_class -cne 'observation') {throw 'HISTORICAL_NATIVE_OBSERVATION_FAILED'}
        $signedObserved=@($items | Where-Object {$_.command_id -ceq $nonce -and $_.lane -ceq 'signed'})
        if ($signedObserved.Count -ne 1 -or $signedObserved[0].action_class -cne 'signed_receipt_unverified') {throw 'HISTORICAL_NATIVE_SIGNED_FAILED'}
        $unreadable=@($items | Where-Object {$_.state -ceq 'unreadable'})
        if ($unreadable.Count -ne 1 -or $null -ne $unreadable[0].command_id) {throw 'HISTORICAL_NATIVE_CORRUPT_FAILED'}
        if (@($items | Where-Object {$_.reconciliation_authorized -isnot [bool] -or $_.reconciliation_authorized}).Count -ne 0) {throw 'HISTORICAL_NATIVE_AUTHORITY_INVALID'}
        $after=@(Get-ChildItem -LiteralPath $dir -File | Sort-Object Name | ForEach-Object {(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash}) -join ';'
        if ($before -cne $after) {throw 'HISTORICAL_NATIVE_EVIDENCE_CHANGED'}
    } finally {Remove-Item -LiteralPath $dir -Recurse -Force}
    Write-Output 'WINDOWS_HISTORICAL_RECEIPT_INVENTORY_FIXTURES_OK'
    return
}
if (-not [Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -eq 0) {throw 'OWNER_INTERACTIVE_SESSION_REQUIRED'}
if ([string]::IsNullOrWhiteSpace($ComputerId)) {throw 'COMPUTER_ID_REQUIRED'}
Add-Type -AssemblyName System.Security
$items=@(Get-HistoricalInventory (Join-Path $env:LOCALAPPDATA 'MEL') $ComputerId)
[pscustomobject]@{schema='mel.historical-receipt-inventory.v1';computer_id=$ComputerId;receipts=$items;read_only=$true;reconciliation_authorized=$false;replay_fence_installed=$false} | ConvertTo-Json -Depth 4
) {return $null}
    return $Intent.request_id
}
function Read-HistoricalReceiptFile([IO.FileInfo]$File,[string]$Lane='generic',[string]$Device='') {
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
        $body=ConvertFrom-Json -InputObject ([Text.Encoding]::UTF8.GetString($plain)) -ErrorAction Stop
        if ($Lane -ceq 'signed') {
            if ($null -ne $body -and $null -ne $body.PSObject.Properties['schema'] -and $body.schema -ceq 'vi.companion.receipt.v1' -and
                $null -ne $body.PSObject.Properties['computer_id'] -and $body.computer_id -ceq $Device -and
                $null -ne $body.PSObject.Properties['request_id'] -and $body.request_id -is [string] -and $body.request_id -cmatch '^[a-f0-9]{32}$') {
                $id=$body.request_id; $kind='signed_receipt_unverified'
            }
        } else {
            $summary=Get-ReceiptSummary $body
            $id=$summary.command_id; $kind=$summary.action_class
        }
        if ($null -ne $id) {$state='identity_read'} else {$state='identity_unverified'}
    } catch { $state='unreadable'; $id=$null; $kind='unknown' }
    finally {
        if ($null -ne $stream) {$stream.Dispose()}
        if ($null -ne $hash) {$hash.Dispose()}
        if ($null -ne $cipher) {[Array]::Clear($cipher,0,$cipher.Length)}
        if ($null -ne $plain) {[Array]::Clear($plain,0,$plain.Length)}
    }
    [pscustomobject]@{lane=$Lane;state=$state;command_id=$id;action_class=$kind;sha256=$digest;length=$length;reconciliation_authorized=$false}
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
            [pscustomobject]@{lane='generic';state='unexpected_entry';command_id=$null;action_class='unknown';sha256=$null;length=0;reconciliation_authorized=$false}
            continue
        }
        Read-HistoricalReceiptFile $file
    }
    $signed=Join-Path $root.FullName ('result-'+$Id+'.bin.signed.invalid')
    try {[void][IO.File]::GetAttributes($signed)} catch {
        if ($_.Exception.GetBaseException() -is [IO.FileNotFoundException]) {return}
        throw 'HISTORICAL_SIGNED_INVENTORY_UNAVAILABLE'
    }
    Read-HistoricalReceiptFile ([IO.FileInfo]::new($signed)) 'signed' $Id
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
    Add-Type -AssemblyName System.Security
    $dir=Join-Path ([IO.Path]::GetTempPath()) ('mel-history-fixture-'+[guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory($dir)
    try {
        $device='pc-fixture'
        $nonce='a'*32
        $generic=Join-Path $dir ('result-pc-fixture.bin.quarantine-'+('c'*32))
        $signed=Join-Path $dir 'result-pc-fixture.bin.signed.invalid'
        $bad=Join-Path $dir ('result-pc-fixture.bin.quarantine-'+('d'*32))
        $other=Join-Path $dir ('result-other-pc.bin.quarantine-'+('e'*32))
        foreach ($entry in @(
            @{path=$generic;body=@{command_id=$id;result=@{outputs=@(@{action='ui.snapshot';text='PRIVATE_FIXTURE'})}}},
            @{path=$signed;body=@{schema='vi.companion.receipt.v1';computer_id=$device;request_id=$nonce;signature=('b'*64)}},
            @{path=$other;body=@{command_id=$id}}
        )) {
            $bytes=[Text.Encoding]::UTF8.GetBytes(($entry.body | ConvertTo-Json -Depth 8 -Compress))
            [IO.File]::WriteAllBytes($entry.path,[Security.Cryptography.ProtectedData]::Protect($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))
        }
        [IO.File]::WriteAllBytes($bad,[byte[]]@(1,2,3))
        $before=@(Get-ChildItem -LiteralPath $dir -File | Sort-Object Name | ForEach-Object {(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash}) -join ';'
        $items=@(Get-HistoricalInventory $dir $device)
        $json=$items | ConvertTo-Json -Depth 5 -Compress
        if ($items.Count -ne 3 -or $json.Contains('PRIVATE_FIXTURE') -or $json.Contains(('b'*64))) {throw 'HISTORICAL_NATIVE_INVENTORY_INVALID'}
        $observed=@($items | Where-Object {$_.command_id -ceq $id -and $_.lane -ceq 'generic'})
        if ($observed.Count -ne 1 -or $observed[0].action_class -cne 'observation') {throw 'HISTORICAL_NATIVE_OBSERVATION_FAILED'}
        $signedObserved=@($items | Where-Object {$_.command_id -ceq $nonce -and $_.lane -ceq 'signed'})
        if ($signedObserved.Count -ne 1 -or $signedObserved[0].action_class -cne 'signed_receipt_unverified') {throw 'HISTORICAL_NATIVE_SIGNED_FAILED'}
        $unreadable=@($items | Where-Object {$_.state -ceq 'unreadable'})
        if ($unreadable.Count -ne 1 -or $null -ne $unreadable[0].command_id) {throw 'HISTORICAL_NATIVE_CORRUPT_FAILED'}
        if (@($items | Where-Object {$_.reconciliation_authorized -isnot [bool] -or $_.reconciliation_authorized}).Count -ne 0) {throw 'HISTORICAL_NATIVE_AUTHORITY_INVALID'}
        $after=@(Get-ChildItem -LiteralPath $dir -File | Sort-Object Name | ForEach-Object {(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash}) -join ';'
        if ($before -cne $after) {throw 'HISTORICAL_NATIVE_EVIDENCE_CHANGED'}
    } finally {Remove-Item -LiteralPath $dir -Recurse -Force}
    Write-Output 'WINDOWS_HISTORICAL_RECEIPT_INVENTORY_FIXTURES_OK'
    return
}
if (-not [Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -eq 0) {throw 'OWNER_INTERACTIVE_SESSION_REQUIRED'}
if ([string]::IsNullOrWhiteSpace($ComputerId)) {throw 'COMPUTER_ID_REQUIRED'}
Add-Type -AssemblyName System.Security
$items=@(Get-HistoricalInventory (Join-Path $env:LOCALAPPDATA 'MEL') $ComputerId)
[pscustomobject]@{schema='mel.historical-receipt-inventory.v1';computer_id=$ComputerId;receipts=$items;read_only=$true;reconciliation_authorized=$false;replay_fence_installed=$false} | ConvertTo-Json -Depth 4
