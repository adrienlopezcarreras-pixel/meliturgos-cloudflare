import test from 'node:test';
import assert from 'node:assert/strict';
import {
  D1DevJobRepository,
  isLegacyQueuedDevBridgeJob,
  isTeacherGatedDevJob,
} from '../src/dev/d1-dev-job-repository.js';

async function prepareApprovedBridgeJob(repository, { id = 'mel-approved-1', requestedBy = 'mel-autonomy' } = {}) {
  const requestId = `teacher-${id}`;
  const created = await repository.create({
    id,
    requested_by: requestedBy,
    goal: 'Teacher-approved candidate implementation',
  });
  return repository.update(created.id, {
    status: 'TEACHER_APPROVED',
    candidate_branch: 'candidate/mel-clean-autonomy',
    files_json: [{ path: 'src/example.js', content: 'export const approved = true;\n' }],
    tests_json: [{ command: 'node --test tests/example.test.mjs' }],
    result_json: {
      teacher_bridge: {
        status: 'ANSWERED',
        request: { request_id: requestId },
        review: {
          request_id: requestId,
          verdict: 'APPROVE_PLAN',
          development_allowed: true,
        },
      },
      bridge_preparation: {
        status: 'READY',
        teacher_request_id: requestId,
        candidate_branch: 'candidate/mel-clean-autonomy',
        candidate_sha: 'a'.repeat(40),
      },
    },
  });
}

test('supervised QUEUED jobs are Teacher-gated and not directly claimable by the Dev Bridge', async () => {
  const repository = new D1DevJobRepository(null, { memoryStore: new Map() });
  const mel = await repository.create({ id: 'mel-queued', requested_by: 'mel-autonomy', goal: 'MEL queued work' });
  const owner = await repository.create({ id: 'owner-queued', requested_by: 'owner-chat:ui', goal: 'Owner queued work' });

  assert.equal(isTeacherGatedDevJob(mel), true);
  assert.equal(isTeacherGatedDevJob(owner), true);
  assert.equal(isLegacyQueuedDevBridgeJob(mel), false);
  assert.equal(isLegacyQueuedDevBridgeJob(owner), false);

  const claimed = await repository.claim();
  assert.equal(claimed, null);
  assert.equal((await repository.get(mel.id))?.status, 'QUEUED');
  assert.equal((await repository.get(owner.id))?.status, 'QUEUED');
});

test('legacy/manual QUEUED jobs remain directly claimable while supervised queued jobs are skipped', async () => {
  const repository = new D1DevJobRepository(null, { memoryStore: new Map() });
  await repository.create({ id: 'mel-queued', requested_by: 'mel-autonomy', goal: 'MEL queued work' });
  await repository.create({ id: 'owner-queued', requested_by: 'owner-chat', goal: 'Owner queued work' });
  const manual = await repository.create({ id: 'professor-queued', requested_by: 'professor', goal: 'Legacy manual work' });

  assert.equal(isLegacyQueuedDevBridgeJob(manual), true);
  const claimed = await repository.claim();
  assert.equal(claimed?.id, manual.id);
  assert.equal(claimed?.status, 'CLAIMED');
  assert.equal((await repository.get('mel-queued'))?.status, 'QUEUED');
  assert.equal((await repository.get('owner-queued'))?.status, 'QUEUED');
});

test('prepared Teacher-approved supervised work still outranks legacy queued work', async () => {
  const repository = new D1DevJobRepository(null, { memoryStore: new Map() });
  const manual = await repository.create({ id: 'professor-queued', requested_by: 'professor', goal: 'Legacy manual work' });
  const approved = await prepareApprovedBridgeJob(repository, { id: 'mel-approved', requestedBy: 'mel-autonomy' });

  const claimed = await repository.claim();
  assert.equal(claimed?.id, approved.id);
  assert.equal(claimed?.status, 'CLAIMED');
  assert.equal((await repository.get(manual.id))?.status, 'QUEUED');
});

test('owner-chat becomes claimable only after the same correlated Teacher approval package', async () => {
  const repository = new D1DevJobRepository(null, { memoryStore: new Map() });
  const approved = await prepareApprovedBridgeJob(repository, { id: 'owner-approved', requestedBy: 'owner-chat:web' });

  const claimed = await repository.claim();
  assert.equal(claimed?.id, approved.id);
  assert.equal(claimed?.status, 'CLAIMED');
});


test('cloud fallback claims the current prepared mission and leaves its successor passive', async () => {
  const repository = new D1DevJobRepository(null, { memoryStore: new Map() });
  const first = await prepareApprovedBridgeJob(repository, { id: 'mel-approved-first', requestedBy: 'mel-autonomy' });
  const second = await prepareApprovedBridgeJob(repository, { id: 'mel-approved-second', requestedBy: 'mel-autonomy' });

  assert.equal(await repository.claimPrepared(second.id), null);
  const claimed = await repository.claimPrepared(first.id);
  assert.equal(claimed?.id, first.id);
  assert.equal(claimed?.status, 'CLAIMED');
  assert.equal((await repository.get(second.id))?.status, 'TEACHER_APPROVED');

  const duplicate = await repository.claimPrepared(first.id);
  assert.equal(duplicate, null, 'the same prepared package must never be claimed twice');
  assert.equal((await repository.get(second.id))?.status, 'TEACHER_APPROVED');
});

test('a ready package left in review without a candidate commit can be claimed once', async () => {
  const repository = new D1DevJobRepository(null, { memoryStore: new Map() });
  const job = await prepareApprovedBridgeJob(repository, { id: 'mel-review', requestedBy: 'mel-autonomy' });
  await repository.update(job.id, { status: 'READY_FOR_REVIEW' });
  const claimed = await repository.claimPrepared(job.id);
  assert.equal(claimed?.status, 'CLAIMED');
  assert.equal(await repository.claimPrepared(job.id), null);

  const applied = await prepareApprovedBridgeJob(repository, { id: 'mel-applied', requestedBy: 'mel-autonomy' });
  await repository.update(applied.id, {
    status: 'READY_FOR_REVIEW',
    result_json: {
      ...applied.result_json,
      autonomy_completion: { candidate_sha: 'b'.repeat(40) },
    },
  });
  assert.equal(await repository.claimPrepared(applied.id), null);
});

test('dedicated MEL WORK jobs cannot enter the legacy or prepared Dev Bridge claim paths', async () => {
  const { sqliteD1 } = await import('./helpers/sqlite-d1.mjs');
  const db = sqliteD1();
  try {
    for (const repository of [new D1DevJobRepository(null), new D1DevJobRepository(db)]) {
      const queued = await repository.create({ id:'dedicated-work-queued', requested_by:'mel-work', goal:'dedicated' });
      const prepared = await prepareApprovedBridgeJob(repository,{ id:'dedicated-work-prepared', requestedBy:'mel-work' });
      assert.equal(isLegacyQueuedDevBridgeJob(queued), false);
      assert.equal(await repository.claimPrepared(prepared.id), null);
      assert.equal(await repository.claim(), null);
      const manual = await repository.create({id:'manual-legacy',requested_by:'professor',goal:'manual'});
      assert.equal((await repository.claim()).id,manual.id);
      assert.equal((await repository.get(queued.id)).status,'QUEUED');
      assert.equal((await repository.get(prepared.id)).status,'TEACHER_APPROVED');
      await repository.update(prepared.id,{status:'READY_FOR_REVIEW'});
      assert.equal(await repository.claimPrepared(prepared.id), null);
    }
  } finally { db.close(); }
});

test('legacy mutation routes reject dedicated MEL WORK before any write or external work', async () => {
  const { devRuntime } = await import('../src/dev/runtime-api.js');
  const code = 'MEL_WORK_DEDICATED_ROUTE_REQUIRED';
  for (const requested_by of ['mel-work', ' MEL-WORK ']) {
    const job = { id: 'dedicated', requested_by, status: 'APPROVED',
      result_json: { teacher_bridge: { status: 'WAITING_TEACHER', request: { request_id: 'dedicated-review' } } } };
    let writes = 0;
    const repository = { get: async () => job, list: async () => [job],
      update: async () => { writes++; throw new Error('unexpected write'); },
      claimPrepared: async () => { writes++; throw new Error('unexpected claim'); } };
    const call = (path, body = { job_id: job.id }) => devRuntime(new Request('https://mel.test/api/' + path, {
      method: 'POST', headers: { authorization: 'Bearer test-bridge-key', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }), { MEL_DEV_BRIDGE_TOKEN: 'test-bridge-key' }, { repository });
    for (const path of ['dev-bridge/council', 'dev-bridge/teacher/request',
      'dev-bridge/result', 'dev-bridge/commit', 'professor/dev/jobs/dedicated/approve',
      'professor/dev/jobs/dedicated/cancel']) {
      await assert.rejects(call(path), error => error.code === code && error.status === 409, path);
    }
    await assert.rejects(call('dev-bridge/teacher/reply', { request_id: 'dedicated-review' }),
      error => error.code === code && error.status === 409);
    const claim = await call('dev-bridge/claim');
    assert.equal(claim.status, 409);
    assert.equal((await claim.json()).code, code);
    assert.equal(writes, 0);
  }
});

test('legacy Teacher transports cannot read, queue, answer or requeue dedicated MEL WORK', async () => {
  const { queueRuntimeTeacherRequest, queueRuntimeTeacherHandoff, listPendingRuntimeTeacherRequests,
    applyRuntimeTeacherReply, applyRuntimeTeacherHandoffReply } = await import('../src/teachers/runtime-teacher-bridge.js');
  const { reconcileRuntimeTeacherReplies } = await import('../src/teachers/github-reply-reconciler.js');
  const code = 'MEL_WORK_DEDICATED_ROUTE_REQUIRED';
  for (const requested_by of ['mel-work', ' MEL-WORK ']) {
    const repo = new D1DevJobRepository(null, { memoryStore: new Map() });
    const job = await repo.create({ id: 'dedicated-teacher', requested_by, goal: 'dedicated work' });
    const request = { request_id: 'dedicated-legacy-reply', target_sha: 'a'.repeat(40),
      type: 'MEL_TEACHER_REVIEW_REQUEST' };
    const previous = await repo.update(job.id, { status: 'WAITING_TEACHER', result_json: {
      teacher_bridge: { status: 'WAITING_TEACHER', request },
      teacher_handoff: { request_id: request.request_id },
    } });
    const denied = error => error.code === code && error.status === 409;
    await assert.rejects(queueRuntimeTeacherRequest(repo, job.id, request), denied);
    await assert.rejects(queueRuntimeTeacherHandoff(repo, job.id, request), denied);
    await assert.rejects(applyRuntimeTeacherReply(repo, request), denied);
    await assert.rejects(applyRuntimeTeacherHandoffReply(repo, request), denied);
    assert.deepEqual(await listPendingRuntimeTeacherRequests(repo), []);
    for (const candidateSha of ['a'.repeat(40), 'b'.repeat(40)]) {
      const result = await reconcileRuntimeTeacherReplies({ repository: repo,
        env: { MEL_CANONICAL_CANDIDATE_SHA: candidateSha },
        fetchImpl: async () => { throw new Error('unexpected network access'); } });
      assert.equal(result.pending, 0);
      assert.deepEqual(result.stale, []);
      assert.deepEqual(result.applied, []);
      assert.deepEqual(await repo.get(job.id), previous);
    }
  }
});

test('MAX2_ONLY direct legacy preparation cannot run Council or write a Teacher request for autonomous work',async()=>{
 const {devRuntime}=await import('../src/dev/runtime-api.js');
 const repository=new D1DevJobRepository(null,{memoryStore:new Map()});
 const job=await repository.create({id:'max2-direct',requested_by:'mel-autonomy',goal:'Canonical scheduler only'});
 let calls=0;
 const env={MEL_DEV_BRIDGE_TOKEN:'test-bridge-key',MEL_AUTONOMY_ENGINE:'MAX2_ONLY',
  get AI(){calls++;throw Error('UNEXPECTED_INFERENCE');},
  get MEL_CLOUD_AI(){calls++;throw Error('UNEXPECTED_CLOUD');}};
 const before=await repository.get(job.id);
 for(const route of ['council','teacher/request']){
  await assert.rejects(devRuntime(new Request('https://mel.test/api/dev-bridge/'+route,{
   method:'POST',headers:{authorization:'Bearer test-bridge-key','content-type':'application/json'},
   body:JSON.stringify({job_id:job.id})
  }),env,{repository}),error=>error.code==='MAX2_CANONICAL_PRETEACHER_REQUIRED'&&error.status===409);
 }
 assert.equal(calls,0);assert.deepEqual(await repository.get(job.id),before);
});

test('MAX2_ONLY closes legacy autonomous Teacher reply route without touching owner-chat',async()=>{
  const {devRuntime}=await import('../src/dev/runtime-api.js');
  const repo=new D1DevJobRepository(null,{memoryStore:new Map()});
  const env={MEL_DEV_BRIDGE_TOKEN:'test-bridge-key',MEL_AUTONOMY_ENGINE:'MAX2_ONLY'};
  Object.defineProperties(env,{AI:{get(){throw Error('UNEXPECTED_AI');}},MEL_CLOUD_AI:{get(){throw Error('UNEXPECTED_CLOUD');}}});
  const sha='a'.repeat(40);
  async function pending(id,requested_by){
    const job=await repo.create({id,requested_by,goal:'Review fixture'});
    return repo.update(id,{status:'WAITING_TEACHER',result_json:{teacher_bridge:{status:'WAITING_TEACHER',request:{type:'MEL_TEACHER_REVIEW_REQUEST',request_id:id+'-review',target_sha:sha}}}},{expected:job});
  }
  const old=await pending('legacy-max','mel-autonomy');
  const owner=await pending('independent','owner-chat');
  const call=(path,body)=>devRuntime(new Request('https://mel.test/api/dev-bridge/'+path,{
    method:'POST',headers:{authorization:'Bearer test-bridge-key','content-type':'application/json'},body:JSON.stringify(body)
  }),env,{repository:repo});
  const deny={code:'MAX2_CANONICAL_PRETEACHER_REQUIRED'};
  const review=id=>({request_id:id+'-review',target_sha:sha,verdict:'APPROVE_PLAN'});
  await assert.rejects(call('teacher/reply',review(old.id)),deny);
  assert.deepEqual(await repo.get(old.id),old);
  assert.equal((await call('teacher/reply',review(owner.id))).status,200);
  assert.equal((await repo.get(owner.id)).status,'TEACHER_APPROVED');
});
