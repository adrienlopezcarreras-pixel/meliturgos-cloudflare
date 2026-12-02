import test from 'node:test';
import assert from 'node:assert/strict';
import { advanceMoreOnPc, PC_DEVELOPMENTS_PER_TICK } from '../src/evolution/autonomy-runtime.js';

const ready = async () => ({ ok: true, device_id: 'pc' });
const offline = async () => ({ ok: false });

test('without the PC, a tick still does one development', async () => {
  let calls = 0;
  const result = await advanceMoreOnPc({
    env: {},
    ready: offline,
    seed: { progress: { work_remaining: true, advanced: true, job_id: 'a' } },
    run: async () => { calls += 1; return { progress: { advanced: true } }; },
  });
  assert.equal(result.ran, 1);
  assert.equal(calls, 0);
});

test('with the PC on, one tick continues until the cap', async () => {
  let n = 0;
  const result = await advanceMoreOnPc({
    env: {},
    ready,
    seed: { progress: { work_remaining: true, advanced: true, job_id: 'a' } },
    run: async () => {
      n += 1;
      return { advanced: true, progress: { advanced: true, work_remaining: true, job_id: 'job-' + n } };
    },
  });
  assert.equal(result.ran, PC_DEVELOPMENTS_PER_TICK);
  assert.equal(n, PC_DEVELOPMENTS_PER_TICK - 1);
});

test('two distinct jobs run at the same time, then the next pair', async () => {
  const seen = [];
  const result = await advanceMoreOnPc({
    env: {},
    ready,
    seed: { progress: { work_remaining: true, advanced: true } },
    selectJobs: async () => ['job-a', 'job-b', 'job-c'],
    run: async ({ onlyJobId }) => {
      seen.push(onlyJobId);
      return { progress: { advanced: true, job_id: onlyJobId, work_remaining: true } };
    },
  });
  assert.equal(result.parallel, true);
  assert.deepEqual(seen, ['job-a', 'job-b', 'job-c']);
  assert.equal(result.ran, 4);
});

test('a tick stops when the next development does not advance and names no job', async () => {
  const result = await advanceMoreOnPc({
    env: {},
    ready,
    seed: { progress: { work_remaining: true, advanced: true } },
    run: async () => ({ advanced: false, progress: { advanced: false, work_remaining: true } }),
  });
  assert.equal(result.ran, 2);
});

test('single-flight continuation ignores a multi-job PC batch and pins the current mission', async () => {
  const seen = [];
  const result = await advanceMoreOnPc({ env: {}, ready, resumeSameJob: true,
    seed: { progress: { advanced: true, work_remaining: true, job_id: 'current' } },
    selectJobs: async () => ['passive-a', 'passive-b'],
    run: async ({ onlyJobId }) => {
      seen.push(onlyJobId);
      return { progress: { advanced: true, work_remaining: true, job_id: onlyJobId } };
    },
  });
  assert.ok(seen.length > 0 && seen.every(id => id === 'current'));
  assert.notEqual(result.parallel, true);
});

test('a pinned PC batch stops after one stalled continuation even when the job ID is present', async () => {
  let calls = 0;
  const stalled = { advanced: false, progress: { advanced: false, work_remaining: true, job_id: 'current' } };
  const result = await advanceMoreOnPc({
    env: {}, ready, resumeSameJob: true,
    seed: { progress: { advanced: true, work_remaining: true, job_id: 'current' } },
    run: async ({ onlyJobId }) => { assert.equal(onlyJobId, 'current'); calls++; return stalled; },
  });
  assert.equal(calls, 1);
  assert.equal(result.ran, 2);
  assert.equal(result.result, stalled);
  assert.deepEqual(result.job_ids, ['current']);
});

test('a pinned batch does not wake the PC or select jobs when the current tick is waiting or complete', async () => {
  for (const progress of [
    { work_remaining: true, waiting_external: true, job_id: 'current' },
    { work_remaining: false, advanced: true, job_id: 'current' },
  ]) {
    const seed = { progress };
    const unexpected = async () => { throw Error('unnecessary continuation'); };
    let readyCalls = 0, selectCalls = 0, runCalls = 0;
    const result = await advanceMoreOnPc({ env: {}, seed, resumeSameJob: true,
      ready: async () => { readyCalls++; return ready(); },
      selectJobs: async () => { selectCalls++; return unexpected(); },
      run: async () => { runCalls++; return unexpected(); },
    });
    assert.equal(result.result, seed);
    assert.deepEqual([readyCalls, selectCalls, runCalls], [0,0,0]);
    assert.equal(result.ran, 1);
  }
});
