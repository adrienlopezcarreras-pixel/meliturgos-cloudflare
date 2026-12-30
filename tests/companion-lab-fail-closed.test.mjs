import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('laboratory desktop switches refuse before any production startup', async () => {
  const source = await readFile(new URL('../windows-companion/MEL-Companion.cs', import.meta.url), 'utf8');
  const main = source.slice(source.indexOf('static void Main(string[] args)'));
  const gate = main.indexOf('CompanionExecutionContext.IsLaboratoryRequested(args)');
  const exit = main.indexOf('return;', gate);
  assert.ok(gate >= 0 && exit > gate);
  assert.match(source, /String\.Equals\(a, "--lab", StringComparison\.OrdinalIgnoreCase\)/);
  assert.match(source, /String\.Equals\(a, "--max3-lab", StringComparison\.OrdinalIgnoreCase\)/);
  assert.match(source, /String\.Equals\(Environment\.GetEnvironmentVariable\("MEL_LAB_MODE"\), "1", StringComparison\.Ordinal\)/);
  assert.match(main.slice(gate, exit), /Environment\.ExitCode = 2/);
  for (const action of ['MelApp.EnableDpiAwareness()', 'MelApp.LoadConfig()', 'new Mutex(', 'MelApp.InstallFiles(']) {
    assert.ok(main.indexOf(action) > exit, action);
  }
});

test('native laboratory cannot use production startup, helpers or updater', async () => {
  const source = await readFile(new URL('../windows-companion/MEL-Companion.cs', import.meta.url), 'utf8');
  for (const [method, refusal] of [
    ['public static void InstallFiles(bool startup)', 'MAX3_LAB_INSTALL_NOT_READY'],
    ['public static void StartCompanion()', 'MAX3_LAB_ENGINE_NOT_READY'],
    ['public static void StartAdbWifiMonitor()', 'MAX3_LAB_ADB_DISABLED'],
    ['public static void StartBackgroundSupervisor()', 'MAX3_LAB_SUPERVISOR_NOT_READY'],
    ['public static bool MaybeRefreshCompanionEngine(bool force)', 'MAX3_LAB_ENGINE_UPDATE_DISABLED'],
  ]) {
    const start = source.indexOf(method);
    const guard = source.indexOf('if (ExecutionContext.IsLaboratory)', start);
    assert.ok(start >= 0 && guard > start && guard - start < 160, method);
    const error = source.indexOf(refusal, guard);
    assert.ok(error > guard && error - guard < 130, method);
  }
  const startup = source.slice(source.indexOf('public static void ConfigureStartup(bool enabled)'), source.indexOf('public static bool StartupEnabled()'));
  assert.ok(startup.indexOf('if (ExecutionContext.IsLaboratory) return;') < startup.indexOf('File.WriteAllText'));
});

test('PowerShell laboratory opt-in refuses before reading production credentials', async () => {
  const assets = await readFile(new URL('../assets/MEL-Computer-Companion.ps1', import.meta.url), 'utf8');
  const dist = await readFile(new URL('../dist/MEL-Computer-Companion.ps1', import.meta.url), 'utf8');
  assert.equal(assets, dist);
  const gate = assets.indexOf('if ($Max3Lab -or $env:MEL_LAB_MODE -eq "1" -or $LabValidateOnly');
  const refusal = assets.indexOf('throw "MAX3_LAB_ISOLATION_NOT_IMPLEMENTED"', gate);
  assert.ok(gate >= 0 && refusal > gate);
  for (const action of ['Add-Type -AssemblyName', '$MelDir =', '$config =', '$Token =']) {
    assert.ok(assets.indexOf(action, refusal) > refusal, action);
  }
  assert.match(assets, /\$MelDir = \$script:CompanionContext\.DataDirectory/);
  assert.match(assets, /\$script:ResultJournal = Join-Path \$MelDir /);
  assert.match(assets, /function Ensure-DevExecutor \{\s*if \(\$script:CompanionContext\.IsLaboratory\) \{ \$script:DevExecutorCode = "DISABLED_LAB"; return \}/);
  const command = assets.slice(assets.indexOf('function Process-Command($command)'));
  const planCheck = command.indexOf('Assert-CompanionLabPlan $command.plan');
  assert.ok(planCheck >= 0 && planCheck < command.indexOf("mel.companion.desktop-view-request/v1"));
  assert.ok(planCheck < command.indexOf('Perform-Step $step'));
});

test('the native storage check is read-only and exits before production setup', async () => {
  const source = await readFile(new URL('../windows-companion/MEL-Companion.cs', import.meta.url), 'utf8');
  const main = source.slice(source.indexOf('static void Main(string[] args)'));
  const check = main.indexOf('"--max3-lab-storage-check"');
  const gate = main.indexOf('CompanionExecutionContext.IsLaboratoryRequested(args)');
  const region = main.slice(check,gate);
  assert.ok(check >= 0 && check < gate);
  assert.match(region,/Environment\.ExitCode = 2/);
  assert.match(region,/context\.InspectIsolatedStorageForAdmission\(args\[1\], args\[2\]\)/);
  assert.match(region,/return;/);
  assert.doesNotMatch(region,/MelApp\.|Process\.Start|Directory\.CreateDirectory|File\.Write/);
  const storage = source.slice(source.indexOf('public int InspectIsolatedStorage'),source.indexOf('public static bool IsLaboratoryRequested'));
  for(const marker of ['identity.User.Equals(lab)','lab.Equals(production)','DriveType.Fixed','"NTFS"',
    'DiscretionaryAclProtected','AceType.AccessAllowed','NumberOfLinks != 1','GetSecurityInfo(handle, 1, 5','LabImageLease.OpenStorageEntry(path)',
    'MAX3_LAB_STORAGE_ENTRY_LIMIT','MAX3_LAB_STORAGE_REQUIRED_FILE_MISSING'])
    assert.ok(storage.includes(marker),marker);
  assert.doesNotMatch(storage,/Directory\.CreateDirectory|File\.Write|SetAccessControl|Process\.Start/);
});

test('laboratory transport pins the peer, methods, identity and disables ambient HTTP authority', async () => {
  const assets = await readFile(new URL('../assets/MEL-Computer-Companion.ps1', import.meta.url), 'utf8');
  const dist = await readFile(new URL('../dist/MEL-Computer-Companion.ps1', import.meta.url), 'utf8');
  assert.equal(assets,dist);
  const transport=assets.slice(assets.indexOf('function Assert-CompanionLabRequest'),assets.indexOf('# Signed proposals:'));
  for(const marker of ["$Server -cne 'http://127.0.0.1:17693'",'MAX3_LAB_WORKER_METHOD_INVALID',
    'MAX3_LAB_WORKER_IDENTITY_INVALID','MAX3_LAB_WORKER_TRANSPORT_UNAVAILABLE',
    'Assert-Max3LabCommandBinding','CommandBinding.device_id -cne $ComputerId',
    'CommandKey -isnot [byte[]]','Invoke-Max3LabAuthenticatedHttp','MAX3_LAB_WORKER_TRANSPORT_FAILED'])
    assert.ok(transport.includes(marker),marker);
  const lab=transport.slice(0,transport.indexOf('function Invoke-MelJson'));
  assert.doesNotMatch(lab,/Invoke-RestMethod|Invoke-WebRequest @|AuthorizationHeaderValue|\$Token\b/);
  const client=await readFile(new URL('../scripts/max3-lab-command-http.ps1',import.meta.url),'utf8');
  for(const marker of ['UseProxy=$false','AllowAutoRedirect=$false','UseCookies=$false','UseDefaultCredentials=$false',
    'Credentials=$null','MaxResponseContentBufferSize=2097152','[TimeSpan]::FromSeconds($TimeoutSec)',
    'ResponseContentRead','Assert-Max3LabCommandResponseProof'])
    assert.ok(client.includes(marker),marker);
  assert.doesNotMatch(client,/AuthorizationHeaderValue|\$Token\b/);
  const production=transport.slice(transport.indexOf('  $h = Headers'));
  assert.match(production,/Invoke-RestMethod -Uri \$uri -Method \$Method -Headers \$h/);
});

test('laboratory authority requires a JSON object before PowerShell can enumerate the response', async () => {
  const assets = await readFile(new URL('../assets/MEL-Computer-Companion.ps1', import.meta.url), 'utf8');
  const parser=assets.slice(assets.indexOf('function Convert-CompanionLabResponse('),assets.indexOf('function Send-CompanionLabHttp('));
  const send=assets.slice(assets.indexOf('function Send-CompanionLabHttp('),assets.indexOf('function Invoke-MelJson {'));
  assert.match(parser,/control-state/);
  assert.match(parser,/\$Content\.TrimStart\(\)\.StartsWith\('\{', \[StringComparison\]::Ordinal\)/);
  assert.match(parser,/MAX3_LAB_WORKER_JSON_INVALID/);
  assert.ok(parser.indexOf('StartsWith') < parser.indexOf('ConvertFrom-Json'));
  assert.match(send,/return \(Convert-CompanionLabResponse \$Path \$content\)/);
  assert.doesNotMatch(send,/ConvertFrom-Json/);
});

test('lab child lifetime primitive assigns a suspended process to a bounded job before any execution', async () => {
  const source = await readFile(new URL('../windows-companion/MEL-Companion.cs', import.meta.url), 'utf8');
  const job = source.slice(source.indexOf('internal sealed class CompanionLabChildJob'), source.indexOf('static class MelApp'));
  const start = job.slice(job.indexOf('internal Child Start('), job.indexOf('internal bool Contains('));
  assert.ok(job.length > 1000 && start.length > 500);
  assert.match(job,/JOB_OBJECT_LIMIT_ACTIVE_PROCESS \| JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE/);
  assert.match(job,/ActiveProcessLimit = 16/);
  assert.doesNotMatch(job,/BREAKAWAY_OK|SILENT_BREAKAWAY|Process\.Start\(/);
  const create = start.indexOf('CreateProcess(image, command, IntPtr.Zero, IntPtr.Zero, false,');
  const assign = start.indexOf('AssignProcessToJobObject(job, process)');
  const membership = start.indexOf('IsProcessInJob(process.DangerousGetHandle(), job, out belongs)');
  const resume = start.indexOf('ResumeThread(thread)');
  assert.ok(create >= 0 && assign > create && membership > assign && resume > membership);
  assert.match(start,/CREATE_SUSPENDED \| CREATE_UNICODE_ENVIRONMENT \| CREATE_NO_WINDOW/);
  assert.match(start,/context\.InspectIsolatedStorage\(labSid, productionSid\)/);
  assert.match(start,/MAX3_LAB_CHILD_IMAGE_OUT_OF_SCOPE/);
  assert.match(start,/if \(!started\)[\s\S]*TerminateProcess\(process, 2\)/);
  const env = job.slice(job.indexOf('internal static SortedDictionary'),job.indexOf('static string QuoteArg'));
  assert.doesNotMatch(env,/GetEnvironmentVariable|GetEnvironmentVariables|EnvironmentVariables\[/);
  assert.deepEqual(env.split('\n').filter(line => line.includes('env["PATHEXT"]')).map(line => line.trim()),
    ['env["PATHEXT"] = ".EXE";'], 'Windows PowerShell must capture native Git stdout in the isolated job');
  for (const key of ['TEMP','TMP','HOME','USERPROFILE','GIT_CONFIG_GLOBAL','GIT_CONFIG_NOSYSTEM','GIT_TERMINAL_PROMPT','MEL_LAB_MODE','MEL_COMPANION_HEADLESS','MEL_COMPANION_NO_TRAY'])
    assert.ok(env.includes('env["'+key+'"]'), key);
  // Only the two reserved lab CLIs may instantiate a native job.
  // The actual one-shot CLI is still gated by independent mission approval.
  const desktop = source.slice(source.indexOf('static class MelApp'));
  const cliStart=desktop.indexOf('// Read-only actual engine preflight under the dedicated non-admin SID.');
  const cliEnd=desktop.indexOf('// Reserved read-only storage check.',cliStart);
  assert.ok(cliStart>=0 && cliEnd>cliStart);
  assert.equal((desktop.slice(cliStart,cliEnd).match(/new CompanionLabChildJob\(/g)||[]).length,2);
  assert.doesNotMatch(desktop.slice(0,cliStart)+desktop.slice(cliEnd),/new CompanionLabChildJob\(/);
  const fixture = await readFile(new URL('./windows/companion-execution-context.cs', import.meta.url), 'utf8');
  assert.match(fixture,/job\.Contains\(direct\) && job\.Contains\(grandchild\)/);
  assert.match(fixture,/job\.Dispose\(\);\s*Check\(child\.WaitForExit\(10000\) && grandchild\.WaitForExit\(10000\)/);
});

test('lab job distinguishes confirmed descendant termination from handle-close fallback', async () => {
  const source=await readFile(new URL('../windows-companion/MEL-Companion.cs',import.meta.url),'utf8');
  const job=source.slice(source.indexOf('internal sealed class CompanionLabChildJob'),source.indexOf('static class MelApp'));
  const stop=job.slice(job.indexOf('internal void StopAndConfirm()'),job.indexOf('public void Dispose()'));
  assert.ok(stop.length>100);
  assert.match(stop,/lock \(gate\)/);
  assert.match(stop,/TerminateJobObject\(job, 2\)/);
  assert.match(stop,/QueryInformationJobObject\(job, 1,/);
  assert.match(stop,/accounting.ActiveProcesses == 0/);
  assert.match(stop,/stopConfirmed = true/);
  assert.match(stop,/MAX3_LAB_CHILD_STOP_UNCONFIRMED/);
  assert.match(stop,/finally \{ job.Dispose\(\); \}/);
  const fixture=await readFile(new URL('./windows/companion-execution-context.cs',import.meta.url),'utf8');
  assert.match(fixture,/job.StopAndConfirm\(\);/);
  assert.match(fixture,/MAX3_NATIVE_CHILD_STOP_CONFIRMED_OK/);
  const harness=await readFile(new URL('./windows/companion-native-storage-accounts.ps1',import.meta.url),'utf8');
  assert.match(harness,/'MAX3_NATIVE_CHILD_STOP_CONFIRMED_OK'/);
});

test('lab child image proof uses explicit expected digest and keeps non-following handles through suspended creation', async () => {
  const source = await readFile(new URL('../windows-companion/MEL-Companion.cs', import.meta.url), 'utf8');
  const lease = source.slice(source.indexOf('internal sealed class LabImageLease'),source.indexOf('public static bool IsLaboratoryRequested'));
  for (const needle of ['MAX3_LAB_IMAGE_SHA_REQUIRED',
    'MAX3_LAB_IMAGE_FILE_ALIAS','MAX3_LAB_IMAGE_SIZE_INVALID','MAX3_LAB_IMAGE_SHA_MISMATCH',
    'FILE_FLAG_OPEN_REPARSE_POINT','FILE_LIST_DIRECTORY','FILE_SHARE_READ | FILE_SHARE_WRITE',
    'CreateFile(image, GENERIC_READ, FILE_SHARE_READ','GetFileInformationByHandle',
    'info.NumberOfLinks != 1','SHA256.Create()','digest.ComputeHash(imageStream)','expectedSha256',
    'directories[i].Dispose()','imageStream.Dispose()'])
    assert.ok(lease.includes(needle), needle);
  // The refactor shares the exact ancestor traversal between image and
  // working-directory leases; error identities are assembled from the prefix.
  const pin = lease.slice(lease.indexOf('internal static void PinDirectoryChain'),lease.indexOf('internal LabImageLease('));
  assert.ok(pin.includes('ancestry.Count >= 64'));
  for (const suffix of ['_ANCESTRY_LIMIT','_HANDLE_UNAVAILABLE','_ANCESTRY_INVALID'])
    assert.ok(pin.includes('errorPrefix + "'+suffix+'"'),suffix);
  assert.match(pin,/CreateFile\(ancestry\.Pop\(\), FILE_LIST_DIRECTORY, FILE_SHARE_READ \| FILE_SHARE_WRITE/);
  assert.match(pin,/FILE_FLAG_BACKUP_SEMANTICS \| FILE_FLAG_OPEN_REPARSE_POINT/);
  assert.match(pin,/!HasAttribute\(info, FileAttributes.Directory\) \|\| HasAttribute\(info, FileAttributes.ReparsePoint\)/);
  assert.match(lease,/PinDirectoryChain\(Path.GetDirectoryName\(image\), directories, "MAX3_LAB_IMAGE"\)/);
  const working=lease.slice(lease.indexOf('internal sealed class LabWorkingDirectoryLease'));
  for (const folder of ['Path.Combine(root,"tmp")','Path.Combine(profile,"Roaming")','Path.Combine(profile,"Local")'])
    assert.ok(working.includes(folder),folder);
  assert.match(working,/LabImageLease.PinDirectoryChain\(path, handles, "MAX3_LAB_DIRECTORY"\)/);
  assert.match(working,/catch \{ Dispose\(\); throw; \}/);
  assert.match(working,/handles\[i\]\.Dispose\(\)/);
  assert.doesNotMatch(lease,/FILE_SHARE_DELETE|File\.Write|Process\.Start/);
  const start = source.slice(source.indexOf('internal Child Start('),source.indexOf('internal bool Contains('));
  assert.match(start,/string expectedImageSha256/);
  const workingStart=start.indexOf('using (var workingLease');
  assert.ok(workingStart>=0 && workingStart<start.indexOf('context.InspectIsolatedStorage'));
  assert.ok(workingStart<start.indexOf('CreateProcess(image, command'));
  assert.ok(start.indexOf('// keep image and ancestor handles through assignment and resume')<
    start.indexOf('// keep environment directory handles through assignment and resume'));
  assert.ok(start.indexOf('using (var imageLease') < start.indexOf('CreateProcess(image, command'));
  assert.ok(start.indexOf('ResumeThread(thread)') < start.indexOf('// keep image and ancestor handles through assignment and resume'));
  const fixture = await readFile(new URL('./windows/companion-execution-context.cs', import.meta.url), 'utf8');
  assert.match(fixture,/digest\.ComputeHash\(stream\)/);
  assert.match(fixture,/MAX3_LAB_IMAGE_SHA_REQUIRED/);
  assert.match(fixture,/MAX3_LAB_IMAGE_SHA_MISMATCH/);
  assert.match(fixture,/image write denied while leased/);
  assert.match(fixture,/image rename denied while leased/);
  assert.match(fixture,/parent directory rename denied while leased/);
  assert.match(fixture,/COMPANION_LAB_IMAGE_LEASE_FIXTURE_OK/);
  assert.match(fixture,/working directory rename denied while leased/);
  assert.match(fixture,/MAX3_LAB_DIRECTORY_ANCESTRY_INVALID/);
  assert.match(fixture,/MAX3_NATIVE_CHILD_WORKING_DIRECTORY_LEASE_OK/);
  assert.match(fixture,/MAX3_NATIVE_POWERSHELL51_CONTEXT_OK/);
});

test('credential storage is create-once, handle-checked, ACL-bound, profile-scoped and never starts the lab', async()=>{
  const native=await readFile(new URL('../scripts/max3-lab-credential-store.cs',import.meta.url),'utf8');
  const ps=await readFile(new URL('../scripts/max3-lab-pairing-client.ps1',import.meta.url),'utf8');
  for(const marker of ['lab-credential-v1.json','Path.Combine(localAppData, "MEL-Max3-Lab")',
    'FileMode.CreateNew','FileShare.None','FileOptions.WriteThrough','stream.Flush(true)',
    'OpenReparsePoint','OpenExisting','ShareRead | ShareWrite','GetFileInformationByHandle',
    'GetSecurityInfo(handle','DiscretionaryAclProtected','AceType.AccessAllowed','info.Links != 1',
    'lab.Equals(production)','identity.User.Equals(lab)','DriveType.Fixed','"NTFS"',
    'CheckDigest(bytes, expected)','Limit = 8192','PrivateFileSecurity(lab)'])
    assert.ok(native.includes(marker),marker);
  assert.doesNotMatch(native,/FileMode\.(?:Create\b|OpenOrCreate|Truncate|Append)|File\.Delete|File\.Move|Directory\.CreateDirectory|Process\.Start|ShareDelete/);
  const save=ps.slice(ps.indexOf('function Save-Max3LabEnrolledCredentialAtRoot'),ps.indexOf('function Read-Max3LabEnrolledCredentialAtRoot'));
  assert.ok(save.indexOf('Test-Max3LabEnrolledCredential')<save.indexOf('::Create('));
  assert.ok(save.indexOf('::Create(')<save.indexOf('Read-Max3LabEnrolledCredentialAtRoot'));
  const read=ps.slice(ps.indexOf('function Read-Max3LabEnrolledCredentialAtRoot'),ps.indexOf('function Save-Max3LabEnrolledCredential('));
  assert.match(read,/::Read\(/);
  assert.match(read,/Test-Max3LabEnrolledCredential \$bytes \$Enrollment/);
  assert.match(read,/\[Array\]::Clear\(\$bytes,0,\$bytes\.Length\)/);
  assert.match(ps,/GetFolderPath\(\[Environment\+SpecialFolder\]::LocalApplicationData\)/);
  assert.doesNotMatch(save+read,/Invoke-Max3LabPairingClient|Resolve-Max3LabPairingClient|Start-Process|computer\.json/);
  const fixture=await readFile(new URL('./windows/companion-lab-pairing-smoke.ps1',import.meta.url),'utf8');
  assert.match(fixture,/MAX3_LAB_CREDENTIAL_STORE_NTFS_DPAPI_OK/);
  assert.match(fixture,/ItemType HardLink/);
  assert.match(fixture,/ItemType Junction/);
  assert.match(fixture,/MAX3_LAB_FIXTURE_PARTIAL_OVERWRITTEN/);
  const harness=await readFile(new URL('./windows/companion-lab-pairing-smoke.mjs',import.meta.url),'utf8');
  assert.match(harness,/assert\.match\(result\.stdout,\/\^MAX3_LAB_CREDENTIAL_STORE_NTFS_DPAPI_OK/);
});

test('actual second-account fixture is confined to disposable hosted Windows CI, checks identity, ACL and DPAPI',async()=>{
  const script=await readFile(new URL('./windows/companion-lab-cross-account.ps1',import.meta.url),'utf8');
  const ps=await readFile(new URL('./windows/companion-lab-pairing-smoke.ps1',import.meta.url),'utf8');
  const harness=await readFile(new URL('./windows/companion-lab-pairing-smoke.mjs',import.meta.url),'utf8');
  assert.ok(script.indexOf("RUNNER_ENVIRONMENT -cne 'github-hosted'")<script.indexOf('New-LocalUser'));
  for(const marker of ['Remove-LocalUser -SID $created.SID','CROSS_ACCOUNT_WRONG_EFFECTIVE_SID','CROSS_ACCOUNT_ADMIN_REFUSED',
    'CROSS_ACCOUNT_CONTROL_FILE_UNREADABLE','CROSS_ACCOUNT_READ_ACCEPTED','CROSS_ACCOUNT_WRITE_ACCEPTED',
    'CROSS_ACCOUNT_DPAPI_CONTROL_FAILED','CROSS_ACCOUNT_DPAPI_ACCEPTED','$psi.Password=$password',
    '$psi.LoadUserProfile=$true','MAX3_LAB_CROSS_ACCOUNT_LAB_REOPEN_FAILED'])
    assert.ok(script.includes(marker),marker);
  assert.match(ps,/RUNNER_ENVIRONMENT -ceq 'github-hosted'/);
  assert.match(harness,/if\(hosted&&!recovery\)/);
  assert.match(harness,/assert\.match\(result\.stdout,\/\^MAX3_LAB_CROSS_ACCOUNT_WINDOWS_ACL_DPAPI_OK/);
  assert.match(script,/Arguments.Length -gt 700/);
  assert.ok(script.includes(`$psi.Arguments=('-NoProfile -NonInteractive -File "{0}"' -f $childFile)`),'credentialed process must receive a quoted path, not a literal variable');
  assert.match(script,/WriteAllText\(\$childFile,\$child/);
  assert.doesNotMatch(script,/EncodedCommand|Add-LocalGroupMember|Set-ExecutionPolicy|Set-Service|Restart-Computer/);
});

test('public storage admission refuses privileged and impersonated tokens even if ACL inspection would pass',async()=>{
  const source=await readFile(new URL('../windows-companion/MEL-Companion.cs',import.meta.url),'utf8');
  const main=source.slice(source.indexOf('static void Main(string[] args)'));
  const check=main.slice(main.indexOf('"--max3-lab-storage-check"'),main.indexOf('CompanionExecutionContext.IsLaboratoryRequested(args)'));
  assert.match(check,/context\.InspectIsolatedStorageForAdmission\(args\[1\], args\[2\]\)/);
  assert.doesNotMatch(check,/context\.InspectIsolatedStorage\(/);
  const admission=source.slice(source.indexOf('internal int InspectIsolatedStorageForAdmission'),source.indexOf('static void CheckLabAcl'));
  assert.match(admission,/CompanionLabChildJob\.AssertLaunchIdentity\(approvedLabSid, productionSid\);[\s\S]*InspectIsolatedStorage\(approvedLabSid, productionSid\);/);
  assert.doesNotMatch(admission,/Process\.Start|Directory\.CreateDirectory|File\.Write/);
  const fixture=await readFile(new URL('./windows/companion-execution-context.cs',import.meta.url),'utf8');
  assert.match(fixture,/MAX3_NATIVE_STORAGE_PRIVILEGED_ADMISSION_REFUSED/);
  assert.match(fixture,/MAX3_NATIVE_STORAGE_IMPERSONATED_ADMISSION_REFUSED/);
  assert.match(fixture,/MAX3_NATIVE_STORAGE_NONADMIN_ADMISSION_OK/);
  const harness=await readFile(new URL('./windows/companion-native-storage-accounts.ps1',import.meta.url),'utf8');
  for(const marker of ['MAX3_NATIVE_STORAGE_PRIVILEGED_ADMISSION_REFUSED','MAX3_NATIVE_STORAGE_IMPERSONATED_ADMISSION_REFUSED','MAX3_NATIVE_STORAGE_NONADMIN_ADMISSION_OK'])
    assert.ok(harness.includes(marker),marker);
});


test('native child supervisor holds a distinct exclusive lifetime lease until job disposal', async () => {
  const source = await readFile(new URL('../windows-companion/MEL-Companion.cs', import.meta.url), 'utf8');
  const fixture = await readFile(new URL('./windows/companion-execution-context.cs', import.meta.url), 'utf8');
  const job = source.slice(source.indexOf('internal sealed class CompanionLabChildJob'), source.indexOf('static class MelApp'));
  const ctor = job.slice(job.indexOf('internal CompanionLabChildJob('), job.indexOf('internal static SortedDictionary'));
  assert.match(ctor, /new Mutex\(false, context\.DesktopMutexName \+ "\.Supervisor", out created\)/);
  assert.match(ctor, /if \(!created\) \{[\s\S]*lease\.Dispose\(\);[\s\S]*MAX3_LAB_SUPERVISOR_ALREADY_ACTIVE/);
  assert.ok(ctor.indexOf('MAX3_LAB_SUPERVISOR_ALREADY_ACTIVE') < ctor.indexOf('var handle = CreateJobObject'));
  assert.match(ctor, /this\.supervisorLease = lease;[\s\S]*catch \{ lease\.Dispose\(\); throw; \}/);
  assert.match(job, /try \{ job\.Dispose\(\); \}\s*finally \{[\s\S]*finally \{ supervisorLease\.Dispose\(\); \}/);
  assert.match(fixture, /using \(var duplicate = new CompanionLabChildJob[\s\S]*MAX3_LAB_SUPERVISOR_ALREADY_ACTIVE/);
  assert.match(fixture, /MAX3_NATIVE_SUPERVISOR_EXCLUSIVE_LEASE_OK/);
});


test('dedicated PowerShell entry pins its exact script and permits only one launch per native job', async () => {
  const source = await readFile(new URL('../windows-companion/MEL-Companion.cs', import.meta.url), 'utf8');
  const fixture = await readFile(new URL('./windows/companion-execution-context.cs', import.meta.url), 'utf8');
  const harness = await readFile(new URL('./windows/companion-native-storage-accounts.ps1', import.meta.url), 'utf8');
  const job = source.slice(source.indexOf('internal sealed class CompanionLabChildJob'), source.indexOf('static class MelApp'));
  const entry = job.slice(job.indexOf('internal Child StartPowerShellEngine'), job.indexOf('internal Child Start('));
  assert.match(entry, /lock \(gate\)/);
  assert.match(entry, /if \(engineLease != null\) throw new InvalidOperationException\("MAX3_LAB_ENGINE_ALREADY_STARTED"\)/);
  assert.match(entry, /new CompanionExecutionContext\.LabImageLease\(context\.EnginePath, expectedEngineSha256, true\)/);
  assert.match(entry, /"-Max3Lab", "-Run", "-LabRunOnce", "-LabBootstrapSha256", expectedBootstrapSha256/);
  assert.match(entry, /StartCore\(powershell, arguments, expectedPowerShellSha256, true\)/);
  assert.match(entry, /"-LabValidateOnly"[\s\S]*"-LabProductionSid", productionSid/);
  assert.doesNotMatch(entry, /-ExecutionPolicy|-EncodedCommand|-Command/);
  assert.match(entry, /engineLease = lease;[\s\S]*finally \{ lease\.Dispose\(\); \}/);
  assert.match(entry, /"max3-lab-command-auth\.ps1"\), expectedAuthModuleSha256, true\)/);
  assert.match(entry, /"max3-lab-command-http\.ps1"\), expectedHttpModuleSha256, true\)/);
  assert.ok(entry.indexOf('expectedHttpModuleSha256, true)') < entry.indexOf('StartCore(powershell'));
  assert.match(job,/authModuleLease == null \|\| httpModuleLease == null/);
  assert.match(fixture,/transport module remained pinned after child exit/);
  assert.match(harness,/'MAX3_NATIVE_POWERSHELL_TRANSPORT_LEASE_OK'/);
  assert.match(entry, /"lab-command-bootstrap-v1\.json"\), expectedBootstrapSha256, true\)/);
  assert.ok(entry.indexOf('expectedBootstrapSha256, true)') < entry.indexOf('StartCore(powershell'));
  assert.match(harness,/'MAX3_NATIVE_POWERSHELL_BOOTSTRAP_LEASE_OK'/);
  assert.match(job, /try \{ job\.Dispose\(\); \}[\s\S]*engineLease\.Dispose\(\)[\s\S]*supervisorLease\.Dispose\(\)/);
  assert.match(fixture, /job\.StartPowerShellEngine\(psHash, new string\('0',64\), authHash, httpHash, bootstrapHash\)/);
  assert.match(fixture, /script remained pinned after child exit/);
  assert.match(fixture, /MAX3_NATIVE_POWERSHELL_ENGINE_LEASE_OK/);
  assert.match(harness, /'MAX3_NATIVE_POWERSHELL_ENGINE_LEASE_OK'/);
});


test('native job holds private directory ancestry until supervisor disposal, including after confirmed stop', async () => {
  const source = await readFile(new URL('../windows-companion/MEL-Companion.cs', import.meta.url), 'utf8');
  const fixture = await readFile(new URL('./windows/companion-execution-context.cs', import.meta.url), 'utf8');
  const harness = await readFile(new URL('./windows/companion-native-storage-accounts.ps1', import.meta.url), 'utf8');
  const job = source.slice(source.indexOf('internal sealed class CompanionLabChildJob'), source.indexOf('static class MelApp'));
  const ctor = job.slice(job.indexOf('internal CompanionLabChildJob('), job.indexOf('internal static SortedDictionary'));
  const acquire = ctor.indexOf('var lifetime = new CompanionExecutionContext.LabWorkingDirectoryLease(context)');
  const recheck = ctor.indexOf('context.InspectIsolatedStorageForAdmission(approvedLabSid, productionSid)');
  const create = ctor.indexOf('var handle = CreateJobObject');
  assert.ok(acquire >= 0 && recheck > acquire && create > recheck);
  assert.match(ctor, /this\.directoryLease = lifetime;[\s\S]*catch \{ lifetime\.Dispose\(\); throw; \}/);
  const stop = job.slice(job.indexOf('internal void StopAndConfirm()'), job.indexOf('public void Dispose()'));
  assert.doesNotMatch(stop, /directoryLease\.Dispose/);
  assert.match(job, /try \{ job\.Dispose\(\); \}[\s\S]*engineLease\.Dispose\(\)[\s\S]*directoryLease\.Dispose\(\)[\s\S]*supervisorLease\.Dispose\(\)/);
  assert.match(fixture, /active job directory rename denied/);
  assert.match(fixture, /directory lease retained until supervisor disposal/);
  assert.match(fixture, /Directory\.Move\(path,path\+"\.released"\)/);
  assert.match(harness, /'MAX3_NATIVE_JOB_DIRECTORY_LIFETIME_OK'/);
});

test('system PowerShell can only enter through the dedicated pinned-script launch', async () => {
  const source = await readFile(new URL('../windows-companion/MEL-Companion.cs', import.meta.url), 'utf8');
  const fixture = await readFile(new URL('./windows/companion-execution-context.cs', import.meta.url), 'utf8');
  const harness = await readFile(new URL('./windows/companion-native-storage-accounts.ps1', import.meta.url), 'utf8');
  const job = source.slice(source.indexOf('internal sealed class CompanionLabChildJob'), source.indexOf('static class MelApp'));
  const entry = job.slice(job.indexOf('internal Child StartPowerShellEngine'), job.indexOf('internal Child Start('));
  const generic = job.slice(job.indexOf('internal Child Start('), job.indexOf('private Child StartCore'));
  const core = job.slice(job.indexOf('private Child StartCore'), job.indexOf('internal bool Contains('));
  assert.match(entry, /StartCore\(powershell,[\s\S]*expectedPowerShellSha256, true\)/);
  assert.match(generic, /StartCore\(executable, arguments, expectedImageSha256, false\)/);
  assert.match(core, /if \(isSystemPowerShell && !dedicatedPowerShell\)[\s\S]*MAX3_LAB_POWERSHELL_DEDICATED_ENTRY_REQUIRED/);
  assert.match(core, /dedicatedPowerShell \? !isSystemPowerShell : !image\.StartsWith\(root,/);
  assert.ok(core.indexOf('MAX3_LAB_POWERSHELL_DEDICATED_ENTRY_REQUIRED') < core.indexOf('CreateProcess(image, command'));
  assert.match(fixture, /job\.Start\(ps, new\[\] \{"-NoProfile","-NonInteractive","-Command","exit 0"\}, psHash\)/);
  assert.match(harness, /'MAX3_NATIVE_POWERSHELL_GENERIC_ENTRY_REFUSED'/);
});


test('storage admission uses the same non-following handle for metadata and owner/DACL and pins ancestor directories',async()=>{
  const source=await readFile(new URL('../windows-companion/MEL-Companion.cs',import.meta.url),'utf8');
  const storage=source.slice(source.indexOf('public int InspectIsolatedStorage'),source.indexOf('public static bool IsLaboratoryRequested'));
  const entry=storage.slice(storage.indexOf('void InspectLabEntry'),storage.indexOf('internal int InspectIsolatedStorageForAdmission'));
  assert.match(entry,/using \(var handle = LabImageLease.OpenStorageEntry\(path\)\)/);
  assert.match(entry,/GetFileInformationByHandle\(handle, out info\)/);
  assert.match(entry,/CheckLabAcl\(handle, depth == 0, lab, system\)/);
  assert.match(entry,/InspectLabEntry\(entry, depth \+ 1/);
  assert.match(storage,/GetSecurityInfo\(handle, 1, 5/);
  assert.match(storage,/finally \{ if \(descriptor != IntPtr.Zero\) LocalFree\(descriptor\); \}/);
  assert.match(storage,/FILE_FLAG_BACKUP_SEMANTICS \| FILE_FLAG_OPEN_REPARSE_POINT/);
  assert.doesNotMatch(storage,/File.GetAccessControl|Directory.GetAccessControl|CheckSingleFileLink/);
  assert.match(storage,/CreateFile\(path, GENERIC_READ, FILE_SHARE_READ,/);
  const fixture=await readFile(new URL('./windows/companion-execution-context.cs',import.meta.url),'utf8');
  assert.match(fixture,/MAX3_NATIVE_STORAGE_HANDLE_DACL_OK/);
  const harness=await readFile(new URL('./windows/companion-native-storage-accounts.ps1',import.meta.url),'utf8');
  assert.match(harness,/MAX3_NATIVE_STORAGE_HANDLE_DACL_MISSING/);
});

test('native transport liveness requires the exact pinned engine handle and current job membership', async () => {
  const source = await readFile(new URL('../windows-companion/MEL-Companion.cs', import.meta.url), 'utf8');
  const fixture = await readFile(new URL('./windows/companion-execution-context.cs', import.meta.url), 'utf8');
  const harness = await readFile(new URL('./windows/companion-native-storage-accounts.ps1', import.meta.url), 'utf8');
  const job = source.slice(source.indexOf('internal sealed class CompanionLabChildJob'), source.indexOf('static class MelApp'));
  const check = job.slice(job.indexOf('internal bool IsExactEngineAdmissionLive()'), job.indexOf('internal bool Contains('));
  assert.match(job,/engineLease = lease;\s*authModuleLease = auth;\s*httpModuleLease = http;\s*bootstrapLease = bootstrap;\s*engineChild = child;/);
  assert.match(check,/job\.IsClosed \|\| job\.IsInvalid \|\| stopConfirmed \|\| engineValidationOnly/);
  assert.match(check,/engineLease == null \|\| authModuleLease == null \|\| httpModuleLease == null \|\| bootstrapLease == null \|\| engineChild == null/);
  assert.match(check,/AssertLaunchIdentity\(labSid, productionSid\)/);
  assert.match(check,/engineChild\.IsLiveMember\(job, labSid\)/);
  assert.doesNotMatch(check,/GetProcessById|Environment\.GetEnvironmentVariable|StartCore/);
  const member = job.slice(job.indexOf('internal bool IsLiveMember('), job.indexOf('internal uint ExitCode()'));
  assert.match(member,/DangerousAddRef/);
  assert.match(member,/IsProcessInJob\(process\.DangerousGetHandle\(\), job, out belongs\)/);
  assert.match(member,/AssertSuspendedChildIdentity\(process, expectedSid\)/);
  assert.match(member,/WaitForSingleObject\(process, 0\) == WAIT_TIMEOUT/);
  assert.match(member,/DangerousRelease/);
  assert.match(fixture,/unrelated live job members do not admit transport/);
  assert.match(fixture,/exited engine must not admit transport/);
  assert.match(fixture,/closed job must not admit transport/);
  assert.match(harness,/'MAX3_NATIVE_ENGINE_ADMISSION_LIFETIME_OK'/);
});

test('native admission pipe has a dedicated key, protected local peer ACL and exact engine liveness',async()=>{
 const code=await readFile(new URL('../windows-companion/MEL-Companion.cs',import.meta.url),'utf8');
 const pipe=code.slice(code.indexOf('internal sealed class CompanionLabNativeAdmissionPipe'),code.indexOf('static class MelApp'));
 assert.match(pipe,/CngKey\.Open\("MEL-MAX3-LAB-ADMISSION-"\+scopeSha256/);
 assert.doesNotMatch(pipe,/CngKey\.Create|Certificate|Process\.Start/);
 assert.match(pipe,/key\.IsMachineKey \|\| key\.ExportPolicy!=CngExportPolicies\.None/);
 assert.match(pipe,/D:P\(A;;GA;;;/);
 assert.match(pipe,/0x40080003U,0x8U,1,4096,4096/);
 assert.match(pipe,/job\.AssertAdmissionPeer\(approvedWorkerSid\)/);
 assert.match(pipe,/job\.IsExactEngineAdmissionLive\(\)/);
 assert.match(pipe,/signer\.SignData\(transcript,HashAlgorithmName\.SHA256,RSASignaturePadding\.Pkcs1\)/);
 assert.match(pipe,/if\(sig\.Length!=384\|\|stopped\|\|!job\.IsExactEngineAdmissionLive\(\)\)return/);
 assert.match(pipe,/running\.Join\(5000\)/);
 const main=code.slice(code.indexOf('static void Main(string[] args)'));
 assert.doesNotMatch(main,/new CompanionLabNativeAdmissionPipe/);
});

test('actual engine preflight remains read-only, scoped, and excluded from command admission',async()=>{
  const assets=await readFile(new URL('../assets/MEL-Computer-Companion.ps1',import.meta.url),'utf8');
  const native=await readFile(new URL('../windows-companion/MEL-Companion.cs',import.meta.url),'utf8');
  const fixture=await readFile(new URL('./windows/companion-execution-context.cs',import.meta.url),'utf8');
  const harness=await readFile(new URL('./windows/companion-native-storage-accounts.ps1',import.meta.url),'utf8');
  const preflight=assets.slice(assets.indexOf('function Invoke-CompanionLabStartupPreflight'),assets.indexOf('if ($Max3Lab -or'));
  for(const marker of ['MEL_COMPANION_HEADLESS','MEL_COMPANION_NO_TRAY','S-1-5-32-544',
    'MAX3_LAB_STARTUP_PIN_REQUIRED','Get-FileHash -InputStream','Read-Max3LabCommandBootstrap',
    'ProductionSid -cne $ProductionSid','Read-CompanionLabConsent $Root $context $opened.CommandBinding.device_id',
    '[Array]::Clear($opened.CommandKey',
    'MAX3_LAB_ENGINE_STARTUP_PREFLIGHT_OK']) assert.ok(preflight.includes(marker),marker);
  assert.doesNotMatch(preflight,/Invoke-RestMethod|Invoke-WebRequest|Invoke-Max3LabMimoCycle|Start-Process|WriteAllText|CreateDirectory|Unprotect-Text/);
  const gate=assets.slice(assets.indexOf('if ($Max3Lab -or'),assets.indexOf('$ErrorActionPreference = "Stop"'));
  assert.ok(gate.includes('$Max3Lab -and $LabValidateOnly -and -not $Run -and -not $LabRunOnce'));
  assert.ok(gate.includes('exit 0'));
  assert.ok(gate.includes('MAX3_LAB_ISOLATION_NOT_IMPLEMENTED'));
  assert.match(native,/engineValidationOnly = validateOnly/);
  assert.match(native,/stopConfirmed \|\| engineValidationOnly/);
  const main=native.slice(native.indexOf('static void Main(string[] args)'));
  const cli=main.slice(main.indexOf('"--max3-lab-engine-preflight"'),main.indexOf('// A distinct, one-shot laboratory entry'));
  assert.ok(cli.includes('args.Length != 8'));
  assert.ok(cli.includes('Environment.ExitCode = 2'));
  assert.ok(cli.includes('new CompanionLabChildJob(context, args[1], args[2])'));
  assert.ok(cli.includes('job.StartPowerShellEngine(args[3], args[4], args[5], args[6], args[7], true)'));
  assert.ok(cli.includes('job.StopAndConfirm()'));
  assert.ok(cli.includes('MAX3_LAB_ENGINE_PREFLIGHT_OK'));
  assert.ok(cli.includes('return;'));
  assert.doesNotMatch(cli,/MelApp\.|CompanionLabNativeSupervisor|Process\.Start|Directory\.CreateDirectory/);
  assert.ok(fixture.includes('actual engine refused production URL'));
  assert.ok(fixture.includes('preflight left consent and encrypted bootstrap unchanged'));
  assert.ok(harness.includes('MAX3_NATIVE_ACTUAL_ENGINE_PREFLIGHT_OK'));
});

test('authenticated lab readiness precedes the only approved claim and cannot be retried after HTTP',async()=>{
  const ps=await readFile(new URL('../scripts/max3-lab-command-http.ps1',import.meta.url),'utf8');
  const js=await readFile(new URL('../src/max3/lab-command-dispatch.js',import.meta.url),'utf8');
  const wait=ps.slice(ps.indexOf('function Wait-Max3LabAuthenticatedReady'),ps.indexOf('function Assert-Max3LabMimoJournalClear'));
  assert.equal((wait.match(/Send-CompanionLabHttp/g)||[]).length,1);
  assert.ok(wait.includes("Send-CompanionLabHttp '/api/computer/v1/lab-ready'"));
  assert.ok(wait.includes('[Net.Sockets.SocketError]::ConnectionRefused'));
  assert.doesNotMatch(wait,/\/api\/computer\/v1\/commands/);
  const cycle=ps.slice(ps.indexOf('function Invoke-Max3LabMimoCycle'),ps.indexOf('function Wait-Max3LabAuthenticatedReady'));
  assert.ok(cycle.indexOf('MAX3_LAB_READY_EXPIRED')<cycle.indexOf('Assert-OllamaCloudDisabled'));
  assert.ok(cycle.indexOf('MAX3_LAB_JOURNAL_INTENT_REQUIRED')<cycle.indexOf('Assert-OllamaCloudDisabled'));
  assert.equal((cycle.match(/Send-CompanionLabHttp '\/api\/computer\/v1\/commands'/g)||[]).length,1);
  const admitted=ps.slice(ps.indexOf('function Invoke-Max3LabJournaledMimoCycle'));
  assert.ok(admitted.indexOf('Wait-Max3LabAuthenticatedReady')<admitted.indexOf('Invoke-Max3LabMimoCycle -ExpectedCommandId'));
  const ready=js.slice(js.indexOf('async function readiness()'),js.indexOf('async function claim('));
  assert.ok(ready.includes('readyForClaim=false'));
  assert.ok(ready.includes('readyForClaim=true'));
  assert.doesNotMatch(ready,/UPDATE|\.run\(/);
  assert.match(js,/if\(!readyForClaim\|\|!approvedCommand\.isLive\?\.\(\)\)return deny\(\);[\s\S]*?readyForClaim=false/);
});

test('lab journal locks and persists the approved intent before claim, with no automatic recovery after ambiguity',async()=>{
  const ps=await readFile(new URL('../scripts/max3-lab-command-http.ps1',import.meta.url),'utf8');
  const engine=await readFile(new URL('../assets/MEL-Computer-Companion.ps1',import.meta.url),'utf8');
  const fixture=await readFile(new URL('./windows/companion-lab-command-http-smoke.mjs',import.meta.url),'utf8');
  const clear=ps.slice(ps.indexOf('function Assert-Max3LabMimoJournalClear'),ps.indexOf('function Get-Max3LabJournalPin'));
  assert.match(clear,/max3-lab-mimo-result\.bin/);
  assert.match(clear,/ReparsePoint/);
  assert.match(clear,/MAX3_LAB_JOURNAL_UNRESOLVED/);
  assert.match(clear,/\[IO\.Path\]::GetFileName\(\$entry\) -ine \(\$leaf\+'\.lane-lock'\)/);
  const cycle=ps.slice(ps.indexOf('function Invoke-Max3LabJournaledMimoCycle'));
  const order=['Enter-ViaExecutionCycle','Wait-Max3LabAuthenticatedReady','Save-CommandResult $intent','Invoke-Max3LabMimoCycle -ExpectedCommandId','MAX3_LAB_RESULT_ACK_UNCONFIRMED'];
  for(let i=1;i<order.length;i++)assert.ok(cycle.indexOf(order[i-1])<cycle.indexOf(order[i]),order[i]);
  assert.match(cycle,/finally \{[\s\S]*?\$lease\.Dispose\(\)/);
  assert.doesNotMatch(cycle,/Remove-Item|Flush-CommandResult|Start-Sleep/);
  const submit=ps.slice(ps.indexOf('function Submit-Max3LabMimoResult'),ps.indexOf('function Invoke-Max3LabJournaledMimoCycle'));
  const stages=['Max3LabMimoSubmissionAttempted=$true','Save-CommandResult $body','Send-CompanionLabHttp','MAX3_LAB_RESULT_ACK_UNCONFIRMED','MAX3_LAB_JOURNAL_RECORD_CHANGED','[IO.File]::Delete($script:ResultJournal)','Max3LabMimoReceiptConfirmed=$true'];
  for(let i=1;i<stages.length;i++)assert.ok(submit.indexOf(stages[i-1])<submit.indexOf(stages[i]),stages[i]);
  assert.equal((submit.match(/Send-CompanionLabHttp/g)||[]).length,1);
  assert.match(engine,/function Submit-CommandResult\(\$body\) \{\s+if \(\$script:CompanionContext.IsLaboratory\) \{ return \(Submit-Max3LabMimoResult \$body\) \}/);
  for(const marker of ['FIXTURE_LOST_RESULT','JOURNAL_EVIDENCE_INVALID','UNSAFE_REPLAY','MAX3_LAB_JOURNAL_UNRESOLVED'])assert.ok(fixture.includes(marker),marker);
});

test('only an authenticated terminal failure can archive the current journal before cleanup',async()=>{
  const ps=await readFile(new URL('../scripts/max3-lab-command-http.ps1',import.meta.url),'utf8');
  const helper=ps.slice(ps.indexOf('function Save-Max3LabAcknowledgedFailure'),ps.indexOf('function Submit-Max3LabMimoResult'));
  const submit=ps.slice(ps.indexOf('function Submit-Max3LabMimoResult'),ps.indexOf('function Invoke-Max3LabJournaledMimoCycle'));
  for(const marker of ['CreateNew','Flush($true)','Get-FileHash','result_ciphertext','intent_ciphertext','MAX3_LAB_FAILURE_ARCHIVE_UNCONFIRMED'])assert.ok(helper.includes(marker),marker);
  assert.doesNotMatch(helper,/Delete\(|Remove-Item|Unprotect\(|Send-CompanionLabHttp/);
  const stages=['MAX3_LAB_RESULT_ACK_UNCONFIRMED','MAX3_LAB_JOURNAL_RECORD_CHANGED','Save-Max3LabAcknowledgedFailure $intent','[IO.File]::Delete($script:ResultJournal)','[IO.File]::Delete($script:ResultJournal+\'.lab-intent\')','MAX3_LAB_MISSION_FAILED','Max3LabMimoReceiptConfirmed=$true'];
  for(let i=1;i<stages.length;i++)assert.ok(submit.indexOf(stages[i-1])>=0&&submit.indexOf(stages[i-1])<submit.indexOf(stages[i]),stages[i]);
  assert.match(submit,/if \(!\$body\.ok\) \{\s+Save-Max3LabAcknowledgedFailure/);
});

test('actual one-shot laboratory engine imports only pinned runtime functions and never reaches production startup',async()=>{
  const ps=await readFile(new URL('../assets/MEL-Computer-Companion.ps1',import.meta.url),'utf8');
  const native=await readFile(new URL('../windows-companion/MEL-Companion.cs',import.meta.url),'utf8');
  const fixture=await readFile(new URL('./windows/companion-execution-context.cs',import.meta.url),'utf8');
  const harness=await readFile(new URL('./windows/companion-native-storage-accounts.ps1',import.meta.url),'utf8');
  const consent=ps.slice(ps.indexOf('function Read-CompanionLabConsent'),ps.indexOf('function Invoke-CompanionLabRuntime'));
  for(const marker of ['ReparsePoint','$cfg.computer_id -cne $DeviceId','remote_access_enabled -isnot [bool]','local_compute_enabled -isnot [bool]','local_compute_gpu_enabled -isnot [bool]'])assert.ok(consent.includes(marker),marker);
  const runtime=ps.slice(ps.indexOf('function Invoke-CompanionLabRuntime'),ps.indexOf('function Invoke-CompanionLabStartupPreflight'));
  assert.ok(runtime.indexOf('MAX3_LAB_STARTUP_CONSENT_REFUSED')<runtime.indexOf('Add-Type'));
  assert.match(runtime,/\$ast\.EndBlock\.Statements/);
  assert.match(runtime,/\$definitions\.Count -ne 1/);
  assert.match(runtime,/GetSystemTimes/);
  assert.doesNotMatch(runtime,/user32\.dll|Start-Process|Windows\.Forms|Unprotect-Text|Start-SovereigntyAiBootstrap|while \(/);
  assert.match(runtime,/Invoke-Max3LabJournaledMimoCycle\s+Write-Output 'MAX3_LAB_ENGINE_MISSION_RECEIPT_OK'/);
  assert.match(ps,/\$Max3Lab -and \$LabRunOnce -and \$Run -and -not \$LabValidateOnly/);
  for(const name of ['Get-LocalComputeProfile','Get-LocalGpuConsent','Assert-LocalRemoteAccess']){
    const fn=ps.slice(ps.indexOf('function '+name+' {'));
    assert.match(fn.slice(0,600),/Read-CompanionLabConsent/);
  }
  const main=native.slice(native.indexOf('static void Main(string[] args)'));
  const cli=main.slice(main.indexOf('// A distinct, one-shot laboratory entry'),main.indexOf('// Reserved read-only storage check.'));
  for(const marker of ['args.Length != 10','job.AssertAdmissionPeer(args[9])','new CompanionLabNativeSupervisor(job, args[8], args[9], 180000)','supervisor.Start()','engine.WaitForExit(185000)','supervisor.StopAndConfirm()','!supervisor.StopConfirmed','MAX3_LAB_ENGINE_MISSION_EXIT_CONFIRMED','return;'])assert.ok(cli.includes(marker),marker);
  assert.doesNotMatch(cli,/MelApp\.|Process\.Start|CngKey\.Create|File\.Write/);
  assert.ok(fixture.includes('actual engine loaded isolated runtime and attempted exactly one readiness'));
  assert.ok(fixture.includes('unsigned authority could not create durable intent'));
  assert.ok(harness.includes('MAX3_NATIVE_ACTUAL_ENGINE_RUN_ONCE_REFUSALS_OK'));
});

test('hosted positive fixture requires the distributed engine, native stop, journal reconciliation and independent worker receipt',async()=>{
  const cs=await readFile(new URL('./windows/companion-execution-context.cs',import.meta.url),'utf8');
  const ps=await readFile(new URL('./windows/companion-native-storage-accounts.ps1',import.meta.url),'utf8');
  const runner=await readFile(new URL('./windows/companion-native-admission-worker.mjs',import.meta.url),'utf8');
  const js=await readFile(new URL('./max3-command-fixture.mjs',import.meta.url),'utf8');
  const engine=cs.slice(cs.indexOf('static void CheckActualEngineCompletion'),cs.indexOf('static void InspectChildJobFixture'));
  for(const marker of ['job.StartPowerShellEngine(psHash,scriptHash,authHash,httpHash,bootstrapHash)','CompanionLabNativeSupervisor(job,hex,worker,100000)','shell.ExitCode()==0','listener.StopConfirmed && !job.IsExactEngineAdmissionLive()','!File.Exists(journal+".lab-intent")','MAX3_NATIVE_ACTUAL_ENGINE_SYNTHETIC_MODEL_RECEIPT_OK'])assert.ok(engine.includes(marker),marker);
  const fixture=js.slice(js.indexOf('export async function exerciseActualEngine'),js.indexOf('// Hosted/local fixture only: reserve'));
  for(const marker of ['createPinnedLabCommandWorker','await worker.whenStopped()','timedOut,false','assert.equal(chatCalls,1)','await worker.receipt()','await assertRevokedPortClosed()','MAX3_NATIVE_ACTUAL_ENGINE_WORKER_RECEIPT_OK'])assert.ok(fixture.includes(marker),marker);
  assert.doesNotMatch(fixture,/exerciseCommandHttp\(|makeLabCommandRequest\(|UPDATE computer_commands|dispatchAuthorized/);
  assert.match(runner,/await exerciseActualEngine\(record.binding,publicKeyPem,publicKeySha256\)/);
  assert.match(ps,/Invoke-AdmissionProbe \$worker \$workerPassword 'engine'/);
  assert.match(ps,/MAX3_NATIVE_ACTUAL_ENGINE_SYNTHETIC_MODEL_RECEIPT_OK/);
  assert.match(ps,/MAX3_NATIVE_ACTUAL_ENGINE_WORKER_RECEIPT_OK/);
  assert.match(ps,/RUNNER_ENVIRONMENT -cne 'github-hosted'/);
});

test('offline transport enrollment binds both identities and model, seals separate user stores, and refuses replacement',async()=>{
  const ps=await readFile(new URL('../scripts/max3-lab-command-enrollment.ps1',import.meta.url),'utf8');
  const native=await readFile(new URL('../scripts/max3-lab-credential-store.cs',import.meta.url),'utf8');
  const fixture=await readFile(new URL('./windows/companion-command-enrollment-fixture.ps1',import.meta.url),'utf8');
  const harness=await readFile(new URL('./windows/companion-native-storage-accounts.ps1',import.meta.url),'utf8');
  for(const marker of ['GetCurrent($true)','S-1-5-32-544','CngExportPolicies]::None','MEL-MAX3-LAB-TRANSFER-','MEL-MAX3-LAB-ADMISSION-','CngKeyUsages]::Decryption','CngKeyUsages]::Signing','OaepSHA256','mel.max3.lab-enrollment-oaep/v1','DataProtectionScope]::CurrentUser','New-Max3LabCommandBootstrap','Read-Max3LabCommandBootstrap','CreateCommandBootstrap','CreateWorkerTransport','MAX3_LAB_ENROLLMENT_CONTEXT_REFUSED','[Array]::Clear'])assert.ok(ps.includes(marker),marker);
  assert.doesNotMatch(ps,/Start-Process|Invoke-WebRequest|Invoke-RestMethod|New-LocalUser|Set-Acl|Remove-Item|WriteAllBytes/);
  for(const marker of ['FileMode.CreateNew','FileOptions.WriteThrough','lab-command-bootstrap-v1.json','worker-transport-key.dpapi','Environment.SpecialFolder.LocalApplicationData','WindowsIdentity.GetCurrent(true)','parent.Verify()'])assert.ok(native.includes(marker),marker);
  for(const marker of ['BAD_INVITE_PIN','BAD_ENVELOPE_PIN','BAD_MODEL','BAD_TRANSPORT_PIN','OVERWRITE_CNG','OVERWRITE_SUPERVISOR','OVERWRITE_BOOTSTRAP','OVERWRITE_WORKER','CROSS_ACCOUNT_DPAPI','CryptographicException'])assert.ok(fixture.includes(marker),marker);
  for(const marker of ['MAX3_NATIVE_ENROLLMENT_INVITE_OK','MAX3_NATIVE_ENROLLMENT_LAB_OK','MAX3_NATIVE_ENROLLMENT_CROSS_ACCOUNT_OK'])assert.ok(harness.includes(marker),marker);
  assert.match(harness,/Invoke-CommandEnrollmentPhase 'Invite' \$worker[\s\S]*?Invoke-CommandEnrollmentPhase 'Lab' \$lab[\s\S]*?Invoke-CommandEnrollmentPhase 'Worker' \$worker/);
});

test('worker enrollment, launcher and real admission fixture changes independently trigger native Windows qualification',async()=>{
  const workflow=await readFile(new URL('../.github/workflows/companion-windows-runtime-ci.yml',import.meta.url),'utf8');
  const triggers=workflow.slice(workflow.indexOf('  pull_request:'),workflow.indexOf('  workflow_dispatch:'));
  for(const path of ['scripts/max3-lab-command-enrollment.ps1','scripts/max3-lab-command-worker.mjs','scripts/max3-lab-start-worker.ps1','scripts/max3-lab-mission-provision.mjs',
    'tests/max3-lab-command-worker.test.mjs','tests/max3-command-fixture.mjs','tests/windows/companion-command-enrollment-fixture.ps1',
    'tests/windows/companion-admission-files.mjs','tests/companion-lab-fail-closed.test.mjs']){
    assert.ok(triggers.includes("      - '"+path+"'"),path);
  }
  const authority=workflow.slice(workflow.indexOf('      - name: Qualify canonical MAX3 lab authority'),workflow.indexOf('      - name: Qualify fresh native admission challenge'));
  assert.ok(authority.includes("MAX3_LAB_HTTP_AUTHORITY_FIXTURE: '1'"));
  assert.match(authority,/run: node --test[^\n]*tests\/max3-lab-command-worker\.test\.mjs[^\n]*tests\/companion-lab-fail-closed\.test\.mjs/);
  assert.doesNotMatch(authority,/continue-on-error|\n\s+if:/);
});
