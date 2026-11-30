import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const script = await readFile(new URL('./windows/companion-heartbeat-loopback.ps1', import.meta.url), 'utf8');
const source = await readFile(new URL('../windows-companion/MEL-Companion.cs', import.meta.url), 'utf8');

test('loopback harness loads the packaged Companion assembly and invokes its real Heartbeat method', () => {
  assert.match(script, /\[Reflection\.Assembly\]::LoadFrom\(\$CompanionExe\)/);
  assert.match(script, /GetMethod\('Heartbeat'/);
  assert.match(script, /\$heartbeatMethod\.Invoke\(\$null, @\(\)\)/);
});

test('loopback server binds only to localhost and returns 503 before 200', () => {
  assert.match(script, /new TcpListener\(IPAddress\.Loopback, 0\)/);
  assert.match(script, /private readonly int firstStatusCode/);
  assert.match(script, /public MelHeartbeatLoopbackServer\(int firstStatus\)/);
  assert.match(script, /int status = number == 1 \? firstStatusCode : 200/);
  assert.match(script, /string payload = status == 200 \? "\{\\\"ok\\\":true,\\\"engine_online\\\":true\}" : "\{\\\"ok\\\":false\}"/);
  assert.match(script, /\[MelHeartbeatLoopbackServer\]::new\(503\)/);
  assert.match(script, /\[MelHeartbeatLoopbackServer\]::new\(200\)/);
  assert.match(script, /HTTP\/1\.1 /);
  assert.match(script, /127\.0\.0\.1/);
  assert.doesNotMatch(script, /DefaultServer|workers\.dev|https?:\/\/(?!127\.0\.0\.1)/);
});

test('the harness proves retry suppression and successful heartbeat recovery state', () => {
  assert.match(script, /HEARTBEAT_REQUEST_SENT_BEFORE_RETRY_DEADLINE/);
  assert.match(script, /HEARTBEAT_RECOVERY_FAILURE_COUNT_NOT_RESET/);
  assert.match(script, /HEARTBEAT_RECOVERY_ERROR_NOT_CLEARED/);
  assert.match(script, /HEARTBEAT_RECOVERY_RETRY_DEADLINE_NOT_CLEARED/);
  assert.match(script, /REAL_HEARTBEAT_503_BACKOFF_SUPPRESSES_EARLY_RETRY_PASS/);
  assert.match(script, /REAL_HEARTBEAT_200_RECOVERY_RESETS_FAILURE_STATE_PASS/);
});

test('the production Heartbeat method applies backoff before the HTTP request and resets on success', () => {
  const start = source.indexOf('public static bool Heartbeat()');
  const end = source.indexOf('// Authenticated, passive cross-device activity view', start);
  const heartbeat = source.slice(start, end);
  assert.match(heartbeat, /if \(DateTime\.UtcNow < NextHeartbeatAttemptUtc\) return false;/);
  assert.match(heartbeat, /NextHeartbeatAttemptUtc = DateTime\.MinValue/);
});

test('PowerShell 5.1 loopback harness passes a typed DateTime value through reflection', () => {
  assert.match(script, /Set-MelStaticField 'NextHeartbeatAttemptUtc' \(\[DateTime\]::MinValue\)/);
  assert.doesNotMatch(script, /Set-MelStaticField 'NextHeartbeatAttemptUtc' \[DateTime\]::MinValue/);
});

test('real heartbeat loopback performs 250 consecutive successful requests after recovery', () => {
  assert.match(script, /\$cycles = 250/);
  assert.match(script, /for \(\$cycle = 1; \$cycle -le \$cycles; \$cycle\+\+\)/);
  assert.match(script, /HEARTBEAT_ENDURANCE_CYCLE_FAILED/);
  assert.match(script, /HEARTBEAT_ENDURANCE_REQUEST_COUNT_INVALID/);
  assert.match(script, /REAL_HEARTBEAT_250_SUCCESSFUL_HEARTBEATS_ENDURANCE_PASS/);
});

test('real heartbeat harness simulates TCP connection refusal then server restart recovery', () => {
  assert.match(script, /\$server\.Dispose\(\)\s*\$transportFailure = Invoke-MelHeartbeat/);
  assert.match(script, /HEARTBEAT_CONNECTION_REFUSED_FAILURE_COUNT_INVALID/);
  assert.match(script, /HEARTBEAT_CONNECTION_REFUSED_RETRY_DEADLINE_MISSING/);
  assert.match(script, /\[MelHeartbeatLoopbackServer\]::new\(200\)/);
  assert.match(script, /HEARTBEAT_CONNECTION_RECOVERY_FAILED/);
  assert.match(script, /REAL_HEARTBEAT_CONNECTION_REFUSED_BACKOFF_PASS/);
  assert.match(script, /REAL_HEARTBEAT_CONNECTION_RECOVERY_AFTER_SERVER_RESTART_PASS/);
});
