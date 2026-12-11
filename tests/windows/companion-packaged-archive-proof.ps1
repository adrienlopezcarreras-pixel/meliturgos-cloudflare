[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$Archive,
    [Parameter(Mandatory=$true)][string]$SourceRoot
)
$ErrorActionPreference='Stop'
# CI-only proof for an archive already built and verified by this job.
# The fixture never activates an app, displays consent, or grants control.
$root=Join-Path ([IO.Path]::GetTempPath()) ('mel-packaged-archive-'+[guid]::NewGuid().ToString('N'))
try {
    [void][IO.Directory]::CreateDirectory($root)
    Expand-Archive -LiteralPath $Archive -DestinationPath $root
    $files=@('MEL-Packaged-Catalog.ps1','MEL-Packaged-Process-Identity.ps1','MEL-Packaged-Local-Launch.ps1','Applications-Store-MEL.cmd')
    foreach ($name in $files) {
        $path=Join-Path $root $name
        $source=Join-Path $SourceRoot $name
        if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "PACKAGED_ARCHIVE_MISSING:$name" }
        if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw "PACKAGED_ARCHIVE_SOURCE_MISSING:$name" }
        # The unsigned qualification artifact must carry the exact tested bytes.
        if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -cne
            (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash) { throw "PACKAGED_ARCHIVE_SOURCE_MISMATCH:$name" }
        if ([IO.Path]::GetExtension($name) -ceq '.ps1') {
            $tokens=$null; $errors=$null
            [void][System.Management.Automation.Language.Parser]::ParseFile($path,[ref]$tokens,[ref]$errors)
            if (@($errors).Count -ne 0) { throw "PACKAGED_ARCHIVE_PARSE_FAILED:$name" }
        }
    }
    $engine=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $launch=Join-Path $root 'MEL-Packaged-Local-Launch.ps1'
    $output=@(& $engine -NoLogo -NoProfile -NonInteractive -File $launch -FixtureOnly)
    if ($LASTEXITCODE -ne 0 -or $output.Count -ne 1 -or $output[0] -cne 'COMPANION_PACKAGED_LOCAL_LAUNCH_FIXTURES_OK') {
        throw 'PACKAGED_ARCHIVE_NATIVE_FIXTURE_FAILED'
    }
    Write-Output 'COMPANION_PACKAGED_ARCHIVE_NATIVE_PROOF_OK'
} finally {
    if (Test-Path -LiteralPath $root -PathType Container) {
        Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
    }
}
