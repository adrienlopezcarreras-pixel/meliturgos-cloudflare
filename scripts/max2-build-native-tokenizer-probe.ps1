# Build and qualify the native tokenizer probe against Ollama 0.40.25's pinned
# llama.cpp source. No arbitrary upstream master headers or libraries are accepted.
[CmdletBinding()]
param(
  [string]$IncludeDirectory='',
  [string]$GgmlIncludeDirectory='',
  [string]$ImportLibrary='',
  [string]$DllPath='',
  [ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ExpectedDllSha256='',
  [string]$OutputDirectory=(Join-Path $env:TEMP 'max2-native-tokenizer-probe'),
  [string]$OllamaTag='v0.40.25',
  [string]$LlamaCppRef=''
)
$ErrorActionPreference='Stop'
$compiler=(Get-Command cl.exe -ErrorAction Stop).Source
$cmake=(Get-Command cmake -ErrorAction Stop).Source
$git=(Get-Command git -ErrorAction Stop).Source
$materializedInclude=''
$materializedGgml=''
$materializedLlamaSource=''

if ([string]::IsNullOrWhiteSpace($IncludeDirectory)) {
  $root=Join-Path $OutputDirectory '_source'
  New-Item -ItemType Directory -Path $root -Force | Out-Null
  $ollamaRoot=Join-Path $root 'ollama'
  $llamaRoot=Join-Path $root 'llama.cpp'
  if (!(Test-Path -LiteralPath $ollamaRoot)) {
    & $git clone --depth 1 --branch $OllamaTag https://github.com/ollama/ollama.git $ollamaRoot
    if ($LASTEXITCODE -ne 0){throw "Ollama source checkout failed"}
  }
  $ollamaCommit=(& $git -C $ollamaRoot rev-parse HEAD | Select-Object -First 1).Trim()
  $pinned=([string](Get-Content -LiteralPath (Join-Path $ollamaRoot 'LLAMA_CPP_VERSION') -Raw)).Trim()
  if ([string]::IsNullOrWhiteSpace($LlamaCppRef)){$LlamaCppRef=$pinned}
  if ($LlamaCppRef -ne $pinned){throw "llama.cpp ref mismatch: $LlamaCppRef != $pinned"}
  if (!(Test-Path -LiteralPath $llamaRoot)) {
    & $git clone --depth 1 --branch $LlamaCppRef https://github.com/ggml-org/llama.cpp.git $llamaRoot
    if ($LASTEXITCODE -ne 0){throw "llama.cpp source checkout failed"}
  }
  $llamaCommit=([string](& $git -C $llamaRoot rev-parse HEAD)).Trim()
  & $git -C $llamaRoot apply (Join-Path $ollamaRoot 'llama\compat\001-llama-cpp-hooks.patch')
  if ($LASTEXITCODE -ne 0){throw "Ollama llama.cpp compatibility patch failed"}

  $build=Join-Path $root 'llama-cpp-build'
  $generator = switch -Regex ($env:VisualStudioVersion) {
    '^18\.' { 'Visual Studio 18 2026'; break }
    '^17\.' { 'Visual Studio 17 2022'; break }
    default { throw "Unsupported or missing VisualStudioVersion: $env:VisualStudioVersion" }
  }
  & $cmake -S (Join-Path $ollamaRoot 'llama\server') -B $build -G $generator -A x64 `
    "-DFETCHCONTENT_SOURCE_DIR_LLAMA_CPP=$llamaRoot" -DOLLAMA_LLAMA_CPP_SKIP_COMPAT_PATCH=ON `
    -DBUILD_SHARED_LIBS=ON -DGGML_NATIVE=OFF -DLLAMA_BUILD_TESTS=OFF `
    -DLLAMA_BUILD_EXAMPLES=OFF -DLLAMA_BUILD_SERVER=OFF -DLLAMA_CURL=OFF
  if ($LASTEXITCODE -ne 0){throw "llama.cpp configure failed"}
  & $cmake --build $build --config Release --target llama
  if ($LASTEXITCODE -ne 0){throw "llama.cpp build failed"}
  $materializedInclude=Join-Path $llamaRoot 'include'
  $ggmlHeader=Get-ChildItem -LiteralPath $llamaRoot -Filter ggml.h -Recurse -File |
    Where-Object{$_.FullName -match '[\\/]ggml[\\/]'}|Select-Object -First 1
  if ($null -eq $ggmlHeader){throw "ggml.h not found"}
  $materializedGgml=Split-Path -Parent $ggmlHeader.FullName
  $materializedLlamaSource=$llamaRoot
} else {
  $materializedInclude=(Resolve-Path -LiteralPath $IncludeDirectory).Path
  if ([string]::IsNullOrWhiteSpace($GgmlIncludeDirectory)){throw "GgmlIncludeDirectory required"}
  $materializedGgml=(Resolve-Path -LiteralPath $GgmlIncludeDirectory).Path
  $materializedLlamaSource=''
  $ollamaCommit=$null
  $pinned=$null
  $llamaCommit=$null
}

$header=Join-Path $materializedInclude 'llama.h'
$ggml=Join-Path $materializedGgml 'ggml.h'
foreach($file in @($header,$ggml)){if(!(Test-Path -LiteralPath $file -PathType Leaf)){throw "Missing build input: $file"}}
if (![string]::IsNullOrWhiteSpace($DllPath)) {
  if (!(Test-Path -LiteralPath $DllPath -PathType Leaf)){throw "Missing DLL input: $DllPath"}
  $dllHash=(Get-FileHash -LiteralPath $DllPath -Algorithm SHA256).Hash.ToLowerInvariant()
  if (![string]::IsNullOrWhiteSpace($ExpectedDllSha256) -and $dllHash -ne $ExpectedDllSha256.ToLowerInvariant()){throw "DLL fingerprint mismatch"}
}
New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
$out=(Resolve-Path -LiteralPath $OutputDirectory).Path
$source=Join-Path $PSScriptRoot 'max2-native-tokenizer-probe.cpp'
Push-Location $out
try {
  & $compiler /nologo /std:c++17 /EHsc /W4 /utf-8 "/I$materializedInclude" "/I$materializedGgml" $source /link /MACHINE:X64 /OUT:max2-native-tokenizer-probe.exe
  if ($LASTEXITCODE -ne 0){throw "Native probe build failed: $LASTEXITCODE"}
  if (!(Test-Path -LiteralPath 'max2-native-tokenizer-probe.exe' -PathType Leaf)){throw "Missing executable"}
  [pscustomobject]@{
    executable=(Join-Path $out 'max2-native-tokenizer-probe.exe')
    ollamaTag=$OllamaTag
    ollamaCommit=$ollamaCommit
    llamaCppRef=$pinned
    llamaCppCommit=$llamaCommit
    llamaHeaderSha256=(Get-FileHash -LiteralPath $header -Algorithm SHA256).Hash.ToLowerInvariant()
    ggmlHeaderSha256=(Get-FileHash -LiteralPath $ggml -Algorithm SHA256).Hash.ToLowerInvariant()
    dllSha256=$(if($DllPath){(Get-FileHash -LiteralPath $DllPath -Algorithm SHA256).Hash.ToLowerInvariant()}else{$null})
    abiQualified=$false
    vocabularyOnlyQualified=$false
  }|ConvertTo-Json
} finally { Pop-Location }
