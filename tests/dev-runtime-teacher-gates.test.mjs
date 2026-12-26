import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { devRuntime } from '../src/dev/runtime-api.js';
import { D1DevJobRepository } from '../src/dev/d1-dev-job-repository.js';

const TEST_SHA = '1111111111111111111111111111111111111111';
const BRANCH = 'candidate/mel-clean-autonomy';
const REPOSITORY = 'owner/repo';
const SOURCE_PATH = 'src/dev/runtime-api.js';
const SOURCE = 'export const reviewedFixture = true;\n';
const BLOB = createHash('sha1').update('blob ' + Buffer.byteLength(SOURCE) + '\0').update(SOURCE).digest('hex');

function readerFixture({ drift = false, corrupt = false, unavailable = false, onRead } = {}) {
  const calls = [];
  let heads = 0;
  const fetchImpl = async (url, init = {}) => {
    const target = new URL(url);
    calls.push({ path:target.pathname, ref:target.searchParams.get('ref'), method:init.method || 'GET' });
    assert.equal(target.hostname, 'api.github.com');
    if (unavailable) return new Response('unavailable', {status:503});
    if (target.pathname.includes('/git/ref/heads/')) {
      heads++;
      return Response.json({ object:{ sha: drift && heads > 1 ? '2'.repeat(40) : TEST_SHA } });
    }
    assert.equal(target.pathname, '/repos/' + REPOSITORY + '/contents/' + SOURCE_PATH);
    assert.equal(target.searchParams.get('ref'), TEST_SHA);
    onRead?.();
    return Response.json({ type:'file', path:SOURCE_PATH,
      content:Buffer.from(SOURCE).toString('base64'), encoding:'base64',
      size:Buffer.byteLength(SOURCE), sha:corrupt ? '3'.repeat(40) : BLOB });
  };
  return { calls, fetchImpl };
}
function requestReview(job, options = {}) {
  return new Request('http://x/api/dev-bridge/teacher/request', {
    method:'POST', headers:auth, body:JSON.stringify({
      job_id:job.id,
      inspection:{ status:'COMPLETE', evidence:[{path:SOURCE_PATH, finding:'untrusted client assertion'}] },
      candidate:{ branch:BRANCH, sha:TEST_SHA, repository:REPOSITORY },
      spec:{ candidate_only:true },
      tests:[{name:'unverified caller test',passed:true}],
      ...options,
    }),
  });
}

function envWithAi() {
  const calls = [];
  return {
    env: {
      MELITURGOS_USER: 'test',
      MEL_DEV_BRIDGE_TOKEN: 'bridge-test',
      MEL_GITHUB_REPOSITORY: REPOSITORY,
      MEL_GITHUB_BRANCH: BRANCH,
      AI: {
        async run(model, input) {
          calls.push({ model, input });
          return { response: `Independent bounded review from ${model}` };
        },
      },
    },
    calls,
  };
}
const auth = { authorization: 'Bearer bridge-test', 'content-type': 'application/json' };
const repository = new D1DevJobRepository(null, { memoryStore: new Map() });

async function createJob(env, goal = 'Prove real runtime Teacher round-trip') {
  const response = await devRuntime(new Request('http://x/api/professor/dev/jobs', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ goal, optional_context: { target_sha: TEST_SHA } }),
  }), env, { repository });
  assert.equal(response.status, 201);
  return response.json();
}

test('retired Council returns 410 without mutation; manual Teacher request uses exact server-verified Git blobs', async () => {
  const { env, calls } = envWithAi();
  const job = await createJob(env);
  const old = await repository.get(job.id);
  const response = await devRuntime(new Request('http://x/api/dev-bridge/council', {
    method:'POST', headers:auth, body:JSON.stringify({job_id:job.id,minResponses:2}),
  }), env, {repository});
  assert.equal(response.status,410);
  assert.equal((await response.json()).code,'COUNCIL_REMOVED');
  assert.deepEqual(await repository.get(job.id),old);
  assert.equal(calls.length,0);

  const reader = readerFixture();
  const teacherResponse = await devRuntime(requestReview(job),env,{repository,teacherFetchImpl:reader.fetchImpl});
  assert.equal(teacherResponse.status,200);
  const teacher = await teacherResponse.json();
  assert.equal(teacher.ok,true);
  assert.equal(teacher.status,'WAITING_TEACHER');
  assert.equal(teacher.request.type,'MEL_TEACHER_REVIEW_REQUEST');
  assert.equal(teacher.request.version,2);
  assert.equal(teacher.request.target_sha,TEST_SHA);
  assert.equal(teacher.request.provenance.producer,'MEL');
  assert.equal(teacher.request.provenance.job_id,job.id);
  assert.equal(teacher.request.provenance.contract,'teacher-review/v2');
  assert.equal(teacher.request.council.development_allowed,false);
  assert.equal(teacher.request.spec.code_generation_allowed,false);
  assert.equal(teacher.request.security.production_deploy_allowed,false);
  assert.deepEqual(teacher.request.tests,[]);
  assert.deepEqual(teacher.request.inspection.evidence,[{kind:'CODE_READ',path:SOURCE_PATH,
    sha:BLOB,bytes:Buffer.byteLength(SOURCE),branch:BRANCH,repository:REPOSITORY,source_ref:TEST_SHA}]);
  assert.equal(teacher.teacher_pending_visible_in_d1,true);
  assert.ok(teacher.teacher_transport);
  assert.equal(reader.calls.length,3);
  assert.ok(reader.calls.every(call=>call.method==='GET'));
  assert.equal(calls.length,0);
});

test('matching SHA-bound runtime Teacher reply resumes candidate development but cannot approve production commit', async () => {
  const { env } = envWithAi();
  const job = await createJob(env, 'Teacher separation proof');
  const reader = readerFixture();
  const requestResponse=await devRuntime(requestReview(job),env,{repository,teacherFetchImpl:reader.fetchImpl});
  assert.equal(requestResponse.status,200);
  const teacher = await requestResponse.json();

  const response = await devRuntime(new Request('http://x/api/dev-bridge/teacher/reply', {
    method: 'POST', headers: auth, body: JSON.stringify({
      request_id: teacher.request.request_id,
      target_sha: TEST_SHA,
      verdict: 'APPROVE_PLAN',
      feedback: 'Continue candidate work.',
    }),
  }), env, { repository });
  const applied = await response.json();
  assert.equal(applied.status, 'TEACHER_APPROVED');
  assert.equal(applied.review.development_allowed, true);
  assert.equal(applied.review.target_sha, TEST_SHA);

  await assert.rejects(
    () => devRuntime(new Request(`http://x/api/professor/dev/jobs/${job.id}/approve`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    }), env, { repository }),
    (error) => error?.code === 'JOB_NOT_READY',
  );
});

test('Teacher request cannot be created without a target SHA or exact server inspection', async () => {
  const {env,calls}=envWithAi();
  const job=await createJob(env,'Independent review required');
  const before=await repository.get(job.id);
  for(const [options,reader,code] of [
    [{candidate:null},readerFixture(),'TEACHER_TARGET_SHA_REQUIRED'],
    [{candidate:{branch:'main',sha:TEST_SHA}},readerFixture(),'TEACHER_CANDIDATE_IDENTITY_MISMATCH'],
    [{candidate:{branch:BRANCH,sha:'2'.repeat(40)}},readerFixture(),'TEACHER_CANDIDATE_IDENTITY_MISMATCH'],
    [{inspection:{status:'COMPLETE',evidence:[{path:'src/../file.js'}]}},readerFixture(),'TEACHER_INSPECTION_PATHS_INVALID'],
    [{},readerFixture({corrupt:true}),'TEACHER_INSPECTION_BLOB_UNVERIFIED'],
    [{},readerFixture({drift:true}),'CODE_HEAD_PIN_MISMATCH'],
    [{},readerFixture({unavailable:true}),'TEACHER_CANDIDATE_HEAD_UNVERIFIED'],
  ]) {
    await assert.rejects(devRuntime(requestReview(job,options),env,{repository,teacherFetchImpl:reader.fetchImpl}),{code});
    assert.deepEqual(await repository.get(job.id),before);
  }
  assert.equal(calls.length,0);
});

test('owner STOP during manual inspection prevents queueing a Teacher request',async()=>{
  const {env}=envWithAi();
  const job=await createJob(env,'Read only; stop wins');
  const before=await repository.get(job.id);
  let stop=false;
  env.DB={prepare(sql) {
    assert.match(sql,/SELECT status,last_seen,metadata_json/);
    return {bind(){return {async first(){return {status:stop?'PAUSED':'RUNNING',last_seen:1,
      metadata_json:JSON.stringify({owner_stopped:stop,paused:stop,source:'owner-ui',max_autonomy:!stop})};}};}};
  }};
  const reader=readerFixture({onRead(){stop=true;}});
  await assert.rejects(devRuntime(requestReview(job),env,{repository,teacherFetchImpl:reader.fetchImpl}),{code:'TEACHER_OWNER_STOP_OR_PAUSE'});
  assert.deepEqual(await repository.get(job.id),before);
});

test('manual route rejects an unauthenticated request, autonomous job, and cancelled job before source access',async()=>{
  const {env}=envWithAi();
  const manual=await createJob(env,'Manual boundary');
  const reader=readerFixture();
  const denied=await devRuntime(new Request('http://x/api/dev-bridge/teacher/request',{
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({job_id:manual.id}),
  }),env,{repository,teacherFetchImpl:reader.fetchImpl});
  assert.ok([401,403].includes(denied.status));
  const ownerChat=await repository.create({requested_by:'owner-chat',goal:'Canonical scheduler only'});
  const autonomous=await repository.create({requested_by:'mel-autonomy',goal:'Canonical scheduler only'});
  for(const job of [ownerChat,autonomous]){
    const before=await repository.get(job.id);
    await assert.rejects(devRuntime(requestReview(job),env,{repository,teacherFetchImpl:reader.fetchImpl}),
      {code:'TEACHER_MANUAL_REVIEW_REQUIRED'});
    assert.deepEqual(await repository.get(job.id),before);
  }
  const cancelled=await repository.update(manual.id,{status:'CANCELLED'});
  await assert.rejects(devRuntime(requestReview(cancelled),env,{repository,teacherFetchImpl:reader.fetchImpl}),
    {code:'TEACHER_MANUAL_JOB_INELIGIBLE'});
  assert.equal((await repository.get(cancelled.id)).status,'CANCELLED');
  assert.equal(reader.calls.length,0);
});

test('READY_FOR_REVIEW is received and reconciliation is attempted in the same bridge request', async () => {
  const { env } = envWithAi();
  env.MEL_TEACHER_COMPLETIONS_URL = 'data:text/plain,';
  const job = await createJob(env, 'Immediate READY_FOR_REVIEW processing');

  const response = await devRuntime(new Request('http://x/api/dev-bridge/result', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({
      job_id: job.id,
      status: 'READY_FOR_REVIEW',
      candidate_branch: 'candidate/mel-clean-autonomy',
      diff_summary: 'bounded candidate change ready for correlated CI review',
      tests: [{ name: 'targeted', passed: true }],
    }),
  }), env, { repository });

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.status, 'READY_FOR_REVIEW');
  assert.equal(body.result_json.dev_bridge.status, 'READY_FOR_REVIEW');
  assert.ok(body.result_json.dev_bridge.received_at);
  assert.equal(body.immediate_completion_reconciliation.attempted, true);
  assert.equal(body.immediate_completion_reconciliation.ok, true);
  assert.deepEqual(body.immediate_completion_reconciliation.completed, []);
  assert.deepEqual(body.immediate_completion_reconciliation.rejected, []);
});
