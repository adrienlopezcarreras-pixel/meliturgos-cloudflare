import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from '../helpers/sqlite-d1.mjs';
import { D1DevJobRepository } from '../../src/dev/d1-dev-job-repository.js';
import { flattenRoadmap } from '../../src/roadmap/master-roadmap.js';
import { roadmapCodeMissionContext, roadmapCodeMissionGoal } from '../../src/evolution/roadmap-code-missions.js';
import { maybeHandlePermissionBroker } from '../../src/security/permission-broker.js';
import { runAutonomyRuntimeTick } from '../../src/evolution/autonomy-runtime.js';
import { maybeHandleAutonomyApi } from '../../src/evolution/autonomy-api.js';

function request(path, body, authenticated = true) {
  return new Request(`https://mel.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json',
      ...(authenticated ? { authorization: `Basic ${btoa('owner:password')}` } : {}) },
    body: JSON.stringify(body),
  });
}

async function fixture(fn, { createJob = true } = {}) {
  const db = sqliteD1();
  try {
    const env = { DB: db, MELITURGOS_USER: 'owner', MELITURGOS_PASSWORD: 'password',
      MEL_AUTONOMY_ENGINE: 'MAX3_ONLY', MAX3_ASSIGNMENT_ENABLED: 'true',
      MEL_GITHUB_REPOSITORY: 'owner/repo', MEL_GITHUB_BRANCH: 'candidate/mel-clean-autonomy' };
    const repository = new D1DevJobRepository(db);
    await repository.init();
    await db.prepare(`INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json)
      VALUES('mel-autonomy-control',1,'MAX_AUTONOMY',?)`)
      .bind(JSON.stringify({ max_autonomy: true, paused: false, owner_control_version: 1 })).run();
    await db.prepare(`INSERT INTO computer_devices(id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at,metadata)
      VALUES('pc-1','hash','PC','windows','[]','[]',0,1,1,'{}')`).run();
    await maybeHandlePermissionBroker(new Request('https://mel.test/api/permissions/v1/devices', {
      headers: { authorization: `Basic ${btoa('owner:password')}` },
    }), env);
    await db.prepare(`INSERT INTO permission_device_bindings(device_id,owner_id,token_hash,created_at,revoked_at)
      VALUES('pc-1','owner','hash',1,NULL)`).run();
    const item = flattenRoadmap().find(row => row.id === 'MEL-LIFE-01');
    const context = { roadmap_id: item.id, ...roadmapCodeMissionContext(item),
      work_mode: item.mode, required_proof: item.required_proof, source: 'autonomy-supervisor' };
    const job = createJob ? await repository.create({ id: 'max3-assignment-test', requested_by: 'mel-autonomy',
      goal: roadmapCodeMissionGoal(item), optional_context: context }) : null;
    const authorize = (options = {}, authenticated = true) => maybeHandlePermissionBroker(
      request('/api/permissions/v1/max3/authorization',
        { action: 'authorize', confirm: true, roadmap_ids: [item.id], device_id: 'pc-1',
          repository: 'owner/repo', base_ref: 'candidate/mel-clean-autonomy', ...options }, authenticated), env);
    await fn({ db, env, repository, job, item, context, authorize });
  } finally { db.close(); }
}

test('one owner authorization allows MEL to assign a real roadmap contract and resume', () => fixture(async ({ db, env, repository, job, authorize }) => {
  assert.equal((await authorize({}, false)).status, 401);
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_AUTHORIZATION_REQUIRED');
  const response = await authorize();
  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  const first = await response.json();
  const tick = await runAutonomyRuntimeTick(env, { repository: new D1DevJobRepository(db) });
  assert.equal(tick.status, 'MAX3_ASSIGNED');
  assert.equal(tick.task.jobId, job.id);
  const replay = await (await authorize()).json();
  assert.equal(replay.authorization_id, first.authorization_id);
  assert.equal(replay.replayed, true);
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).advanced, false);
  const audit = await db.prepare("SELECT COUNT(*) AS n FROM permission_audit WHERE action='MAX3_JOB_ASSIGNED'").first();
  assert.equal(audit.n, 1);
  assert.equal((await runAutonomyRuntimeTick({ ...env, MEL_AUTONOMY_ENGINE: '' }, { repository })).status, 'MAX3_ASSIGNMENT_ACTIVE');
}));

test('MEL supervisor creates and assigns a scoped roadmap mission without another owner request', () => fixture(async ({ env, repository, item, authorize }) => {
  assert.equal((await authorize()).status, 200);
  const tick = await runAutonomyRuntimeTick(env, { repository });
  assert.equal(tick.status, 'MAX3_ASSIGNED', JSON.stringify(tick));
  assert.equal(tick.task.roadmapId, item.id);
  const job = await repository.get(tick.task.jobId);
  assert.equal(job.optional_context.source, 'autonomy-supervisor');
  assert.equal(job.status, 'MAX3_ASSIGNED');
}, { createJob: false }));

test('mission outside the durable roadmap scope is not assigned', () => fixture(async ({ env, repository, authorize }) => {
  assert.equal((await authorize({ roadmap_ids: ['MEL-FOUNDER-01'] })).status, 200);
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_WAITING_ASSIGNMENT');
}));

test('repository and branch are owner-confirmed and changing either disables the grant', () => fixture(async ({ env, repository, authorize }) => {
  assert.notEqual((await authorize({ repository: 'other/repo' })).status, 200);
  assert.notEqual((await authorize({ base_ref: 'other-branch' })).status, 200);
  assert.equal((await authorize()).status, 200);
  env.MEL_GITHUB_BRANCH = 'other-branch';
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_AUTHORIZATION_REQUIRED');
}));

test('unbound or halted devices cannot receive authority', () => fixture(async ({ db, env, repository, authorize }) => {
  assert.notEqual((await authorize({ device_id: 'unknown-pc' })).status, 200);
  await db.prepare("UPDATE computer_devices SET halted=1 WHERE id='pc-1'").run();
  assert.notEqual((await authorize()).status, 200);
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_AUTHORIZATION_REQUIRED');
}));

test('one authorization covers ten successive simulated MEL jobs without reassigning terminal jobs', () => fixture(async ({ env, repository, authorize }) => {
  const items = flattenRoadmap().filter(item => item.mode === 'IMPLEMENT' && !item.proof_recipe_only &&
    !['DONE_VERIFIED', 'DONE', 'VERIFIED', 'ACCEPTED', 'BLOCKED_HUMAN', 'BLOCKED_EXTERNAL'].includes(item.status) &&
    item.contract_revision && item.code_paths?.length && item.test_paths?.length && item.acceptance?.length).slice(0, 10);
  assert.equal(items.length, 10);
  assert.equal((await authorize({ roadmap_ids: items.map(item => item.id) })).status, 200);
  for (const [index, item] of items.entries()) {
    const job = await repository.create({ id: `max3-ten-${index}`, requested_by: 'mel-autonomy',
      goal: roadmapCodeMissionGoal(item), optional_context: {
        roadmap_id: item.id, ...roadmapCodeMissionContext(item), work_mode: item.mode,
        required_proof: item.required_proof, source: 'autonomy-supervisor',
      } });
    const tick = await runAutonomyRuntimeTick(env, { repository });
    assert.equal(tick.status, 'MAX3_ASSIGNED');
    assert.equal(tick.task.jobId, job.id);
    assert.equal((await runAutonomyRuntimeTick(env, { repository })).advanced, false);
    // Test-only terminal state: this does not assert a real mission completed.
    await repository.update(job.id, { status: 'FAILED', error: 'SIMULATED_TERMINAL' });
  }
}, { createJob: false }));

test('a live legacy runtime lease excludes an assignment', () => fixture(async ({ db, env, repository, authorize }) => {
  assert.equal((await authorize()).status, 200);
  await db.prepare(`INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json)
    VALUES('runtime-lease:autonomy-heartbeat',?,'LEASED:legacy','{}')`).bind(Date.now() + 60000).run();
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_RUNTIME_LEASE_BUSY');
}));

test('revocation racing MEL job creation prevents the D1 write', () => fixture(async ({ db, env, repository, authorize }) => {
  assert.equal((await authorize()).status, 200);
  const prepare = db.prepare.bind(db);
  let intercepted = false;
  db.prepare = sql => {
    const statement = prepare(sql);
    if (sql.startsWith('INSERT INTO dev_jobs(')) {
      const bind = statement.bind.bind(statement);
      statement.bind = (...args) => {
        bind(...args);
        const run = statement.run.bind(statement);
        statement.run = async () => {
          if (!intercepted) {
            intercepted = true;
            await prepare("UPDATE max3_authorizations SET status='REVOKED' WHERE owner_id='owner'").run();
          }
          return run();
        };
        return statement;
      };
    }
    return statement;
  };
  await assert.rejects(runAutonomyRuntimeTick(env, { repository }));
  assert.equal(intercepted, true);
  assert.equal((await repository.listActiveAutonomyJobs()).length, 0);
}, { createJob: false }));

test('owner can cancel a reservation with no external effects', () => fixture(async ({ env, repository, job, authorize }) => {
  assert.equal((await authorize()).status, 200);
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_ASSIGNED');
  const response = await maybeHandleAutonomyApi(request('/api/gen2/autonomy/delete-mission', {}), env, {
    repository, roadmap: [],
  });
  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  assert.equal((await repository.get(job.id)).status, 'CANCELLED');
}));

test('rejects altered mission scope and owner stop', () => fixture(async ({ db, env, repository, job, context, authorize }) => {
  assert.equal((await authorize()).status, 200);
  await repository.update(job.id, { optional_context: { ...context, code_paths: ['src/other.js'] } });
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_WAITING_ASSIGNMENT');
  await repository.update(job.id, { optional_context: context });
  await db.prepare("UPDATE dev_bridge_state SET status='PAUSED',metadata_json=? WHERE bridge_id='mel-autonomy-control'")
    .bind(JSON.stringify({ paused: true, owner_stopped: true, owner_control_version: 2 })).run();
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'PAUSED');
}));

test('authorization revocation and owner stop halt an assigned task', () => fixture(async ({ db, env, repository, authorize }) => {
  assert.equal((await authorize()).status, 200);
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_ASSIGNED');
  assert.equal((await authorize({ action: 'revoke' })).status, 200);
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_AUTHORIZATION_REQUIRED');
  assert.equal((await authorize()).status, 200);
  await db.prepare("UPDATE permission_device_bindings SET revoked_at=2 WHERE device_id='pc-1'").run();
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_AUTHORIZATION_REQUIRED');
  await db.prepare("UPDATE dev_bridge_state SET status='PAUSED',metadata_json=? WHERE bridge_id='mel-autonomy-control'")
    .bind(JSON.stringify({ paused: true, owner_stopped: true, owner_control_version: 2 })).run();
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'PAUSED');
}));

test('owner resume revalidates the same unstarted assignment without a new grant', () => fixture(async ({ db, env, repository, job, authorize }) => {
  assert.equal((await authorize()).status, 200);
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_ASSIGNED');
  await db.prepare("UPDATE dev_bridge_state SET status='PAUSED',metadata_json=? WHERE bridge_id='mel-autonomy-control'")
    .bind(JSON.stringify({ paused: true, owner_stopped: true, owner_control_version: 2 })).run();
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'PAUSED');
  await db.prepare("UPDATE dev_bridge_state SET status='MAX_AUTONOMY',metadata_json=? WHERE bridge_id='mel-autonomy-control'")
    .bind(JSON.stringify({ paused: false, max_autonomy: true, owner_control_version: 3 })).run();
  const resumed = await runAutonomyRuntimeTick(env, { repository });
  assert.equal(resumed.status, 'MAX3_ASSIGNED');
  assert.equal(resumed.task.jobId, job.id);
  assert.equal((await repository.get(job.id)).result_json.max3_assignment.owner_control_version, 3);
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).advanced, false);
}));

test('owner can activate, stop and resume MAX3 through the real control API', () => fixture(async ({ db, env, repository, authorize }) => {
  env.MEL_PREVIEW_ISOLATED = 'true';
  await db.prepare("UPDATE dev_bridge_state SET status='PAUSED',metadata_json=? WHERE bridge_id='mel-autonomy-control'")
    .bind(JSON.stringify({ paused: true, owner_stopped: true, owner_control_version: 2 })).run();
  assert.equal((await authorize()).status, 200);
  const options = { repository, roadmap: [], prepareLaunch: async () => ({ ok: true, readiness: {
    launch_ready: true, candidate_sha: 'a'.repeat(40), evaluated_at: new Date().toISOString(), gate_digest: 'b'.repeat(64),
  } }) };
  const change = enabled => maybeHandleAutonomyApi(request('/api/gen2/autonomy/owner-max', { enabled }), env, options);
  const started = await change(true);
  assert.equal(started.status, 200, JSON.stringify(await started.clone().json()));
  const payload = await started.json();
  assert.equal(payload.state.runtime_configuration.engine, 'MAX3_ONLY');
  assert.equal(payload.state.runtime_configuration.local_execution_proven, false);
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_ASSIGNED');
  assert.equal((await change(false)).status, 200);
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'PAUSED');
  const restarted = await change(true);
  assert.equal(restarted.status, 200, JSON.stringify(await restarted.clone().json()));
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_ASSIGNED');
}));

test('full Worker exposes authorization only to the primary owner', () => fixture(async ({ env, item }) => {
  const { default: worker } = await import('../../src/index.js');
  const path = '/api/permissions/v1/max3/authorization';
  const body = { action: 'authorize', confirm: true, device_id: 'pc-1', roadmap_ids: [item.id],
    repository: 'owner/repo', base_ref: 'candidate/mel-clean-autonomy' };
  assert.equal((await worker.fetch(request(path, body, false), env, {})).status, 401);
  const accepted = await worker.fetch(request(path, body), env, {});
  assert.equal(accepted.status, 200, JSON.stringify(await accepted.clone().json()));
  env.MEL_PERMISSION_SECONDARY_USER = 'secondary';
  env.MEL_PERMISSION_SECONDARY_OWNER_ID = 'other-owner';
  env.MEL_PERMISSION_SECONDARY_PASSWORD = 'a'.repeat(32);
  const secondary = new Request(`https://mel.test${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json',
      authorization: `Basic ${btoa(`secondary:${'a'.repeat(32)}`)}` }, body: JSON.stringify(body),
  });
  assert.equal((await worker.fetch(secondary, env, {})).status, 401);
}));
