# Windows CI only. No pairing, no real command, no production store.
param([Parameter(Mandatory=$true)][string]$NativeAssembly,
      [Parameter(Mandatory=$true)][string]$EngineScript)
$ErrorActionPreference='Stop'
$flags=[Reflection.BindingFlags]'Instance,NonPublic,Public'
function Assert-True([bool]$Condition,[string]$Name) {
  if (-not $Condition) { throw "PACKAGED_LANE_FAILED:$Name" }
  Write-Host "PASS $Name"
}
function Get-MethodExact([Type]$Type,[string]$Name) {
  $method=$Type.GetMethod($Name,$flags)
  if ($null -eq $method) { throw "PACKAGED_LANE_METHOD_MISSING:$Name" }
  return $method
}
function New-Internal([Type]$Type,[object[]]$Arguments) {
  $constructors=@($Type.GetConstructors($flags))
  if ($constructors.Count -ne 1) { throw "PACKAGED_LANE_CONSTRUCTOR_MISMATCH:$($Type.FullName)" }
  return $constructors[0].Invoke($Arguments)
}
function Expect-Rejection([scriptblock]$Operation,[string]$Name) {
  $rejected=$false
  try { & $Operation | Out-Null }
  catch {
    $cause=$_.Exception.GetBaseException()
    if ($cause -isnot [InvalidOperationException] -and $cause -isnot [IO.IOException] -and
        $cause -isnot [ArgumentException] -and $cause -isnot [IO.InvalidDataException]) { throw }
    $rejected=$true
  }
  Assert-True $rejected $Name
}
$exe=(Resolve-Path -LiteralPath $NativeAssembly).Path
$engine=(Resolve-Path -LiteralPath $EngineScript).Path
$assembly=[Reflection.Assembly]::Load([IO.File]::ReadAllBytes($exe))
$journalType=$assembly.GetType('ViaLocalActionJournal',$true)
$bindingType=$assembly.GetType('ViaLocalActionJournal+Binding',$true)
$queryType=$assembly.GetType('ViaLocalActionReceiptContract+Query',$true)
# Extract only the existing lock-acquisition function from the staged engine.
# Never dot-source or launch the complete production script or EXE.
$tokens=$null
$parseErrors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile($engine,[ref]$tokens,[ref]$parseErrors)
if ($parseErrors.Count -ne 0) { throw 'PACKAGED_ENGINE_PARSE_FAILED' }
$definitions=@($ast.FindAll({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Enter-ViaExecutionCycle'},$true))
if ($definitions.Count -ne 1) { throw 'PACKAGED_ENGINE_LANE_FUNCTION_MISSING' }
. ([scriptblock]::Create($definitions[0].Extent.Text))
$root=Join-Path $env:RUNNER_TEMP ('VIA-packaged-lane-'+[Guid]::NewGuid().ToString('N'))
$lease=$null
$other=$null
try {
  [void][IO.Directory]::CreateDirectory($root)
  $store=Join-Path $root 'evidence'
  [void][IO.Directory]::CreateDirectory($store)
  $script:ResultJournal=Join-Path $root 'isolated-result.bin'
  $lane=$script:ResultJournal+'.lane-lock'
  $journal=New-Internal $journalType ([object[]]@($store,$lane,('4'*64)))
  $provision=Get-MethodExact $journalType 'ProvisionRevisionLedger'
  $next=Get-MethodExact $journalType 'NextRevision'
  $recordAdmission=Get-MethodExact $journalType 'RecordAdmission'
  $recordTerminal=Get-MethodExact $journalType 'RecordTerminal'
  $read=Get-MethodExact $journalType 'ReadTerminal'
  $lease=Enter-ViaExecutionCycle
  Assert-True ($lease -is [IO.FileStream]) 'REAL_ENGINE_LOCK_HANDLE'
  $other=Enter-ViaExecutionCycle
  Assert-True ($null -eq $other) 'SAME_ENGINE_LOCK_EXCLUDES_SECOND_ACQUISITION'
  $provision.Invoke($journal,[object[]]@($lease)) | Out-Null
  $revision=[long]$next.Invoke($journal,[object[]]@($lease))
  Assert-True ($revision -eq 1) 'NATIVE_JOURNAL_ACCEPTS_ACTUAL_ENGINE_HANDLE'
  $intent=New-Internal $bindingType ([object[]]@(('b'*64),[int]1,('c'*64),('d'*64),('e'*64),('f'*32),('1'*64),('2'*64),$revision))
  $recordAdmission.Invoke($journal,[object[]]@($lease,$intent)) | Out-Null
  $terminalRevision=[long]$next.Invoke($journal,[object[]]@($lease))
  Assert-True ($terminalRevision -eq 2) 'ADMISSION_DURABLE_BEFORE_SYNTHETIC_TERMINAL'
  $evidence=[Text.Encoding]::ASCII.GetBytes('isolated fixture only; no command executed')
  $argsForTerminal=New-Object 'object[]' 4
  $argsForTerminal[0]=$lease
  $argsForTerminal[1]=$intent
  $argsForTerminal[2]=$terminalRevision
  $argsForTerminal[3]=$evidence
  $recordTerminal.Invoke($journal,$argsForTerminal) | Out-Null
  Assert-True ($next.Invoke($journal,[object[]]@($lease)) -eq 3) 'TERMINAL_REVISION_COMMITTED_UNDER_SAME_HANDLE'
  $lease.Dispose()
  Expect-Rejection { $next.Invoke($journal,[object[]]@($lease)) } 'DISPOSED_HANDLE_CANNOT_ALLOCATE'
  $lease=$null
  # Read-only historical lookup needs no new lock or action grant.
  $query=New-Internal $queryType ([object[]]@(('a'*64),('b'*64),[int]1,('c'*64),('d'*64),('e'*64)))
  $terminal=$read.Invoke($journal,[object[]]@($query,('1'*64),('2'*64)))
  $returnedRevision=$terminal.GetType().GetField('Revision',$flags).GetValue($terminal)
  Assert-True ($returnedRevision -eq 2) 'HISTORICAL_READ_WITHOUT_EXECUTION_GRANT'
  $copyMethod=Get-MethodExact ($terminal.GetType()) 'CopyEvidence'
  $returnedEvidence=$copyMethod.Invoke($terminal,[object[]]@())
  Assert-True ([Convert]::ToBase64String($returnedEvidence) -ceq [Convert]::ToBase64String($evidence)) 'EXACT_SYNTHETIC_EVIDENCE_ROUNDTRIP'
  $lease=Enter-ViaExecutionCycle
  Assert-True ($lease -is [IO.FileStream]) 'ENGINE_CAN_REACQUIRE_AFTER_RELEASE'
  Assert-True ($next.Invoke($journal,[object[]]@($lease)) -eq 3) 'LOOKUP_DID_NOT_ADVANCE_REVISION'
  Write-Host 'PACKAGED_ENGINE_LANE_JOURNAL_INTEROP_PASS=10'
  Write-Host 'Isolated fixture only: no producer, endpoint, pairing, actual action or signature authorized.'
} finally {
  if ($null -ne $other) { $other.Dispose() }
  if ($null -ne $lease) { $lease.Dispose() }
  if ([IO.Directory]::Exists($root)) { [IO.Directory]::Delete($root,$true) }
}
