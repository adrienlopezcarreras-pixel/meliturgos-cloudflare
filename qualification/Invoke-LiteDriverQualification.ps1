# Windows-only LITE qualification. No production listener, action or deployment.
# Run Prepare and Test only in an isolated workspace with the owner's authorization.
# No scheduled time slot is required; do not interfere with other active work.
# Inspect is read-only. Never replay a stage with an existing claim.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][ValidateSet('Prepare','Test','Full','Inspect')][string]$Stage,
    [Parameter(Mandatory=$true)][ValidatePattern('^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$')][string]$RunId,
    [string]$SourceDirectory,
    [string]$GoExecutable
)
$ErrorActionPreference='Stop'
$root=Join-Path ([IO.Path]::GetTempPath()) ('VIA-LITE-qualification-'+$RunId)
$copy=Join-Path $root 'sources'
$driver='immediate_action_driver_windows.go'
$tests='immediate_action_driver_windows_test.go'
function Get-Fingerprint([string]$dir) {
    return [ordered]@{
        driver=(Get-FileHash -LiteralPath (Join-Path $dir $driver) -Algorithm SHA256).Hash
        tests=(Get-FileHash -LiteralPath (Join-Path $dir $tests) -Algorithm SHA256).Hash
    }
}
function Write-Receipt([string]$name,$data) {
    $path=Join-Path $root $name
    $pending=$path+'.pending'
    $bytes=[Text.Encoding]::UTF8.GetBytes(($data | ConvertTo-Json -Depth 6))
    $stream=[IO.File]::Open($pending,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    try { $stream.Write($bytes,0,$bytes.Length); $stream.Flush($true) } finally { $stream.Dispose() }
    [IO.File]::Move($pending,$path)
}
function New-Claim([string]$name) {
    Write-Receipt ($name+'.claim.json') ([ordered]@{run_id=$RunId;stage=$name;started_utc=[DateTime]::UtcNow.ToString('o')})
}
if($Stage -eq 'Inspect') {
    if(-not (Test-Path -LiteralPath $root -PathType Container)) {
        Write-Output 'NO_LOCAL_RUN_EVIDENCE'; return
    }
    foreach($name in @('prepare.claim.json','prepare.result.json','test.claim.json','test.result.json','full.claim.json','full.result.json')){
        $path=Join-Path $root $name
        if(Test-Path -LiteralPath $path -PathType Leaf){
            Write-Output ('=== '+$name); Get-Content -LiteralPath $path -Raw
        }
    }
    return
}
if($Stage -eq 'Prepare') {
    if([string]::IsNullOrWhiteSpace($SourceDirectory)){throw 'LITE_SOURCE_REQUIRED'}
    $source=(Resolve-Path -LiteralPath $SourceDirectory).ProviderPath
    if(-not (Test-Path -LiteralPath (Join-Path $source 'go.mod') -PathType Leaf)){throw 'LITE_MODULE_REQUIRED'}
    if(-not ((Get-Content -LiteralPath (Join-Path $source 'go.mod') -TotalCount 1) -match '^module\s+via-lite\s*$')){throw 'LITE_MODULE_MISMATCH'}
    if(Test-Path -LiteralPath $root){throw 'LITE_RUN_EXISTS_NO_REPLAY'}
    New-Item -ItemType Directory -Path $root | Out-Null
    New-Claim 'prepare'
    $before=Get-Fingerprint $source
    New-Item -ItemType Directory -Path $copy | Out-Null
    Get-ChildItem -LiteralPath $source -Force | Where-Object {
        $_.Name -notin @('.git','preuves') -and $_.Name -notlike '*.bak'
    } | ForEach-Object {
        if(($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'LITE_SOURCE_REPARSE_POINT'}
        if($_.PSIsContainer){
            $links=@(Get-ChildItem -LiteralPath $_.FullName -Force -Recurse -ErrorAction Stop | Where-Object {
                ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0
            })
            if($links.Count -ne 0){throw 'LITE_SOURCE_REPARSE_POINT'}
        }
        Copy-Item -LiteralPath $_.FullName -Destination $copy -Recurse -Force
    }
    $after=Get-Fingerprint $source
    $snapshot=Get-Fingerprint $copy
    if($before.driver -ne $after.driver -or $before.tests -ne $after.tests -or
       $before.driver -ne $snapshot.driver -or $before.tests -ne $snapshot.tests){throw 'LITE_SOURCE_CHANGED_DURING_COPY'}
    Write-Receipt 'prepare.result.json' ([ordered]@{run_id=$RunId;status='PREPARED';fingerprint=$snapshot;finished_utc=[DateTime]::UtcNow.ToString('o')})
    Get-Content -LiteralPath (Join-Path $root 'prepare.result.json') -Raw
    return
}
$preparedPath=Join-Path $root 'prepare.result.json'
if(-not (Test-Path -LiteralPath $preparedPath -PathType Leaf)){throw 'LITE_PREPARE_RECEIPT_REQUIRED'}
$prepared=Get-Content -LiteralPath $preparedPath -Raw | ConvertFrom-Json
$actual=Get-Fingerprint $copy
if($prepared.run_id -ne $RunId -or $prepared.status -ne 'PREPARED' -or
   $prepared.fingerprint.driver -ne $actual.driver -or $prepared.fingerprint.tests -ne $actual.tests){throw 'LITE_PREPARED_FINGERPRINT_MISMATCH'}
if(-not [string]::IsNullOrWhiteSpace($GoExecutable)){
    if(-not [IO.Path]::IsPathRooted($GoExecutable)){throw 'LITE_GO_ABSOLUTE_PATH_REQUIRED'}
    $go=(Resolve-Path -LiteralPath $GoExecutable -ErrorAction Stop).ProviderPath
    if([IO.Path]::GetFileName($go) -ine 'go.exe' -or -not (Test-Path -LiteralPath $go -PathType Leaf)){throw 'LITE_GO_EXECUTABLE_INVALID'}
    if(((Get-Item -LiteralPath $go).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'LITE_GO_REPARSE_POINT'}
} else {
    $go=(Get-Command go.exe -CommandType Application -ErrorAction Stop).Source
}
$goHash=(Get-FileHash -LiteralPath $go -Algorithm SHA256).Hash
$stageName='test';if($Stage -eq 'Full'){$stageName='full'}
New-Claim $stageName
$env:GOPROXY='off';$env:GOSUMDB='off';$env:GOTOOLCHAIN='local'
$env:LOCAL_ONLY='1';$env:OLLAMA_NO_CLOUD='1'
$stdout=Join-Path $root ('go-'+$stageName+'.stdout.txt')
$stderr=Join-Path $root ('go-'+$stageName+'.stderr.txt')
$arguments=@('test','-count=1','-v','-run','^TestWindowsDriver','.')
if($Stage -eq 'Full'){$arguments=@('test','-count=1','./...')}
$exitCode=$null
try {
    $process=Start-Process -FilePath $go -ArgumentList $arguments -WorkingDirectory $copy -RedirectStandardOutput $stdout -RedirectStandardError $stderr -NoNewWindow -PassThru -Wait
    $exitCode=$process.ExitCode
    $final=Get-Fingerprint $copy
    $passed=$exitCode -eq 0 -and $final.driver -eq $actual.driver -and $final.tests -eq $actual.tests -and
        (Get-FileHash -LiteralPath $go -Algorithm SHA256).Hash -eq $goHash
    if($Stage -eq 'Full'){
        foreach($package in @('via-lite','via-lite/brokerproof','via-lite/closurecontract','via-lite/cmd/qualification-gate','via-lite/demandpolicy')){
            $pattern='^ok\s+'+[regex]::Escape($package)+'\s+'
            if(-not (Select-String -LiteralPath $stdout -Pattern $pattern -Quiet)){$passed=$false}
        }
    } else {
        $passed=$passed -and (Select-String -LiteralPath $stdout -Pattern '^--- PASS: TestWindowsDriver' -Quiet)
    }
    $state='FAILED';if($passed){$state='PASSED'}
    Write-Receipt ($stageName+'.result.json') ([ordered]@{run_id=$RunId;status=$state;exit_code=$exitCode;go_sha256=$goHash;fingerprint=$final;stdout_sha256=(Get-FileHash -LiteralPath $stdout -Algorithm SHA256).Hash;stderr_sha256=(Get-FileHash -LiteralPath $stderr -Algorithm SHA256).Hash;finished_utc=[DateTime]::UtcNow.ToString('o')})
} catch {
    # A claim without a terminal receipt is explicitly uncertain, never a PASS.
    throw
}
Get-Content -LiteralPath (Join-Path $root ($stageName+'.result.json')) -Raw
if(-not $passed){exit 1}
