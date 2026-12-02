import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const source = await readFile(new URL('../windows-companion/MEL-Companion.cs', import.meta.url), 'utf8');
const ensureStart = source.indexOf('public static void EnsureCompanion()');
const ensureEnd = source.indexOf('static DateTime NextAdbMonitorStartUtc', ensureStart);
const ensure = source.slice(ensureStart, ensureEnd);
const backoffStart = source.indexOf('static void ScheduleEngineRestartBackoff()');
const backoffEnd = source.indexOf('public static void EnsureCompanion()', backoffStart);
const backoff = source.slice(backoffStart, backoffEnd);

test('engine restart backoff grows exponentially and is capped at five minutes', () => {
  assert.match(backoff, /EngineRestartFailures = Math\.Min\(EngineRestartFailures \+ 1, 7\)/);
  assert.match(backoff, /Math\.Min\(300, 5 \* \(1 << \(EngineRestartFailures - 1\)\)\)/);
  assert.match(backoff, /NextEngineRestartUtc = DateTime\.UtcNow\.AddSeconds\(delaySeconds\)/);
});

test('supervisor does not relaunch the engine before the backoff deadline', () => {
  assert.match(ensure, /if \(DateTime\.UtcNow < NextEngineRestartUtc\) return;/);
  assert.ok(ensure.indexOf('NextEngineRestartUtc') < ensure.indexOf('StartCompanion();'));
});

test('successful engine heartbeat process resets the restart backoff', () => {
  const runningBranch = ensure.slice(0, ensure.indexOf('if (DateTime.UtcNow < NextEngineRestartUtc)'));
  assert.match(runningBranch, /if \(CompanionRunning\(\)\)/);
  assert.match(runningBranch, /EngineRestartFailures = 0/);
  assert.match(runningBranch, /NextEngineRestartUtc = DateTime\.MinValue/);
  assert.match(ensure.slice(ensure.indexOf('StartCompanion();')), /if \(CompanionRunning\(\)\)[\s\S]+EngineRestartFailures = 0/);
});

test('an exited child is disposed before a delayed retry is scheduled', () => {
  const deadChild = ensure.slice(ensure.indexOf('if (CompanionProcess != null)'));
  assert.match(deadChild, /CompanionProcess\.Dispose\(\)/);
  assert.match(deadChild, /CompanionProcess = null/);
  assert.match(deadChild, /ScheduleEngineRestartBackoff\(\)/);
  assert.ok(deadChild.indexOf('Dispose') < deadChild.indexOf('ScheduleEngineRestartBackoff'));
});

test('restart backoff is logged without overwriting the original startup failure', () => {
  assert.match(backoff, /companion-startup\.log/);
  assert.match(backoff, /restart_backoff_seconds=/);
  assert.match(backoff, /MEL_ENGINE_BACKOFF_LOG_FAILED/);
  assert.doesNotMatch(backoff, /LastEngineStartError\s*=/);
});
