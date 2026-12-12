import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { CURRENT_COMPANION_ENGINE_VERSION } from '../src/devices/computer-companion-api.js';

test('the Companion 1.5.49 release version is pinned', () => {
  assert.equal(CURRENT_COMPANION_ENGINE_VERSION, '1.5.49');
});

test('the served Companion engine announces the version the server expects', async () => {
  for (const file of ['assets/MEL-Computer-Companion.ps1', 'dist/MEL-Computer-Companion.ps1']) {
    const source = await readFile(new URL('../' + file, import.meta.url), 'utf8');
    const version = source.match(/^\$Version = "([^"]+)"/m)?.[1];
    assert.equal(version, CURRENT_COMPANION_ENGINE_VERSION, file + ' must match CURRENT_COMPANION_ENGINE_VERSION, or installed PCs never refresh');
  }
});

test('an installed engine older than the served one is told to refresh itself', async () => {
  const source = await readFile(new URL('../src/devices/computer-companion-api.js', import.meta.url), 'utf8');
  assert.match(source, /engineUpdateRequired=!versionAtLeast\(engineVersion,CURRENT_COMPANION_ENGINE_VERSION\)/);
});

test('the access recovery is device-authenticated and only installs a newer served engine', async () => {
  const api = await readFile(new URL('../src/devices/computer-companion-api.js', import.meta.url), 'utf8');
  assert.match(api, /accessRecovery:"\/api\/computer\/v1\/access-recovery"/);
  assert.match(api, /schema:"mel\.companion\.access-recovery\.v1"/);
  assert.match(api, /release_blockers:true/);
  assert.match(api, /engine_update_required:!versionAtLeast\(reported,CURRENT_COMPANION_ENGINE_VERSION\)/);
  assert.match(api, /COMPUTER_ROUTES\.accessRecovery&&request\.method==="POST"\)return companionAccessRecovery/);
  const engine = await readFile(new URL('../assets/MEL-Computer-Companion.ps1', import.meta.url), 'utf8');
  const loop = engine.slice(engine.lastIndexOf('while (-not $script:MelExitRequested) {'));
  const release = loop.indexOf('Release-CompanionQueueBlockers');
  const recovery = loop.indexOf('Invoke-CompanionAccessRecovery', release);
  const claim = loop.indexOf('Invoke-MelJson -Path "/api/computer/v1/commands"', recovery);
  assert.ok(release >= 0 && recovery > release && claim > recovery);
  assert.match(engine, /\/api\/computer\/v1\/access-recovery/);
  assert.match(engine, /\[IO.File\]::Replace\(\$temp, \$target, \[NullString\]::Value\)/);
});
