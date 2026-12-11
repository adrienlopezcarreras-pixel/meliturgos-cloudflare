import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

// Windows PowerShell 5.1 reads a BOM-less script as ANSI: one "—" became
// "â€”", whose curly quote broke the Grand nettoyage button (25/10).
test('every Companion PowerShell script is ASCII or UTF-8 with BOM', () => {
  for (const name of readdirSync('windows-companion').filter(file => file.endsWith('.ps1'))) {
    const bytes = readFileSync(`windows-companion/${name}`);
    const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
    assert.ok(bom || bytes.every(byte => byte < 0x80), name);
  }
});

test('restarts and updates never leave a stale cleanup script installed', () => {
  const cs = readFileSync('windows-companion/MEL-Companion.cs', 'utf8');
  assert.match(cs, /File\.GetLastWriteTimeUtc\(from\) > File\.GetLastWriteTimeUtc\(to\)/);
  const update = readFileSync('windows-companion/Update-MEL-Computer-Companion.ps1', 'utf8');
  assert.match(update, /'MEL-Sauvegarde-Locale-D1\.ps1'/);
  assert.match(update, /COMPANION_PACKAGE_SCRIPT_INVALID/);
  assert.ok(update.indexOf('$supportFiles = $requiredEngineFiles + @(') < update.indexOf('deja a jour'));
  assert.ok(update.indexOf("Read-Host 'Confirmer la mise a jour native et des scripts ? Tapez METTRE_A_JOUR'") < update.lastIndexOf('Install-SupportUpdates -names $supportUpdates'));
  assert.match(update, /'mel-companion-mcp\.mjs'/);
  assert.match(update, /'Start-MEL-Companion-MCP\.ps1'/);
  assert.match(update, /Assert-SupportBytes \$staged \$name/);
  assert.match(update, /COMPANION_SUPPORT_PACKAGE_BYTES_CHANGED/);
  assert.match(update, /\[System\.IO\.File\]::Replace\(\$staged,\$to,\[NullString\]::Value\)/);
  assert.match(update, /Move-Item -LiteralPath \$staged -Destination \$to -Force/);
  assert.match(update, /Copy-Item -LiteralPath \$entry\.Backup -Destination \$entry\.Path -Force/);
  assert.match(update, /COMPANION_NATIVE_STOP_UNCONFIRMED/);
  assert.match(update, /COMPANION_ENGINE_STOP_UNCONFIRMED/);
});

test('native npm/wrangler stderr notices never abort the local backup', () => {
  const backup = readFileSync('windows-companion/MEL-Sauvegarde-Locale-D1.ps1', 'utf8');
  assert.equal((backup.match(/& (npx|node) /g) || []).length, (backup.match(/Invoke-Native \{ & (npx|node) /g) || []).length);
  const cleanup = readFileSync('windows-companion/MEL-Grand-Nettoyage.ps1', 'utf8');
  assert.match(cleanup, /\$backupExit=\$LASTEXITCODE/);
});

test('the local backup never waits on a hidden prompt and streams its log', () => {
  const backup = readFileSync('windows-companion/MEL-Sauvegarde-Locale-D1.ps1', 'utf8');
  assert.match(backup, /\$env:WRANGLER_SEND_METRICS = 'false'/);
  assert.match(backup, /\$env:CI = 'true'/);
  assert.ok(backup.indexOf("$env:CI = 'true'") < backup.indexOf('d1 export'));
  const cleanup = readFileSync('windows-companion/MEL-Grand-Nettoyage.ps1', 'utf8');
  assert.match(cleanup, /& \$backupScript 2>&1 \| ForEach-Object \{ Report "\$_" \}/);
});

test('production row counts are queried in batches that fit the Windows command line', () => {
  const backup = readFileSync('windows-companion/MEL-Sauvegarde-Locale-D1.ps1', 'utf8');
  assert.match(backup, /\$i \+= 20/);
  assert.match(backup, /\$batch = \$names\[/);
});

test('the isolated restore runs in one transaction and ignores the export transaction markers', () => {
  const backup = readFileSync('windows-companion/MEL-Sauvegarde-Locale-D1.ps1', 'utf8');
  assert.match(backup, /PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; BEGIN/);
  assert.match(backup, /db\.exec\('COMMIT'\)/);
  assert.match(backup, /BEGIN\( TRANSACTION\)\?\|COMMIT/);
});

test('the GitHub cleanup reads the repository without a trailing slash', () => {
  const script = readFileSync('windows-companion/MEL-Nettoyage-GitHub.ps1', 'utf8');
  assert.match(script, /\$endpoint= if\(\$path\)\{"repos\/\$Repo\/\$path"\}else\{"repos\/\$Repo"\}/);
});

test('native Companion updater starts the installed executable, not the extracted ZIP copy', () => {
  const update = readFileSync('windows-companion/Update-MEL-Computer-Companion.ps1', 'utf8');
  assert.match(update, /\$stagedExe = \$installedExe \+ '\.new\.exe'/);
  assert.match(update, /\[System\.IO\.File\]::Replace\(\$stagedExe,\$installedExe,\[NullString\]::Value\)/);
  assert.match(update, /Start-Process -FilePath \$installedExe -PassThru/);
  assert.doesNotMatch(update, /Start-Process -FilePath \$packageExe/);
  assert.match(update, /COMPANION_NATIVE_RUNNING_FROM_NON_INSTALLED_PATH/);
  assert.match(update, /COMPANION_NATIVE_STAGING_HASH_MISMATCH/);
  assert.match(update, /Copy-Item -LiteralPath \$backupExe -Destination \$installedExe -Force/);
});

test('MCP/support files are committed only after the installed native process and engine pass verification', () => {
  const update = readFileSync('windows-companion/Update-MEL-Computer-Companion.ps1', 'utf8');
  const installFunction = update.slice(update.indexOf('function Install-SupportUpdates'), update.indexOf('$nativeUpdateNeeded ='));
  assert.match(installFunction, /Assert-SupportBytes \$from \$name/);
  assert.match(installFunction, /Assert-SupportBytes \$staged \$name/);
  assert.ok(installFunction.indexOf('Assert-SupportBytes $staged $name') < installFunction.indexOf('[System.IO.File]::Replace'));
  assert.match(installFunction, /\[System\.IO\.File\]::Replace\(\$staged,\$to,\[NullString\]::Value\)/);
  assert.match(installFunction, /COMPANION_SUPPORT_ROLLBACK_FAILED/);
  assert.match(installFunction, /throw \$supportError/);
  const consent = update.indexOf("Read-Host 'Confirmer la mise a jour native et des scripts ? Tapez METTRE_A_JOUR'");
  const invocation = update.lastIndexOf('Install-SupportUpdates -names $supportUpdates');
  const processPath = update.indexOf('COMPANION_NATIVE_RUNNING_FROM_NON_INSTALLED_PATH');
  const engineHash = update.indexOf('COMPANION_EMBEDDED_ENGINE_INSTALL_HASH_MISMATCH');
  assert.ok(consent >= 0 && invocation > consent);
  assert.ok(processPath > consent && engineHash > processPath);
  assert.ok(invocation > engineHash, 'support assets must wait until native EXE and embedded engine are verified');
  assert.match(update, /Install-SupportUpdates -names \$supportUpdates/);
});

test('updater restores the previous EXE only after the new EXE was actually replaced', () => {
  const update = readFileSync('windows-companion/Update-MEL-Computer-Companion.ps1', 'utf8');
  assert.match(update, /\$nativeReplaced = \$false/);
  assert.match(update, /\[System\.IO\.File\]::Replace\(\$stagedExe,\$installedExe,\[NullString\]::Value\)\s+\$nativeReplaced = \$true/);
  const catchBlock = update.slice(update.indexOf('} catch {\n  $upgradeError = $_'));
  assert.match(catchBlock, /if \(\$nativeReplaced\)\s*\{/);
  assert.ok(catchBlock.indexOf('if ($nativeReplaced)') < catchBlock.indexOf('Copy-Item -LiteralPath $backupExe'));
  assert.match(catchBlock, /COMPANION_UPDATE_FAILED_NO_AUTOMATIC_RESTART/);
  assert.doesNotMatch(catchBlock, /Start-Process\b/);
});


test('updater installs the portrait expected beside the executable and restores a previously absent engine', () => {
  const update = readFileSync('windows-companion/Update-MEL-Computer-Companion.ps1', 'utf8');
  const desktop = readFileSync('windows-companion/MEL-Companion.cs', 'utf8');
  const build = readFileSync('scripts/build-windows-release.ps1', 'utf8');
  assert.match(desktop, /MEL-portrait\.png/);
  assert.match(build, /MEL-portrait\.png/);
  assert.match(update, /'MEL-portrait\.png'/);
  assert.match(update, /\$portraitReplaced = \$false/);
  assert.match(update, /Assert-SupportBytes \$packagePortrait 'MEL-portrait\.png'/);
  assert.match(update, /Assert-SupportBytes \$stagedPortrait 'MEL-portrait\.png'/);
  assert.match(update, /\$portraitReplaced = \$true/);
  assert.match(update, /\[System\.IO\.File\]::Replace\(\$stagedPortrait,\$installedPortrait,\[NullString\]::Value\)/);
  const portraitInstall = update.indexOf("if ($supportUpdates -contains 'MEL-portrait.png')");
  const nativeStart = update.indexOf('$started = Start-Process -FilePath $installedExe -PassThru');
  const rollback = update.slice(update.indexOf('} catch {\n  $upgradeError = $_'));
  assert.ok(portraitInstall > 0 && portraitInstall < nativeStart, 'portrait must be installed before WinForms startup');
  assert.match(rollback, /if \(\$portraitReplaced\)/);
  assert.match(rollback, /Copy-Item -LiteralPath \$backupPortrait -Destination \$installedPortrait -Force/);
  assert.match(rollback, /!\$hadBackupPortrait[\s\S]*?Remove-Item -LiteralPath \$installedPortrait -Force/);
  assert.match(update, /\$hadBackupEngine = Test-Path -LiteralPath \$installedEngine -PathType Leaf/);

  assert.match(rollback, /\$hadBackupEngine -and .*\$backupEngine/);
  assert.match(rollback, /!\$hadBackupEngine[\s\S]*?Remove-Item -LiteralPath \$installedEngine -Force/);
});

test('owner updater launches its confirmation shell in a dedicated Windows Terminal window', () => {
  const launcher = readFileSync('windows-companion/Mettre-a-jour-MEL.cmd', 'utf8');
  assert.match(launcher, /wt\.exe/);
  assert.match(launcher, /"%WT_EXE%" -w new powershell\.exe -NoProfile -ExecutionPolicy Bypass -File/);
  assert.match(launcher, /%~dp0Update-MEL-Computer-Companion\.ps1/);
  assert.match(launcher, /Windows Terminal est requis pour isoler la confirmation/);
  assert.doesNotMatch(launcher, /^powershell\.exe -NoProfile -ExecutionPolicy Bypass -File/m);
});

test('native updater requires and validates all three diagnostic engine files before owner approval', () => {
  const update = readFileSync('windows-companion/Update-MEL-Computer-Companion.ps1', 'utf8');
  const required = update.slice(update.indexOf('$requiredEngineFiles = @('), update.indexOf('$supportFiles ='));
  for (const name of ['MEL-PowerShell-Engine.psm1', 'MEL-PowerShell-Worker.ps1', 'Test-MEL-PowerShell-Engine.ps1']) {
    assert.ok(required.includes("'" + name + "'"));
  }
  assert.match(required, /foreach \(\$name in \$requiredEngineFiles\)/);
  assert.match(required, /COMPANION_PACKAGE_ENGINE_BUNDLE_INCOMPLETE/);
  assert.match(update, /\$supportFiles = \$requiredEngineFiles \+ @\(/);
  assert.match(update, /GetExtension\(\$name\) -in @\('\.ps1','\.psm1'\)/);
  assert.ok(update.indexOf('COMPANION_PACKAGE_ENGINE_BUNDLE_INCOMPLETE') < update.indexOf('Read-Host'));
  assert.ok(update.indexOf('COMPANION_PACKAGE_SCRIPT_INVALID') < update.indexOf('Read-Host'));
  assert.match(update, /Install-SupportUpdates -names \$supportUpdates/);
});

test('native updater verifies publisher and installs the exact signed engine before startup', () => {
  const update = readFileSync('windows-companion/Update-MEL-Computer-Companion.ps1', 'utf8');
  const signature = update.indexOf('COMPANION_NATIVE_PACKAGE_SIGNATURE_INVALID');
  const consent = update.indexOf("Read-Host 'Confirmer la mise a jour native et des scripts ? Tapez METTRE_A_JOUR'");
  const stop = update.indexOf('COMPANION_ENGINE_STOP_UNCONFIRMED');
  const stage = update.indexOf('COMPANION_ENGINE_STAGING_HASH_MISMATCH');
  const install = update.indexOf('[System.IO.File]::Replace($stagedEngine,$installedEngine,[NullString]::Value)');
  const launch = update.indexOf('$started = Start-Process -FilePath $installedExe');
  const finalHash = update.indexOf('COMPANION_EMBEDDED_ENGINE_INSTALL_HASH_MISMATCH');
  assert.ok(signature > 0 && signature < consent && consent < stop && stop < stage &&
    stage < install && install < launch && launch < finalHash);
  assert.match(update, /Get-AuthenticodeSignature -LiteralPath \$Path/);
  assert.match(update, /@\(\$PSCommandPath,\$packageExe,\$packageEngine\)/);
  assert.match(update, /COMPANION_NATIVE_PACKAGE_SIGNER_MISMATCH/);
  assert.equal((update.match(/\$expectedEngineHash = \(Get-FileHash -LiteralPath \$packageEngine -Algorithm SHA256\)\.Hash/g)||[]).length,1);
  assert.match(update, /Copy-Item -LiteralPath \$backupEngine -Destination \$installedEngine -Force/);
});

test('native updater pins an independently approved publisher and rechecks staged and installed bytes', () => {
  const update = readFileSync('windows-companion/Update-MEL-Computer-Companion.ps1', 'utf8');
  assert.match(update, /param\(\[string\]\$ExpectedSignerThumbprint = '', \[string\]\$ExpectedManifestSha256 = ''\)/);
  assert.match(update, /\$approvedPublisher = Get-ValidPublisher \$installedExe/);
  assert.match(update, /COMPANION_NATIVE_PUBLISHER_PIN_REQUIRED/);
  assert.match(update, /\$packageSigner -cne \$approvedPublisher/);
  const check = update.slice(update.indexOf('function Assert-PinnedPackageFile'),update.indexOf('$nativeUpdateNeeded ='));
  const hash = 'Get-FileHash -LiteralPath $Path -Algorithm SHA256';
  const signature = check.indexOf('Get-ValidPublisher $Path');
  assert.ok(check.indexOf(hash) < signature && signature < check.lastIndexOf(hash));
  const consent = update.indexOf("if ($approval -cne 'METTRE_A_JOUR')");
  const backup = update.indexOf('Copy-Item -LiteralPath $installedExe -Destination $backupExe');
  const nativeStage = update.indexOf('Assert-PinnedPackageFile $stagedExe $newHash $approvedPublisher');
  const engineStage = update.indexOf('Assert-PinnedPackageFile $stagedEngine $expectedEngineHash $approvedPublisher');
  const nativeReplace = update.indexOf('[System.IO.File]::Replace($stagedExe,$installedExe');
  const engineReplace = update.indexOf('[System.IO.File]::Replace($stagedEngine,$installedEngine');
  const launch = update.indexOf('$started = Start-Process -FilePath $installedExe');
  assert.ok(consent < update.lastIndexOf('Assert-PinnedPackageFile $packageExe $newHash $approvedPublisher'));
  assert.ok(update.lastIndexOf('Assert-PinnedPackageFile $packageExe $newHash $approvedPublisher') < backup);
  assert.ok(nativeStage < nativeReplace && engineStage < engineReplace);
  assert.ok(engineReplace < update.indexOf('Assert-PinnedPackageFile $installedEngine $expectedEngineHash $approvedPublisher') &&
    update.indexOf('Assert-PinnedPackageFile $installedEngine $expectedEngineHash $approvedPublisher') < launch);
  assert.ok(nativeReplace < update.indexOf('Assert-PinnedPackageFile $installedExe $newHash $approvedPublisher') &&
    update.indexOf('Assert-PinnedPackageFile $installedExe $newHash $approvedPublisher') < launch);
});

test('support bytes are independently pinned before consent and after consent', () => {
  const update = readFileSync('windows-companion/Update-MEL-Computer-Companion.ps1', 'utf8');
  assert.match(update, /COMPANION_SUPPORT_MANIFEST_PIN_REQUIRED/);
  assert.match(update, /COMPANION_SUPPORT_MANIFEST_HASH_MISMATCH/);
  assert.match(update, /COMPANION_SUPPORT_MANIFEST_ENTRY_MISSING/);
  const check = update.slice(update.indexOf('function Assert-SupportBytes'),update.indexOf('function Install-SupportUpdates'));
  assert.match(check, /Get-FileHash -LiteralPath \$Path -Algorithm SHA256\)\.Hash -ine \$supportPins\[\$Name\]/);
  const consent = update.indexOf("if ($approval -cne 'METTRE_A_JOUR')");
  const sourceCheck = 'foreach ($name in $supportUpdates) { Assert-SupportBytes (Join-Path $PSScriptRoot $name) $name }';
  assert.ok(update.indexOf('COMPANION_SUPPORT_MANIFEST_HASH_MISMATCH') < consent);
  assert.ok(update.indexOf(sourceCheck) > consent);
  assert.ok(update.indexOf(sourceCheck) < update.indexOf('Copy-Item -LiteralPath $installedExe -Destination $backupExe'));
});
