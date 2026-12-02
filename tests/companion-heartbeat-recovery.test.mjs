import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const source = await readFile(new URL('../windows-companion/MEL-Companion.cs', import.meta.url), 'utf8');
const heartbeatStart = source.indexOf('public static bool Heartbeat()');
const heartbeatEnd = source.indexOf('// Authenticated, passive cross-device activity view', heartbeatStart);
const heartbeat = source.slice(heartbeatStart, heartbeatEnd);
const retryStart = source.indexOf('static void ScheduleHeartbeatRetry(string errorCode)');
const retryEnd = source.indexOf('public static bool Heartbeat()', retryStart);
const retry = source.slice(retryStart, retryEnd);
const supervisorStart = source.indexOf('public static void StartBackgroundSupervisor()');
const supervisorEnd = source.indexOf('public static void StopBackgroundSupervisor()', supervisorStart);
const supervisor = source.slice(supervisorStart, supervisorEnd);

test('heartbeat failure schedules bounded exponential retry backoff', () => {
  assert.match(retry, /LastHeartbeatFailures = Math\.Min\(LastHeartbeatFailures \+ 1, 1000\)/);
  assert.match(retry, /var retryLevel = Math\.Min\(LastHeartbeatFailures, 7\)/);
  assert.match(retry, /Math\.Min\(300, 5 \* \(1 << \(retryLevel - 1\)\)\)/);
  assert.match(retry, /NextHeartbeatAttemptUtc = DateTime\.UtcNow\.AddSeconds\(delaySeconds\)/);
  assert.match(retry, /LastHeartbeatServerOk = false/);
});

test('heartbeat skips network requests while retry deadline has not elapsed', () => {
  assert.match(heartbeat, /if \(DateTime\.UtcNow < NextHeartbeatAttemptUtc\) return false;/);
  assert.ok(heartbeat.indexOf('NextHeartbeatAttemptUtc') < heartbeat.indexOf('Http(Server + "/api/computer/v1/heartbeat"'));
});

test('network exceptions and HTTP rejections enter the same retry schedule', () => {
  assert.match(heartbeat, /else ScheduleHeartbeatRetry\("HEARTBEAT_REJECTED"\)/);
  assert.match(heartbeat, /catch \(Exception ex\) \{ ScheduleHeartbeatRetry\(ex\.GetType\(\)\.Name\); return false; \}/);
});

test('successful heartbeat clears failure state and permits immediate future polling', () => {
  assert.match(heartbeat, /LastHeartbeatError = null;[\s\S]*LastHeartbeatFailures = 0;[\s\S]*NextHeartbeatAttemptUtc = DateTime\.MinValue/);
  assert.match(heartbeat, /LastHeartbeatServerOk = serverOk/);
});

test('supervisor serializes timer callbacks and always releases the busy guard', () => {
  assert.match(supervisor, /Interlocked\.Exchange\(ref SupervisorBusy, 1\) != 0/);
  assert.match(supervisor, /finally[\s\S]*Interlocked\.Exchange\(ref SupervisorBusy, 0\)/);
  assert.match(supervisor, /Heartbeat\(\);[\s\S]*EnsureCompanion\(\);[\s\S]*StartAdbWifiMonitor\(\)/);
});

test('supervisor keeps polling after transient heartbeat failures', () => {
  assert.match(supervisor, /new System\.Threading\.Timer/);
  assert.match(supervisor, /\}, null, 1000, 10000\)/);
  assert.match(supervisor, /catch \(Exception ex\)[\s\S]*LastHeartbeatServerOk = false/);
});
