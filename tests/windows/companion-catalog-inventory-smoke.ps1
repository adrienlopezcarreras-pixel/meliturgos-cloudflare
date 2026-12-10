[CmdletBinding()]
param(
  [string]$EnginePath = (Join-Path $PSScriptRoot '..\..\assets\MEL-Computer-Companion.ps1'),
  [string[]]$RequiredAppName = @(),
  [switch]$FixtureOnly
)
$ErrorActionPreference = 'Stop'
# Read-only acceptance probe: parse the actual engine without executing its
# bootstrap, signing, networking, grant creation, or application launch.
$source = Get-Content -Raw -Encoding UTF8 -LiteralPath $EnginePath
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseInput($source,[ref]$tokens,[ref]$errors)
if ($errors.Count -ne 0) { throw 'CATALOG_ENGINE_PARSE_FAILED' }
foreach ($name in @('Select-SignedAppEntry','Get-SignedCatalogExecutable')) {
  $definition = $ast.Find({
    param($node)
    $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name
  },$true)
  if (-not $definition) { throw "CATALOG_FUNCTION_MISSING:$name" }
  . ([scriptblock]::Create($definition.Extent.Text))
}
function Get-CatalogNameOutcome($entries,[string]$name) {
  try {
    $entry = Select-SignedAppEntry $entries $name
    return @{state='unique';app_id=[string]$entry.AppID}
  } catch {
    switch ($_.Exception.Message) {
      'SIGNED_PROPOSAL_APP_NOT_FOUND' { return @{state='missing'} }
      'SIGNED_PROPOSAL_APP_NAME_NOT_UNIQUE' { return @{state='ambiguous'} }
      default { throw }
    }
  }
}
function Release-CatalogObject($object) {
  if ($null -ne $object -and [Runtime.InteropServices.Marshal]::IsComObject($object)) {
    [void][Runtime.InteropServices.Marshal]::ReleaseComObject($object)
  }
}
# The same exact-name resolver must fail closed on ambiguous catalog entries.
$fixture = @(
  [pscustomobject]@{Name='Fixture Alpha';AppID='alpha'},
  [pscustomobject]@{Name='Fixture Alpha';AppID='alpha'},
  [pscustomobject]@{Name='Fixture Beta';AppID='beta-1'},
  [pscustomobject]@{Name='Fixture Beta';AppID='beta-2'}
)
if ((Get-CatalogNameOutcome $fixture 'Fixture Alpha').state -ne 'unique') { throw 'CATALOG_DUPLICATE_ID_REGRESSION' }
if ((Get-CatalogNameOutcome $fixture 'Fixture Beta').state -ne 'ambiguous') { throw 'CATALOG_AMBIGUITY_REGRESSION' }
if ((Get-CatalogNameOutcome $fixture 'Fixture').state -ne 'missing') { throw 'CATALOG_PARTIAL_NAME_REGRESSION' }
if ($FixtureOnly) {
  [ordered]@{
    schema='companion.catalog.inventory-smoke.v1'
    engine_parse='ok'
    resolver_fixture='ok'
    catalog_read=$false
    launch_tested=$false
    control_tested=$false
  } | ConvertTo-Json -Compress
  return
}
$clock = [Diagnostics.Stopwatch]::StartNew()
$entries = @(Get-StartApps -ErrorAction Stop)
$eligible = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
$catalogErrors = 0
$shell = $null
$folder = $null
try {
  $shell = New-Object -ComObject Shell.Application -ErrorAction Stop
  $folder = $shell.NameSpace('shell:AppsFolder')
  if (-not $folder) { throw 'CATALOG_FOLDER_UNAVAILABLE' }
  foreach ($entry in $entries) {
    $item = $null
    try {
      $item = $folder.ParseName([string]$entry.AppID)
      if ($item -and (Get-SignedCatalogExecutable $item)) { [void]$eligible.Add([string]$entry.AppID) }
    } catch { $catalogErrors++ }
    finally { Release-CatalogObject $item }
  }
} finally {
  Release-CatalogObject $folder
  Release-CatalogObject $shell
}
$clock.Stop()
$required = @(
  foreach ($name in $RequiredAppName) {
    $match = Get-CatalogNameOutcome $entries $name
    $state = $match.state
    if ($state -eq 'unique') {
      $state = if ($eligible.Contains($match.app_id)) {'eligible'} else {'not_eligible'}
    }
    [pscustomobject]@{name=$name;state=$state}
  }
)
# Do not disclose the installed inventory or executable paths. This report
# certifies only resolver eligibility, never launch or interactive control.
$result = [ordered]@{
  schema='companion.catalog.inventory-smoke.v1'
  engine_parse='ok'
  resolver_fixture='ok'
  entries=$entries.Count
  eligible_unique_ids=$eligible.Count
  catalog_read_errors=$catalogErrors
  elapsed_ms=$clock.ElapsedMilliseconds
  requested_apps=$required
  launch_tested=$false
  control_tested=$false
}
$result | ConvertTo-Json -Depth 5
if (@($required | Where-Object {$_.state -ne 'eligible'}).Count -gt 0) { exit 2 }
if ($catalogErrors -gt 0) { exit 3 }
