import test from 'node:test';
import assert from 'node:assert/strict';
import { D1DevJobRepository } from '../src/dev/d1-dev-job-repository.js';
import { createTeacherReviewRequest } from '../src/teachers/teacher-request.js';
import {
  createWorkDag,
  DevJobWorkDagStore,
  WorkDagRunner,
  createAugmentioWorkExecutor,
  WORK_DAG_STATUS,
  WORK_NODE_STATUS,
  verifyWorkDag,
} from '../src/work/work-dag.js';
import { completeTeacherCouncil, teacherReply, TEST_CANDIDATE_BRANCH, TEST_CANDIDATE_SHA } from './helpers/teacher-review-fixtures.mjs';

function council() { return completeTeacherCouncil(); }

function teacherRequest() {
  return createTeacherReviewRequest({
    goal: 'Prouver la reprise Work de MEL',
    council: council(),
    inspection: { status: 'COMPLETE', evidence: [{ path: 'src/work/work-dag.js' }] },
    spec: { scope: 'bounded-test' },
  });
}

async function setup(jobId) {
  const repo = new D1DevJobRepository(null);
  const job = await repo.create({ id: jobId, goal: 'Work DAG resume proof' });
  await repo.update(job.id, { candidate_branch: 'candidate/mel-clean-autonomy' });
  return { repo, job, store: new DevJobWorkDagStore(repo, job.id) };
}

test('general Work DAG executes dependencies, .augmentio, waits for Teacher, then resumes without duplicate work', async () => {
  const { store, job } = await setup(`work-e2e-${crypto.randomUUID()}`);
  const request = teacherRequest();
  let augmentioCalls = 0;
  let taskCalls = 0;
  const augmentio = {
    async fanOut(input) {
      augmentioCalls += 1;
      assert.equal(input.capability, 'GENERAL');
      return { best: { text: 'bounded council result' }, candidates: [{ text: 'bounded council result' }] };
    },
  };
  const taskExecutor = async (node) => {
    taskCalls += 1;
    return { completed: node.id };
  };
  const dag = createWorkDag({
    jobId: job.id,
    goal: 'Council -> task -> Teacher -> continuation',
    candidateBranch: 'candidate/mel-clean-autonomy',
    candidateSha: TEST_CANDIDATE_SHA,
    nodes: [
      { id: 'council', kind: 'AUGMENTIO', idempotent: true, payload: { input: 'state of play', capability: 'GENERAL', maxCandidates: 2 } },
      { id: 'inspect', kind: 'TASK', depends_on: ['council'], idempotent: true },
      { id: 'teacher', kind: 'TEACHER', depends_on: ['inspect'], payload: { request } },
      { id: 'continue', kind: 'TASK', depends_on: ['teacher'], idempotent: true },
    ],
  });
  await store.save(dag);

  const firstRunner = new WorkDagRunner({
    store,
    expectedCandidateSha: TEST_CANDIDATE_SHA,
    executors: { AUGMENTIO: createAugmentioWorkExecutor(augmentio), TASK: taskExecutor },
  });
  const waiting = await firstRunner.run();
  assert.equal(waiting.status, WORK_DAG_STATUS.WAITING);
  assert.equal(waiting.nodes.find((n) => n.id === 'teacher').status, WORK_NODE_STATUS.WAITING_TEACHER);
  assert.equal(augmentioCalls, 1);
  assert.equal(taskCalls, 1);

  const restartedRunner = new WorkDagRunner({
    store,
    expectedCandidateSha: TEST_CANDIDATE_SHA,
    executors: { AUGMENTIO: createAugmentioWorkExecutor(augmentio), TASK: taskExecutor },
  });
  const stillWaiting = await restartedRunner.run();
  assert.equal(stillWaiting.status, WORK_DAG_STATUS.WAITING);
  assert.equal(augmentioCalls, 1, 'completed augmentio node must not run again after restart');
  assert.equal(taskCalls, 1, 'completed task node must not run again after restart');

  await assert.rejects(
    () => restartedRunner.submitTeacherReply('teacher', teacherReply('wrong')),
    (error) => error?.code === 'TEACHER_REVIEW_REQUEST_MISMATCH',
  );

  const complete = await restartedRunner.submitTeacherReply('teacher', {
    ...teacherReply(request.request_id, { feedback: 'Proceed with bounded implementation.' }),
  });
  assert.equal(complete.status, WORK_DAG_STATUS.COMPLETED);
  assert.equal(complete.nodes.every((n) => n.status === WORK_NODE_STATUS.COMPLETED), true);
  assert.equal(augmentioCalls, 1);
  assert.equal(taskCalls, 2, 'only the post-Teacher continuation should execute');
  await verifyWorkDag(complete);
});

test('interrupted idempotent Work node is recovered from checkpoint and retried once', async () => {
  const { store, job } = await setup(`work-resume-${crypto.randomUUID()}`);
  let calls = 0;
  let dag = createWorkDag({
    jobId: job.id,
    candidateBranch: 'candidate/mel-clean-autonomy',
    candidateSha: 'def5678',
    goal: 'Recover interrupted safe work',
    nodes: [{ id: 'safe', kind: 'TASK', idempotent: true }],
  });
  dag.nodes[0].status = WORK_NODE_STATUS.RUNNING;
  dag.nodes[0].attempts = 1;
  dag = await store.save(dag);

  const runner = new WorkDagRunner({
    store,
    expectedCandidateSha: 'def5678',
    executors: { TASK: async () => { calls += 1; return { ok: true }; } },
  });
  const result = await runner.run();
  assert.equal(result.status, WORK_DAG_STATUS.COMPLETED);
  assert.equal(result.nodes[0].attempts, 2);
  assert.equal(calls, 1);
  assert.equal(result.audit.some((entry) => entry.event === 'WORK_NODE_RECOVERED_FOR_RETRY'), true);
});

test('interrupted non-idempotent node fails closed instead of risking duplicate side effects', async () => {
  const { store, job } = await setup(`work-failclosed-${crypto.randomUUID()}`);
  let calls = 0;
  let dag = createWorkDag({
    jobId: job.id,
    candidateBranch: 'candidate/mel-clean-autonomy',
    candidateSha: '789abcd',
    goal: 'Do not duplicate side effects',
    nodes: [{ id: 'unsafe', kind: 'TASK', idempotent: false }],
  });
  dag.nodes[0].status = WORK_NODE_STATUS.RUNNING;
  dag.nodes[0].attempts = 1;
  await store.save(dag);

  const runner = new WorkDagRunner({
    store,
    expectedCandidateSha: '789abcd',
    executors: { TASK: async () => { calls += 1; return { ok: true }; } },
  });
  const result = await runner.run();
  assert.equal(result.status, WORK_DAG_STATUS.BLOCKED);
  assert.equal(result.nodes[0].status, WORK_NODE_STATUS.BLOCKED);
  assert.equal(result.nodes[0].error, 'INTERRUPTED_NON_IDEMPOTENT_NODE');
  assert.equal(calls, 0);
});

test('Work DAG binding, graph validity and integrity fail closed', async () => {
  const { store, repo, job } = await setup(`work-integrity-${crypto.randomUUID()}`);
  assert.throws(
    () => createWorkDag({ jobId: job.id, candidateBranch: 'main', nodes: [{ id: 'x', kind: 'TASK' }] }),
    (error) => error?.code === 'WORK_DAG_NON_CANDIDATE_BRANCH',
  );
  assert.throws(
    () => createWorkDag({ jobId: job.id, nodes: [
      { id: 'a', kind: 'TASK', depends_on: ['b'] },
      { id: 'b', kind: 'TASK', depends_on: ['a'] },
    ] }),
    (error) => error?.code === 'WORK_DAG_CYCLE',
  );

  const dag = createWorkDag({
    jobId: job.id,
    candidateBranch: 'candidate/mel-clean-autonomy',
    candidateSha: 'feed123',
    goal: 'Integrity',
    nodes: [{ id: 'x', kind: 'TASK', idempotent: true }],
  });
  const saved = await store.save(dag);
  const mismatched = new WorkDagRunner({ store, expectedCandidateSha: 'different', executors: { TASK: async () => ({ ok: true }) } });
  await assert.rejects(() => mismatched.run(), (error) => error?.code === 'WORK_DAG_CANDIDATE_SHA_MISMATCH');

  const jobState = await repo.get(job.id);
  const tampered = structuredClone(jobState.result_json);
  tampered.work_dag.nodes[0].status = WORK_NODE_STATUS.COMPLETED;
  await repo.update(job.id, { result_json: tampered });
  await assert.rejects(() => store.load(), (error) => error?.code === 'WORK_DAG_INTEGRITY_MISMATCH');
  assert.ok(saved.integrity_sha256);
});

// MEL-FOUNDER-05: simulated authorized providers persist request, execution,
// artifact and receipt; an enqueue alone never completes the mission.
test('a simulated Work mission persists request, execution, artifact and receipt; an enqueue alone is not completion', async () => {
  const { workMissionReceipt } = await import('../src/work/work-dag.js');
  const { store, job } = await setup(`work-receipt-${crypto.randomUUID()}`);
  const dag = createWorkDag({ jobId: job.id, goal: 'Simulated provider mission', candidateBranch: 'candidate/mel-clean-autonomy', candidateSha: TEST_CANDIDATE_SHA,
    nodes: [
      { id: 'fetch', kind: 'TASK', idempotent: true },
      { id: 'write', kind: 'TASK', depends_on: ['fetch'], idempotent: true },
    ] });
  await store.save(dag);
  const enqueued = await workMissionReceipt(await store.load());
  assert.equal(enqueued.status, 'NOT_COMPLETED');
  assert.ok(enqueued.reasons.includes('WORK_ENQUEUED_ONLY'));
  const providerCalls = [];
  const runner = new WorkDagRunner({ store, executors: { TASK: async node => {
    providerCalls.push(node.id);
    return { provider: 'simulated-authorized', artifacts: [{ name: `${node.id}.json`, sha256: 'a'.repeat(64) }] };
  } } });
  const done = await runner.run(await store.load());
  assert.equal(done.status, WORK_DAG_STATUS.COMPLETED);
  assert.deepEqual(providerCalls, ['fetch', 'write']);
  const persisted = await store.load();
  const receipt = await workMissionReceipt(persisted);
  assert.equal(receipt.status, 'COMPLETED', JSON.stringify(receipt.reasons));
  assert.equal(receipt.artifacts, 2);
  assert.equal(receipt.job_id, job.id);
  const tampered = await workMissionReceipt({ ...persisted, artifacts: [] });
  assert.ok(tampered.reasons.includes('WORK_ARTIFACT_REQUIRED'));
  assert.ok(tampered.reasons.includes('WORK_INTEGRITY_INVALID'));
});

test('multiple interrupted idempotent nodes recover across fresh persisted snapshots', async () => {
  const { store, job } = await setup('multi-interrupted-safe');
  const dag = createWorkDag({ jobId: job.id, goal: 'Recover both nodes',
    nodes: [{id:'a',idempotent:true},{id:'b',idempotent:true}] });
  for (const node of dag.nodes) { node.status = WORK_NODE_STATUS.RUNNING; node.attempts = 1; }
  await store.save(dag);
  const calls = [];
  const runner = new WorkDagRunner({store,executors:{TASK:async node => { calls.push(node.id); return {ok:true}; }}});
  const result = await runner.run();
  assert.equal(result.status, WORK_DAG_STATUS.COMPLETED);
  assert.deepEqual(calls,['a','b']);
  assert.deepEqual(result.nodes.map(node=>node.attempts),[2,2]);
  assert.deepEqual(result.audit.filter(row=>row.event==='WORK_NODE_RECOVERED_FOR_RETRY').map(row=>row.node_id),['a','b']);
  await verifyWorkDag(await store.load());
});

test('mixed interrupted nodes persist unsafe block before any safe retry', async () => {
  const { store, job } = await setup('multi-interrupted-unsafe');
  const dag = createWorkDag({jobId:job.id,goal:'Do not repeat uncertain side effects',
    nodes:[{id:'safe',idempotent:true},{id:'unsafe',idempotent:false}]});
  for (const node of dag.nodes) { node.status = WORK_NODE_STATUS.RUNNING; node.attempts = 1; }
  await store.save(dag);
  let calls = 0;
  const runner = new WorkDagRunner({store,executors:{TASK:async()=>{calls++;return {ok:true};}}});
  const result = await runner.run();
  assert.equal(result.status,WORK_DAG_STATUS.BLOCKED);
  assert.equal(result.nodes[1].status,WORK_NODE_STATUS.BLOCKED);
  assert.equal(result.nodes[1].error,'INTERRUPTED_NON_IDEMPOTENT_NODE');
  assert.equal(calls,0);
  assert.equal((await store.load()).nodes[1].status,WORK_NODE_STATUS.BLOCKED);
  const blocked = await store.load();
  let writes = 0;
  const save = store.save.bind(store);
  store.save = async checkpoint => { writes++; return save(checkpoint); };
  for (let tick = 0; tick < 3; tick++) assert.deepEqual(await runner.run(), blocked);
  assert.equal(writes, 0);
  assert.equal(calls, 0);
  assert.equal(blocked.nodes[0].status, WORK_NODE_STATUS.RUNNING);
  await verifyWorkDag(await store.load());
});

test('ownership loss during external execution preserves RUNNING checkpoint and stops downstream work', async () => {
  const { store, job } = await setup('heartbeat-loss-during-executor');
  const dag = createWorkDag({jobId:job.id,goal:'Recover without losing committed work',
    nodes:[{id:'done',idempotent:true},{id:'interrupted',idempotent:true,depends_on:['done']},
      {id:'later',idempotent:true,depends_on:['interrupted']}]});
  await store.save(dag);
  const calls=[];
  let active=true;
  const assertActive=()=>{if(!active)throw Object.assign(new Error('WORK_DAG_LEASE_LOST'),{code:'WORK_DAG_LEASE_LOST'});};
  const first=new WorkDagRunner({store,executors:{TASK:async node=>{
    calls.push(node.id);
    if(node.id==='interrupted')active=false;
    return {artifacts:[{name:node.id}]};
  }}});
  await assert.rejects(first.run(null,{assertActive}),{code:'WORK_DAG_LEASE_LOST'});
  const checkpoint=await store.load();
  assert.deepEqual(checkpoint.nodes.map(n=>n.status),['COMPLETED','RUNNING','PENDING']);
  assert.deepEqual(checkpoint.artifacts.map(a=>a.node_id),['done']);
  assert.deepEqual(calls,['done','interrupted']);
  assert.equal(checkpoint.audit.some(a=>a.event==='WORK_NODE_FAILED'),false);
  const successor=new WorkDagRunner({store,executors:{TASK:async node=>{
    calls.push(node.id);return {artifacts:[{name:node.id}]};
  }}});
  const result=await successor.run();
  assert.equal(result.status,WORK_DAG_STATUS.COMPLETED);
  assert.deepEqual(calls,['done','interrupted','interrupted','later']);
  assert.deepEqual(result.nodes.map(n=>n.attempts),[1,2,1]);
  await verifyWorkDag(await store.load());
});

test('ownership loss during a non-idempotent executor never permits automatic replay', async () => {
  const {store,job}=await setup('heartbeat-loss-unsafe-executor');
  await store.save(createWorkDag({jobId:job.id,goal:'Avoid ambiguous side effects',
    nodes:[{id:'unsafe',idempotent:false},{id:'later',idempotent:true,depends_on:['unsafe']}]}));
  let calls=0;
  let active=true;
  const first=new WorkDagRunner({store,executors:{TASK:async()=>{calls++;active=false;return {ok:true};}}});
  await assert.rejects(first.run(null,{assertActive:()=>{
    if(!active)throw Object.assign(new Error('WORK_DAG_LEASE_LOST'),{code:'WORK_DAG_LEASE_LOST'});
  }}),{code:'WORK_DAG_LEASE_LOST'});
  assert.equal((await store.load()).nodes[0].status,WORK_NODE_STATUS.RUNNING);
  const successor=new WorkDagRunner({store,executors:{TASK:async()=>{calls++;return {ok:true};}}});
  const result=await successor.run();
  assert.equal(result.status,WORK_DAG_STATUS.BLOCKED);
  assert.equal(result.nodes[0].error,'INTERRUPTED_NON_IDEMPOTENT_NODE');
  assert.equal(result.nodes[1].status,WORK_NODE_STATUS.PENDING);
  assert.equal(calls,1);
});

test('verified terminal mission resumes without modifying its completion receipt', async () => {
  const {store,job}=await setup('terminal-resume-no-rewrite');
  await store.save(createWorkDag({jobId:job.id,goal:'Preserve completed mission',
    nodes:[{id:'one',idempotent:true}]}));
  let calls=0;
  const runner=new WorkDagRunner({store,executors:{TASK:async()=>{
    calls++;return {artifacts:[{name:'proof'}]};
  }}});
  const completed=await runner.run();
  assert.equal(completed.status,WORK_DAG_STATUS.COMPLETED);
  assert.equal(await verifyWorkDag(completed),true);
  let writes=0;
  const originalSave=store.save.bind(store);
  store.save=async dag=>{writes++;return originalSave(dag);};
  const restarted=new WorkDagRunner({store,executors:{TASK:async()=>{calls++;}}});
  for(let n=0;n<3;n++)assert.deepEqual(await restarted.run(),completed);
  assert.equal(writes,0);
  assert.equal(calls,1);
  assert.equal(completed.audit.filter(row=>row.event==='WORK_DAG_COMPLETED').length,1);
  await assert.rejects(restarted.run({...completed,goal:'tampered'}),
    {code:'WORK_DAG_INTEGRITY_MISMATCH'});
  assert.equal(writes,0);
  assert.deepEqual(await store.load(),completed);
});
