# Run from a Visual Studio x64 developer PowerShell.
# Headers and import library must come from the matching Ollama build.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$IncludeDirectory,
    [Parameter(Mandatory=$true)][string]$GgmlIncludeDirectory,
    [Parameter(Mandatory=$true)][string]$ImportLibrary,
    [Parameter(Mandatory=$true)][string]$DllPath,
    [Parameter(Mandatory=$true)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ExpectedDllSha256,
    [Parameter(Mandatory=$true)][string]$OutputDirectory
)
$ErrorActionPreference = 'Stop'
$compiler = (Get-Command cl.exe -ErrorAction Stop).Source
$header = Join-Path $IncludeDirectory 'llama.h'
$ggml = Join-Path $GgmlIncludeDirectory 'ggml.h'
foreach ($file in @($header,$ggml,$ImportLibrary,$DllPath)) {
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing build input: $file" }
}
$hash = (Get-FileHash -LiteralPath $DllPath -Algorithm SHA256).Hash
if ($hash -ne $ExpectedDllSha256) { throw 'DLL fingerprint mismatch' }
$include = (Resolve-Path -LiteralPath $IncludeDirectory).Path
$ggmlInclude = (Resolve-Path -LiteralPath $GgmlIncludeDirectory).Path
$library = (Resolve-Path -LiteralPath $ImportLibrary).Path
$source = Join-Path $PSScriptRoot 'max2-native-tokenizer-probe.cpp'
New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
$out = (Resolve-Path -LiteralPath $OutputDirectory).Path
Push-Location $out
try {
    & $compiler /nologo /std:c++17 /EHsc /W4 /MD "/I$include" "/I$ggmlInclude" $source /link $library /MACHINE:X64 /OUT:max2-native-tokenizer-probe.exe
    if ($LASTEXITCODE -ne 0) { throw "Native probe build failed: $LASTEXITCODE" }
    if (!(Test-Path -LiteralPath 'max2-native-tokenizer-probe.exe' -PathType Leaf)) { throw 'Missing executable' }
    [pscustomobject]@{
        executable=(Join-Path $out 'max2-native-tokenizer-probe.exe')
        dllSha256=$hash
        headerSha256=(Get-FileHash -LiteralPath $header -Algorithm SHA256).Hash
        importLibrarySha256=(Get-FileHash -LiteralPath $library -Algorithm SHA256).Hash
        abiQualified=$false
        vocabularyOnlyQualified=$false
    } | ConvertTo-Json
} finally { Pop-Location }
