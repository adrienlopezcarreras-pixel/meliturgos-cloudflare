import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const runner = readFileSync(new URL('../scripts/run-tests.mjs', import.meta.url), 'utf8');

test('full test runner recognizes success only when every declared TAP test passed', () => {
  assert.ok(runner.includes('const tests = number('));
  assert.ok(runner.includes('const passed = number('));
  assert.ok(runner.includes('const failed = number('));
  assert.ok(runner.includes('if ([tests, passed, failed].some(value => value === null)) return;'));
  assert.ok(runner.includes('completeTapSummary = failed === 0 && passed === tests;'));
  assert.ok(!runner.includes('passed + skipped + todo === tests'));
});

test('test child enables the Node test-runner force-exit behavior for leaked handles', () => {
  assert.ok(runner.includes('spawn(process.execPath, ["--test-force-exit", "--test-reporter=tap", file]'));
  assert.ok(runner.includes('exceeded 180 seconds'));
  assert.ok(runner.includes('(closed.code ?? 1)'));
});

test('complete passing TAP with a leaked child handle is bounded and logged', () => {
  assert.ok(runner.includes('complete passing TAP summary but child remained alive; terminating leaked handle'));
  assert.ok(runner.includes('summaryCleanupTimer = setTimeout'));
  assert.ok(runner.includes('cp.kill("SIGTERM")'));
  assert.ok(runner.includes('cp.kill("SIGKILL")'));
});

test('incomplete or timed-out test files fail closed instead of hanging the release', () => {
  assert.ok(runner.includes('exceeded 180 seconds'));
  assert.ok(runner.includes('timed_out: deadlineExceeded || (!completeTapSummary && closed.code === null)'));
  assert.ok(runner.includes('(closed.code ?? 1)'));
});
