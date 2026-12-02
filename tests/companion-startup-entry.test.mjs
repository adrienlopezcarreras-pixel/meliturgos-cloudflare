import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const script = await readFile(new URL('./windows/companion-startup-entry.ps1', import.meta.url), 'utf8');
const source = await readFile(new URL('../windows-companion/MEL-Companion.cs', import.meta.url), 'utf8');

test('packaged startup entry enables background launch and disables current and legacy entries', () => {
  const start = source.indexOf('public static void ConfigureStartup(bool enabled)');
  const end = source.indexOf('public static bool StartupEnabled()', start);
  const configure = source.slice(start, end);
  assert.match(configure, /File\.WriteAllText\(StartupCmd,[\s\S]*InstalledExe[\s\S]*--background/);
  assert.match(configure, /File\.Delete\(LegacyStartupCmd\)/);
  assert.match(configure, /File\.Delete\(StartupCmd\)/);
  assert.match(configure, /File\.Delete\(LegacyStartupCmd\)/);
});

test('real EXE startup harness preserves pre-existing Startup folder entries', () => {
  assert.match(script, /\[Reflection\.Assembly\]::LoadFrom/);
  assert.match(script, /function Get-MelField\(\[string\]\$name\)/);
  assert.match(script, /\$melType\.GetField\(\$name, \$flags\)/);
  assert.match(script, /\$field\.GetValue\(\$null\)/);
  assert.match(script, /Get-MelField 'StartupCmd'/);
  assert.match(script, /Get-MelField 'LegacyStartupCmd'/);
  assert.match(script, /Get-MelField 'InstalledExe'/);
  assert.match(script, /ReadAllBytes\(\$path\)/);
  assert.match(script, /WriteAllBytes\(\$path, \[byte\[\]\]\$state\.Bytes\)/);
  assert.match(script, /finally[\s\S]*foreach \(\$path in \$paths\)/);
});

test('startup integration verifies --background entry without launching an application process', () => {
  assert.match(script, /--background/);
  assert.match(script, /STARTUP_DISABLE_DID_NOT_REMOVE_ENTRY/);
  assert.match(script, /STARTUP_DISABLE_LEFT_LEGACY_ENTRY/);
  assert.match(script, /REAL_EXE_STARTUP_ENTRY_NO_PROCESS_LAUNCHED_PASS/);
  assert.doesNotMatch(script, /Start-Process|Process\.Start|schtasks\.exe/);
});
