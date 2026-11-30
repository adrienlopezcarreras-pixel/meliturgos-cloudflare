$ErrorActionPreference = 'Stop'
$enginePath = Join-Path $PSScriptRoot '..\..\assets\MEL-Computer-Companion.ps1'
$enginePath = (Resolve-Path -LiteralPath $enginePath).Path
$tokens = $null
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($enginePath,[ref]$tokens,[ref]$parseErrors)
if ($parseErrors.Count -ne 0) { throw 'SIGNED_HMAC_ENGINE_PARSE_FAILED' }

foreach ($name in @(
  'ConvertFrom-HexBytes',
  'ConvertTo-SignedCanonicalJsonString',
  'ConvertTo-SignedCanonicalNumber',
  'ConvertTo-SignedCanonicalJson',
  'Test-SignedProposal'
)) {
  $definition = $ast.Find({
    param($node)
    $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name
  },$true)
  if (-not $definition) { throw "SIGNED_HMAC_FUNCTION_MISSING:$name" }
  Invoke-Expression $definition.Extent.Text
}

$ComputerId = 'pc-signed-hmac-fixture'
$issuedAt = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$nonce = '0123456789abcdef0123456789abcdef'
$sampleText = '$PSVersionTable.PSVersion.ToString(); [Environment]::UserName; $env:COMPUTERNAME; ''MEL_POWERSHELL_DIRECT_OK'''
$bodyJson = '{"action":"windows.input.type","computer_id":"' + $ComputerId +
  '","issued_at":' + $issuedAt +
  ',"nonce":"' + $nonce +
  '","payload":{"expected_process":"WindowsTerminal","numbers":[-0,0.1,0.000001,1e-7,1e20,1e+21,9007199254740993],"text":"' +
  $sampleText.Replace('\','\\').Replace('"','\"') +
  '"},"schema":"vi.companion.signed-request.v1"}'
$proposal = ConvertFrom-Json -InputObject $bodyJson

$expectedCanonical = '{"action":"windows.input.type","computer_id":"' + $ComputerId +
  '","issued_at":' + $issuedAt +
  ',"nonce":"' + $nonce +
  '","payload":{"expected_process":"WindowsTerminal","numbers":[0,0.1,0.000001,1e-7,100000000000000000000,1e+21,9007199254740992],"text":"$PSVersionTable.PSVersion.ToString(); [Environment]::UserName; $env:COMPUTERNAME; ''MEL_POWERSHELL_DIRECT_OK''"},"schema":"vi.companion.signed-request.v1"}'
$actualCanonical = ConvertTo-SignedCanonicalJson $proposal
if ($actualCanonical -cne $expectedCanonical) {
  Write-Host ('EXPECTED_CANONICAL=' + $expectedCanonical)
  Write-Host ('ACTUAL_CANONICAL=' + $actualCanonical)
  throw 'SIGNED_HMAC_ECMASCRIPT_CANONICAL_MISMATCH'
}

# Independent deterministic HMAC fixture: the proposal is signed over the
# known ECMAScript canonical byte sequence, then checked by the engine's exact
# Test-SignedProposal implementation.
$key = New-Object byte[] 32
for ($i=0; $i -lt $key.Length; $i++) { $key[$i] = [byte]$i }
$hmac = New-Object System.Security.Cryptography.HMACSHA256 (,$key)
try {
  $signature = [BitConverter]::ToString(
    $hmac.ComputeHash([Text.Encoding]::UTF8.GetBytes($expectedCanonical))
  ).Replace('-','').ToLowerInvariant()
} finally { $hmac.Dispose() }

$proposal | Add-Member -Force NoteProperty signature $signature
if (-not (Test-SignedProposal $proposal $key)) { throw 'SIGNED_HMAC_ECMASCRIPT_SIGNATURE_REJECTED' }

# Check JSON.stringify-compatible escaping of quotes, backslashes, controls,
# apostrophes and non-ASCII text in a nested payload.
$escapeValue = 'quote" slash\ apostrophe' + [char]39 + ' accent ' + [char]0x00e9 + ' euro ' + [char]0x20ac + ' newline' + [Environment]::NewLine + 'end'
$escapeCanonical = ConvertTo-SignedCanonicalJson ([pscustomobject]@{text=$escapeValue})
$escapeExpected = '{"text":"quote\" slash\\ apostrophe' + [char]39 + ' accent ' + [char]0x00e9 + ' euro ' + [char]0x20ac + ' newline\nend"}'
if ($escapeCanonical -cne $escapeExpected) {
  Write-Host ('EXPECTED_ESCAPE=' + $escapeExpected)
  Write-Host ('ACTUAL_ESCAPE=' + $escapeCanonical)
  throw 'SIGNED_HMAC_ESCAPE_CANONICAL_MISMATCH'
}

Write-Host 'PASS: Windows PowerShell 5.1 canonical JSON matches ECMAScript for signed input including $, apostrophes, punctuation, quotes, backslashes, control characters and Unicode.'
Write-Host 'COMPANION_SIGNED_HMAC_CANONICAL_JSON_OK'
