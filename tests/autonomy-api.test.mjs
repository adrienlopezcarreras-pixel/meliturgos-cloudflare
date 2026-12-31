import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { D1DevJobRepository } from '../src/dev/d1-dev-job-repository.js';
import { maybeHandleAutonomyApi } from '../src/evolution/autonomy-api.js';
import { MAX2_CANONICAL_JOB_ID } from '../src/evolution/max2-canonical-mission.js';
import { max2OnlyDisabledReason } from '../src/evolution/max2-runtime-handoff.js';
import { AutonomySupervisor, selectNextAutonomyItem } from '../src/evolution/autonomy-supervisor.js';

process.env.MEL_TEST_VERIFIED_ZERO_COST_PROVIDERS = '1';

const CANDIDATE_HEAD_SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const CANDIDATE_BRANCH = 'candidate/mel-clean-autonomy';
const TEST_ROADMAP = Object.freeze([
  { id: 'TEST-API-01', title: 'Synthetic API autonomy 1', status: 'IN_PROGRESS', next: 'test', priority: 'P0' },
  { id: 'TEST-API-02', title: 'Synthetic API autonomy 2', status: 'PLANNED', next: 'test', priority: 'P0' },
]);
const FIRST_AUTONOMY_ID = selectNextAutonomyItem({ roadmap: TEST_ROADMAP })?.id;

function authHeader(user = 'test', password = 'pw') {
  return `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
}

function fixture() {
  const repository = new D1DevJobRepository(null, { memoryStore: new Map() });
  const aiCalls = [];
  const env = {
    MELITURGOS_USER: 'test',
    MELITURGOS_PASSWORD: 'pw',
    MEL_GITHUB_REPOSITORY: 'owner/repo',
    MEL_GITHUB_BRANCH: CANDIDATE_BRANCH,
    MEL_TEACHER_BRANCH: CANDIDATE_BRANCH,
    MEL_TEACHER_APPROVED_BRANCH: CANDIDATE_BRANCH,
    AI: {
      async run(model) {
        aiCalls.push(model);
        return { response: `Independent state-of-play from ${model}` };
      },
    },
  };
  const fetchImpl = async (url) => {
    const target = String(url);
    if (target.includes('teacher-bridge/replies.jsonl')) return new Response('', { status: 200 });
    if (target.includes('teacher-bridge/completions.jsonl')) return new Response('', { status: 200 });
    if (target.includes('/commits/candidate%2Fmel-clean-autonomy')) return Response.json({ sha: CANDIDATE_HEAD_SHA });
    if (target.startsWith('https://api.github.com/')) return new Response('rate limit fixture', { status: 403 });
    if (target.startsWith('https://raw.githubusercontent.com/')) {
      return new Response('export const fixture = true;\n// candidate source\n', { status: 200, headers: { etag: 'fixture' } });
    }
    return new Response('not found', { status: 404 });
  };
  return { repository, env, aiCalls, fetchImpl };
}

test('autonomy operator API is authenticated', async () => {
  const f = fixture();
  const response = await maybeHandleAutonomyApi(
    new Request('http://mel/api/gen2/autonomy/state'),
    f.env,
    { repository: f.repository, fetchImpl: f.fetchImpl, roadmap: TEST_ROADMAP },
  );
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, 'AUTH_REQUIRED');
});

test('autonomy state reports canonical candidate/deployed branches and lifecycle counts without private goals', async () => {
  const f = fixture();
  await f.repository.create({
    id: 'autonomy-state-1',
    requested_by: 'mel-autonomy',
    goal: 'PRIVATE AUTONOMY GOAL',
    optional_context: { roadmap_id: 'MEL-WORK-01', phase_id: 'P07', priority: 'P0' },
  });
  const response = await maybeHandleAutonomyApi(
    new Request('http://mel/api/gen2/autonomy/state', { headers: { authorization: authHeader() } }),
    f.env,
    { repository: f.repository, fetchImpl: f.fetchImpl, roadmap: TEST_ROADMAP },
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.candidate_branch, CANDIDATE_BRANCH);
  assert.equal(body.deployed_code_branch, CANDIDATE_BRANCH);
  assert.equal(body.counts.active, 0, 'a newly created QUEUED mission must not be counted as executing');
  assert.equal(body.counts.waiting, 1);
  assert.equal(body.active_jobs.length, 0);
  assert.equal(body.waiting_jobs[0].roadmap_id, 'MEL-WORK-01');
  assert.equal(f.aiCalls.length, 0, 'reading a queued mission must never invoke an AI provider');
  const repeated = await maybeHandleAutonomyApi(
    new Request('http://mel/api/gen2/autonomy/state', { headers: { authorization: authHeader() } }),
    f.env,
    { repository: f.repository, fetchImpl: f.fetchImpl, roadmap: TEST_ROADMAP },
  );
  assert.equal(repeated.status, 200);
  assert.equal((await repeated.json()).counts.waiting, 1);
  assert.equal(f.aiCalls.length, 0, 'repeated passive queue reads must not invoke AI');
  assert.equal(JSON.stringify(body).includes('PRIVATE AUTONOMY GOAL'), false);
});

test('manual autonomy tick executes the supervised heartbeat and returns refreshed state', async () => {
  const f = fixture();
  const response = await maybeHandleAutonomyApi(
    new Request('http://mel/api/gen2/autonomy/tick', { method: 'POST', headers: { authorization: authHeader() } }),
    f.env,
    { repository: f.repository, fetchImpl: f.fetchImpl, roadmap: TEST_ROADMAP },
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.tick.ensured.created, true);
  assert.equal(body.tick.job.status, 'WAITING_TEACHER');
  assert.equal(body.state.counts.waiting_teacher, 1);
});

test('autonomy routes enforce method contracts', async () => {
  const f = fixture();
  const wrongState = await maybeHandleAutonomyApi(
    new Request('http://mel/api/gen2/autonomy/state', { method: 'POST', headers: { authorization: authHeader() } }),
    f.env,
    { repository: f.repository, roadmap: TEST_ROADMAP },
  );
  assert.equal(wrongState.status, 405);
  const wrongTick = await maybeHandleAutonomyApi(
    new Request('http://mel/api/gen2/autonomy/tick', { headers: { authorization: authHeader() } }),
    f.env,
    { repository: f.repository, roadmap: TEST_ROADMAP },
  );
  assert.equal(wrongTick.status, 405);
  const wrongNextMission = await maybeHandleAutonomyApi(
    new Request('http://mel/api/gen2/autonomy/next-mission', { headers: { authorization: authHeader() } }),
    f.env,
    { repository: f.repository, roadmap: TEST_ROADMAP },
  );
  assert.equal(wrongNextMission.status, 405);
  const unauthenticatedNextMission = await maybeHandleAutonomyApi(
    new Request('http://mel/api/gen2/autonomy/next-mission', { method: 'POST' }),
    f.env,
    { repository: f.repository, roadmap: TEST_ROADMAP },
  );
  assert.equal(unauthenticatedNextMission.status, 401);
  const unauthenticatedDeleteMission = await maybeHandleAutonomyApi(
    new Request('http://mel/api/gen2/autonomy/delete-mission', { method: 'POST' }),
    f.env,
    { repository: f.repository, roadmap: TEST_ROADMAP },
  );
  assert.equal(unauthenticatedDeleteMission.status, 401);
});

test('owner can request a real runtime cycle when no mission is active', async () => {
  const f = fixture();
  const response = await maybeHandleAutonomyApi(
    new Request('http://mel/api/gen2/autonomy/next-mission', {
      method: 'POST',
      headers: { authorization: authHeader() },
    }),
    f.env,
    {
      repository: f.repository,
      fetchImpl: f.fetchImpl,
      roadmap: TEST_ROADMAP,
      autonomyControlState: { control: { paused: false, max_autonomy: true, owner_stopped: false } },
    },
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.mission_request, 'RUNTIME_TICK');
  assert.equal(body.tick.ensured.created, true);
  assert.equal(body.tick.job.status, 'TEACHER_APPROVED');
});

test('an idle manual mission request reports a disabled MAX2 runtime without scheduling work', async () => {
  const f = fixture();
  f.env.MEL_AUTONOMY_ENGINE = 'MAX2_ONLY';
  const response = await maybeHandleAutonomyApi(
    new Request('http://mel/api/gen2/autonomy/next-mission', {
      method: 'POST',
      headers: { authorization: authHeader() },
    }),
    f.env,
    {
      repository: f.repository,
      fetchImpl: f.fetchImpl,
      roadmap: TEST_ROADMAP,
      autonomyControlState: { control: { paused: false, max_autonomy: true, owner_stopped: false } },
    },
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.mission_request, 'RUNTIME_TICK');
  assert.equal(body.tick.progress?.block_reason || body.tick.status, 'MAX2_RUNTIME_DISABLED');
  assert.equal((await f.repository.list()).length, 0);
  assert.equal(f.aiCalls.length, 0);
});

test('an idle manual mission request cannot bypass owner pause', async () => {
  const f = fixture();
  const response = await maybeHandleAutonomyApi(
    new Request('http://mel/api/gen2/autonomy/next-mission', {
      method: 'POST',
      headers: { authorization: authHeader() },
    }),
    f.env,
    {
      repository: f.repository,
      fetchImpl: f.fetchImpl,
      roadmap: TEST_ROADMAP,
      autonomyControlState: { control: { paused: true, max_autonomy: false, owner_stopped: true } },
    },
  );
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, 'AUTONOMY_PAUSED');
  assert.equal((await f.repository.list()).length, 0);
  assert.equal(f.aiCalls.length, 0);
});

test('owner can defer a safe roadmap mission and persistently select the next one', async () => {
  const f = fixture();
  const created = await f.repository.create({
    id: 'autonomy-next-mission-1',
    requested_by: 'mel-autonomy',
    goal: 'Private mission goal',
    optional_context: { roadmap_id: 'TEST-API-01' },
  });
  await f.repository.update(created.id, {
    status: 'TEACHER_APPROVED',
    result_json: { preserved_receipt: { digest: 'verified-fixture' }, teacher_bridge: { status: 'ANSWERED' } },
  }, { expected: created });

  const response = await maybeHandleAutonomyApi(
    new Request('http://mel/api/gen2/autonomy/next-mission', {
      method: 'POST',
      headers: { authorization: authHeader() },
    }),
    f.env,
    {
      repository: f.repository,
      fetchImpl: f.fetchImpl,
      roadmap: TEST_ROADMAP,
      autonomyControlState: { control: { paused: false, max_autonomy: true, owner_stopped: false } },
    },
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.tick.status, 'MISSION_SKIPPED');
  assert.equal(body.tick.mission_job_id, created.id);
  assert.equal(body.tick.next_roadmap_id, 'TEST-API-02');
  const skipped = await f.repository.get(created.id);
  assert.equal(skipped.status, 'QUEUED');
  assert.equal(skipped.result_json.preserved_receipt.digest, 'verified-fixture');
  assert.equal(skipped.result_json.autonomy_owner_skip.previous_status, 'TEACHER_APPROVED');
  assert.equal(skipped.result_json.autonomy_queue_pass.passive, true);
  assert.equal(skipped.result_json.autonomy_queue_pass.round, 2);
  assert.equal(body.state.waiting_jobs.some(job => job.id === created.id), true);
  assert.equal(f.aiCalls.length, 0, 'selection must not invoke a model or execute the next mission');
});

test('delete mission cancels it without erasing its trace or restarting it', async () => {
  const f = fixture();
  const created = await f.repository.create({
    id: 'autonomy-delete-mission-1',
    requested_by: 'mel-autonomy',
    goal: 'Private mission goal',
    optional_context: { roadmap_id: 'TEST-API-01' },
  });
  await f.repository.update(created.id, {
    status: 'TEACHER_APPROVED',
    result_json: { preserved_receipt: { digest: 'verified-fixture' }, teacher_bridge: { status: 'ANSWERED' } },
  }, { expected: created });

  const response = await maybeHandleAutonomyApi(
    new Request('http://mel/api/gen2/autonomy/delete-mission', {
      method: 'POST',
      headers: { authorization: authHeader() },
    }),
    f.env,
    {
      repository: f.repository,
      fetchImpl: f.fetchImpl,
      roadmap: TEST_ROADMAP,
      autonomyControlState: { control: { paused: false, max_autonomy: true, owner_stopped: false, owner_control_version: 12 } },
    },
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.tick.status, 'MISSION_CANCELLED');
  assert.equal(body.tick.mission_job_id, created.id);
  assert.equal(body.tick.next_roadmap_id, 'TEST-API-02');
  const cancelled = await f.repository.get(created.id);
  assert.equal(cancelled.status, 'CANCELLED');
  assert.equal(cancelled.result_json.preserved_receipt.digest, 'verified-fixture');
  assert.equal(cancelled.result_json.autonomy_owner_cancel.schema, 'mel.autonomy-owner-cancel/v1');
  assert.equal(cancelled.result_json.autonomy_owner_cancel.owner_control_version, 12);
  assert.equal(f.aiCalls.length, 0, 'cancellation must not invoke a model or execute another mission');
});

test('owner-cancelled roadmap missions remain excluded after the activity epoch changes', async t => {
  const { sqliteD1 } = await import('./helpers/sqlite-d1.mjs');
  const DB = sqliteD1();
  t.after(() => DB.close());
  const repository = new D1DevJobRepository(DB);
  const created = await repository.create({
    id: 'autonomy-cancelled-old-epoch',
    requested_by: 'mel-autonomy',
    goal: 'Private mission goal',
    optional_context: { roadmap_id: 'TEST-API-01' },
  });
  const approved = await repository.update(created.id, {
    status: 'TEACHER_APPROVED',
    result_json: { teacher_bridge: { status: 'ANSWERED' } },
  }, { expected: created });
  const cancelledAt = Date.now();
  await repository.update(created.id, {
    status: 'CANCELLED',
    result_json: { ...approved.result_json, autonomy_owner_cancel: {
      schema: 'mel.autonomy-owner-cancel/v1',
      cancelled_at: cancelledAt,
      previous_status: 'TEACHER_APPROVED',
      owner_control_version: 12,
    } },
  }, { expected: approved });

  const freshEpoch = new AutonomySupervisor({
    repository,
    roadmap: TEST_ROADMAP,
    epochMs: Date.now() + 10_000,
  });
  const state = await freshEpoch.state();
  assert.equal(state.next.id, 'TEST-API-02');
  assert.equal((await repository.listOwnerCancelledAutonomyJobs()).length, 1);
});

test('owner cannot defer a mission while Companion execution is active', async () => {
  const f = fixture();
  const created = await f.repository.create({
    id: 'autonomy-next-mission-running',
    requested_by: 'mel-autonomy',
    goal: 'Private mission goal',
    optional_context: { roadmap_id: 'TEST-API-01' },
  });
  await f.repository.update(created.id, {
    status: 'PLANNING',
    result_json: { dev_bridge: { status: 'RUNNING' } },
  }, { expected: created });
  const control = { control: { paused: false, max_autonomy: true, owner_stopped: false } };
  const request = (path = 'next-mission') => new Request(`http://mel/api/gen2/autonomy/${path}`, {
    method: 'POST',
    headers: { authorization: authHeader() },
  });

  const executing = await maybeHandleAutonomyApi(request(), f.env, {
    repository: f.repository,
    roadmap: TEST_ROADMAP,
    autonomyControlState: control,
  });
  assert.equal(executing.status, 409);
  assert.equal((await executing.json()).code, 'AUTONOMY_MISSION_NOT_SAFE_TO_SKIP');
  assert.equal((await f.repository.get(created.id)).status, 'PLANNING');

  const executingDelete = await maybeHandleAutonomyApi(request('delete-mission'), f.env, {
    repository: f.repository,
    roadmap: TEST_ROADMAP,
    autonomyControlState: control,
  });
  assert.equal(executingDelete.status, 409);
  assert.equal((await executingDelete.json()).code, 'AUTONOMY_MISSION_NOT_SAFE_TO_CANCEL');
  assert.equal((await f.repository.get(created.id)).status, 'PLANNING');

  const paused = await maybeHandleAutonomyApi(request(), f.env, {
    repository: f.repository,
    roadmap: TEST_ROADMAP,
    autonomyControlState: { control: { paused: true, max_autonomy: false, owner_stopped: true } },
  });
  assert.equal(paused.status, 409);
  assert.equal((await paused.json()).code, 'AUTONOMY_MISSION_NOT_SAFE_TO_SKIP');
  assert.equal((await f.repository.get(created.id)).status, 'PLANNING');
});

test('owner can persist and replace a pending MAX2 plan stop without claiming it has stopped', async () => {
  const f = fixture();
  const created = await f.repository.create({
    id:'pending-max2-owner-action', requested_by:'mel-autonomy', goal:'fixture',
    optional_context:{roadmap_id:'TEST-API-01'},
  });
  const receipt = {schema:'mel.max2.local-receipt/v1',nodeId:'max2-plan-1',commandId:'command-1',
    deviceId:'pc-1',sessionId:'session-1',planDigest:'a'.repeat(64)};
  await f.repository.update(created.id, {status:'TEACHER_APPROVED',result_json:{
    teacher_bridge:{status:'ANSWERED'},work_dag:{job_id:created.id,status:'RUNNING',
      max2_execution_policy:'LOCAL_ONLY',nodes:[{id:'max2-plan-1',status:'RUNNING'}]},
    max2_local_journal:[receipt],
  }}, {expected:created});
  const request = action => maybeHandleAutonomyApi(new Request(`http://mel/api/gen2/autonomy/${action}`, {
    method:'POST',headers:{authorization:authHeader()},
  }), f.env, {repository:f.repository,roadmap:TEST_ROADMAP,
    autonomyControlState:{control:{paused:true,max_autonomy:false,owner_stopped:true}}});
  const first = await request('next-mission');
  assert.equal(first.status,202);
  const body = await first.json();
  assert.equal(body.tick.status,'MISSION_STOP_REQUESTED');
  assert.match(body.state.core_messages.find(message=>message.key.startsWith('owner-action-')).text,/confirmation.*nécessaire/);
  const pending = await f.repository.get(created.id);
  assert.equal(pending.status,'TEACHER_APPROVED');
  assert.equal(pending.result_json.max2_owner_action_request.action,'skip');
  assert.deepEqual(pending.result_json.max2_local_journal,[receipt]);
  assert.equal((await request('next-mission')).status,202);
  assert.equal((await f.repository.get(created.id)).updated_at,pending.updated_at);
  assert.equal((await request('delete-mission')).status,202);
  assert.equal((await f.repository.get(created.id)).result_json.max2_owner_action_request.action,'cancel');
  assert.equal(f.aiCalls.length,0);
});

test('MAX2 launch projection reports retirement without exposing an enabled runtime',async()=>{
 const f=fixture(),env={...f.env,MEL_AUTONOMY_ENGINE:'MAX2_ONLY',MEL_MAX2_RETIRED:'true',
  MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true'};
 const response=await maybeHandleAutonomyApi(new Request('http://mel/api/gen2/autonomy/state?view=launch',
  {headers:{authorization:authHeader()}}),env,{repository:f.repository,autonomyControlState:{control:null}});
 assert.equal(response.status,200);
 const body=await response.json();
 assert.equal(body.runtime_configuration.engine,'MAX2_RETIRED');
 assert.equal(body.runtime_configuration.disabled_reason,'MAX2_RETIRED');
 assert.equal(body.runtime_configuration.runtime_enabled,false);
 assert.equal(body.runtime_configuration.local_runtime_enabled,false);
});

test('a busy runtime lease does not lose a pending owner stop request in D1', async t => {
  const {sqliteD1}=await import('./helpers/sqlite-d1.mjs');
  const {tryAcquireAutonomyRuntimeLease}=await import('../src/evolution/autonomy-runtime-lease.js');
  const db=sqliteD1();
  t.after(()=>db.close());
  const f=fixture();
  f.env.DB=db;
  f.repository=new D1DevJobRepository(db);
  const job=await f.repository.create({id:'busy-max2-plan',requested_by:'mel-autonomy',goal:'fixture',
    optional_context:{roadmap_id:'TEST-API-01'}});
  await f.repository.update(job.id,{status:'TEACHER_APPROVED',result_json:{
    teacher_bridge:{status:'ANSWERED'},work_dag:{job_id:job.id,status:'RUNNING',
      max2_execution_policy:'LOCAL_ONLY',nodes:[{id:'max2-plan-1',status:'RUNNING'}]},
    max2_local_journal:[{schema:'mel.max2.local-receipt/v1',nodeId:'max2-plan-1',commandId:'command-1',
      deviceId:'pc-1',sessionId:'session-1',planDigest:'a'.repeat(64)}],
  }},{expected:job});
  assert.equal((await tryAcquireAutonomyRuntimeLease({db,owner:'busy'})).acquired,true);
  const response=await maybeHandleAutonomyApi(new Request('http://mel/api/gen2/autonomy/next-mission',{
    method:'POST',headers:{authorization:authHeader()},
  }),f.env,{repository:f.repository,roadmap:TEST_ROADMAP});
  assert.equal(response.status,202);
  const saved=await f.repository.get(job.id);
  assert.equal(saved.status,'TEACHER_APPROVED');
  assert.equal(saved.result_json.max2_owner_action_request.action,'skip');
});

for (const [action, expectedStatus, marker] of [
  ['delete-mission', 'CANCELLED', 'autonomy_owner_cancel'],
  ['next-mission', 'QUEUED', 'autonomy_owner_skip'],
]) test(`owner can ${action} an inactive mission while paused without starting another`, async () => {
  const f = fixture();
  const job = await f.repository.create({
    id: 'paused-mission', requested_by: 'mel-autonomy', goal: 'fixture',
    optional_context: { roadmap_id: 'TEST-API-01' },
  });
  await f.repository.update(job.id, {
    status: 'TEACHER_APPROVED', result_json: { preserved_receipt: 'fixture', teacher_bridge: { status: 'ANSWERED' } },
  }, { expected: job });
  const autonomyControlState = { control: { paused: true, max_autonomy: false, owner_stopped: true } };
  const response = await maybeHandleAutonomyApi(
    new Request(`http://mel/api/gen2/autonomy/${action}`, {
      method: 'POST', headers: { authorization: authHeader() },
    }), f.env, { repository: f.repository, roadmap: TEST_ROADMAP, autonomyControlState },
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  const saved = await f.repository.get(job.id);
  assert.equal(saved.status, expectedStatus);
  assert.ok(saved.result_json[marker]);
  assert.equal(saved.result_json.preserved_receipt, 'fixture');
  assert.equal(body.tick.next_job_id, null);
  assert.equal((await f.repository.list()).length, 1);
  assert.equal(autonomyControlState.control.paused, true);
  assert.equal(f.aiCalls.length, 0);
});

test('owner cancellation while stopped persists in D1 without clearing the stop', async t => {
  const { sqliteD1 } = await import('./helpers/sqlite-d1.mjs');
  const { setAutonomyControl, getAutonomyControl } = await import('../src/evolution/autonomy-control.js');
  const db = sqliteD1();
  t.after(() => db.close());
  const f = fixture();
  f.env.DB = db;
  f.repository = new D1DevJobRepository(db);
  const job = await f.repository.create({
    id: 'paused-d1-mission', requested_by: 'mel-autonomy', goal: 'fixture',
    optional_context: { roadmap_id: 'TEST-API-01' },
  });
  await f.repository.update(job.id, {
    status: 'TEACHER_APPROVED', result_json: { teacher_bridge: { status: 'ANSWERED' } },
  }, { expected: job });
  await setAutonomyControl(db, { paused: true, max_autonomy: false, source: 'owner-ui', reason: 'owner-stop' });
  const response = await maybeHandleAutonomyApi(
    new Request('http://mel/api/gen2/autonomy/delete-mission', {
      method: 'POST', headers: { authorization: authHeader() },
    }), f.env, { repository: f.repository, roadmap: TEST_ROADMAP },
  );
  assert.equal(response.status, 200);
  assert.equal((await f.repository.get(job.id)).status, 'CANCELLED');
  assert.equal((await getAutonomyControl(db)).paused, true);
  assert.equal((await f.repository.list()).length, 1);
});

test('owner mission actions preserve MAX2 receipts instead of requeueing or cancelling local work', async () => {
  for (const result of [
    { work_dag: { max2_authority: { executionPolicy: 'LOCAL_ONLY' } } },
    { max2_local_journal: [{ commandId: 'local-command' }] },
    { max2_local_journal: { damaged: true } },
  ]) {
    for (const [path, code] of [
      ['next-mission', 'AUTONOMY_MISSION_NOT_SAFE_TO_SKIP'],
      ['delete-mission', 'AUTONOMY_MISSION_NOT_SAFE_TO_CANCEL'],
    ]) {
      const f = fixture();
      const created = await f.repository.create({
        id: 'autonomy-owner-receipt',
        requested_by: 'mel-autonomy',
        goal: 'Private mission goal',
        optional_context: { roadmap_id: 'TEST-API-01' },
      });
      const current = await f.repository.update(created.id, {
        status: 'TEACHER_APPROVED',
        result_json: { teacher_bridge: { status: 'ANSWERED' }, ...result },
      }, { expected: created });
      const response = await maybeHandleAutonomyApi(new Request(`http://mel/api/gen2/autonomy/${path}`, {
        method: 'POST', headers: { authorization: authHeader() },
      }), f.env, {
        repository: f.repository,
        roadmap: TEST_ROADMAP,
        autonomyControlState: { control: { paused: false, max_autonomy: true, owner_stopped: false } },
      });
      assert.equal(response.status, 409);
      assert.equal((await response.json()).code, code);
      assert.deepEqual(await f.repository.get(created.id), current);
      assert.equal((await f.repository.list()).length, 1);
      assert.equal(f.aiCalls.length, 0);
    }
  }
});

test('MAX activation reports an already active control without starting another cycle', async () => {
  const f = fixture();
  let detached = 0;
  const response = await maybeHandleAutonomyApi(
    new Request('http://mel/api/gen2/autonomy/max', {
      method: 'POST',
      headers: { authorization: authHeader(), 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    }),
    f.env,
    {
      repository: f.repository,
      fetchImpl: async () => { detached += 1; return new Response(null, { status: 204 }); },
      roadmap: TEST_ROADMAP,
      autonomyControlState: { control: { paused: false, max_autonomy: true, owner_override: true, status: 'MAX_AUTONOMY', source: 'test' } },
      waitUntil: (work) => { detached += 1; return work; },
    },
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.already_active, true);
  assert.equal(body.control.max_autonomy, true);
  assert.equal(body.tick.status, 'ALREADY_ACTIVE');
  assert.equal(detached, 0);
});

test('stopping MAX persists the off state and does not run a cycle', async () => {
  const f = fixture();
  const memory = { control: null };
  const response = await maybeHandleAutonomyApi(
    new Request('http://mel/api/gen2/autonomy/max', {
      method: 'POST',
      headers: { authorization: authHeader(), 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    }),
    f.env,
    { repository: f.repository, fetchImpl: f.fetchImpl, roadmap: TEST_ROADMAP, autonomyControlState: memory },
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.persisted, true);
  assert.equal(body.control.max_autonomy, false);
  assert.equal(body.control.paused, true, 'STOP must suspend the runtime, not only MAX mode');
  assert.equal(body.control.status, 'PAUSED');
  assert.equal(body.control.reason, 'owner-stop');
  assert.equal(body.tick.status, 'NOT_STARTED');
  assert.equal(memory.control.max_autonomy, false);
  assert.equal(memory.control.paused, true);
  const { runAutonomyRuntimeTick } = await import('../src/evolution/autonomy-runtime.js');
  const tick = await runAutonomyRuntimeTick({}, { autonomyControlState: memory });
  assert.equal(tick.status, 'PAUSED');
  assert.equal(tick.advanced, false);
});

test('owner MAX STOP persists a runtime PAUSE across D1 reload and blocks future ticks', async () => {
  const { sqliteD1 } = await import('./helpers/sqlite-d1.mjs');
  const { getAutonomyControl, setOwnerMaxAutonomy, isOwnerAutonomyStop, shouldRestoreOwnerMax } =
    await import('../src/evolution/autonomy-control.js');
  const { runAutonomyRuntimeTick } = await import('../src/evolution/autonomy-runtime.js');
  const db = sqliteD1();
  try {
    const enabled = await setOwnerMaxAutonomy(db, {
      enabled: true, paused: false, source: 'owner-ui-launch-gate', reason: 'owner-max-autonomy',
    });
    assert.equal(enabled.status, 'MAX_AUTONOMY');
    const stopped = await setOwnerMaxAutonomy(db, {
      enabled: false, paused: true, source: 'owner-ui', reason: 'owner-stop',
    });
    assert.equal(stopped.status, 'PAUSED');
    assert.equal(stopped.paused, true);
    assert.equal(stopped.max_autonomy, false);
    assert.equal(stopped.max_remembered, false);
    assert.equal(stopped.owner_control_version, stopped.updated_at);
    const persisted = await getAutonomyControl(db);
    assert.equal(persisted.paused, true);
    assert.equal(persisted.reason, 'owner-stop');
    assert.equal(isOwnerAutonomyStop(persisted), true);
    assert.equal(shouldRestoreOwnerMax(persisted), false, 'a technical heartbeat must not undo owner STOP');
    const tick = await runAutonomyRuntimeTick({ DB: db });
    assert.equal(tick.status, 'PAUSED');
    assert.equal(tick.advanced, false);
    assert.equal((await getAutonomyControl(db)).paused, true);
  } finally {
    db.close();
  }
});

test('release binder cannot override a persisted owner STOP or restore MAX', async () => {
  const { sqliteD1 } = await import('./helpers/sqlite-d1.mjs');
  const { getAutonomyControl, setOwnerMaxAutonomy, setAutonomyControl, shouldRestoreOwnerMax } =
    await import('../src/evolution/autonomy-control.js');
  const db = sqliteD1();
  try {
    await setOwnerMaxAutonomy(db, { enabled: true, paused: false, source: 'owner-ui', reason: 'owner-max-autonomy' });
    const stop = await setOwnerMaxAutonomy(db, { enabled: false, paused: true, source: 'owner-ui', reason: 'owner-stop' });
    const release = await setAutonomyControl(db, {
      paused: true, max_autonomy: false, source: 'release-predeploy-binder', reason: 'predeploy-release-safety',
      expected_updated_at: stop.updated_at,
    });
    assert.equal(release.paused, true);
    assert.equal(release.source, 'owner-ui');
    assert.equal(release.reason, 'owner-stop');
    assert.equal(release.owner_control_version, stop.owner_control_version);
    const persisted = await getAutonomyControl(db);
    assert.equal(persisted.paused, true);
    assert.equal(persisted.max_remembered, false);
    assert.equal(shouldRestoreOwnerMax(persisted), false);
    await assert.rejects(
      setAutonomyControl(db, {
        paused: false, max_autonomy: true, source: 'release-launch-bootstrap',
        expected_updated_at: stop.updated_at,
      }),
      error => error?.code === 'AUTONOMY_CONTROL_CHANGED',
      'a stale release must not overwrite the owner stop',
    );
  } finally {
    db.close();
  }
});

test('owner STOP during MAX or resume preparation wins and no runtime dispatch is scheduled', async () => {
  const {sqliteD1}=await import('./helpers/sqlite-d1.mjs');
  const {getAutonomyControl,setOwnerMaxAutonomy}=await import('../src/evolution/autonomy-control.js');
  for(const path of ['max','resume']) for(const existing of [false,true]) {
    const DB=sqliteD1();
    try {
      const f=fixture(),env={...f.env,DB};
      if(existing) await setOwnerMaxAutonomy(DB,{enabled:false,paused:true,source:'owner-ui',reason:'previous-stop'});
      let detached=0,stopped=null;
      const response=await maybeHandleAutonomyApi(new Request('http://mel/api/gen2/autonomy/'+path,{method:'POST',headers:{authorization:authHeader(),'content-type':'application/json'},body:JSON.stringify({enabled:true})}),env,{
        repository:new D1DevJobRepository(DB),roadmap:TEST_ROADMAP,waitUntil:()=>{detached++},
        prepareLaunch:async()=>{
          stopped=await setOwnerMaxAutonomy(DB,{enabled:false,paused:true,source:'owner-ui',reason:'owner-stop'});
          return {ok:true,readiness:{launch_ready:true,candidate_sha:'a'.repeat(40),evaluated_at:new Date().toISOString(),gate_digest:'b'.repeat(64)}};
        }
      });
      assert.equal(response.status,409);
      assert.equal((await response.json()).code,'AUTONOMY_CONTROL_CHANGED');
      const current=await getAutonomyControl(DB);
      assert.equal(current.updated_at,stopped.updated_at);
      assert.equal(current.paused,true);
      assert.equal(current.max_autonomy,false);
      assert.equal(detached,0);
    } finally {DB.close();}
  }
});

test('first explicit owner launch may atomically create an absent control row', async () => {
  const {sqliteD1}=await import('./helpers/sqlite-d1.mjs');
  const {getAutonomyControl,setOwnerMaxAutonomy}=await import('../src/evolution/autonomy-control.js');
  const DB=sqliteD1();
  try {
    assert.equal((await getAutonomyControl(DB)).updated_at,null);
    const started=await setOwnerMaxAutonomy(DB,{enabled:true,paused:false,source:'owner-ui-launch-gate',expected_updated_at:null});
    assert.equal(started.max_autonomy,true);
    assert.equal((await getAutonomyControl(DB)).updated_at,started.updated_at);
    await assert.rejects(setOwnerMaxAutonomy(DB,{enabled:true,paused:false,source:'owner-ui-launch-gate',expected_updated_at:null}),e=>e?.code==='AUTONOMY_CONTROL_CHANGED');
  } finally {DB.close();}
});


test('MAX2 pilot selection remains authenticated and deployment-disabled by default',async()=>{
 const f=fixture();
 const body=JSON.stringify({enabled:true,max2_cutover:{schema:'mel.max2.cutover-request/v1',confirm:true}});
 const request=authorization=>new Request('http://mel/api/gen2/autonomy/max',{method:'POST',
  headers:{'content-type':'application/json',...(authorization?{authorization}:{})},body});
 const options={repository:f.repository,autonomyControlState:{control:null},prepareLaunch:async()=>{throw Error('must not launch');}};
 assert.equal((await maybeHandleAutonomyApi(request(),f.env,options)).status,401);
 const blocked=await maybeHandleAutonomyApi(request(authHeader()),f.env,options);
 assert.equal(blocked.status,409);
 assert.equal((await blocked.json()).code,'MAX2_CUTOVER_DISABLED');
 assert.equal(options.autonomyControlState.control,null);
 assert.equal(f.aiCalls.length,0);
});

test('MAX2_ONLY rejects disabled MAX and resume before preparation, but permits owner STOP',async()=>{
 for(const flags of [{},{MEL_MAX2_RUNTIME_ENABLED:'true'}]){
  const f=fixture(),env={...f.env,MEL_AUTONOMY_ENGINE:'MAX2_ONLY',...flags};
  const memory={control:null};let calls=0;
  const opts={repository:f.repository,roadmap:TEST_ROADMAP,autonomyControlState:memory,
   prepareLaunch:async()=>{calls++;throw Error('must not launch');},waitUntil:()=>{calls++;}};
  const request=(path,body)=>new Request('http://mel/api/gen2/autonomy/'+path,{method:'POST',
    headers:{authorization:authHeader(),'content-type':'application/json'},body:JSON.stringify(body)});
  const expected=flags.MEL_MAX2_RUNTIME_ENABLED?'MAX2_LOCAL_RUNTIME_DISABLED':'MAX2_RUNTIME_DISABLED';
  for(const path of ['max','resume']){
    const r=await maybeHandleAutonomyApi(request(path,{enabled:true}),env,opts);
    assert.equal(r.status,409);assert.equal((await r.json()).code,expected);
    assert.equal(memory.control,null);
  }
  assert.equal(calls,0);assert.equal(f.aiCalls.length,0);
  const stopped=await maybeHandleAutonomyApi(request('max',{enabled:false}),env,opts);
  assert.equal(stopped.status,200);assert.equal((await stopped.json()).control.paused,true);
  assert.equal(calls,0);
 }
});

test('retired production rejects MAX2 restart and mission admission but preserves owner STOP',async()=>{
 const f=fixture(),env={...f.env,MEL_AUTONOMY_ENGINE:'MAX2_ONLY',MEL_MAX2_RETIRED:'true',
  MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true'};
 let preparations=0;
 const options={repository:f.repository,roadmap:TEST_ROADMAP,autonomyControlState:{control:null},
  prepareLaunch:async()=>{preparations++;throw Error('retired MAX2 must not prepare a launch');}};
 const request=(path,body)=>new Request('http://mel/api/gen2/autonomy/'+path,{method:'POST',
  headers:{authorization:authHeader(),'content-type':'application/json'},body:JSON.stringify(body)});
 const launch=await maybeHandleAutonomyApi(request('max',{enabled:true}),env,options);
 assert.equal(launch.status,409);
 assert.equal((await launch.json()).code,'MAX2_RETIRED');
 const next=await maybeHandleAutonomyApi(request('next-mission',{}),env,options);
 assert.equal(next.status,409);
 assert.equal((await next.json()).code,'MAX2_RETIRED');
 assert.equal(preparations,0);
 const stop=await maybeHandleAutonomyApi(request('max',{enabled:false}),env,options);
 assert.equal(stop.status,200);
 assert.equal((await stop.json()).control.paused,true);
});
test('MAX2_ONLY rejects an explicit metered cutover even with both flags enabled',async()=>{
 const f=fixture();let calls=0;
 const env={...f.env,MEL_AUTONOMY_ENGINE:'MAX2_ONLY',MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true'};
 const options={repository:f.repository,autonomyControlState:{control:null},prepareLaunch:async()=>{calls++;throw Error('must not launch');}};
 const r=await maybeHandleAutonomyApi(new Request('http://mel/api/gen2/autonomy/max',{method:'POST',
   headers:{authorization:authHeader(),'content-type':'application/json'},
   body:JSON.stringify({enabled:true,max2_cutover:{executionPolicy:'METERED_CLOUD'}})}),env,options);
 assert.equal(r.status,409);assert.equal((await r.json()).code,'MAX2_LOCAL_ONLY_REQUIRED');
 assert.equal(options.autonomyControlState.control,null);assert.equal(calls,0);
});

test('lightweight MAX2 launch state requires owner auth and does not enumerate jobs or run admission', async () => {
  const f=fixture();
  const env={...f.env,MEL_AUTONOMY_ENGINE:'MAX2_ONLY',MEL_DEPLOYED_GIT_SHA:CANDIDATE_HEAD_SHA,
    MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true'};
  const url='http://mel/api/gen2/autonomy/state?view=launch';
  const options={repository:new Proxy({}, {get(){throw Error('must not enumerate jobs');}}),
    fetchImpl:async()=>{throw Error('must not fetch or invoke');},prepareLaunch:async()=>{throw Error('must not prepare launch');}};
  const denied=await maybeHandleAutonomyApi(new Request(url),env,options);
  assert.equal(denied.status,401);
  const response=await maybeHandleAutonomyApi(new Request(url,{headers:{authorization:authHeader()}}),env,options);
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const body=await response.json();
  assert.deepEqual(Object.keys(body).sort(),['control','ok','runtime_configuration']);
  assert.equal(body.ok,true);
  assert.ok(body.control);
  assert.equal(body.runtime_configuration.engine,'MAX2_ONLY');
  assert.equal(body.runtime_configuration.disabled_reason,null);
  assert.equal(body.runtime_configuration.local_execution_proven,false);
  assert.equal(f.aiCalls.length,0);
});

test('authenticated state observes MAX2 configuration without starting a cycle', async () => {
  for (const [flags, reason] of [[{},'MAX2_RUNTIME_DISABLED'],[{MEL_MAX2_RUNTIME_ENABLED:'true'},'MAX2_LOCAL_RUNTIME_DISABLED'],[{MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true'},null]]) {
    const f=fixture();
    const env={...f.env,MEL_AUTONOMY_ENGINE:'MAX2_ONLY',MEL_DEPLOYED_GIT_SHA:CANDIDATE_HEAD_SHA,...flags};
    const response=await maybeHandleAutonomyApi(new Request('http://mel/api/gen2/autonomy/state',{headers:{authorization:authHeader()}}),env,{repository:f.repository,roadmap:TEST_ROADMAP});
    assert.equal(response.status,200);
    const state=await response.json();
    const d=state.runtime_configuration;
    if(reason)assert.equal(state.max2_local_admission,null);
    else {
      assert.equal(state.max2_local_admission.local_readiness,'WAIT');
      assert.equal(state.max2_local_admission.reason,'MAX2_LOCAL_CANONICAL_DB_REQUIRED');
      assert.equal(state.max2_local_admission.provider_invocation_attempted,false);
      assert.equal(state.max2_local_admission.activation_authorized,false);
      assert.equal(state.max2_local_admission.production_readiness,false);
      assert.equal(Object.hasOwn(state.max2_local_admission,'device_id'),false);
    }
    assert.equal(d.engine,'MAX2_ONLY');
    assert.equal(d.runtime_enabled,flags.MEL_MAX2_RUNTIME_ENABLED==='true');
    assert.equal(d.local_runtime_enabled,flags.MEL_MAX2_LOCAL_RUNTIME_ENABLED==='true');
    assert.equal(d.disabled_reason,reason);
    assert.equal(d.deployed_sha,CANDIDATE_HEAD_SHA);
    assert.equal(d.local_execution_proven,false);
    assert.equal(f.aiCalls.length,0);
  }
});

test('generic MAX status preserves a disabled-runtime veto without exposing retired controls',async()=>{
  const {readFileSync}=await import('node:fs');
  const {runInNewContext}=await import('node:vm');
  const src=readFileSync(new URL('../src/pages/full-interface-v2.js',import.meta.url),'utf8');
  const start=src.indexOf('let autonomyControl={paused:true,max_autonomy:false');
  const end=src.indexOf('let autonomyRefreshFlight=null;',start);
  assert.ok(start>=0&&end>start);
  const elements=new Map();
  const qs=id=>{if(!elements.has(id))elements.set(id,{classList:{toggle(){}}});return elements.get(id)};
  const {maxLaunchPresentation}=await import('../src/pages/max-launch-presentation.js');
  const ctx={qs,document:{querySelector:qs},isReleaseAutonomyPause:()=>false,maxLaunchPresentation};
  const paint=runInNewContext(src.slice(start,end)+'\n({renderAutonomy,runtimeConfigurationText})',ctx);
  const control={paused:false,max_autonomy:true,max2_one_click_intent:{schema:'test'}};
  const runtime={engine:'MAX2_ONLY',runtime_enabled:false,local_runtime_enabled:false,disabled_reason:'MAX2_RUNTIME_DISABLED',deployed_sha:'a'.repeat(40),launch_approved_sha:'b'.repeat(40),sha_match:false};
  paint.renderAutonomy({control,runtime_configuration:runtime,progress_watchdog:{status:'ADVANCING'}});
  assert.equal(qs('#autonomyBadge').textContent,'MAX BLOQUÉ');
  assert.doesNotMatch(src,/max2MandateDialog/);
  assert.equal(qs('#melFullMax').disabled,true);
  assert.equal(qs('#mobileMax').disabled,true);
  assert.doesNotMatch([...elements.values()].map(element=>element.textContent||'').join(' '),/MAX2|MAX3/);
  paint.renderAutonomy(control);
  assert.equal(qs('#autonomyBadge').textContent,'MAX BLOQUÉ');
  assert.match(qs('#autonomyMode').textContent,/Dernier veto moteur.*état actuel non confirmé/);
  assert.equal(qs('#melFullCycle').disabled,true);
  assert.equal(qs('#mobileStartCycle').disabled,true);
  assert.equal(qs('#melFullMax').disabled,true);
  assert.equal(qs('#mobileMax').disabled,true);
  const note=paint.runtimeConfigurationText(runtime);
  assert.match(note,/SHA distincts/);
  assert.match(note,/moteur indisponible/);
  assert.match(note,/sans preuve de travail local/);
  assert.doesNotMatch(note,/MAX2|MAX3/);
  paint.renderAutonomy({control});
  assert.equal(qs('#autonomyBadge').textContent,'MAX ARMÉ');
  paint.renderAutonomy({control,runtime_configuration:{engine:'MAX2_RETIRED',disabled_reason:'MAX2_RETIRED'}});
  assert.equal(qs('#autonomyBadge').textContent,'MAX BLOQUÉ');
  assert.doesNotMatch([...elements.values()].map(element=>element.textContent||'').join(' '),/MAX2|MAX3/);
});

test('authenticated MAX2 initial cutover draft uses only exact local evidence and never writes or invokes',async()=>{
 const sha='a'.repeat(40),candidate='b'.repeat(40),digest='c'.repeat(64),at=Date.now()-100;
 const f=fixture();
 const control={paused:false,max_autonomy:true,owner_control_version:1,launch_approved_sha:sha,
  launch_gate_digest:digest,updated_at:at};
 const request={type:'MEL_TEACHER_REVIEW_REQUEST',request_id:'teacher-1',target_sha:candidate,
  candidate:{branch:CANDIDATE_BRANCH,sha:candidate},provenance:{job_id:MAX2_CANONICAL_JOB_ID},
  spec:{execution_policy:'LOCAL_ONLY',code_generation_allowed:false},council:{status:'DEGRADED',development_allowed:false}};
 const job={id:MAX2_CANONICAL_JOB_ID,status:'TEACHER_APPROVED',requested_by:'mel-autonomy',updated_at:at,
  plan_json:JSON.stringify({max2_execution_policy:'LOCAL_ONLY',preflight:{execution_policy:'LOCAL_ONLY',
   provider_invocation_attempted:false,cloud_fallback_allowed:false,council:{degraded:true,development_allowed:false}}}),
  result_json:JSON.stringify({teacher_bridge:{status:'ANSWERED',request,evidence:{execution_policy:'LOCAL_ONLY',candidate_sha:candidate},
   review:{request_id:'teacher-1',target_sha:candidate,verdict:'APPROVE_PLAN',development_allowed:true}}})};
 const metadata={remote_access_enabled:true,local_compute_enabled:true,local_compute_profile:'light',
  local_only_ollama_contract:'v1',local_only_model_digest_contract:'v1',engine_version:'1.5.45',max2_observed_cpu_guard_contract:'v1',engine_heartbeat_at:at,
  local_compute_telemetry:{observed_at:at,cpu_percent:10,free_ram_mb:8192,on_battery:false,user_busy:false,gpu_available:false,active_jobs:0}};
 const device=()=>({id:'pc',platform:'windows',halted:0,last_seen_at:at,metadata:JSON.stringify(metadata)});
 const queries=[];
 const DB={prepare(sql){
  queries.push(sql);assert.match(sql,/^SELECT /i);assert.doesNotMatch(sql,/mel_ai_neuron|computer_commands/);
  const row=()=>sql.includes('dev_bridge_state')?{status:'RUNNING',last_seen:at,metadata_json:JSON.stringify(control)}:
    sql.includes('dev_jobs')?job:device();
  return {all:async()=>({results:[row()]}),bind:()=>({first:async()=>row()})};
 }};
 const env={...f.env,DB,MEL_AUTONOMY_ENGINE:'MAX2_ONLY',MEL_MAX2_RUNTIME_ENABLED:'true',
  MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true',MEL_DEPLOYED_GIT_SHA:sha};
 const forbidden=()=>assert.fail('read-only draft cannot launch or invoke');
 const opts={prepareLaunch:forbidden,waitUntil:forbidden,fetchImpl:forbidden};
 const read=(id=MAX2_CANONICAL_JOB_ID,auth=true)=>maybeHandleAutonomyApi(new Request('http://mel/api/gen2/autonomy/max?job_id='+encodeURIComponent(id),
  {headers:auth?{authorization:authHeader()}: {}}),env,opts);
 assert.equal((await read(MAX2_CANONICAL_JOB_ID,false)).status,401);assert.equal(queries.length,0);
 assert.equal((await read('bad id')).status,400);assert.equal(queries.length,0);
 const wrongGet=await read('mel-autonomy-roadmap-proof-mel-mem-07-e1796999434456-11');
 assert.equal(wrongGet.status,409);
 assert.equal((await wrongGet.json()).code,'MAX2_CANONICAL_JOB_MISMATCH');
 assert.equal(queries.length,0,'a different roadmap job must be refused before D1 lookup');
 let response=await read(),body=await response.json();
 assert.equal(response.status,200,JSON.stringify(body));assert.equal(body.code,'MAX2_INITIAL_CUTOVER_DRAFT');
 assert.equal(body.draft.confirm,false);assert.equal(body.draft.jobId,MAX2_CANONICAL_JOB_ID);assert.equal(body.draft.candidateSha,candidate);
 assert.equal(body.draft.workerSha,sha);assert.equal(body.draft.teacherRequestId,'teacher-1');assert.equal(body.device_id,'pc');
 assert.equal(body.activation_authorized,false);assert.equal(body.provider_invocation_attempted,false);
 assert.equal(Object.hasOwn(body.draft,'safetyReviewDigest'),false);assert.equal(Object.hasOwn(body.draft,'modelSpecs'),false);
 const {normalizeMax2CutoverRequest}=await import('../src/evolution/max2-owner-cutover.js');
 assert.equal(normalizeMax2CutoverRequest(body.draft),null);
 metadata.local_compute_telemetry.cpu_percent=15;
 body=await (await read()).json();assert.equal(body.code,'LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE');assert.equal(body.reason_detail,'CPU_AT_OR_ABOVE_TARGET');
 metadata.local_compute_telemetry.cpu_percent=10;
 job.status='WAITING_TEACHER';body=await (await read()).json();assert.equal(body.code,'MAX2_LOCAL_TEACHER_REVIEW_REQUIRED');
 job.status='TEACHER_APPROVED';control.paused=true;body=await (await read()).json();assert.equal(body.code,'MAX2_OWNER_LAUNCH_REQUIRED');
 // A UI-reviewed version cannot be reused after a later owner change.
 control.paused=false;
 const specs=[1,2,3].map(n=>({model:'model:'+n,modelDigest:String(n).repeat(64),deviceId:'pc',outputLimit:256}));
 const cutover={schema:'mel.max2.cutover-request/v1',confirm:true,jobId:MAX2_CANONICAL_JOB_ID,candidateSha:candidate,workerSha:sha,
  teacherRequestId:'teacher-1',safetyReviewDigest:digest,executionPolicy:'LOCAL_ONLY',localPublication:false,
  modelSpecs:specs.slice(0,2),implementationSpec:specs[2],ttlMinutes:20};
 const post=(version,grant=cutover)=>maybeHandleAutonomyApi(new Request('http://mel/api/gen2/autonomy/max',{
  method:'POST',headers:{authorization:authHeader(),'content-type':'application/json'},
  body:JSON.stringify({enabled:true,max2_reviewed_owner_control_version:version,max2_cutover:grant})}),env,opts);
 const beforeWrongPost=queries.length;
 body=await(await post(1,{...cutover,jobId:'mel-autonomy-roadmap-proof-mel-mem-07-e1796999434456-11'})).json();
 assert.equal(body.code,'MAX2_CANONICAL_JOB_MISMATCH');
 assert.equal(queries.length,beforeWrongPost,'a non-canonical POST must be refused before D1 lookup');
 for(const invalidJobId of [null,14,{},[], ' '+MAX2_CANONICAL_JOB_ID, MAX2_CANONICAL_JOB_ID+' ']){
  const invalid=await post(1,{...cutover,jobId:invalidJobId});
  assert.equal(invalid.status,409,'invalid canonical job identity must fail closed');
  assert.equal((await invalid.json()).code,'MAX2_CANONICAL_JOB_MISMATCH');
  assert.equal(queries.length,beforeWrongPost,'invalid canonical job identity must be refused before D1 lookup');
 }
 body=await(await post(2)).json();assert.equal(body.code,'MAX2_REVIEW_CHANGED');
 body=await(await post(0)).json();assert.equal(body.code,'MAX2_REVIEW_BINDING_INVALID');
 metadata.local_compute_telemetry.cpu_percent=15;
 body=await(await post(1)).json();assert.equal(body.reason_detail,'CPU_AT_OR_ABOVE_TARGET');
 metadata.local_compute_telemetry.cpu_percent=10;
 body=await(await post(1,{...cutover,implementationSpec:{...specs[2],deviceId:'other-pc'}})).json();
 assert.equal(body.code,'MAX2_REVIEW_DEVICE_CHANGED');
 assert.equal(f.aiCalls.length,0);
});

test('retired MAX2 admission details are absent from the generic owner interface',async()=>{
 const {readFileSync}=await import('node:fs');
 const src=readFileSync(new URL('../src/pages/full-interface-v2.js',import.meta.url),'utf8');
 assert.doesNotMatch(src,/function max2LocalAdmissionText\(/);
 assert.doesNotMatch(src,/max2MandateDialog|LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE/);
  assert.match(src,/id="melFullMax"[^>]*disabled[^>]*>Lancer MAX/);
  assert.match(src,/expected_engine:'MAX3_ONLY'/);
});

test('one-click MAX2 launch must be owner authenticated and configured LOCAL_ONLY, never accepts a browser policy override',async()=>{
 const f=fixture(),base={...f.env,MEL_AUTONOMY_ENGINE:'MAX2_ONLY',MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true'};
 let launches=0;
 const options={repository:f.repository,roadmap:TEST_ROADMAP,prepareLaunch:async()=>{launches++;throw Error('must not launch');}};
 const send=(env,body,auth=true)=>maybeHandleAutonomyApi(new Request('http://mel/api/gen2/autonomy/max',{
  method:'POST',headers:{...(auth?{authorization:authHeader()}:{}),'content-type':'application/json'},
  body:JSON.stringify(body)}),env,options);
 const configured={...base,MEL_MAX2_ONE_CLICK_LOCAL_MODELS:JSON.stringify({deviceId:'pc',models:[
  {model:'local:1b',modelDigest:'a'.repeat(64)},{model:'coder:1b',modelDigest:'b'.repeat(64)}]})};
 assert.equal((await send(configured,{enabled:true,max2_one_click:true},false)).status,401);
 for(const [env,body] of [[base,{enabled:true,max2_one_click:true}],
  [configured,{enabled:false,max2_one_click:true}],[configured,{enabled:true,max2_one_click:{}}],
  [configured,{enabled:true,max2_one_click:true,max2_cutover:{}}]]){
  const res=await send(env,body);assert.equal(res.status,409);
  assert.equal((await res.json()).code,'MAX2_ONE_CLICK_POLICY_UNAVAILABLE');
 }
 assert.equal(launches,0);assert.equal(f.aiCalls.length,0);
});

test('one-click MAX2 rejects a stale or missing observed control before launch preparation',async()=>{
 const f=fixture(),env={...f.env,MEL_AUTONOMY_ENGINE:'MAX2_ONLY',MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true',
  MEL_MAX2_ONE_CLICK_LOCAL_MODELS:JSON.stringify({deviceId:'pc',models:[
   {model:'local:1b',modelDigest:'a'.repeat(64)},{model:'coder:1b',modelDigest:'b'.repeat(64)}]})};
 let launches=0;
 const options={repository:f.repository,roadmap:TEST_ROADMAP,autonomyControlState:{control:{
  paused:true,max_autonomy:false,owner_stopped:true,owner_control_version:43,updated_at:44,status:'PAUSED',source:'owner-ui'}},
  prepareLaunch:async()=>{launches++;throw Error('must not launch');}};
 for(const observed of [{},{max2_observed_control_version:42,max2_observed_control_revision:44},
  {max2_observed_control_version:43,max2_observed_control_revision:43}]){
  const res=await maybeHandleAutonomyApi(new Request('http://mel/api/gen2/autonomy/max',{
   method:'POST',headers:{authorization:authHeader(),'content-type':'application/json'},
   body:JSON.stringify({enabled:true,max2_one_click:true,...observed})}),env,options);
  assert.equal(res.status,409);assert.equal((await res.json()).code,'MAX2_LAUNCH_CONTROL_CHANGED');
 }
 assert.equal(launches,0);
});


test('isolated preview and production keep MAX2 disabled despite legacy enable flags', async () => {
  const config = JSON.parse(await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
  const preview = config.env.preview.vars;
  const production = config.vars;
  assert.equal(preview.MEL_RUNTIME_ENV, 'preview');
  assert.equal(preview.MEL_PREVIEW_ISOLATED, 'true');
  assert.equal(preview.MEL_AUTONOMY_ENGINE, 'MAX2_ONLY');
  assert.equal(preview.MEL_MAX2_RETIRED, 'true');
  assert.equal(preview.MEL_MAX2_RUNTIME_ENABLED, 'true');
  assert.equal(preview.MEL_MAX2_LOCAL_RUNTIME_ENABLED, 'true');
  assert.equal(max2OnlyDisabledReason(preview), 'MAX2_RETIRED');
  assert.equal(production.MEL_AUTONOMY_ENGINE, 'MAX3_ONLY');
  assert.equal(production.MAX3_ASSIGNMENT_ENABLED, 'false');
  const { max2LegacyExecutionRetired } = await import('../src/evolution/max2-retirement.js');
  assert.equal(max2LegacyExecutionRetired(production), true);
  assert.equal(production.MEL_MAX2_RETIRED, 'true');
  assert.equal(production.MEL_MAX2_RUNTIME_ENABLED, 'true');
  assert.equal(production.MEL_MAX2_LOCAL_RUNTIME_ENABLED, 'true');
  for (const engine of [undefined, null, 'MAX1', '', 'max2_only', 'MAX2_ONLY ']) {
    assert.equal(max2OnlyDisabledReason({ ...preview, MEL_MAX2_RETIRED: undefined, MEL_AUTONOMY_ENGINE: engine }),
      'MAX1_RETIRED_MAX2_CONFIGURATION_REQUIRED', `unexpected preview engine: ${JSON.stringify(engine)}`);
  }
  for (const value of [undefined, 'false', 'TRUE', ' true ']) {
    assert.equal(max2OnlyDisabledReason({ ...preview, MEL_MAX2_RETIRED: undefined, MEL_MAX2_RUNTIME_ENABLED: value }),
      'MAX2_RUNTIME_DISABLED');
    assert.equal(max2OnlyDisabledReason({ ...preview, MEL_MAX2_RETIRED: undefined, MEL_MAX2_LOCAL_RUNTIME_ENABLED: value }),
      'MAX2_LOCAL_RUNTIME_DISABLED');
  }
});

test('preview owner MAX grants only exact launch authority and never dispatches main',async()=>{
 const {sqliteD1}=await import('./helpers/sqlite-d1.mjs');
 const {setAutonomyControl,getAutonomyControl}=await import('../src/evolution/autonomy-control.js');
 for(const flags of [
  {MEL_RUNTIME_ENV:'preview',MEL_PREVIEW_ISOLATED:'true'},
  {MEL_RUNTIME_ENV:'preview'},{MEL_PREVIEW_ISOLATED:'true'}
 ]){
  const DB=sqliteD1();
  try{
   const f=fixture(),env={...f.env,...flags,DB,MEL_GITHUB_TOKEN:'fixture-token',
    MEL_AUTONOMY_ENGINE:'MAX2_ONLY',MEL_DEPLOYED_GIT_SHA:CANDIDATE_HEAD_SHA,
    MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true'};
   await setAutonomyControl(DB,{paused:true,max_autonomy:false,source:'owner-ui'});
   let detached=0,dispatch=0;
   const response=await maybeHandleAutonomyApi(new Request('http://mel/api/gen2/autonomy/owner-max',{
    method:'POST',headers:{authorization:authHeader(),'content-type':'application/json'},
    body:JSON.stringify({enabled:true})}),env,{
     repository:new D1DevJobRepository(DB),roadmap:TEST_ROADMAP,
     waitUntil:()=>{detached++},fetchImpl:async()=>{dispatch++;throw Error('preview must not dispatch');},
     prepareLaunch:async()=>({ok:true,readiness:{launch_ready:true,candidate_sha:CANDIDATE_HEAD_SHA,
      evaluated_at:new Date().toISOString(),gate_digest:'b'.repeat(64)}})
   });
   assert.equal(response.status,200);
   const payload=await response.json(),control=await getAutonomyControl(DB);
   assert.equal(control.paused,false);assert.equal(control.max_autonomy,true);
   assert.equal(control.launch_approved_sha,CANDIDATE_HEAD_SHA);
   assert.equal(control.max2_cutover??null,null);assert.equal(control.max2_one_click_intent??null,null);
   assert.deepEqual(payload.tick,{status:'SCHEDULED',via:'preview-manual-tick',detached:false});
   assert.equal(detached,0);assert.equal(dispatch,0);assert.equal(f.aiCalls.length,0);
  }finally{DB.close();}
 }
});

test('MAX3 selection does not reopen legacy MAX2 repair or signed owner launch routes',async()=>{
  const f=fixture(),env={...f.env,MEL_AUTONOMY_ENGINE:'MAX3_ONLY',MEL_MAX2_RETIRED:'false',
    MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true'};
  const options={repository:f.repository,roadmap:TEST_ROADMAP,autonomyControlState:{control:null},
    prepareLaunch:async()=>{throw Error('legacy launch forbidden');}};
  for(const path of ['max2-repair','owner-local-launch']){
    const response=await maybeHandleAutonomyApi(new Request('http://mel/api/gen2/autonomy/'+path,{method:'POST',
      headers:{authorization:authHeader(),'content-type':'application/json'},body:'{}'}),env,options);
    assert.equal(response.status,409);
    assert.equal((await response.json()).code,'MAX2_RETIRED');
  }
});

test('integrated MAX3 observation survives MAX2 retirement and preserves the visible STOP path', async () => {
  const { maxLaunchPresentation } = await import('../src/pages/max-launch-presentation.js');
  for (const assignment of ['false','true']) {
    const f=fixture();
    const env={...f.env,MEL_AUTONOMY_ENGINE:'MAX3_ONLY',MEL_MAX2_RETIRED:'true',MAX3_ASSIGNMENT_ENABLED:assignment,
      MEL_MAX2_RUNTIME_ENABLED:'false',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'false',MEL_DEPLOYED_GIT_SHA:CANDIDATE_HEAD_SHA};
    const options={repository:new Proxy({}, {get(){throw Error('must not enumerate jobs');}}),
      fetchImpl:async()=>{throw Error('must not fetch or invoke');},prepareLaunch:async()=>{throw Error('must not prepare launch');}};
    const url='http://mel/api/gen2/autonomy/state?view=launch';
    assert.equal((await maybeHandleAutonomyApi(new Request(url),env,options)).status,401);
    const response=await maybeHandleAutonomyApi(new Request(url,{headers:{authorization:authHeader()}}),env,options);
    assert.equal(response.status,200);
    const {runtime_configuration:runtime}=await response.json();
    assert.equal(runtime.engine,'MAX3_ONLY');
    assert.equal(runtime.runtime_enabled,assignment==='true');
    assert.equal(runtime.local_runtime_enabled,false);
    assert.equal(runtime.disabled_reason,assignment==='true'?null:'MAX3_ASSIGNMENT_DISABLED');
    assert.equal(runtime.local_execution_proven,false);
    const active=maxLaunchPresentation(runtime,{paused:false,max_autonomy:true});
    assert.deepEqual([active.active,active.disabled,active.label],[true,false,'Arrêter MAX']);
    const paused=maxLaunchPresentation(runtime,{paused:true,max_autonomy:false},true);
    assert.equal(paused.disabled,true);
    assert.equal(f.aiCalls.length,0);
  }
});

test('integrated MAX3 STOP survives disabled allocation and rejects a stale browser restart', async () => {
  const f=fixture();
  const memory={control:{paused:false,max_autonomy:true,owner_stopped:false,owner_control_version:7,updated_at:1200}};
  const env={...f.env,MEL_AUTONOMY_ENGINE:'MAX3_ONLY',MEL_MAX2_RETIRED:'true',MAX3_ASSIGNMENT_ENABLED:'false',
    MEL_MAX2_RUNTIME_ENABLED:'false',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'false'};
  const options={repository:f.repository,roadmap:TEST_ROADMAP,autonomyControlState:memory,
    prepareLaunch:async()=>{throw Error('must not prepare launch');},waitUntil:()=>{throw Error('must not schedule');}};
  const request=body=>new Request('http://mel/api/gen2/autonomy/max',{method:'POST',headers:{authorization:authHeader(),'content-type':'application/json'},body:JSON.stringify(body)});
  const stopped=await maybeHandleAutonomyApi(request({enabled:false,expected_engine:'MAX3_ONLY'}),env,options);
  assert.equal(stopped.status,200);
  const {control}=await stopped.json();
  assert.equal(control.paused,true);assert.equal(control.max_autonomy,false);assert.equal(control.owner_stopped,true);
  const stale=await maybeHandleAutonomyApi(request({enabled:true,expected_engine:'MAX3_ONLY',observed_owner_control_version:7,observed_control_revision:1200}),{...env,MAX3_ASSIGNMENT_ENABLED:'true'},options);
  assert.equal(stale.status,409);assert.equal((await stale.json()).code,'MAX3_LAUNCH_CONTROL_CHANGED');
  assert.equal(memory.control.owner_stopped,true);assert.equal(memory.control.max_autonomy,false);assert.equal(f.aiCalls.length,0);
});
