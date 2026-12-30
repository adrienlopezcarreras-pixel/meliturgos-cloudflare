import test from 'node:test';
import assert from 'node:assert/strict';
import { runStructuredBridgeJob, structuredFiles, requestedTests, bridgePass, resultExitCode } from '../src/dev/bridge-job-runner.js';

const APPROVED_BRANCH = 'candidate/mel-clean-autonomy';
const APPROVED_SHA = 'a'.repeat(40);

function fakeBridge({ testExitCodes = [0, 0], diff = 'diff --git a/src/a.js b/src/a.js\n-0\n+1\n', existingCandidate = false } = {}) {
  const calls = [];
  let testIndex = 0;
  return {
    calls,
    bus: {
      async execute(id, input) {
        calls.push({ id, input });
        if (id === 'code.status') {
          if (!existingCandidate) throw Object.assign(new Error('CANDIDATE_NOT_FOUND'), { code: 'CANDIDATE_NOT_FOUND' });
          return { result: { exit_code: 0, stdout: ' M src/a.js\n', stderr: '' } };
        }
        if (id === 'dev.create_candidate') return { branch: `mel-dev/${input.job_id}` };
        if (id === 'code.read') return { content: 'export const value = 0;\n' };
        if (id === 'dev.apply_change') return { path: input.path, branch: `mel-dev/${input.job_id}` };
        if (id === 'dev.test') {
          const code = testExitCodes[Math.min(testIndex++, testExitCodes.length - 1)];
          return { command: input.command, exit_code: code, stdout: code === 0 ? 'ok' : '', stderr: code === 0 ? '' : 'failure' };
        }
        if (id === 'code.diff') return { result: { exit_code: 0, stdout: diff, stderr: '' } };
        if (id === 'dev.report') return { branch: `mel-dev/${input.job_id}`, status: 'CANDIDATE', base_branch: APPROVED_BRANCH, base_sha: APPROVED_SHA };
        throw new Error(`unexpected ${id}`);
      },
    },
  };
}

const job = {
  id: 'job-structured-1',
  files_json: [
    { path: 'src/a.js', content: 'export const value = 1;\n' },
    { path: 'tests/a.test.mjs', content: 'export const test = true;\n' },
  ],
  tests_json: [
    { name: 'smoke', command: 'test:smoke' },
    { name: 'integration', command: 'test:integration' },
  ],
  result_json: {
    bridge_preparation: {
      status: 'READY',
      candidate_branch: APPROVED_BRANCH,
      candidate_sha: APPROVED_SHA,
    },
  },
};

test('structured package applies every bounded file, runs requested tests and reports the actual diff', async () => {
  const bridge = fakeBridge();
  const result = await runStructuredBridgeJob({ bridge, job });
  assert.equal(result.status, 'READY_FOR_REVIEW');
  assert.equal(result.needs_repair, false);
  assert.equal(result.result_json.bridge_pass, 'implement');
  assert.equal(result.result_json.candidate_reused, false);
  assert.match(result.diff_summary, /diff --git/);
  assert.deepEqual(result.result_json.applied_files, ['src/a.js', 'tests/a.test.mjs']);
  assert.equal(result.tests_json.length, 2);
  assert.ok(result.tests_json.every(row => row.passed));
  assert.equal(bridge.calls.filter(call => call.id === 'dev.apply_change').length, 2);
  assert.equal(bridge.calls.filter(call => call.id === 'dev.test').length, 2);
});

test('structured package proves the exact approved canonical base before editing', async () => {
  const bridge = fakeBridge();
  const result = await runStructuredBridgeJob({ bridge, job });
  const create = bridge.calls.find(call => call.id === 'dev.create_candidate');
  assert.equal(create?.input?.expected_branch, APPROVED_BRANCH);
  assert.equal(create?.input?.expected_sha, APPROVED_SHA);
  assert.equal(result.candidate_branch, APPROVED_BRANCH);
  assert.equal(result.result_json.approved_base.candidate_branch, APPROVED_BRANCH);
  assert.equal(result.result_json.approved_base.candidate_sha, APPROVED_SHA);
  assert.match(result.result_json.local_candidate_branch, /^mel-dev\//);
});

test('structured package without an approved branch and SHA fails closed before creating a candidate', async () => {
  const bridge = fakeBridge();
  const unbound = { ...job, result_json: {} };
  await assert.rejects(
    () => runStructuredBridgeJob({ bridge, job: unbound }),
    error => error?.code === 'BRIDGE_PREPARATION_BASE_REQUIRED',
  );
  assert.equal(bridge.calls.length, 0);
});

test('failed test remains observable and marks package for repair', async () => {
  const bridge = fakeBridge({ testExitCodes: [0, 1] });
  const result = await runStructuredBridgeJob({ bridge, job });
  assert.equal(result.status, 'READY_FOR_REVIEW');
  assert.equal(result.needs_repair, true);
  assert.equal(result.result_json.needs_repair, true);
  assert.equal(result.result_json.failed_tests.length, 1);
  assert.equal(result.tests_json[1].passed, false);
  assert.match(result.tests_json[1].stderr, /failure/);
});

test('repair package reuses a live candidate and preserves repair evidence', async () => {
  const bridge = fakeBridge({ testExitCodes: [0, 0], existingCandidate: true });
  const repairJob = {
    ...job,
    patch_json: { source: 'MentorEngine', mode: 'repair' },
    files_json: [{ path: 'src/a.js', content: 'export const value = 2;\n' }],
  };
  const result = await runStructuredBridgeJob({ bridge, job: repairJob });
  assert.equal(bridgePass(repairJob), 'repair');
  assert.equal(result.result_json.bridge_pass, 'repair');
  assert.equal(result.plan_json.bridge_pass, 'repair');
  assert.equal(result.result_json.candidate_reused, true);
  assert.equal(result.plan_json.candidate_reused, true);
  assert.equal(bridge.calls.filter(call => call.id === 'code.status').length, 1);
  assert.equal(bridge.calls.filter(call => call.id === 'dev.create_candidate').length, 0);
  assert.equal(result.needs_repair, false);
  assert.ok(result.tests_json.every(row => row.passed));
});

test('repair package fails closed to a fresh candidate when local repair state is unavailable', async () => {
  const bridge = fakeBridge({ testExitCodes: [0, 0], existingCandidate: false });
  const repairJob = {
    ...job,
    patch_json: { source: 'MentorEngine', mode: 'repair' },
    files_json: [{ path: 'src/a.js', content: 'export const value = 2;\n' }],
  };
  const result = await runStructuredBridgeJob({ bridge, job: repairJob });
  assert.equal(result.result_json.bridge_pass, 'repair');
  assert.equal(result.result_json.candidate_reused, false);
  assert.equal(bridge.calls.filter(call => call.id === 'code.status').length, 1);
  assert.equal(bridge.calls.filter(call => call.id === 'dev.create_candidate').length, 1);
});

test('no structured files returns null so legacy bridge work remains compatible', async () => {
  const bridge = fakeBridge();
  assert.equal(await runStructuredBridgeJob({ bridge, job: { id: 'legacy', files_json: [] } }), null);
  assert.equal(bridge.calls.length, 0);
});

test('package parsing is bounded', () => {
  const manyFiles = Array.from({ length: 20 }, (_, i) => ({ path: `src/${i}.js`, content: 'x' }));
  const manyTests = Array.from({ length: 20 }, (_, i) => ({ command: i % 2 ? 'test:smoke' : 'test:integration' }));
  assert.equal(structuredFiles({ files_json: JSON.stringify(manyFiles) }).length, 10);
  assert.equal(requestedTests({ tests_json: JSON.stringify(manyTests) }).length, 4);
});


test('empty untested structured package fails closed to repair', async () => {
  const bridge = fakeBridge({ diff: '' });
  const emptyUntested = { ...job, tests_json: [] };
  const result = await runStructuredBridgeJob({ bridge, job: emptyUntested });
  assert.equal(result.status, 'REPAIR_REQUIRED');
  assert.equal(result.needs_repair, true);
  assert.equal(result.result_json.validation_failure, 'BRIDGE_NO_CHANGES_NO_TESTS');
});

test('no-change structured package with tests fails closed to repair', async () => {
  const bridge = fakeBridge({ diff: '' });
  const result = await runStructuredBridgeJob({ bridge, job });
  assert.equal(result.status, 'REPAIR_REQUIRED');
  assert.equal(result.result_json.validation_failure, 'BRIDGE_NO_CHANGES');
  assert.ok(result.tests_json.every(row => row.passed));
});

test('changed structured package without tests fails closed to repair', async () => {
  const bridge = fakeBridge();
  const untested = { ...job, tests_json: [] };
  const result = await runStructuredBridgeJob({ bridge, job: untested });
  assert.equal(result.status, 'REPAIR_REQUIRED');
  assert.equal(result.result_json.validation_failure, 'BRIDGE_NO_TESTS');
  assert.match(result.diff_summary, /diff --git/);
});


test('reused repair may legitimately end with no diff when tests pass', async () => {
  const bridge = fakeBridge({ diff: '', existingCandidate: true, testExitCodes: [0] });
  const repairJob = {
    ...job,
    patch_json: { source: 'MentorEngine', mode: 'repair' },
    tests_json: [{ name: 'smoke', command: 'test:smoke' }],
  };
  const result = await runStructuredBridgeJob({ bridge, job: repairJob });
  assert.equal(result.status, 'READY_FOR_REVIEW');
  assert.equal(result.needs_repair, false);
  assert.equal(result.result_json.validation_failure, null);
  assert.equal(result.result_json.candidate_reused, true);
  assert.equal(result.diff_summary, 'NO_CHANGES');
});

// An interrupted process or a missing exit status is not a successful test.
test('null, missing and nonnumeric process exit status fail closed',()=>{
 for(const row of [{exit_code:null},{exit_code:''},{exit_code:false},{exit_code:null,result:{exit_code:0}},{result:{exit_code:null}},{}])assert.equal(resultExitCode(row),1);
 assert.equal(resultExitCode({exit_code:0}),0);assert.equal(resultExitCode({result:{exit_code:2}}),2);
});
