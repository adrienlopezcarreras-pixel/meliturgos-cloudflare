import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const source = await readFile(new URL('../windows-companion/MEL-Companion.cs', import.meta.url), 'utf8');
const ensureStart = source.indexOf('public static void EnsureCompanion()');
const ensureEnd = source.indexOf('static DateTime NextAdbMonitorStartUtc', ensureStart);
const ensure = source.slice(ensureStart, ensureEnd);

test('immediately exited engine process is disposed before scheduling a retry', () => {
  const start = ensure.indexOf('StartCompanion();');
  const successBranch = ensure.indexOf('if (CompanionRunning())', start);
  const cleanup = ensure.indexOf('if (CompanionProcess != null)', successBranch);
  const dispose = ensure.indexOf('CompanionProcess.Dispose()', cleanup);
  const clear = ensure.indexOf('CompanionProcess = null', dispose);
  const schedule = ensure.indexOf('ScheduleEngineRestartBackoff()', clear);
  assert.ok(start >= 0 && successBranch > start);
  assert.ok(cleanup > successBranch && dispose > cleanup);
  assert.ok(clear > dispose && schedule > clear);
  assert.ok(!ensure.slice(schedule).includes('CompanionProcess.Dispose()'));
});

test('retry deadline is the only delay before the next start attempt', () => {
  assert.match(ensure, /if \(DateTime\.UtcNow < NextEngineRestartUtc\) return;/);
  const deadlineCheck = ensure.indexOf('if (DateTime.UtcNow < NextEngineRestartUtc) return;');
  const start = ensure.indexOf('StartCompanion();');
  assert.ok(deadlineCheck >= 0 && start > deadlineCheck);
  assert.ok(ensure.indexOf('ScheduleEngineRestartBackoff()', start) > start);
});
