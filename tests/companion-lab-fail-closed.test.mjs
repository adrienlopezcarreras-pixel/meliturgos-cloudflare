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
  assert.match(main.slice(gate, exit), /Environment\.ExitCode = 2/);
  for (const action of ['MelApp.EnableDpiAwareness()', 'MelApp.LoadConfig()', 'new Mutex(', 'MelApp.InstallFiles(']) {
    assert.ok(main.indexOf(action) > exit, action);
  }
});

test('PowerShell laboratory opt-in refuses before reading production credentials', async () => {
  const assets = await readFile(new URL('../assets/MEL-Computer-Companion.ps1', import.meta.url), 'utf8');
  const dist = await readFile(new URL('../dist/MEL-Computer-Companion.ps1', import.meta.url), 'utf8');
  assert.equal(assets, dist);
  const gate = assets.indexOf('if ($Max3Lab -or $env:MEL_LAB_MODE -eq "1")');
  const refusal = assets.indexOf('throw "MAX3_LAB_ISOLATION_NOT_IMPLEMENTED"', gate);
  assert.ok(gate >= 0 && refusal > gate);
  for (const action of ['Add-Type -AssemblyName', '$MelDir =', '$config =', '$Token =']) {
    assert.ok(assets.indexOf(action) > refusal, action);
  }
});
