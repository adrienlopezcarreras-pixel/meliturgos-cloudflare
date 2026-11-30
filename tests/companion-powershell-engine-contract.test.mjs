import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const moduleSource = await readFile(new URL('../windows-companion/MEL-PowerShell-Engine.psm1', import.meta.url), 'utf8');
const workerSource = await readFile(new URL('../windows-companion/MEL-PowerShell-Worker.ps1', import.meta.url), 'utf8');

test('engine accepts only fixed diagnostic operations', () => {
  assert.match(moduleSource, /ValidateSet\('version','system_info','process_list'\)/);
  assert.match(workerSource, /ValidateSet\('version','system_info','process_list'\)/);
});

test('engine launches Windows PowerShell non-interactively without shell command interpolation', () => {
  assert.match(moduleSource, /-NoLogo -NoProfile -NonInteractive -File/);
  assert.match(moduleSource, /UseShellExecute = \$false/);
  assert.doesNotMatch(moduleSource, /-Command\s*\+/);
});

test('stdout and stderr are drained asynchronously and exit status is returned', () => {
  assert.match(moduleSource, /StandardOutput\.ReadToEndAsync/);
  assert.match(moduleSource, /StandardError\.ReadToEndAsync/);
  assert.match(moduleSource, /process\.ExitCode/);
});

test('execution has bounded timeout, cancellation and output size', () => {
  assert.match(moduleSource, /ValidateRange\(250,60000\)/);
  assert.match(moduleSource, /EXECUTION_TIMEOUT/);
  assert.match(moduleSource, /CANCELLED_BY_LOCAL_MARKER/);
  assert.match(moduleSource, /OUTPUT_LIMIT_EXCEEDED/);
});

test('process listing is capped and does not expose command lines or user identities', () => {
  assert.match(workerSource, /Select-Object -First 100/);
  assert.doesNotMatch(workerSource, /CommandLine|StartTime|UserName/);
});

test('worker response is correlated to the exact request and operation', () => {
  assert.match(moduleSource, /result\.request_id -cne \$requestId/);
  assert.match(moduleSource, /result\.operation -cne \$Operation/);
});
