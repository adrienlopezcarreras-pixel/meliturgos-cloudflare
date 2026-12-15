import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL('../../' + path, import.meta.url), 'utf8');

test('packaged MINI installer reaches the installed button path without executing or requiring the read-only bundle', async () => {
  const source=await read('windows-companion/MEL-Companion.cs');
  const build=await read('scripts/build-windows-release.ps1');
  assert.match(build,/Copy-Item -LiteralPath \$miniInstaller -Destination \(Join-Path \$stage 'MEL-Waveshare-Flash.ps1'\)/);
  assert.match(source,/MiniFirstInstallPath = Path.Combine\(MelDir, "MEL-Waveshare-Flash.ps1"\)/);
  const install=source.slice(source.indexOf('public static void InstallFiles('),source.indexOf('public static void ConfigureStartup('));
  assert.match(install,/File.Exists\(packagedMiniInstaller\)/);
  assert.match(install,/Path.GetFullPath\(packagedMiniInstaller\), Path.GetFullPath\(MiniFirstInstallPath\)/);
  assert.match(install,/File.Copy\(packagedMiniInstaller, MiniFirstInstallPath, true\)/);
  assert.ok(install.indexOf('File.Copy(packagedMiniInstaller')<install.indexOf('bool miniUsbBundleComplete'));
  assert.doesNotMatch(install,/RunMiniFirstInstall|RunHidden|Process.Start|EFFACER_MINI/);
});

test('GEN2-59 build uses canonical Windows assets and exact source SHA', async () => {
  const build = await read('scripts/build-windows-release.ps1');
  assert.match(build, /assets/);
  assert.match(build, /MEL-Computer-Setup\.ps1/);
  assert.match(build, /MEL-portrait\.png/);
  assert.match(build, /WINDOWS_PORTRAIT_MISSING/);
  assert.match(build, /WINDOWS_RELEASE_SHA_INVALID/);
  assert.match(build, /release-manifest\.json/);
  assert.match(build, /Get-FileHash -Algorithm SHA256/);
  assert.match(build, /mel\.windows-release-manifest\.v1/);
  assert.match(build, /LastWriteTime = \$epoch/);
  assert.doesNotMatch(build, /dist\/MEL-Computer/);
});

test('GEN2-59 signing is secret-backed and happens before release hashing', async () => {
  const build = await read('scripts/build-windows-release.ps1');
  const sign = await read('scripts/sign-windows-release.ps1');
  assert.match(build, /MEL_WINDOWS_SIGNING_PFX_BASE64/);
  assert.match(build, /MEL_WINDOWS_SIGNING_PFX_PASSWORD/);
  assert.ok(build.indexOf('sign-windows-release.ps1') < build.indexOf('$manifestFiles = @()'));
  assert.match(sign, /Set-AuthenticodeSignature/);
  assert.doesNotMatch(sign, /EphemeralKeySet/);
  assert.match(sign, /X509KeyStorageFlags\]::UserKeySet/);
  assert.doesNotMatch(sign, /X509KeyStorageFlags\]::Exportable/);
  assert.match(sign, /\.Dispose\(\)/);
  assert.match(sign, /WINDOWS_SIGN_PRIVATE_KEY_MISSING/);
  assert.doesNotMatch(sign, /WriteAllBytes|\$tempPfx/);
  assert.match(sign, /\[Array\]::Clear\(\$pfxBytes/);
  assert.match(sign, /WINDOWS_SIGN_UNEXPECTED_SIGNER/);
});

test('GEN2-59 verifier fails closed on package, manifest and file checksum drift', async () => {
  const verify = await read('scripts/verify-windows-release.ps1');
  assert.match(verify, /WINDOWS_PACKAGE_CHECKSUM_MISMATCH/);
  assert.match(verify, /WINDOWS_MANIFEST_SHA_MISMATCH/);
  assert.match(verify, /WINDOWS_MANIFEST_FILE_HASH_MISMATCH/);
  assert.match(verify, /WINDOWS_RELEASE_VERIFIED/);
});

test('explicit signed archive readback binds the extracted payload to independent signer and engine pins', async () => {
  const verify = await read('scripts/verify-windows-release.ps1');
  const pin = verify.indexOf('WINDOWS_RELEASE_SIGNED_READBACK_PINS_REQUIRED');
  const unsigned = verify.indexOf('WINDOWS_RELEASE_SIGNED_READBACK_UNSIGNED');
  const extract = verify.indexOf('Expand-Archive');
  const inventory = verify.indexOf('WINDOWS_MANIFEST_UNLISTED_FILE');
  const engine = verify.indexOf('WINDOWS_RELEASE_SIGNED_READBACK_ENGINE_MISMATCH');
  const signature = verify.indexOf('Get-AuthenticodeSignature -LiteralPath $file.FullName');
  const done = verify.indexOf('WINDOWS_RELEASE_SIGNED_READBACK_VERIFIED');
  assert.ok(pin >= 0 && unsigned > pin && extract > unsigned && inventory > extract);
  assert.ok(engine > inventory && signature > engine && done > signature);
  assert.ok(verify.includes("$meta.signed -isnot [bool]"));
  assert.ok(verify.includes("$_.Extension -in @('.ps1','.exe')"));
  assert.ok(verify.includes("$sig.Status -ne 'Valid'"));
  assert.ok(verify.includes("$sig.SignerCertificate.Thumbprint.ToUpperInvariant() -cne $ExpectedSignerThumbprint"));
  assert.ok(verify.includes(".Hash.ToLowerInvariant() -cne $ExpectedSignedEngineSha256"));
});

test('GEN2-59 workflow packages on windows-latest and requires exact SHA for manual release', async () => {
  const workflow = await read('.github/workflows/windows-release-build.yml');
  assert.match(workflow, /runs-on: windows-latest/);
  assert.match(workflow, /expected_sha:/);
  assert.match(workflow, /git rev-parse HEAD/);
  assert.match(workflow, /WINDOWS_RELEASE_EXACT_SHA_MISMATCH/);
  assert.match(workflow, /MEL_WINDOWS_SIGNING_PFX_BASE64/);
  assert.match(workflow, /MEL_WINDOWS_SIGNING_PFX_PASSWORD/);
  assert.match(workflow, /Get-AuthenticodeSignature/);
  assert.match(workflow, /github\.actor == github\.repository_owner/);
  const packageJobForAuthorization=workflow.slice(workflow.indexOf('  package:\n'),workflow.indexOf('  triad:\n'));
  const authorization=packageJobForAuthorization.indexOf('Authorize signed release before accessing signing secrets');
  const checkout=packageJobForAuthorization.indexOf('actions/checkout@');
  const secretAccess=packageJobForAuthorization.indexOf('MEL_WINDOWS_SIGNING_PFX_BASE64:');
  assert.ok(authorization>=0 && authorization<checkout && checkout<secretAccess, 'signed release authorization must precede checkout and signing secrets');
  assert.match(packageJobForAuthorization, /WINDOWS_SIGN_OWNER_APPROVAL_REQUIRED/);
  assert.match(packageJobForAuthorization, /WINDOWS_SIGN_CURRENT_MAIN_SHA_REQUIRED/);
  assert.match(packageJobForAuthorization, /\$env:GITHUB_ACTOR -cne \$env:GITHUB_REPOSITORY_OWNER/);
  assert.match(packageJobForAuthorization, /\$env:REQUESTED_SHA\.ToLowerInvariant\(\) -ne \$env:GITHUB_SHA\.ToLowerInvariant\(\)/);
  assert.match(workflow, /Get-ChildItem -LiteralPath \$stage -Filter \*\.exe -File/);
  assert.match(workflow, /WINDOWS_RELEASE_COMPANION_EXE_MISSING_FROM_SIGNATURE_CHECK/);
  assert.match(workflow, /actions\/upload-artifact@/);
  // Windows release may bundle an interactive Android Wi-Fi pairing helper,
  // but must never silently build, ship or install Android APK binaries.
  assert.match(workflow, /tools\/android-companion\/MEL-Android-WiFi-Pairing\.ps1/);
  const packageJob=workflow.slice(workflow.indexOf('  package:\n'),workflow.indexOf('  triad:\n'));
  assert.doesNotMatch(packageJob, /gradle|android-apk-build|adb install|\.apk\b/i);
});


test('native Windows Companion refreshes only its authenticated MEL engine with atomic syntax-checked replacement', async () => {
  const source = await read('windows-companion/MEL-Companion.cs');
  assert.match(source, /\/api\/computer\/v1\/companion/);
  assert.match(source, /DeviceHeaders\(\)/);
  assert.match(source, /MaybeRefreshCompanionEngine/);
  assert.match(source, /TotalSeconds < 30/);
  assert.match(source, /System\.Management\.Automation\.Language\.Parser/);
  assert.match(source, /ValidatePowerShellFile/);
  assert.match(source, /File\.Replace\(temp, CompanionPath, backup, true\)/);
  assert.match(source, /Sha256Hex/);
  assert.match(source, /RestartCompanion\(\)/);
  assert.doesNotMatch(source, /powershell\.exe.*Invoke-WebRequest/si);
  assert.match(source, /CompanionRunning\(\)/);
  assert.doesNotMatch(source, /heartbeat\["engine_heartbeat_at"\]/);
  assert.match(source, /heartbeat_diag/);
  assert.match(source, /engine_refresh_status/);
  assert.match(source, /engine_update_required/);
  assert.match(source, /MaybeRefreshCompanionEngine\(true\)/);
  assert.match(source, /public const string Version = "\d+\.\d+\.\d+"/);
  assert.match(source, /StartBackgroundSupervisor/);
  assert.match(source, /System\.Threading\.Timer/);
});

test('Windows release includes a benchmark without running it automatically',async()=>{
 const build=await read('scripts/build-windows-release.ps1');
 const verify=await read('scripts/verify-windows-release.ps1');
 const workflow=await read('.github/workflows/windows-release-build.yml');
 assert.match(build,/WINDOWS_LOCAL_AI_BENCHMARK_MISSING/);
 assert.match(build,/MEL-Local-AI-Benchmark\.ps1/);
 assert.match(verify,/MEL-Local-AI-Benchmark\.ps1/);
 assert.match(workflow,/scripts\/companion-local-ai-benchmark\.ps1/);
 assert.doesNotMatch(build,/&\s*\$benchmarkSource/);
});


test('native Companion installs the complete MINI read-only USB bundle and exposes an attended button',async()=>{
 const source=await read('windows-companion/MEL-Companion.cs');
 const helper=await read('windows-companion/MEL-MINI-USB-Preflight.ps1');
 const build=await read('scripts/build-windows-release.ps1');
 const verify=await read('scripts/verify-windows-release.ps1');
 assert.match(source,/MiniUsbPreflightFiles/);
 assert.match(source,/miniUsbBundleComplete/);
 assert.match(source,/RunMiniUsbPreflight/);
 assert.match(source,/Contrôle USB MINI/);
 assert.match(source,/SerialPort\.GetPortNames\(\)/);
 assert.match(source,/DialogResult\.Yes/);
 assert.match(source,/CreateNoWindow=true/);
 assert.match(source,/RunHidden/);
 assert.doesNotMatch(source,/-NoExit -File/);
 assert.doesNotMatch(source,/\bwrite_flash\b|\berase_flash\b/);
 for(const file of ['MEL-MINI-USB-Preflight.ps1','local_readonly_preflight.py',
  'inspect_partitions.py','inspect_ota_state.py','inspect_image.py']){
  assert.ok(build.includes(file),'package missing: '+file);
  assert.ok(source.includes(file),'installation missing: '+file);
 }
 assert.match(verify,/WINDOWS_MINI_USB_PREFLIGHT_FILE_MISSING/);
 const backup=await read('windows-companion/MEL-MINI-USB-Backup.ps1');
 assert.match(source,/MiniUsbBackupPath/);
 assert.match(source,/RunMiniUsbBackup/);
 assert.match(source,/SAUVEGARDER_MINI_USB|Sauvegarder la MINI par USB/);
 assert.match(build,/MEL-MINI-USB-Backup\.ps1/);
 assert.match(verify,/MEL-MINI-USB-Backup\.ps1/);
 assert.match(backup,/SAUVEGARDER_MINI_USB/);
 assert.match(backup,/full-flash\.bin/);
 assert.match(backup,/full-flash-verify\.bin/);
 assert.match(backup,/MINI_BACKUP_DOUBLE_READ_HASH_MISMATCH/);
 assert.match(backup,/flash_allowed=\$false/);
 assert.doesNotMatch(backup,/\bwrite[_-]flash\b|\berase[_-]flash\b/i);
 assert.match(helper,/AUTORISER_LECTURE_USB_MINI/);
 assert.match(helper,/flash_allowed -ne \$false/);
 assert.doesNotMatch(helper,/\bwrite_flash\b|\berase_flash\b/);
});

test('Companion device card explains stale ONLINE phase when current status is offline', async () => {
  const ui = await read('windows-companion/MEL-Companion.cs');
  assert.match(ui, /var onlineDevice=Bool\(d,"online"\)/);
  assert.match(ui, /Dernier état reçu : ONLINE · connexion actuelle hors ligne/);
  assert.match(ui, /string\.Equals\(phase,"ONLINE",StringComparison\.OrdinalIgnoreCase\)/);
});

test('Companion USB preflight preserves Windows PowerShell UTF-8 and surfaces refusal evidence', async () => {
 const helper=await read('windows-companion/MEL-MINI-USB-Preflight.ps1');
 assert.match(helper,/\[Console\]::OutputEncoding/);
 assert.match(helper,/failedProof\.error/);
 assert.match(helper,/Failed probe:/);
 assert.match(helper,/probe\.exit_code/);
 assert.match(helper,/probeName/);
 assert.match(helper,/streamProperty = \$probe\.PSObject\.Properties\[\$streamName\]/);
 assert.match(helper,/\$streamProperty\.Value/);
 assert.match(helper,/\[truncated\]/);
 assert.match(helper,/Partition table valid:/);
 assert.match(helper,/OTA metadata unambiguous:/);
 assert.match(helper,/Running slot verified on device:/);
 assert.match(helper,/Flash allowed: False/);
 assert.match(helper,/MINI_USB_PREFLIGHT_FAILED/);
 assert.doesNotMatch(helper,/flash_allowed\s*=\s*\$true/);
});

test('MINI USB chooses an installed esptool interpreter instead of blindly using Python 3', async () => {
 const helper=await read('windows-companion/MEL-MINI-USB-Preflight.ps1');
 assert.match(helper,/foreach \(\$version in @\('3\.13','3\.12'/);
 assert.match(helper,/-m esptool version/);
 assert.match(helper,/MINI_USB_ESPTOOL_REQUIRED/);
 assert.doesNotMatch(helper,/\$pythonArgs = @\('-3'\)\s*\n\s*} else/);
});

test('Companion uses docked, responsive shell and wrapped device cards', async () => {
 const source=await read('windows-companion/MEL-Companion.cs');
 assert.match(source,/var shell=new TableLayoutPanel/);
 assert.match(source,/Dock=DockStyle.Fill,ColumnCount=1,RowCount=6/);
 assert.match(source,/shell.Controls.Add\(executor,0,2\)/);
 assert.match(source,/shell.Controls.Add\(cards,0,4\)/);
 assert.match(source,/AutoScaleMode=AutoScaleMode.None; \/\/ sizes are scaled explicitly with k/);
 assert.match(source,/readonly float k=MelApp.DpiScale\(\);/);
 assert.doesNotMatch(source,/new RowStyle\(SizeType.Absolute,\d/, "fixed rows must be DPI-scaled");
 assert.match(source,/var workActions=new FlowLayoutPanel/);
 assert.match(source,/var sectionActions=new FlowLayoutPanel/);
 assert.match(source,/cards=new FlowLayoutPanel/);
 assert.match(source,/WrapContents=true,AutoScroll=true/);
 assert.match(source,/twoColumns=width>=S\(1000\)/);
 assert.match(source,/var layout=new TableLayoutPanel/);
 assert.match(source,/layout.SetColumnSpan\(details,2\)/);
 assert.match(source,/oldCard.Dispose\(\)/);
 assert.match(source,/RunMiniUsbBackup/);
 assert.match(source,/ChooseMiniUsbAction/);
 assert.match(source,/RunAndroidWifiPairing/);
 assert.doesNotMatch(source,/void LayoutDashboard\(\)/);
 assert.doesNotMatch(source,/p\.Paint\+=delegate\(object sender,PaintEventArgs ev\)/);
});

test('Companion USB MINI preselects COM3 when present while retaining fallback', async () => {
 const source=await read('windows-companion/MEL-Companion.cs');
 assert.match(source,/Array\.IndexOf\(ports,"COM3"\)/);
 assert.match(source,/SelectedIndex=miniPortIndex>=0\?miniPortIndex:0/);
});

test('MINI destructive installer stays single, verified and explicitly addressed', async () => {
  const script = await read('dist/MEL-Waveshare-Flash.ps1');
  const count = token => script.split(token).length - 1;
  assert.equal(count('finally {\n  $pass = $null'), 1, 'duplicate installer cleanup');
  assert.equal(count('erase_flash'), 1, 'duplicate erase operation');
  assert.match(script, /MINI_USB_PORT_NOT_CONFIRMED/);
  assert.match(script, /MINI_ESP32S3_IDENTITY_UNVERIFIED/);
  assert.match(script, /chip_id/);
  assert.match(script, /EFFACER_MINI/);
  assert.match(script, /Get-FileHash -Algorithm SHA256/);
  assert.match(script, /\$installInfo = \$info\.installer/);
  assert.doesNotMatch(script, /\$installInfo = \$info\.firmware/);
  assert.ok(script.indexOf('chip_id') < script.indexOf('erase_flash'));
});


test('published MINI installer has UTF-8 BOM for Windows PowerShell 5.1 and is parsed in Windows CI', async () => {
  const bytes=await readFile(new URL('../../dist/MEL-Waveshare-Flash.ps1',import.meta.url));
  assert.deepEqual([...bytes.subarray(0,3)],[239,187,191]);
  const workflow=await read('.github/workflows/mini-flash-windows-ci.yml');
  assert.match(workflow,/Published first-install script parses in Windows PowerShell 5.1/);
  assert.match(workflow,/MINI_INSTALLER_PARSE_FAILED/);
  assert.match(workflow,/MINI_INSTALLER_UTF8_BOM_REQUIRED/);
});


test('native engine refresh does not report a successful update on failed restart and retries a matching staged file', async () => {
  const source = await read('windows-companion/MEL-Companion.cs');
  const refresh = source.slice(source.indexOf('public static bool MaybeRefreshCompanionEngine'), source.indexOf('static Dictionary<string, object> Obj'));
  const restart = source.slice(source.indexOf('static bool TryRestartCompanion()'), source.indexOf('public static bool StopCompanionTree()'));
  assert.match(refresh, /Interlocked\.Exchange\(ref EngineRefreshBusy, 1\)/);
  assert.match(refresh, /finally \{ Interlocked\.Exchange\(ref EngineRefreshBusy, 0\); \}/);
  assert.match(refresh, /\(!force \|\| EngineRefreshRestartPending \|\| LastEngineRefreshStatus == "SIGNATURE_REJECTED"\)/);
  assert.match(refresh, /if \(EngineRefreshRestartPending\) return FinishEngineRefresh\(\);\s+LastEngineRefreshStatus = "CURRENT"/);
  assert.match(refresh, /EngineRefreshRestartPending = true;\s+return FinishEngineRefresh\(\);/);
  assert.match(refresh, /if \(!TryRestartCompanion\(\)\)[\s\S]*?LastEngineRefreshStatus = "RESTART_FAILED";[\s\S]*?return false;\s+\}\s+EngineRefreshRestartPending = false;\s+LastEngineRefreshStatus = "UPDATED"/);
  assert.match(restart, /if \(!StopCompanionTree\(\)\) return false;[\s\S]*?StartCompanion\(\);\s+return CompanionRunning\(\);/);
});

test('Windows archive verifier requires the PowerShell runtime and validates complete manifest coverage', async () => {
  const verify = await read('scripts/verify-windows-release.ps1');
  const build = await read('scripts/build-windows-release.ps1');
  const required = verify.slice(verify.indexOf('# The updater and native UI require'), verify.indexOf('# The owner-consented MCP'));
  for (const name of ['MEL-PowerShell-Engine.psm1','MEL-PowerShell-Worker.ps1','Test-MEL-PowerShell-Engine.ps1','MEL-portrait.png']) {
    assert.ok(required.includes(name), 'archive verifier missing: ' + name);
    assert.ok(build.includes(name), 'archive builder missing: ' + name);
  }
  assert.match(required, /WINDOWS_COMPANION_RUNTIME_FILE_MISSING/);
  assert.match(verify, /WINDOWS_MANIFEST_CHECKSUM_MISMATCH/);
  assert.ok(verify.indexOf('WINDOWS_MANIFEST_CHECKSUM_MISMATCH') < verify.indexOf('$manifest = Get-Content'));
  for (const code of ['FILE_NAME_INVALID','FILE_DUPLICATE','FILE_SIZE_MISMATCH','FILE_HASH_MISMATCH','UNLISTED_FILE']) {
    assert.ok(verify.includes('WINDOWS_MANIFEST_' + code));
  }
  assert.match(verify, /WINDOWS_PACKAGE_UNEXPECTED_DIRECTORY/);
  assert.match(verify, /Get-ChildItem -LiteralPath \$temp -Force/);
});


test('Windows delivery names use the canonical native version and preserve exact source provenance', async () => {
  const build=await read('scripts/build-windows-release.ps1');
  const verify=await read('scripts/verify-windows-release.ps1');
  const workflow=await read('.github/workflows/windows-release-build.yml');
  const triad=await read('.github/workflows/mini-android-windows-triad-audit.yml');
  const native=await read('windows-companion/MEL-Companion.cs');
  assert.match(native,/public const string Version = "\d+\.\d+\.\d+";/);
  for (const script of [build,verify]) {
    assert.ok(script.includes('$packageBase = "MEL-Windows-$Version"'));
    assert.ok(script.includes('"$packageBase.zip"'));
    assert.ok(script.includes('"$packageBase.release.json"'));
    assert.ok(script.includes('MEL-Companion.exe'));
    assert.ok(script.includes('source_sha'));
  }
  assert.ok(build.includes('WINDOWS_NATIVE_RELEASE_VERSION_MISMATCH'));
  assert.ok(verify.includes('WINDOWS_RELEASE_PACKAGE_NAME_MISMATCH'));
  assert.ok(workflow.includes('needs.contract.outputs.release_version'));
  assert.ok(workflow.includes('MEL-Windows-$env:RELEASE_VERSION.zip'));
  assert.ok(workflow.includes('MEL-Windows-$env:RELEASE_VERSION.release.json'));
  assert.ok(workflow.includes('package_base="MEL-Windows-$RELEASE_VERSION"'));
  assert.ok(workflow.includes('WINDOWS_RELEASE_PACKAGE_NAME_MISMATCH'));
  assert.ok(workflow.includes('env.EXPECTED_SHA'));
  assert.ok(triad.includes('MEL-Windows-$env:RELEASE_VERSION.zip'));
  assert.ok(triad.includes('RELEASE_VERSION=$('));
  for (const source of [workflow,triad]) assert.ok(!source.includes('MEL-Windows-2.3.21.zip'));
});

test('native engine refresh refuses an unsigned or different publisher before replacement', async () => {
  const source = await read('windows-companion/MEL-Companion.cs');
  const helper = source.slice(source.indexOf('static bool ValidateEnginePublisher'),source.indexOf('public static bool MaybeRefreshCompanionEngine'));
  const refresh = source.slice(source.indexOf('public static bool MaybeRefreshCompanionEngine'),source.indexOf('static bool FinishEngineRefresh'));
  assert.match(helper,/CreateFromSignedFile\(Application\.ExecutablePath\)/);
  assert.match(helper,/Get-AuthenticodeSignature -LiteralPath/);
  assert.match(helper,/\$s\.Status -ne 'Valid'/);
  assert.match(helper,/\$s\.SignerCertificate\.Thumbprint -ne/);
  assert.match(helper,/catch \{ return false; \}/);
  const gate = refresh.indexOf('if (!ValidateEnginePublisher(temp))');
  // Select the rejection for the candidate gate, not the earlier same-hash trust gate.
  const rejection = refresh.indexOf('LastEngineRefreshStatus = "SIGNATURE_REJECTED"', gate);
  const replacement = refresh.indexOf('File.Replace(temp, CompanionPath');
  assert.ok(gate >= 0 && rejection > gate && replacement > rejection);
  assert.match(refresh.slice(gate,replacement),/SIGNATURE_REJECTED";\s+return false;/);
  assert.match(refresh,/LastEngineRefreshStatus == "SIGNATURE_REJECTED"/);
});

test('native receipt codec and journal are linked into the actual package, not only isolated fixtures', async () => {
  const build = await read('scripts/build-windows-release.ps1');
  const workflow = await read('.github/workflows/windows-release-build.yml');
  assert.match(build,/windows-companion\\ViaLocalActionReceiptContract\.cs/);
  assert.match(build,/windows-companion\\ViaLocalActionJournal\.cs/);
  assert.match(build,/WINDOWS_NATIVE_RECEIPT_SOURCE_MISSING/);
  const compile = build.slice(build.indexOf('$compileArgs = @('),build.indexOf('& $csc @compileArgs'));
  assert.match(compile,/\$desktopBuildSource,\s*\$receiptCodecSource,\s*\$receiptJournalSource/);
  const metadata = workflow.slice(workflow.indexOf('name: Verify native receipt components in the exact packaged executable'),workflow.indexOf('name: Execute real Windows Companion self-test without pairing'));
  assert.match(metadata,/ReflectionOnlyLoad/);
  assert.match(metadata,/WINDOWS_NATIVE_RECEIPT_PACKAGE_TYPES_PRESENT=4\/4/);
  assert.doesNotMatch(metadata,/Start-Process|\.Invoke\(|Provision\(/);
});


test('unsigned Windows package reuses one exact staged compile without granting signing authority', async () => {
  const build = await read('scripts/build-windows-release.ps1');
  const workflow = await read('.github/workflows/windows-release-build.yml');
  const reuse = build.slice(build.indexOf('if ($PackagePreparedUnsigned) {'), build.indexOf('} elseif ($FinalizeExternalSigning) {'));
  for (const marker of ['WINDOWS_UNSIGNED_STAGE_SHA_MISMATCH','WINDOWS_UNSIGNED_STAGE_PROVENANCE_MISMATCH','WINDOWS_UNSIGNED_STAGE_INVENTORY_MISMATCH','WINDOWS_UNSIGNED_STAGE_HASH_MISMATCH','WINDOWS_UNSIGNED_STAGE_REUSED_WITHOUT_RECOMPILE']) assert.ok(reuse.includes(marker), marker);
  assert.match(reuse, /Get-FileHash -Algorithm SHA256/);
  assert.doesNotMatch(reuse, /\$csc|sign-windows-release\.ps1/);
  assert.match(build, /signed = \[bool\]\(\$Sign -or \$FinalizeExternalSigning\)/);
  assert.match(build, /\$PackagePreparedUnsigned -and \(\$Sign -or \$PrepareForExternalSigning -or \$FinalizeExternalSigning/);
  const step = workflow.slice(workflow.indexOf('- name: Build unsigned package'), workflow.indexOf('- name: Prove external signing finalization fails closed'));
  assert.match(step, /-PackagePreparedUnsigned/);
  assert.match(step, /WINDOWS_UNSIGNED_STAGE_TAMPER_NOT_REJECTED/);
  assert.match(step, /WINDOWS_UNSIGNED_STAGE_EXE_CHANGED/);
  assert.ok(workflow.includes('Build signed package'));
});

test('external signing finalization creates a fresh package output directory after verifying the stage', async () => {
  const build = await read('scripts/build-windows-release.ps1');
  const end = build.indexOf('} # End build/staging path; external finalization reuses staged files after verification.');
  const mkdir = build.indexOf('New-Item -ItemType Directory -Force -Path $packageDir | Out-Null', end);
  const manifest = build.indexOf('$manifestFiles = @()', end);
  const archive = build.indexOf('[IO.FileMode]::CreateNew', manifest);
  assert.ok(end >= 0 && mkdir > end && manifest > mkdir && archive > manifest);
  const finalize = build.slice(build.indexOf('} elseif ($FinalizeExternalSigning) {'), build.indexOf('} else {\nif (Test-Path $stageRoot)'));
  assert.ok(finalize.includes('WINDOWS_EXTERNAL_SIGN_INVALID'));
  assert.ok(!finalize.includes('New-Item -ItemType Directory -Force -Path $packageDir'));
});

test('native engine refresh preserves downloaded signed bytes instead of re-encoding', async () => {
  const source = await read('windows-companion/MEL-Companion.cs');
  const download=source.slice(source.indexOf('static byte[] DownloadEnginePayload'),source.indexOf('static bool ValidatePowerShellFile'));
  const refresh=source.slice(source.indexOf('public static bool MaybeRefreshCompanionEngine'),source.indexOf('static bool FinishEngineRefresh'));
  assert.ok(download.includes('req.AllowAutoRedirect = false'));
  assert.ok(download.includes('ReadEnginePayload(stream, response.ContentLength)'));
  assert.ok(refresh.includes('latestBytes = DownloadEnginePayload'));
  assert.ok(refresh.includes('latest = DecodeEnginePayload(latestBytes)'));
  assert.ok(refresh.includes('Sha256Hex(latestBytes)'));
  assert.ok(refresh.includes('File.WriteAllBytes(temp, latestBytes)'));
  assert.ok(!refresh.includes('EncodeCompanionEngineScript'));
  assert.ok(refresh.indexOf('File.WriteAllBytes(temp, latestBytes)') < refresh.indexOf('ValidateEnginePublisher(temp)'));
  assert.ok(refresh.indexOf('ValidateEnginePublisher(temp)') < refresh.indexOf('File.Replace(temp, CompanionPath'));
});

test('native initial signed install requires exact engine body and verified publisher', async () => {
  const s = await read('windows-companion/MEL-Companion.cs');
  const body = s.slice(s.indexOf('static void InstallEmbeddedEngine()'), s.indexOf('public static void InstallFiles(bool startup)'));
  assert.ok(body.includes('ReadExecutableSignatureState()'));
  assert.ok(body.includes('MatchesEmbeddedEngineBody(embedded, candidate)'));
  assert.ok(body.includes('ReadEnginePayload(stream, stream.Length)'));
  assert.ok(body.includes('signedRelease && !ValidateEnginePublisher(temp)'));
  assert.ok(body.indexOf('ValidateEnginePublisher(temp)') < body.indexOf('File.Move(temp, CompanionPath)'));
  assert.ok(body.indexOf('ValidatePowerShellFile(temp)') < body.indexOf('File.Replace(temp, CompanionPath'));
  assert.ok(body.includes('installedVersion.CompareTo(embeddedVersion) >= 0'));
});


test('engine checkout is byte-preserving and the package pins the raw source before signing', async () => {
  const attrs = await read('.gitattributes');
  assert.match(attrs, /^\/assets\/MEL-Computer-Companion\.ps1 -text$/m);
  assert.match(attrs, /^\/dist\/MEL-Computer-Companion\.ps1 -text$/m);
  const build = await read('scripts/build-windows-release.ps1');
  const pin = build.indexOf('rev-parse --verify "${SourceSha}:assets/MEL-Computer-Companion.ps1"');
  const hash = build.indexOf('hash-object --no-filters -- $companionSource');
  const mismatch = build.indexOf('WINDOWS_ENGINE_SOURCE_BYTES_MISMATCH');
  const sign = build.indexOf('-EngineOnly');
  const embed = build.indexOf('[IO.File]::ReadAllBytes($companionSource)');
  assert.ok(pin >= 0 && pin < hash && hash < mismatch && mismatch < sign && sign < embed);
  assert.match(build, /\$stagedEngineBlob -cne \$expectedEngineBlob/);
});

test('portable catalog registration is shipped, verified and never invoked by installation', async () => {
  const build=await read('scripts/build-windows-release.ps1');
  const verify=await read('scripts/verify-windows-release.ps1');
  const sign=await read('scripts/sign-windows-release.ps1');
  const script=await read('scripts/windows/register-companion-catalog-app.ps1');
  const desktop=await read('windows-companion/MEL-Companion.cs');
  assert.match(build,/Copy-Item -LiteralPath \$catalogRegistrationSource -Destination \(Join-Path \$stage 'MEL-Register-Catalog-App.ps1'\)/);
  assert.ok(build.indexOf('Copy-Item -LiteralPath $catalogRegistrationSource')<build.indexOf('$manifestFiles = @()'));
  assert.ok(verify.includes('WINDOWS_CATALOG_REGISTRATION_MISSING'));
  assert.match(sign,/Get-ChildItem -LiteralPath \$stage.FullName -Filter \*\.ps1 -File/);
  assert.doesNotMatch(build, /(?:&|Start-Process).*catalogRegistrationSource/i);
  assert.doesNotMatch(desktop, /MEL-Register-Catalog-App\.ps1/);
  assert.match(script,/MessageBoxDefaultButton\]::Button2/);
});

test('owner-local packaged application recipe is delivered, verified and signed with its siblings', async () => {
  const build=await read('scripts/build-windows-release.ps1');
  const verify=await read('scripts/verify-windows-release.ps1');
  const sign=await read('scripts/sign-windows-release.ps1');
  const launch=await read('windows-companion/MEL-Packaged-Local-Launch.ps1');
  const fixture=await read('tests/windows/companion-packaged-local-launch.ps1');
  for(const name of ['MEL-Packaged-Catalog.ps1','MEL-Packaged-Process-Identity.ps1','MEL-Packaged-Local-Launch.ps1']){
    assert.ok(build.includes(name), 'missing build asset '+name);
    assert.ok(verify.includes(name), 'missing verify asset '+name);
  }
  assert.ok(build.indexOf('Copy-Item -LiteralPath $packagedSource')<build.indexOf('$manifestFiles = @()'));
  assert.match(verify,/WINDOWS_PACKAGED_APP_UTILITY_MISSING/);
  assert.match(sign,/Get-ChildItem -LiteralPath \$stage.FullName -Filter \*\.ps1 -File/);
  assert.match(launch,/Join-Path \$PSScriptRoot 'MEL-Packaged-Catalog\.ps1'/);
  assert.match(launch,/Join-Path \$PSScriptRoot 'MEL-Packaged-Process-Identity\.ps1'/);
  assert.match(launch,/MessageBoxDefaultButton\]::Button2/);
  assert.match(fixture,/& \$deliverable -AppName \$AppName -FixtureOnly:\$FixtureOnly/);
  assert.doesNotMatch(build, /(?:&|Start-Process).*packagedSource/i);
});

test('native attended signed maintenance does not depend on engine queue or claim readiness',async()=>{
  const source=await read('windows-companion/MEL-Companion.cs');
  const start=source.indexOf('maintenance.Controls.Add(ActionButton("Réparation signée"');
  assert.ok(start>=0);
  const button=source.slice(start,source.indexOf('maintenance.Controls.Add(ActionButton("Réinstaller localement"',start));
  assert.match(button,/DialogResult\.Yes/);
  assert.match(button,/MelApp\.MaybeRefreshCompanionEngine\(true\)/);
  assert.match(button,/La disponibilité du moteur doit encore être confirmée/);
  assert.doesNotMatch(button,/File\.Delete|File\.Move|InstallFiles|StartCompanion|RestartCompanion|Invoke-MelJson/);
  const refresh=source.slice(source.indexOf('public static bool MaybeRefreshCompanionEngine'),source.indexOf('static bool FinishEngineRefresh'));
  const sameHash=refresh.slice(refresh.indexOf('if (string.Equals(latestHash, currentHash'),refresh.indexOf('Directory.CreateDirectory(MelDir)'));
  assert.ok(sameHash.includes('if (!ValidateEnginePublisher(CompanionPath))'));
  assert.ok(sameHash.indexOf('SIGNATURE_REJECTED')<sameHash.indexOf('FinishEngineRefresh()'));
  assert.ok(sameHash.indexOf('SIGNATURE_REJECTED')<sameHash.indexOf('LastEngineRefreshStatus = "CURRENT"'));
  assert.match(source,/if \(serverOk && o\.TryGetValue\("engine_update_required", out updateRequired\) &&\s*updateRequired is bool && \(bool\)updateRequired\)/);
});

test('Windows release requires an up-to-date Defender scan of the exact stage and final archive before artifact upload', async () => {
  const workflow = await read('.github/workflows/windows-release-build.yml');
  const scanner = await read('scripts/windows/scan-release-defender.ps1');
  const scanStep = workflow.indexOf('name: Scan exact Windows release with operational Defender');
  const uploadStep = workflow.indexOf('name: Upload Windows release artifacts');
  const provenanceStep = workflow.indexOf('name: Prove archive metadata matches the packaged SHA');
  assert.ok(provenanceStep >= 0 && scanStep > provenanceStep && uploadStep > scanStep,
    'Defender must scan the final package after provenance checks and before artifact upload');
  assert.match(workflow.slice(scanStep, uploadStep), /scripts\/windows\/scan-release-defender\.ps1/);
  assert.match(workflow.slice(scanStep, uploadStep), /RequireAuthenticode/);
  const scanBlock = workflow.slice(scanStep, uploadStep);
  for (const required of [
    '$env:LOCALAPPDATA',
    'WINDOWS_DEFENDER_SCAN_COPY_ON_EXCLUDED_DRIVE',
    'WINDOWS_DEFENDER_SCAN_COPY_IDENTITY_MISMATCH',
    'WINDOWS_DEFENDER_SCAN_COPY_DRIFT',
    'Copy-Item -LiteralPath $stageSource -Destination $scanStage -Recurse',
    'Copy-Item -LiteralPath $archiveSource -Destination $scanArchive',
    'exact_copy_verified_before_and_after_scan = $true',
    'WINDOWS_DEFENDER_SCANNED_COPIES_MATCH_UPLOADED_PAYLOADS',
  ]) assert.ok(scanBlock.includes(required), 'missing exact Defender copy identity control: ' + required);
  for (const required of [
    'Get-MpComputerStatus',
    'Update-MpSignature',
    'RealTimeProtectionEnabled',
    'OnAccessProtectionEnabled',
    'AntivirusSignatureLastUpdated',
    'WINDOWS_DEFENDER_SIGNATURE_UPDATE_FAILED_AND_SIGNATURE_NOT_CURRENT',
    'WINDOWS_DEFENDER_CACHED_SIGNATURE_ACCEPTED_WITHIN_24H',
    '$signatureUpdated.ToUniversalTime() -ge [DateTime]::UtcNow.AddHours(-24)',
    'Get-MpPreference',
    'Start-MpScan -ScanType CustomScan -ScanPath',
    "Id = @(1000,1001,1002,1006,1007,1008,1116,1117)",
    'WINDOWS_DEFENDER_SCAN_CANCELLED',
    'WINDOWS_DEFENDER_SCAN_COMPLETION_UNPROVEN',
    'WINDOWS_DEFENDER_THREAT_EVENT',
    'WINDOWS_DEFENDER_STAGE_CHANGED_DURING_SCAN',
    'WINDOWS_DEFENDER_ARCHIVE_CHANGED_DURING_SCAN',
    'WINDOWS_DEFENDER_RELEASE_SCAN_PASS',
  ]) assert.ok(scanner.includes(required), 'missing Defender release gate: ' + required);
  assert.doesNotMatch(scanner, /Add-MpPreference|Set-MpPreference|Remove-MpPreference/,
    'release scan must never create or change Defender exclusions/settings');
  // This path is declared in both event filters and invoked once by the scan step.
  assert.equal((workflow.match(/scripts\/windows\/scan-release-defender\.ps1/g) || []).length, 3);
  assert.equal((workflow.match(/name: Scan exact Windows release with operational Defender/g) || []).length, 1);
});


test('Defender release scanner retries only transient provider-load failures without weakening its gates', async () => {
  const scanner = await read('scripts/windows/scan-release-defender.ps1');
  const start = scanner.indexOf('function Get-DefenderComputerStatus');
  const end = scanner.indexOf('function Get-FileInventory', start);
  assert.ok(start >= 0 && end > start, 'bounded Defender status reader must be present');
  const reader = scanner.slice(start, end);
  assert.match(reader, /for \(\$attempt = 1; \$attempt -le 10; \$attempt\+\+\)/);
  assert.match(reader, /provider load failure\|0x80041013/);
  assert.match(reader, /WINDOWS_DEFENDER_STATUS_PROVIDER_UNAVAILABLE/);
  assert.match(reader, /Start-Sleep -Seconds 2/);
  assert.equal((reader.match(/return Get-MpComputerStatus -ErrorAction Stop/g) || []).length, 1);
  assert.doesNotMatch(scanner.replace(reader, ''), /Get-MpComputerStatus -ErrorAction Stop/,
    'all Defender status snapshots must use the bounded reader');
  assert.match(scanner, /\$before = Get-DefenderComputerStatus/);
  assert.match(scanner, /\$status = Get-DefenderComputerStatus/);
  assert.match(scanner, /WINDOWS_DEFENDER_SIGNATURE_UPDATE_FAILED_AND_SIGNATURE_NOT_CURRENT/);
  assert.match(scanner, /WINDOWS_DEFENDER_SIGNATURE_OR_PROTECTION_NOT_CURRENT/);
  assert.match(scanner, /WINDOWS_DEFENDER_RELEASE_SCAN_PASS/);
});


test('Defender signature refresh retries only classified provider/RPC failures and still rejects stale signatures', async () => {
  const scanner = await read('scripts/windows/scan-release-defender.ps1');
  const start = scanner.indexOf('function Update-DefenderSignatures');
  const end = scanner.indexOf('function Get-FileInventory', start);
  assert.ok(start >= 0 && end > start, 'bounded signature updater must be present');
  const updater = scanner.slice(start, end);
  assert.match(updater, /for \(\$attempt = 1; \$attempt -le 3; \$attempt\+\+\)/);
  assert.match(updater, /provider load failure\|RPC server is unavailable\|0x80041013\|0x800706ba\|0x800706be/);
  assert.match(updater, /if \(-not \$transient\)/);
  assert.match(updater, /WINDOWS_DEFENDER_SIGNATURE_UPDATE_FAILED_UNCLASSIFIED HRESULT=\$hresult TYPE=\$exceptionType FQID=\$fullyQualifiedId/);
  assert.match(updater, /\$_.Exception.HResult/);
  assert.match(updater, /\$_.FullyQualifiedErrorId/);
  assert.match(updater, /WINDOWS_DEFENDER_SIGNATURE_UPDATE_RETRIES_EXHAUSTED/);
  assert.match(updater, /Wait-DefenderProtectionRecovery/);
  const recoveryStart = scanner.indexOf('function Wait-DefenderProtectionRecovery');
  const recoveryEnd = scanner.indexOf('function Update-DefenderSignatures', recoveryStart);
  assert.ok(recoveryStart >= 0 && recoveryEnd > recoveryStart);
  const recovery = scanner.slice(recoveryStart, recoveryEnd);
  assert.match(recovery, /for \(\$attempt = 1; \$attempt -le 5; \$attempt\+\+\)/);
  assert.match(recovery, /WINDOWS_DEFENDER_POST_RPC_PROTECTION_STATE/);
  assert.match(recovery, /WINDOWS_DEFENDER_PROTECTION_NOT_FULLY_ENABLED_AFTER_RPC/);
  assert.match(recovery, /RealTimeProtectionEnabled/);
  assert.match(recovery, /OnAccessProtectionEnabled/);
  assert.match(recovery, /Start-Sleep -Seconds 2/);
  assert.match(scanner, /\$signatureUpdateSucceeded = Update-DefenderSignatures/);
  assert.match(scanner, /WINDOWS_DEFENDER_SIGNATURE_UPDATE_FAILED_AND_SIGNATURE_NOT_CURRENT/);
  assert.match(scanner, /\$status\.AntivirusSignatureAge -le 1/);
  assert.match(scanner, /\$signatureUpdated\.ToUniversalTime\(\) -ge \[DateTime\]::UtcNow\.AddHours\(-24\)/);
});


test('Defender scan event polling tolerates an empty first poll but fails closed on other event-log errors', async () => {
  const scanner = await read('scripts/windows/scan-release-defender.ps1');
  const start = scanner.indexOf('function Get-DefenderScanEvents');
  const end = scanner.indexOf('function Test-ExcludedPath', start);
  assert.ok(start >= 0 && end > start, 'empty-poll-safe event reader must be present');
  const reader = scanner.slice(start, end);
  assert.match(reader, /Get-WinEvent -FilterHashtable/);
  assert.match(reader, /NoMatchingEventsFound\|No events were found/);
  assert.match(reader, /return @\(\)/);
  assert.match(reader, /\n        throw\n/);
  const scanStart = scanner.indexOf('function Invoke-VerifiedDefenderScan');
  const scanEnd = scanner.indexOf('\nif ($SourceSha', scanStart);
  assert.ok(scanStart >= 0 && scanEnd > scanStart);
  const scan = scanner.slice(scanStart, scanEnd);
  assert.match(scan, /Get-DefenderScanEvents -StartTime/);
  assert.doesNotMatch(scan, /Get-WinEvent -FilterHashtable/);
  assert.match(scan, /WINDOWS_DEFENDER_SCAN_COMPLETION_UNPROVEN/);
  assert.match(scan, /WINDOWS_DEFENDER_SCAN_CANCELLED/);
  assert.match(scan, /WINDOWS_DEFENDER_THREAT_EVENT/);
});
