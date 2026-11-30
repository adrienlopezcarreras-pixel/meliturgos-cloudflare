import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const source = await readFile(new URL('../windows-companion/MEL-Companion.cs', import.meta.url), 'utf8');
const heartbeatStart = source.indexOf('public static bool Heartbeat()');
const heartbeatEnd = source.indexOf('// Authenticated, passive cross-device activity view', heartbeatStart);
const heartbeat = source.slice(heartbeatStart, heartbeatEnd);
const supervisorStart = source.indexOf('public static void StartBackgroundSupervisor()');
const supervisorEnd = source.indexOf('public static void StopBackgroundSupervisor()', supervisorStart);
const supervisor = source.slice(supervisorStart, supervisorEnd);

test('heartbeat failure increments consecutive failure count and marks server offline', () => {
  assert.match(heartbeat, /catch \(Exception ex\)[\s\S]*LastHeartbeatError = ex\.GetType\(\)\.Name/);
  assert.match(heartbeat, /LastHeartbeatFailures = Math\.Min\(LastHeartbeatFailures \+ 1, 1000\)/);
  assert.match(heartbeat, /LastHeartbeatServerOk = false/);
  assert.match(heartbeat, /return false;/);
});

test('heartbeat HTTP rejection is counted as a failure', () => {
  assert.match(heartbeat, /LastHeartbeatError = "HEARTBEAT_REJECTED"/);
  assert.match(heartbeat, /else \{ LastHeartbeatError = "HEARTBEAT_REJECTED"; LastHeartbeatFailures = Math\.Min\(LastHeartbeatFailures \+ 1, 1000\); \}/);
});

test('successful heartbeat clears consecutive failures and last error', () => {
  assert.match(heartbeat, /if \(serverOk\) \{ LastHeartbeatError = null; LastHeartbeatFailures = 0; \}/);
  assert.match(heartbeat, /LastHeartbeatServerOk = serverOk/);
});

test('supervisor serializes timer callbacks and always releases the busy guard', () => {
  assert.match(supervisor, /Interlocked\.Exchange\(ref SupervisorBusy, 1\) != 0/);
  assert.match(supervisor, /finally[\s\S]*Interlocked\.Exchange\(ref SupervisorBusy, 0\)/);
  assert.match(supervisor, /Heartbeat\(\);[\s\S]*EnsureCompanion\(\);[\s\S]*StartAdbWifiMonitor\(\)/);
});

test('supervisor continues polling after transient heartbeat failures', () => {
  assert.match(supervisor, /new System\.Threading\.Timer/);
  assert.match(supervisor, /\}, null, 1000, 10000\)/);
  assert.match(supervisor, /catch \(Exception ex\)[\s\S]*LastHeartbeatServerOk = false/);
});
