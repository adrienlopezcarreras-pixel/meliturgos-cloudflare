# Read-only diagnostic; does not load a DLL or initialize a model.
param([string]$DllPath = (Join-Path (Split-Path (Get-Command ollama -ErrorAction Stop).Source) 'lib\ollama\libllama.dll'))
$ErrorActionPreference = 'Stop'
$b = [IO.File]::ReadAllBytes($DllPath)
function U16([int]$o) { [BitConverter]::ToUInt16($b,$o) }
function U32([int]$o) { [BitConverter]::ToUInt32($b,$o) }
if ((U16 0) -ne 0x5a4d) { throw 'Not an MZ image' }
$pe = U32 60
if ((U32 $pe) -ne 0x4550) { throw 'Not a PE image' }
$opt = $pe + 24
$magic = U16 $opt
if ($magic -eq 0x20b) { $dir = $opt + 112 }
elseif ($magic -eq 0x10b) { $dir = $opt + 96 }
else { throw 'Unsupported optional header' }
$sections = $opt + (U16 ($pe+20))
function Rva([uint32]$r) {
    for ($i=0; $i -lt (U16 ($pe+6)); $i++) {
        $s=$sections+40*$i
        $va=U32 ($s+12); $size=U32 ($s+16); $raw=U32 ($s+20)
        if ($r -ge $va -and ([long]$r-$va) -lt $size) {
            $offset=[long]$raw+$r-$va
            if ($offset -ge $b.Length) { throw 'RVA outside file' }
            return [int]$offset
        }
    }
    throw "Unmapped RVA: $r"
}
$exportRva=U32 $dir
if ($exportRva -eq 0) { throw 'No export directory' }
$e=Rva $exportRva
$n=U32 ($e+24)
if ($n -gt 1000000) { throw 'Invalid export count' }
$names=Rva (U32 ($e+32))
$exports=@(for ($i=0; $i -lt $n; $i++) {
    $start=Rva (U32 ($names+4*$i))
    $end=$start
    while ($end -lt $b.Length -and $b[$end] -ne 0) { $end++ }
    if ($end -eq $b.Length) { throw 'Unterminated export name' }
    [Text.Encoding]::ASCII.GetString($b,$start,$end-$start)
})
$required=@('llama_backend_init','llama_model_default_params','llama_model_load_from_file','llama_model_get_vocab','llama_tokenize','llama_model_free')
$missing=@($required | Where-Object { $exports -cnotcontains $_ })
[pscustomobject]@{
    sha256=(Get-FileHash -LiteralPath $DllPath -Algorithm SHA256).Hash
    machine=(U16 ($pe+4))
    requiredExports=$required
    missingExports=$missing
    exportsPresent=($missing.Count -eq 0)
    abiQualified=$false
    vocabularyOnlyQualified=$false
} | ConvertTo-Json -Depth 4
if ($missing.Count -ne 0) { exit 1 }
