# Isolated Windows PowerShell 5.1 qualification of owner updater preflight.
# Fake executable bytes and identity; no real user config or process operations.
$ErrorActionPreference = 'Stop'
$root = Join-Path ([IO.Path]::GetTempPath()) ('mel-updater-preflight-' + [Guid]::NewGuid().ToString('N'))
$oldLocal = $env:LOCALAPPDATA
$source = Join-Path $PSScriptRoot '../../windows-companion/Update-MEL-Computer-Companion.ps1'
$required = @('MEL-PowerShell-Engine.psm1','MEL-PowerShell-Worker.ps1','Test-MEL-PowerShell-Engine.ps1')
# The updater runs in its own script scope; capture a dedicated mutable
# fixture object rather than resolving $script:approval in the callee.
$fixturePrompt = @{ approval = $null; count = 0; mutationPath = ''; mutatedHash = '' }
$mockReadHost = {
  $fixturePrompt.count++
  if ($null -eq $fixturePrompt.approval) { throw 'UNEXPECTED_OWNER_PROMPT' }
  if ($fixturePrompt.mutationPath) {
    Set-Content -LiteralPath $fixturePrompt.mutationPath -Value 'changed after approval fixture' -Encoding ASCII
    $fixturePrompt.mutatedHash = (Get-FileHash -LiteralPath $fixturePrompt.mutationPath -Algorithm SHA256).Hash
  }
  return $fixturePrompt.approval
}.GetNewClosure()
Set-Item -Path Function:Read-Host -Value $mockReadHost
# Synthetic signature responses are used only for isolated policy tests.
# Unsigned-package case uses the real Authenticode cmdlet.
$fixtureSigner = @{ mode = ''; package = ''; installed = '' }
$mockSignature = {
  param([string]$LiteralPath)
  if (!$fixtureSigner.mode) { return Microsoft.PowerShell.Security\Get-AuthenticodeSignature -LiteralPath $LiteralPath }
  if ($LiteralPath -ceq $fixtureSigner.installed) {
    if ($fixtureSigner.mode -eq 'legacy') { return [pscustomobject]@{ Status = 'NotSigned'; SignerCertificate = $null } }
    $pin = 'A' * 40
  } elseif ($LiteralPath.StartsWith($fixtureSigner.package + [IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)) {
    $pin = if ($fixtureSigner.mode -eq 'foreign') { 'B' * 40 } else { 'A' * 40 }
  } else { throw 'UNEXPECTED_SIGNATURE_PATH' }
  return [pscustomobject]@{ Status = 'Valid'; SignerCertificate = [pscustomobject]@{ Thumbprint = $pin } }
}.GetNewClosure()
Set-Item -Path Function:Get-AuthenticodeSignature -Value $mockSignature
function Start-Process { throw 'UNEXPECTED_PROCESS_START' }
function Stop-Process { throw 'UNEXPECTED_PROCESS_STOP' }
function Get-CimInstance { throw 'UNEXPECTED_PROCESS_ENUMERATION' }
function Snapshot([string]$path) {
  return ((Get-ChildItem -LiteralPath $path -File -Recurse | Sort-Object FullName | ForEach-Object {
    $_.FullName + '|' + (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash
  }) -join "`n")
}
function Run-Case([string]$label,[string]$missing,[bool]$malformed,[string]$expected,[string]$approval = '',[bool]$changeSupport = $false,[bool]$missingInstalled = $false,[bool]$changeNative = $false,[string]$signerMode = '',[string]$expectedPin = '',[bool]$mutateAfterConsent = $false,[string]$manifestMode = 'valid') {
  $caseRoot = Join-Path $root $label
  $env:LOCALAPPDATA = Join-Path $caseRoot 'local'
  $mel = Join-Path $env:LOCALAPPDATA 'MEL'
  $package = Join-Path $caseRoot 'package'
  New-Item -ItemType Directory -Path $mel,$package -Force | Out-Null
  $updater = Join-Path $package 'Update-MEL-Computer-Companion.ps1'
  Copy-Item -LiteralPath $source -Destination $updater
  Set-Content -LiteralPath (Join-Path $mel 'computer.json') -Value '{"computer_id":"fixture-only","token_protected":"fixture-not-a-token"}' -Encoding ASCII
  foreach ($dir in @($mel,$package)) {
    Set-Content -LiteralPath (Join-Path $dir 'MEL-Companion.exe') -Value 'not an executable' -Encoding ASCII
    Set-Content -LiteralPath (Join-Path $dir 'MEL-Computer-Companion.ps1') -Value '$Version = "1.5.32"' -Encoding ASCII
    foreach ($name in $required) {
      Set-Content -LiteralPath (Join-Path $dir $name) -Value '# fixture script' -Encoding ASCII
    }
  }
  if ($changeNative) { Set-Content -LiteralPath (Join-Path $package 'MEL-Companion.exe') -Value 'different unsigned fixture' -Encoding ASCII }
  if ($missing) { Remove-Item -LiteralPath (Join-Path $package $missing) }
  if ($malformed) { Set-Content -LiteralPath (Join-Path $package 'MEL-PowerShell-Engine.psm1') -Value 'function broken {' -Encoding ASCII }
  $worker = 'MEL-PowerShell-Worker.ps1'
  if ($changeSupport) {
    Set-Content -LiteralPath (Join-Path $package $worker) -Value '# updated fixture worker' -Encoding ASCII
  }
  if ($missingInstalled) { Remove-Item -LiteralPath (Join-Path $mel $worker) }
  $manifestPin = ''
  if ($changeSupport -or $missingInstalled) {
    $manifestPath = Join-Path $package 'release-manifest.json'
    $entries = @($required | Where-Object { $_ -ne $worker -or $manifestMode -ne 'missing-entry' } | ForEach-Object {
      @{ name=$_; sha256=(Get-FileHash -LiteralPath (Join-Path $package $_) -Algorithm SHA256).Hash.ToLowerInvariant() }
    })
    @{ schema='mel.windows-release-manifest.v1'; platform='windows'; source_sha=('a'*40); files=$entries } |
      ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $manifestPath -Encoding UTF8
    if ($manifestMode -ne 'no-pin') { $manifestPin=(Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash }
    if ($manifestMode -eq 'wrong-pin') { $manifestPin='0'*64 }
  }
  $fixturePrompt.approval = if ($approval) { $approval } else { $null }
  $fixturePrompt.count = 0
  $fixturePrompt.mutationPath = if ($mutateAfterConsent) { if ($manifestMode -eq 'mutate-support') { Join-Path $package $worker } else { Join-Path $package 'MEL-Companion.exe' } } else { '' }
  $fixturePrompt.mutatedHash = ''
  $fixtureSigner.mode = $signerMode
  $fixtureSigner.package = $package
  $fixtureSigner.installed = Join-Path $mel 'MEL-Companion.exe'
  $before = Snapshot $caseRoot
  $beforeMutationHash = if ($mutateAfterConsent) { (Get-FileHash -LiteralPath $fixturePrompt.mutationPath -Algorithm SHA256).Hash } else { '' }
  if ($changeSupport -and $approval -ceq 'METTRE_A_JOUR' -and !$expected) {
    $oldWorker = Join-Path $mel $worker
    $newHash = (Get-FileHash -LiteralPath (Join-Path $package $worker) -Algorithm SHA256).Hash
    if ($missingInstalled) {
      $before = ((@($before -split "`n") + @($oldWorker + '|' + $newHash)) | Sort-Object) -join "`n"
    } else {
      $oldHash = (Get-FileHash -LiteralPath $oldWorker -Algorithm SHA256).Hash
      if ($oldHash -eq $newHash) { throw 'PREFLIGHT_FIXTURE_WORKER_NOT_CHANGED' }
      $before = $before.Replace(($oldWorker + '|' + $oldHash),($oldWorker + '|' + $newHash))
    }
  }
  $failure = $null
  try { & $updater -ExpectedSignerThumbprint $expectedPin -ExpectedManifestSha256 $manifestPin } catch { $failure = $_.Exception.Message }
  if ($expected) {
    if ($failure -ne $expected) { throw "PREFLIGHT_EXPECTED_ERROR:${label}:${failure}" }
  } elseif ($null -ne $failure) { throw "PREFLIGHT_UNEXPECTED_ERROR:${label}:${failure}" }
  $expectedPrompts = if ($approval) { 1 } else { 0 }
  if ($fixturePrompt.count -ne $expectedPrompts) { throw "PREFLIGHT_PROMPT_COUNT:$label" }
  if ($mutateAfterConsent) {
    if (!$fixturePrompt.mutatedHash -or $fixturePrompt.mutatedHash -ceq $beforeMutationHash) { throw 'FIXTURE_MUTATION_MISSING' }
    $before = $before.Replace(($fixturePrompt.mutationPath + '|' + $beforeMutationHash),($fixturePrompt.mutationPath + '|' + $fixturePrompt.mutatedHash))
  }
  if ((Snapshot $caseRoot) -cne $before) { throw "PREFLIGHT_CHANGED_FILES:$label" }
  if ($changeSupport -and $approval -ceq 'METTRE_A_JOUR' -and !$expected) {
    # Re-run the same approved package: no additional prompt, file writes or restart.
    $fixturePrompt.approval = $null
    $fixturePrompt.count = 0
    & $updater
    if ($fixturePrompt.count -ne 0 -or (Snapshot $caseRoot) -cne $before) { throw "PREFLIGHT_REPLAY_CHANGED_STATE:$label" }
    Write-Host "PASS idempotent-$label"
  }
  Write-Host "PASS $label"
}
try {
  foreach ($name in $required) {
    Run-Case ('missing-' + $name) $name $false "COMPANION_PACKAGE_ENGINE_BUNDLE_INCOMPLETE:$name"
  }
  Run-Case 'malformed-module' '' $true 'COMPANION_PACKAGE_SCRIPT_INVALID:MEL-PowerShell-Engine.psm1'
  Run-Case 'identical-complete-bundle' '' $false ''
  Run-Case 'owner-declines-support-update' '' $false 'COMPANION_UPDATE_NOT_APPROVED' 'REFUSER' $true
  Run-Case 'owner-approves-support-only-update' '' $false '' 'METTRE_A_JOUR' $true
  Run-Case 'owner-restores-missing-installed-worker' '' $false '' 'METTRE_A_JOUR' $true $true
  Run-Case 'reject-unsigned-native-package' '' $false 'COMPANION_NATIVE_PACKAGE_SIGNATURE_INVALID' '' $false $false $true
  Run-Case 'reject-different-valid-publisher' '' $false 'COMPANION_NATIVE_PACKAGE_SIGNER_MISMATCH' '' $false $false $true 'foreign'
  Run-Case 'legacy-requires-approved-pin' '' $false 'COMPANION_NATIVE_PUBLISHER_PIN_REQUIRED' '' $false $false $true 'legacy'
  Run-Case 'reject-invalid-explicit-pin' '' $false 'COMPANION_NATIVE_PUBLISHER_PIN_INVALID' '' $false $false $true 'legacy' 'bad-pin'
  Run-Case 'explicit-approved-pin-still-requires-consent' '' $false 'COMPANION_UPDATE_NOT_APPROVED' 'REFUSER' $false $false $true 'legacy' ('A' * 40)
  Run-Case 'reject-mutation-after-consent' '' $false 'COMPANION_NATIVE_PACKAGE_BYTES_CHANGED' 'METTRE_A_JOUR' $false $false $true 'same' '' $true
  Run-Case 'reject-support-without-pin' '' $false 'COMPANION_SUPPORT_MANIFEST_PIN_REQUIRED' '' $true $false $false '' '' $false 'no-pin'
  Run-Case 'reject-support-wrong-pin' '' $false 'COMPANION_SUPPORT_MANIFEST_HASH_MISMATCH' '' $true $false $false '' '' $false 'wrong-pin'
  Run-Case 'reject-support-missing-entry' '' $false 'COMPANION_SUPPORT_MANIFEST_ENTRY_MISSING:MEL-PowerShell-Worker.ps1' '' $true $false $false '' '' $false 'missing-entry'
  Run-Case 'reject-support-mutation-after-consent' '' $false 'COMPANION_SUPPORT_PACKAGE_BYTES_CHANGED:MEL-PowerShell-Worker.ps1' 'METTRE_A_JOUR' $true $false $false '' '' $true 'mutate-support'
  Write-Host 'WINDOWS_COMPANION_UPDATER_PREFLIGHT=18/18'
} finally {
  $env:LOCALAPPDATA = $oldLocal
  if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
}
