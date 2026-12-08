# Launch the read-only MEL Companion MCP stdio adapter on Windows.
# Configure MEL_MCP_SERVER_URL and MEL_MCP_OWNER_TOKEN in the local MCP client's secret environment.
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$adapter=Join-Path $PSScriptRoot 'mel-companion-mcp.mjs'
if (-not (Test-Path -LiteralPath $adapter -PathType Leaf)) { $adapter=Join-Path $root 'tools\mel-companion-mcp.mjs' }
if (-not (Test-Path -LiteralPath $adapter -PathType Leaf)) { throw 'MEL_MCP_ADAPTER_MISSING' }
# Match the adapter's case-sensitive process-local guard. Missing or explicitly
# disabled flag retains the existing remote configuration checks.
$localFlag=[Environment]::GetEnvironmentVariable('MEL_MCP_LOCAL_ONLY','Process')
$localOnly=($null -ne $localFlag -and $localFlag -cne '0' -and $localFlag -cne 'false')
if ($localOnly) {
    # Never pass remote credentials to the disabled adapter.
    Remove-Item Env:MEL_MCP_SERVER_URL -ErrorAction SilentlyContinue
    Remove-Item Env:MEL_MCP_OWNER_TOKEN -ErrorAction SilentlyContinue
    $env:MEL_MCP_LOCAL_ONLY='1'
} else {
    if ([string]::IsNullOrWhiteSpace($env:MEL_MCP_SERVER_URL) -or [string]::IsNullOrWhiteSpace($env:MEL_MCP_OWNER_TOKEN)) { throw 'MEL_MCP_CONFIGURATION_MISSING' }
    if ($env:MEL_MCP_OWNER_TOKEN.Length -gt 4096 -or $env:MEL_MCP_OWNER_TOKEN -match '[\r\n]') { throw 'MEL_MCP_OWNER_TOKEN_INVALID' }
    $serverUri=$null
    if (-not [Uri]::TryCreate($env:MEL_MCP_SERVER_URL,[UriKind]::Absolute,[ref]$serverUri) -or $serverUri.Scheme -ne 'https' -or -not $env:MEL_MCP_SERVER_URL.EndsWith('/') -or -not [string]::IsNullOrEmpty($serverUri.UserInfo) -or -not [string]::IsNullOrEmpty($serverUri.Query) -or -not [string]::IsNullOrEmpty($serverUri.Fragment) -or $serverUri.AbsolutePath -ne '/') { throw 'MEL_MCP_SERVER_URL_INVALID' }
}
$node=Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $node) { throw 'MEL_MCP_NODE_MISSING' }
$versionLine=(& $node.Source --version 2>$null)
if ($LASTEXITCODE -ne 0 -or $versionLine -notmatch '^v(\d+)\.') { throw 'MEL_MCP_NODE_VERSION_UNAVAILABLE' }
if ([int]$Matches[1] -lt 22) { throw 'MEL_MCP_NODE_22_REQUIRED' }
& $node.Source $adapter
exit $LASTEXITCODE
