import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('runtime tick is event-driven, bounded, and has an hourly watchdog', async () => {
  const source = await readFile(new URL('../../.github/workflows/gen2-42-runtime-tick.yml', import.meta.url), 'utf8');
  assert.match(source, /cron: '17 \* \* \* \*'/);
  assert.match(source, /chain_depth/);
  assert.match(source, /CHAIN_DEPTH.*-ge 20/);
  assert.match(source, /AUTONOMY_CHAIN_CONTINUED/);
  assert.match(source, /AUTONOMY_CHAIN_MENTOR_REJECTED_NO_REPEAT/);
  assert.match(source, /gen2-42-runtime-tick\.yml\/dispatches/);
  assert.match(source, /steps\.cloud_bridge\.outputs\.dispatched != 'true'/);
});

test('cloud bridge resumes autonomy chain after execution', async () => {
  const source = await readFile(new URL('../../.github/workflows/gen2-42-apply-ready-bridge.yml', import.meta.url), 'utf8');
  assert.match(source, /chain_depth/);
  assert.match(source, /actions:\s*write/);
  assert.match(source, /Continue autonomy after persisted bridge result/);
  assert.match(source, /AUTONOMY_CHAIN_CONTINUED_AFTER_BRIDGE/);
  assert.match(source, /steps\.report_result\.outcome == 'success'.*steps\.report_emergency\.outcome == 'success'/);
  assert.match(source, /gen2-42-runtime-tick\.yml\/dispatches/);
});

test('release waits for native health and owner authorization instead of kicking the chain early', async () => {
  const source = await readFile(new URL('../../.github/workflows/deploy-cloudflare-release.yml', import.meta.url), 'utf8');
  const deploy = source.split('\n  deploy:\n')[1].split('\n  post-release-health:\n')[0];
  const native = source.split('\n  owner-start-after-native-health:\n')[1].split('\n  companion-auth-refresh-preflight:\n')[0];
  assert.doesNotMatch(deploy, /Kick event-driven autonomy chain after MAX restore/);
  assert.match(native, /needs\.post-release-health\.result == 'success'/);
  assert.match(native, /inputs\.owner_start_after_verified_release/);
  assert.match(native, /verified-owner-release-start/);
  assert.doesNotMatch(native, /gen2-42-runtime-tick\.yml\/dispatches/);
});
