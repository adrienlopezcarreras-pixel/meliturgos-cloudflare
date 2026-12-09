# Synthetic Windows PowerShell fixture; no installed Companion or real data.
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
. (Join-Path $PSScriptRoot '../../scripts/companion-historical-evidence-copy.ps1')
. (Join-Path $PSScriptRoot '../../scripts/companion-historical-preparation-journal.ps1')
$root=Join-Path ([IO.Path]::GetTempPath()) ('via-historical-journal-fixture-'+[Guid]::NewGuid().ToString('N'))
$dest=Join-Path $root 'historical-reconciliation-evidence'
# Extract the exact production lock function; never launch the engine.
$engine=Join-Path $PSScriptRoot '../../assets/MEL-Computer-Companion.ps1'
$tokens=$null; $parseErrors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile((Resolve-Path -LiteralPath $engine).Path,[ref]$tokens,[ref]$parseErrors)
if ($parseErrors.Count -ne 0) { throw 'HISTORICAL_ENGINE_PARSE_FAILED' }
$definitions=@($ast.FindAll({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Enter-ViaExecutionCycle'},$true))
if ($definitions.Count -ne 1) { throw 'HISTORICAL_ENGINE_LANE_FUNCTION_MISSING' }
. ([scriptblock]::Create($definitions[0].Extent.Text))
$script:ResultJournal=Join-Path $root 'result-fixture.bin'
$lease=$null; $wrongLease=$null
function Assert-True([bool]$Value,[string]$Name) {
  if (-not $Value) { throw "FAILED:$Name" }
  Write-Host "PASS $Name"
}
function Expect-Failure([scriptblock]$Operation,[string]$Name,[string]$Code='',[switch]$IoFailure) {
  $failed=$false
  try { & $Operation | Out-Null } catch {
    $cause=$_.Exception.GetBaseException()
    if ($IoFailure) { if ($cause -isnot [IO.IOException]) { throw } }
    elseif ($cause.Message -cne $Code) { throw }
    $failed=$true
  }
  Assert-True $failed $Name
}
function New-Fixture([string]$Id,[string]$Suffix) {
  $receipt=[ordered]@{command_id=$Id;ok=$true;result=@{outputs=@(@{
    action='system.exec';exit_code=1;duration_ms=2806
    stdout_truncated=$false;stderr_truncated=$false
    stdout='fixture secret omitted from preparation';stderr='fixture secret omitted from preparation'
  })}}
  $plain=[Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $receipt -Depth 8 -Compress))
  $cipher=[Security.Cryptography.ProtectedData]::Protect($plain,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  $path=Join-Path $root ('result-fixture.bin.quarantine-'+$Suffix)
  [IO.File]::WriteAllBytes($path,$cipher)
  $digest=(Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
  return @{Lease=$lease;Source=$path;EvidenceDirectory=$dest;ComputerId='fixture';CommandId=$Id;ExpectedSha256=$digest;ExpectedLength=$cipher.Length}
}
function Read-FixtureRecord([string]$Path) {
  $cipher=[IO.File]::ReadAllBytes($Path)
  $plain=[Security.Cryptography.ProtectedData]::Unprotect($cipher,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  return [Text.Encoding]::UTF8.GetString($plain)
}
try {
  [void][IO.Directory]::CreateDirectory($dest)
  $lease=Enter-ViaExecutionCycle
  Assert-True ($lease -is [IO.FileStream]) 'real engine lane acquired'
  $second=Enter-ViaExecutionCycle
  if ($null -ne $second) { $second.Dispose(); throw 'HISTORICAL_DUPLICATE_LANE' }
  Assert-True ($null -eq $second) 'actual engine excludes another lane'
  $wrongLease=[IO.FileStream]::new((Join-Path $root 'wrong.lane-lock'),[IO.FileMode]::CreateNew,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
  $params=New-Fixture '00000000-0000-0000-0000-000000000001' '00000000000000000000000000000001'
  $bad=$params.Clone(); $bad.Lease=$wrongLease
  Expect-Failure { Initialize-ViaHistoricalReconciliationPreparation @bad } 'wrong lease refused' 'VIA_HISTORICAL_PREPARATION_LEASE'
  $bad=$params.Clone(); $bad.CommandId='00000000-0000-0000-0000-000000000099'
  Expect-Failure { Initialize-ViaHistoricalReconciliationPreparation @bad } 'different receipt ID refused' 'VIA_HISTORICAL_PREPARATION_RECEIPT_IDENTITY'
  Assert-True (@(Get-ChildItem -LiteralPath $dest -Force).Count -eq 0) 'no preparation after bad binding'
  $r=Initialize-ViaHistoricalReconciliationPreparation @params
  $stem=$params.CommandId+'.'+$params.ExpectedSha256
  $intent=Join-Path $dest ($stem+'.intent')
  $prepared=Join-Path $dest ($stem+'.prepared')
  $copy=Join-Path $dest ($stem+'.ciphertext')
  Assert-True ($r.state -ceq 'PREPARED_ORIGINAL_RETAINED') 'prepared state'
  Assert-True (-not $r.reconciliation_authorized -and -not $r.replay_fence_installed) 'no authority'
  Assert-True ([IO.File]::Exists($params.Source)) 'original retained'
  Assert-True ((Get-FileHash -LiteralPath $copy).Hash.ToLowerInvariant() -ceq $params.ExpectedSha256) 'verified copy'
  $i=Read-FixtureRecord $intent; $p=Read-FixtureRecord $prepared
  Assert-True (($i | ConvertFrom-Json).phase -ceq 'INTENT') 'durable intent'
  Assert-True (($p | ConvertFrom-Json).phase -ceq 'COPY_VERIFIED_ORIGINAL_RETAINED') 'durable prepared record'
  Assert-True ($i -notmatch 'fixture secret' -and $p -notmatch 'fixture secret') 'no raw command output in records'
  Expect-Failure { Initialize-ViaHistoricalReconciliationPreparation @params } 'duplicate preparation refused' -IoFailure
  $interrupted=New-Fixture '00000000-0000-0000-0000-000000000002' '00000000000000000000000000000002'
  $stem2=$interrupted.CommandId+'.'+$interrupted.ExpectedSha256
  [IO.File]::WriteAllBytes((Join-Path $dest ($stem2+'.ciphertext')),[byte[]]@(1,2,3))
  Expect-Failure { Initialize-ViaHistoricalReconciliationPreparation @interrupted } 'existing destination fails closed' -IoFailure
  Assert-True ([IO.File]::Exists((Join-Path $dest ($stem2+'.intent')))) 'incomplete intent preserved'
  Assert-True (-not [IO.File]::Exists((Join-Path $dest ($stem2+'.prepared')))) 'no false prepared state'
  Assert-True ([IO.File]::Exists($interrupted.Source)) 'incomplete source retained'
  Expect-Failure { Initialize-ViaHistoricalReconciliationPreparation @interrupted } 'incomplete intent never retried' -IoFailure
  $lease.Dispose()
  Expect-Failure { Initialize-ViaHistoricalReconciliationPreparation @params } 'closed lease refused' 'VIA_HISTORICAL_PREPARATION_LEASE'
} finally {
  if ($null -ne $wrongLease) { $wrongLease.Dispose() }
  if ($null -ne $lease) { $lease.Dispose() }
  if ([IO.Directory]::Exists($root)) { Remove-Item -LiteralPath $root -Recurse -Force }
}
