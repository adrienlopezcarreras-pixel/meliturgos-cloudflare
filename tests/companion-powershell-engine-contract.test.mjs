import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const moduleSource = await readFile(new URL('../windows-companion/MEL-PowerShell-Engine.psm1', import.meta.url), 'utf8');
const workerSource = await readFile(new URL('../windows-companion/MEL-PowerShell-Worker.ps1', import.meta.url), 'utf8');
const buildSource = await readFile(new URL('../scripts/build-windows-release.ps1', import.meta.url), 'utf8');
const installerSource = await readFile(new URL('../windows-companion/MEL-Companion.cs', import.meta.url), 'utf8');
const engineTestSource = await readFile(new URL('../windows-companion/Test-MEL-PowerShell-Engine.ps1', import.meta.url), 'utf8');
const workflowSource = await readFile(new URL('../.github/workflows/windows-release-build.yml', import.meta.url), 'utf8');

test('engine accepts only fixed diagnostic operations', () => {
  assert.match(moduleSource, /ValidateSet\('version','system_info','process_list'\)/);
  assert.match(workerSource, /ValidateSet\('version','system_info','process_list'\)/);
});

test('engine launches Windows PowerShell non-interactively without shell command interpolation', () => {
  assert.match(moduleSource, /-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File/);
  assert.match(moduleSource, /UseShellExecute = \$false/);
  assert.doesNotMatch(moduleSource, /-Command\s*\+/);
});

test('stdout and stderr are streamed asynchronously into hard-bounded buffers', () => {
  assert.match(moduleSource, /class MelCompanionBoundedReader/);
  assert.match(moduleSource, /ReadAsync\(\$process\.StandardOutput,262144\)/);
  assert.match(moduleSource, /ReadAsync\(\$process\.StandardError,65536\)/);
  assert.match(moduleSource, /process\.ExitCode/);
  assert.doesNotMatch(moduleSource, /StandardOutput\.ReadToEndAsync/);
  assert.doesNotMatch(moduleSource, /StandardError\.ReadToEndAsync/);
});

test('execution has bounded timeout, cancellation and output size', () => {
  assert.match(moduleSource, /ValidateRange\(250,60000\)/);
  assert.match(moduleSource, /EXECUTION_TIMEOUT/);
  assert.match(moduleSource, /CANCELLED_BY_LOCAL_MARKER/);
  assert.match(moduleSource, /OUTPUT_LIMIT_EXCEEDED/);
});

test('process listing is capped at 100 and marks truncation only when an item is omitted', () => {
  assert.match(workerSource, /Select-Object -First 101/);
  assert.match(workerSource, /\$truncated = \$sample\.Count -gt 100/);
  assert.match(workerSource, /Select-Object -First 100/);
  assert.match(workerSource, /truncated = \$truncated/);
  assert.doesNotMatch(workerSource, /CommandLine|StartTime|UserName/);
});

test('worker response is correlated to the exact request and operation', () => {
  assert.match(moduleSource, /result\.request_id -cne \$requestId/);
  assert.match(moduleSource, /result\.operation -cne \$Operation/);
});

test('engine is packaged, installed as a complete bundle and exposed in the native desktop panel', () => {
  assert.match(buildSource, /MEL-PowerShell-Engine\.psm1/);
  assert.match(buildSource, /MEL-PowerShell-Worker\.ps1/);
  assert.match(buildSource, /Test-MEL-PowerShell-Engine\.ps1/);
  assert.match(installerSource, /powerShellEngineBundleComplete/);
  assert.match(installerSource, /TestPowerShellEngine\(\)/);
  assert.match(installerSource, /ActionButton\("Tester PowerShell"/);
  assert.match(engineTestSource, /Invoke-MelPowerShellTask -Operation version/);
  assert.match(workflowSource, /WINDOWS_POWERSHELL_ENGINE_PACKAGE_TEST_FAILED/);
});

test('native desktop diagnostic uses a fixed local script and a bounded non-shell process', () => {
  assert.match(installerSource, /WindowsPowerShell/);
  assert.match(installerSource, /Test-MEL-PowerShell-Engine\.ps1/);
  assert.match(installerSource, /UseShellExecute = false/);
  assert.match(installerSource, /WaitForExit\(15000\)/);
  assert.match(installerSource, /stdoutDrain\.Join\(5000\)/);
  assert.match(installerSource, /stderrDrain\.Join\(5000\)/);
  assert.match(installerSource, /stdoutTruncated\[0\] \|\| stderrTruncated\[0\]/);
  assert.match(installerSource, /65536 - stdoutBuffer\.Length/);
  assert.match(installerSource, /32768 - stderrBuffer\.Length/);
  assert.doesNotMatch(installerSource, /StandardOutput\.ReadToEndAsync/);
  assert.doesNotMatch(installerSource, /StandardError\.ReadToEndAsync/);
  assert.match(installerSource, /Process\.Start\(psi\)/);
});

test('Windows argument quoting covers embedded quotes and trailing backslashes', () => {
  assert.match(moduleSource, /function ConvertTo-MelWindowsArgument/);
  assert.match(moduleSource, /2 \* \$slashes/);
  assert.match(moduleSource, /if \(\$slashes -gt 0\).*Append/);
  assert.match(moduleSource, /ConvertTo-MelWindowsArgument \$worker/);
});

test('worker process is assigned to a kill-on-close Windows Job Object', () => {
  assert.match(moduleSource, /CreateJobObject/);
  assert.match(moduleSource, /JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE/);
  assert.match(moduleSource, /AssignProcessToJobObject/);
  assert.match(moduleSource, /TerminateJobObject/);
  assert.match(moduleSource, /JOB_OBJECT_ASSIGNMENT_FAILED/);
  assert.match(moduleSource, /JOB_OBJECT_SUPPORT_UNAVAILABLE/);
});

test('worker stdout and stderr are streamed into hard-bounded buffers', () => {
  assert.match(moduleSource, /class MelCompanionBoundedReader/);
  assert.match(moduleSource, /ReadAsync\(\$process\.StandardOutput,262144\)/);
  assert.match(moduleSource, /ReadAsync\(\$process\.StandardError,65536\)/);
  assert.match(moduleSource, /stdoutRead\.Truncated -or \$stderrRead\.Truncated/);
  assert.doesNotMatch(moduleSource, /StandardOutput\.ReadToEndAsync/);
  assert.doesNotMatch(moduleSource, /StandardError\.ReadToEndAsync/);
});

test('normal worker exit closes the kill-on-close job before awaiting inherited pipe handles', () => {
  const normalExit = moduleSource.indexOf('$process.WaitForExit()');
  const closeJob = moduleSource.indexOf('[MelCompanionJobObject]::Close($jobHandle)', normalExit);
  const drainStdout = moduleSource.indexOf('$stdoutTask.GetAwaiter().GetResult()', normalExit);
  assert.ok(normalExit >= 0, 'worker exit must be observed');
  assert.ok(closeJob > normalExit, 'job must be closed after the parent worker exits');
  assert.ok(drainStdout > closeJob, 'job must be closed before awaiting redirected pipe readers');
  assert.match(moduleSource, /inherited stdout\/stderr handle/);
});


test('PIPE_DRAIN_TIMEOUT has deterministic Windows coverage and an exact 54-case CI gate', async () => {
  const runtimeSource = await readFile(new URL('../tests/windows/companion-powershell-engine.ps1', import.meta.url), 'utf8');
  const releaseWorkflow = await readFile(new URL('../.github/workflows/windows-release-build.yml', import.meta.url), 'utf8');
  assert.match(runtimeSource, /Get-MelPowerShellPipeDrainFailure/);
  assert.match(runtimeSource, /PIPE_DRAIN_TIMEOUT/);
  assert.match(runtimeSource, /49_REPEATED_WARMUP_SUCCEEDED/);
  assert.match(runtimeSource, /50_REPEATED_250_INVOCATIONS_ALL_SUCCEED/);
  assert.match(runtimeSource, /51_REPEATED_250_INVOCATIONS_UNIQUE_REQUEST_IDS/);
  assert.match(runtimeSource, /52_HANDLE_COUNT_GROWTH_BOUNDED/);
  assert.match(runtimeSource, /53_NO_POWERSHELL_WORKER_PROCESSES_LEFT/);
  assert.match(runtimeSource, /54_250_RUN_STRESS_DURATION_BOUNDED/);
  assert.match(runtimeSource, /WINDOWS_POWERSHELL_ENGINE_TESTS=' \+ \$passed \+ '\/54'/);
  assert.match(releaseWorkflow, /WINDOWS_POWERSHELL_ENGINE_TESTS=54\/54/);
  const triadWorkflow = await readFile(new URL('../.github/workflows/mini-android-windows-triad-audit.yml', import.meta.url), 'utf8');
  assert.match(triadWorkflow, /WINDOWS_POWERSHELL_ENGINE_TESTS=54\/54/);
});

test('all termination paths close the job and bound both pipe readers before retrieving results', () => {
  const closeAll = moduleSource.indexOf('# Close the job on every path');
  const boundedDrain = moduleSource.indexOf('Get-MelPowerShellPipeDrainFailure', closeAll);
  const read = moduleSource.indexOf('$stdoutTask.GetAwaiter().GetResult()', closeAll);
  assert.ok(closeAll > moduleSource.indexOf('PROCESS_TERMINATION_UNCONFIRMED'));
  assert.ok(boundedDrain > closeAll && read > boundedDrain);
  assert.match(moduleSource.slice(closeAll, boundedDrain), /::Close\(\$jobHandle\)/);
  assert.match(moduleSource, /function Get-MelPowerShellPipeDrainFailure/);
  assert.match(moduleSource, /Task\]::WaitAll\(\$Tasks, \$TimeoutMilliseconds\)/);
  assert.match(moduleSource, /PIPE_DRAIN_TIMEOUT/);
  assert.match(moduleSource, /-TimeoutMilliseconds 5000/);
});

test('Job Object support is initialized before the worker starts to avoid a fast-exit assignment race', () => {
  const task = moduleSource.slice(moduleSource.indexOf('function Invoke-MelPowerShellTask'));
  const initialize = task.indexOf('Initialize-MelPowerShellJobObjectSupport');
  const create = task.indexOf('[MelCompanionJobObject]::CreateKillOnClose()');
  const start = task.indexOf('if (-not $process.Start())');
  const assign = task.indexOf('[MelCompanionJobObject]::Assign($jobHandle,$process.Handle)');
  assert.ok(initialize >= 0 && initialize < start, 'compile the Job Object helper before starting PowerShell');
  assert.ok(create > initialize && create < start, 'create the kill-on-close Job Object before starting PowerShell');
  assert.ok(assign > start, 'assign the running worker to the already-created Job Object');
  assert.match(task.slice(start,assign), /Assign immediately after Start/);
});

test('integrated engine upgrades the previously installed 1.5.31 instead of retaining it', async () => {
  const assets = await readFile(new URL('../assets/MEL-Computer-Companion.ps1', import.meta.url), 'utf8');
  const dist = await readFile(new URL('../dist/MEL-Computer-Companion.ps1', import.meta.url), 'utf8');
  assert.equal(assets, dist);
  const match = assets.match(/^\$Version\s*=\s*"(\d+)\.(\d+)\.(\d+)"/m);
  assert.ok(match, 'engine must advertise a numeric version');
  const [major, minor, patch] = match.slice(1).map(Number);
  assert.ok(major > 1 || (major === 1 && (minor > 5 || (minor === 5 && patch > 31))),
    'new native PowerShell engine must be newer than installed 1.5.31');
  assert.match(installerSource, /installedVersion\.CompareTo\(embeddedVersion\)\s*>=\s*0/);
});

test('native Companion lane acquisition retries only proven pre-admission Windows contention', async () => {
  const assets = await readFile(new URL('../assets/MEL-Computer-Companion.ps1', import.meta.url), 'utf8');
  const dist = await readFile(new URL('../dist/MEL-Computer-Companion.ps1', import.meta.url), 'utf8');
  const windowsTest = await readFile(new URL('../tests/windows/companion-execution-cycle-retry.ps1', import.meta.url), 'utf8');
  const runtimeWorkflow = await readFile(new URL('../.github/workflows/companion-windows-runtime-ci.yml', import.meta.url), 'utf8');
  assert.equal(assets, dist, 'installed and packaged PowerShell engine sources must remain identical');
  assert.match(assets, /function Enter-ViaExecutionCycleWithRetry/);
  assert.match(assets, /\$backoffMilliseconds = \@\(250,500,1000,2000\)/);
  assert.match(assets, /NATIVE_LOCK_CONTENTION/);
  assert.match(assets, /MAX2_CONTENTION_RETRY_EXHAUSTED/);
  assert.match(assets, /nativeError -in \@\(32,33\)/);
  assert.ok(assets.includes('$script:CommandQueueState = if ($cycleAcquisition.status -ceq "CONTENTION_RETRY_EXHAUSTED") { "execution_cycle_contention_retry_exhausted" } else { "execution_cycle_unavailable" }'));
  const acquire = assets.indexOf('$cycleAcquisition = Enter-ViaExecutionCycleWithRetry');
  const claim = assets.indexOf('Invoke-MelJson -Path "/api/computer/v1/commands"', acquire);
  assert.ok(acquire >= 0 && claim > acquire, 'native lane must be acquired before the queue claim/read');
  assert.match(windowsTest, /01_REAL_EXCLUSIVE_HANDLE_BLOCKS/);
  assert.match(windowsTest, /09_EXACT_PROGRESSIVE_BACKOFF/);
  assert.match(windowsTest, /10_UNAVAILABLE_FAILS_CLOSED_WITHOUT_RETRY/);
  assert.match(runtimeWorkflow, /tests\\windows\\companion-execution-cycle-retry\.ps1/);
});
