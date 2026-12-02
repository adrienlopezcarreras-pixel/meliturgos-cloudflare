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

test('a pinned PC continuation skips the expensive selector but retains the guarded runtime call', async () => {
  let selected=0, ran=0;
  const result=await advanceMoreOnPc({env:{}, ready, resumeSameJob:true,
    seed:{progress:{job_id:'pinned',work_remaining:true,events:['JOB_STATE_ADVANCED']}},
    selectJobs:async()=>{selected++;return ['different'];},
    run:async({onlyJobId})=>{assert.equal(onlyJobId,'pinned');ran++;return {progress:{job_id:'pinned',work_remaining:true,waiting_external:true,events:[]}};}
  });
  assert.equal(selected,0);
  assert.equal(ran,1);
  assert.deepEqual(result.observed_events,['JOB_STATE_ADVANCED']);
  assert.equal(result.result.progress.waiting_external,true);
});

test('a capped focused batch makes no PC readiness or scheduler queries', async () => {
  let calls=0;
  const forbidden=async()=>{calls++;throw Error('unnecessary query');};
  const seed={progress:{job_id:'pinned',work_remaining:true}};
  const result=await advanceMoreOnPc({env:{},ready:forbidden,selectJobs:forbidden,run:forbidden,seed,alreadyRan:2,limit:2,resumeSameJob:true});
  assert.equal(calls,0);
  assert.equal(result.result,seed);
  assert.equal(result.ran,2);
});

test('batch proof preserves genuine earlier completion without replacing final waiting state', async () => {
  const {augmentTickProgress}=await import('../src/evolution/autonomy-runtime.js');
  const seed={progress:{job_id:'same',work_remaining:true,events:['JOB_COMPLETED'],advanced:true}};
  const result=await advanceMoreOnPc({env:{},ready,seed,resumeSameJob:true,
    run:async()=>({progress:{job_id:'same',work_remaining:true,waiting_external:true,block_reason:'DEFERRED_PROVIDER_RETRY_PENDING',events:[]}})});
  const augmented=augmentTickProgress({...result.result,batch_progress_events:result.observed_events});
  assert.equal(augmented.advanced,true);
  assert.deepEqual(augmented.progress.events,['JOB_COMPLETED']);
  assert.equal(augmented.progress.waiting_external,true);
  assert.equal(augmented.progress.block_reason,'DEFERRED_PROVIDER_RETRY_PENDING');
  assert.equal(augmented.progress.job_id,'same');
});
