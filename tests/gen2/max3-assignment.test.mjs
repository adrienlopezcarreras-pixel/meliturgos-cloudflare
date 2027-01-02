import { preEditSource } from '../helpers/max3-pre-edit.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from '../helpers/sqlite-d1.mjs';
import { D1DevJobRepository } from '../../src/dev/d1-dev-job-repository.js';
import { flattenRoadmap } from '../../src/roadmap/master-roadmap.js';
import { roadmapCodeMissionContext, roadmapCodeMissionGoal } from '../../src/evolution/roadmap-code-missions.js';
import { maybeHandlePermissionBroker } from '../../src/security/permission-broker.js';
import { runAutonomyRuntimeTick } from '../../src/evolution/autonomy-runtime.js';
import { maybeHandleAutonomyApi } from '../../src/evolution/autonomy-api.js';
import { maybeHandleComputerApi } from '../../src/devices/computer-companion-api.js';
import { isMax2PinnedCommand, readMax2LocalCommandClaimFence } from '../../src/evolution/max2-local-command-fence.js';
import { readFile } from 'node:fs/promises';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { executeMax3AuditEdit } from '../../src/max3/local-git-executor.mjs';
import {copyArchitectureMissionSources,copyDevelopmentMissionSources,copyLifeMissionSources,copyBackupProofMissionSources,copyDeepAuditMissionSources,copyManifestReadinessMissionSources} from '../helpers/max3-architecture-fixture.mjs';
import {auditEditContract} from '../../src/max3/audit-edit-contracts.js';
import { MAX3_CONTEXT_BYTES } from '../../src/max3/context-budget.js';
import { makeFixtureSigner } from '../helpers/max3-git-signing-fixture.mjs';
import { Max3MissionJournal } from '../../src/max3/mission-journal.js';

function request(path, body, authenticated = true) {
  return new Request(`https://mel.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json',
      ...(authenticated ? { authorization: `Basic ${btoa('owner:password')}` } : {}) },
    body: JSON.stringify(body),
  });
}

async function fixture(fn, { createJob = true, roadmapId = 'MEL-FOUNDER-02' } = {}) {
  const db = sqliteD1();
  try {
    const env = { DB: db, MELITURGOS_USER: 'owner', MELITURGOS_PASSWORD: 'password',
      MEL_AUTONOMY_ENGINE: 'MAX3_ONLY', MAX3_ASSIGNMENT_ENABLED: 'true',
      MEL_GITHUB_REPOSITORY: 'owner/repo', MEL_GITHUB_BRANCH: 'candidate/mel-clean-autonomy',
      MAX3_GIT_SIGNER_FINGERPRINT:'SHA256:'+'x'.repeat(43) };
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
    const item = flattenRoadmap().find(row => row.id === roadmapId);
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
  const journal = new Max3MissionJournal(db);
  const assignedMission = await journal.get(job.id);
  assert.equal(assignedMission.state, 'PLANNING');
  assert.deepEqual(assignedMission.history.map(event => event.to), ['VALIDATING', 'PLANNING']);
  const replay = await (await authorize()).json();
  assert.equal(replay.authorization_id, first.authorization_id);
  assert.equal(replay.replayed, true);
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).advanced, false);
  assert.deepEqual(await journal.get(job.id), assignedMission);
  const audit = await db.prepare("SELECT COUNT(*) AS n FROM permission_audit WHERE action='MAX3_JOB_ASSIGNED'").first();
  assert.equal(audit.n, 1);
  assert.equal((await runAutonomyRuntimeTick({ ...env, MEL_AUTONOMY_ENGINE: '' }, { repository })).status, 'MAX3_ASSIGNMENT_ACTIVE');
}));

test('an interrupted journal transition is reconciled without a second assignment', () => fixture(async ({ db, env, repository, job, authorize }) => {
  assert.equal((await authorize()).status, 200);
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_ASSIGNED');
  await db.prepare(`UPDATE max3_missions SET version=0,
    document=json_set(document,'$.version',0,'$.state','RECEIVED','$.history',json('[]')) WHERE id=?`).bind(job.id).run();
  assert.equal((await runAutonomyRuntimeTick(env, { repository: new D1DevJobRepository(db) })).status, 'MAX3_ASSIGNED');
  assert.equal((await new Max3MissionJournal(db).get(job.id)).state, 'PLANNING');
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM permission_audit WHERE action='MAX3_JOB_ASSIGNED'").first()).n, 1);
}));

test('concurrent ticks reconcile one journal without duplicating its transitions', () => fixture(async ({ db, env, repository, job, authorize }) => {
  assert.equal((await authorize()).status, 200);
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_ASSIGNED');
  await db.prepare(`UPDATE max3_missions SET version=0,
    document=json_set(document,'$.version',0,'$.state','RECEIVED','$.history',json('[]')) WHERE id=?`).bind(job.id).run();
  const ticks = await Promise.all([runAutonomyRuntimeTick(env, { repository }), runAutonomyRuntimeTick(env, { repository })]);
  assert.deepEqual(ticks.map(tick => tick.status), ['MAX3_ASSIGNED', 'MAX3_ASSIGNED']);
  const mission = await new Max3MissionJournal(db).get(job.id);
  assert.equal(mission.state, 'PLANNING');
  assert.equal(mission.history.length, 2);
}));

test('assignment and journal creation roll back together on journal failure', () => fixture(async ({ db, env, repository, job, authorize }) => {
  assert.equal((await authorize()).status, 200);
  await new Max3MissionJournal(db).initialize();
  await db.prepare(`CREATE TRIGGER reject_max3_journal BEFORE INSERT ON max3_missions
    BEGIN SELECT RAISE(ABORT, 'journal write failed'); END`).run();
  await assert.rejects(runAutonomyRuntimeTick(env, { repository }), /journal write failed/);
  assert.equal((await repository.get(job.id)).status, 'QUEUED');
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM permission_audit WHERE action='MAX3_JOB_ASSIGNED'").first()).n, 0);
}));

test('a missing journal cannot trigger a replacement command', () => fixture(async ({ db, env, repository, job, authorize }) => {
  assert.equal((await authorize()).status, 200);
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_ASSIGNED');
  await db.prepare('DELETE FROM max3_missions WHERE id=?').bind(job.id).run();
  env.MAX3_CODER_ENABLED = 'true';
  await assert.rejects(runAutonomyRuntimeTick(env, { repository }), { code: 'MAX3_JOURNAL_MISSING' });
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n, 0);
}));

test('a journal for a different mission contract cannot trigger the coder', () => fixture(async ({ db, env, repository, job, authorize }) => {
  assert.equal((await authorize()).status, 200);
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_ASSIGNED');
  await db.prepare("UPDATE max3_missions SET document=json_set(document,'$.goal','different') WHERE id=?").bind(job.id).run();
  env.MAX3_CODER_ENABLED = 'true';
  await assert.rejects(runAutonomyRuntimeTick(env, { repository }), { code: 'MAX3_JOURNAL_ASSIGNMENT_MISMATCH' });
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n, 0);
}));

test('a tampered journal history cannot trigger the coder', () => fixture(async ({ db, env, repository, job, authorize }) => {
  assert.equal((await authorize()).status, 200);
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_ASSIGNED');
  await db.prepare("UPDATE max3_missions SET document=json_set(document,'$.history[0].reason','altered') WHERE id=?").bind(job.id).run();
  env.MAX3_CODER_ENABLED = 'true';
  await assert.rejects(runAutonomyRuntimeTick(env, { repository }), { code: 'MAX3_JOURNAL_RECONCILIATION_REQUIRED' });
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n, 0);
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
  for (const tagged of [true,false]) {
    const stale=request('/api/gen2/autonomy/delete-mission',tagged?{}:{sha:'a'.repeat(40),run_id:42,id:'MEL-FOUNDER-02'});
    if(tagged)stale.headers.set('x-mel-queue','max3');
    const refused=await maybeHandleAutonomyApi(stale,env,{repository,roadmap:[]});
    assert.equal(refused.status,409);
    assert.equal((await refused.json()).code,'MAX3_QUEUE_UNAVAILABLE');
    assert.equal((await repository.get(job.id)).status,'MAX3_ASSIGNED');
  }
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

// Under the full parallel Linux regression, a fixed 500 ms polling
// budget is shorter than observed SQLite/crypto scheduling delays.
// Keep the real queue assertion, but report a completed tick's actual
// status immediately rather than treating every failure as a timeout.
async function awaitQueuedCommand(query, tick, description) {
  let settled=false, outcome, rejected=false, failure;
  tick.then(value=>{settled=true;outcome=value;},error=>{settled=true;rejected=true;failure=error;});
  const deadline=performance.now()+10000;
  for (;;) {
    const command=await query();
    if(command)return command;
    if(settled){
      if(rejected)throw failure;
      // The tick may have committed between the first read and settlement.
      const last=await query();
      if(last)return last;
      assert.fail(description+'; tick completed with '+String(outcome?.status));
    }
    assert.ok(performance.now()<deadline,description+'; tick still pending after 10s');
    await new Promise(resolve=>setTimeout(resolve,10));
  }
}

async function startCoder({ db, env, repository, authorize }, { fetchImpl } = {}) {
  const token = 'max3-test-device-token';
  const digest = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))).toString('hex');
  const now = Date.now();
  const metadata = { remote_access_enabled: true, local_compute_enabled: true,
    local_compute_profile: 'light', engine_version: '1.5.50', engine_heartbeat_at: now,
    local_only_ollama_contract: 'v1', local_only_model_digest_contract: 'v1',
    max2_observed_cpu_guard_contract: 'v3',
    local_compute_telemetry: { observed_at: now, cpu_percent: 5, free_ram_mb: 8192,
      on_battery: false, user_busy: false, gpu_available: false, active_jobs: 0 } };
  await db.prepare("UPDATE computer_devices SET token_hash=?,metadata=?,last_seen_at=? WHERE id='pc-1'")
    .bind(digest, JSON.stringify(metadata), now).run();
  await db.prepare("UPDATE permission_device_bindings SET token_hash=? WHERE device_id='pc-1'").bind(digest).run();
  assert.equal((await authorize()).status, 200);
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_ASSIGNED');
  env.MAX3_CODER_ENABLED = 'true';
  env.MAX3_MIMO_MODEL_DIGEST = 'a'.repeat(64);
  const tick = runAutonomyRuntimeTick(env, { repository, fetchImpl });
  const command=await awaitQueuedCommand(
    ()=>db.prepare('SELECT * FROM computer_commands LIMIT 1').first(),
    tick,'MAX3 should queue a Companion command');
  const deviceRequest = (path, body) => new Request('https://mel.test/api/computer/v1/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${token}`, 'x-mel-computer-id': 'pc-1',
      ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { tick, command, deviceRequest };
}

function auditSourceFetch(source, sha = 'c'.repeat(40), sourcePath='src/diagnostics/domain-audit.js') {
  return async url => {
    const requested = new URL(url);
    if (requested.pathname === '/repos/owner/repo/git/ref/heads/candidate/mel-clean-autonomy')
      return Response.json({ object: { sha } });
    assert.equal(requested.pathname, '/repos/owner/repo/contents/'+sourcePath);
    assert.equal(requested.searchParams.get('ref'), sha);
    return Response.json({ type: 'file', path: sourcePath,
      encoding: 'base64', content: Buffer.from(source).toString('base64'), size: Buffer.byteLength(source) });
  };
}

test('MAX3 asks MiMo for the scoped audit edit using source pinned to the approved SHA', () => fixture(async context => {
  const { db, env, repository } = context;
  const sha = 'a'.repeat(40);
  await db.prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.launch_approved_sha',?) WHERE bridge_id='mel-autonomy-control'")
    .bind(sha).run();
  const source = (preEditSource('src/diagnostics/domain-audit.js'))
    .replace('const time = value => {', 'const time = value => { /* pinned-source-marker */');
  const fetchImpl = auditSourceFetch(source);
  const { tick, command, deviceRequest } = await startCoder(context, { fetchImpl });
  const plan = JSON.parse(command.plan_json);
  const payload = plan.steps[0].payload;
  assert.equal(payload.max3_base_sha, 'c'.repeat(40));
  assert.equal(payload.max3_roadmap_id, 'MEL-AUDIT-03');
  assert.equal(payload.max3_worker_sha, sha);
  assert.match(payload.messages[0].content, /const week = events\.filter/);
  assert.match(payload.messages[0].content, /const time = value =>/);
  assert.match(payload.messages[0].content, /pinned-source-marker/);
  assert.match(payload.messages[0].content, /2026-10-24T10:00:00Z/);
  assert.match(payload.messages[0].content, /assert\.deepEqual\(auditChat/);
  assert.doesNotMatch(payload.messages[0].content, /sans générer de code/);
  assert.equal((await (await maybeHandleComputerApi(deviceRequest('commands'), env)).json()).command?.id, command.id);
  const answer = '```js\nconst week=events.filter(row => time(row?.created_at)>=now-WEEK_MS && time(row?.created_at)<=now);\n```';
  const response = await maybeHandleComputerApi(deviceRequest('result', { command_id: command.id, ok: true, result: {
    outputs: [{ action: 'sovereignty.ai.invoke', backend: 'ollama-localhost', model: 'mimo-v2.6:9b-q4_K_M',
      model_digest: 'a'.repeat(64), text: answer, network_scope: 'localhost-only', ollama_cloud_disabled: true }],
  } }), env);
  assert.equal(response.status, 200);
  assert.equal((await tick).status, 'MAX3_CODER_ANSWERED');
  assert.equal((await new Max3MissionJournal(db).get('max3-assignment-test')).state, 'CODING');
  const job = await repository.get('max3-assignment-test');
  assert.equal(job.status, 'MAX3_ASSIGNED');
  assert.equal(job.result_json.max3_coder_result.context_admission_verified, false);
  assert.deepEqual(job.result_json.max3_coder_result.proposal, {
    base_sha: 'c'.repeat(40), worker_sha: sha, path: 'src/diagnostics/domain-audit.js',
    before: 'const week = events.filter(row => time(row?.created_at) >= now - WEEK_MS);',
    after: answer.split('\n')[1],
  });
  await db.prepare(`UPDATE max3_missions SET version=2,
    document=json_set(json_remove(document,'$.history[3]','$.history[2]','$.evidence[0]'),
      '$.version',2,'$.state','PLANNING') WHERE id=?`).bind(job.id).run();
  assert.equal((await runAutonomyRuntimeTick(env, { repository, fetchImpl })).status, 'MAX3_GIT_ENGINE_UPDATE_REQUIRED');
  assert.equal((await new Max3MissionJournal(db).get(job.id)).state, 'CODING');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n, 1);
}, { roadmapId: 'MEL-AUDIT-03' }));

async function prepareAuditGit(context, { source, sha, beforeGit, expectNoCommand=false } = {}) {
  const { db, env, repository } = context;
  await db.prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.launch_approved_sha',?) WHERE bridge_id='mel-autonomy-control'")
    .bind('a'.repeat(40)).run();
  const contract=auditEditContract(context.item.id);
  source ||= preEditSource(contract.path);
  const fetchImpl = auditSourceFetch(source, sha,contract.path);
  const { tick, command, deviceRequest } = await startCoder(context, { fetchImpl });
  if (contract.roadmapId === 'MEL-AUDIT-06') {
    const prompt = JSON.parse(command.plan_json).steps[0].payload.messages[0].content;
    assert.ok(Buffer.byteLength(prompt) > 1200 && Buffer.byteLength(prompt) <= MAX3_CONTEXT_BYTES);
    // The six scoped prompts intentionally exclude the full function. Prove the
    // real dispatch carries only the pinned context excerpt and one editable line.
    const {parse}=await import('acorn');
    const declarations=parse(source,{ecmaVersion:'latest',sourceType:'module'}).body
      .filter(node=>node.type==='FunctionDeclaration'&&node.id?.name===contract.contextSymbol);
    assert.equal(declarations.length,1);
    const definition=source.slice(declarations[0].start,declarations[0].end);
    const at=definition.indexOf(contract.before);
    assert.ok(at>=0&&definition.indexOf(contract.before,at+contract.before.length)===-1);
    const start=Math.max(0,at-600),end=Math.min(definition.length,at+contract.before.length+600);
    const excerpt=(start>0?'[extrait tronqué]\n':'')+definition.slice(start,at)+'[ligne cible omise : voir ci-dessous]'+definition.slice(at+contract.before.length,end)+(end<definition.length?'\n[extrait tronqué]':'');
    assert.equal(prompt.split(contract.before).length,2,'only one editable target');
    assert.ok(prompt.startsWith('Contexte source en lecture seule (ne pas recopier) :\n'+excerpt+'\n\n'));
    assert.ok(prompt.includes('Test de régression en lecture seule :\n'+contract.regression+'\n\nLIGNE CIBLE (seule ligne remplaçable) :\n'+contract.before));
    assert.ok(prompt.endsWith(contract.outputFooter));
  }
  assert.equal((await (await maybeHandleComputerApi(deviceRequest('commands'), env)).json()).command.id, command.id);
  const response = await maybeHandleComputerApi(deviceRequest('result', { command_id: command.id, ok: true, result: {
    outputs: [{ action: 'sovereignty.ai.invoke', backend: 'ollama-localhost', model: 'mimo-v2.6:9b-q4_K_M',
      model_digest: 'a'.repeat(64), text: contract.expected,
      network_scope: 'localhost-only', ollama_cloud_disabled: true }],
  } }), env);
  assert.equal(response.status, 200);
  assert.equal((await tick).status, 'MAX3_CODER_ANSWERED');
  await db.prepare("UPDATE computer_devices SET metadata=json_set(metadata,'$.engine_version','1.5.52') WHERE id='pc-1'").run();
  if (beforeGit) await beforeGit();
  const gitTick = runAutonomyRuntimeTick(env, { repository, fetchImpl });
  if(expectNoCommand) {
    const outcome=await gitTick;
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n,1);
    return {outcome};
  }
  const gitCommand=await awaitQueuedCommand(
    ()=>db.prepare('SELECT * FROM computer_commands WHERE id<>? LIMIT 1').bind(command.id).first(),
    gitTick,'MAX3 should queue the correlated git command');
  return { gitTick, gitCommand, deviceRequest };
}

test('MAX3 routes the saved MiMo edit to one fenced git command and reports its commit without claiming CI', () => fixture(async context => {
  const { db, env, repository } = context;
  const { gitTick, gitCommand, deviceRequest } = await prepareAuditGit(context);
  const plan = JSON.parse(gitCommand.plan_json);
  assert.equal(plan.steps[0].action, 'sovereignty.source_control.max3_audit');
  assert.equal(plan.steps[0].payload.max3_base_sha, 'c'.repeat(40));
  assert.equal(plan.steps[0].payload.max3_roadmap_id, 'MEL-AUDIT-03');
  assert.equal(plan.steps[0].payload.max3_worker_sha, 'a'.repeat(40));
  assert.equal(plan.steps[0].payload.max3_signer_fingerprint, env.MAX3_GIT_SIGNER_FINGERPRINT);
  assert.equal((await (await maybeHandleComputerApi(deviceRequest('commands'), env)).json()).command.id, gitCommand.id);
  const result = await maybeHandleComputerApi(deviceRequest('result', { command_id: gitCommand.id, ok: true, result: {
    outputs: [{ action: 'sovereignty.source_control.max3_audit', roadmap_id:'MEL-AUDIT-03', commit_sha: 'd'.repeat(40),
      base_sha: 'c'.repeat(40), worker_sha: 'a'.repeat(40), path: 'src/diagnostics/domain-audit.js',
      tests: ['max3-audit-regression', 'domain-audit'], result_ref: `refs/max3/${gitCommand.id}`,
      signature_verified:true, signer_fingerprint:env.MAX3_GIT_SIGNER_FINGERPRINT }],
  } }), env);
  assert.equal(result.status, 200);
  const finished = await gitTick;
  assert.equal(finished.status, 'MAX3_GIT_COMMITTED');
  assert.equal(finished.ci_verified, false);
  const journal = new Max3MissionJournal(db);
  const mission = await journal.get('max3-assignment-test');
  assert.equal(mission.state, 'COMMITTING');
  assert.equal(mission.result, null);
  assert.equal(mission.history.at(-1).evidence, `command:${gitCommand.id}`);
  const job = await repository.get('max3-assignment-test');
  assert.equal(job.status, 'MAX3_ASSIGNED');
  assert.equal(job.result_json.max3_git_result.commit_sha, 'd'.repeat(40));
  const report = job.result_json.max3_report;
  assert.deepEqual(finished.report, report);
  assert.equal(report.mission_id, job.id);
  assert.equal(report.roadmap_id, 'MEL-AUDIT-03');
  assert.equal(report.objective, job.goal);
  assert.equal(report.state, 'COMMIT_REPORTED_CI_UNVERIFIED');
  assert.equal(report.mission_completed, false);
  assert.equal(report.commit_sha, 'd'.repeat(40));
  assert.equal(report.reported_parent_sha, 'c'.repeat(40));
  assert.equal(report.git_command_id, gitCommand.id);
  assert.equal(report.ci_verified, false);
  assert.deepEqual(report.git_signature,{source:'COMPANION',reported_verified:true,signer_fingerprint:env.MAX3_GIT_SIGNER_FINGERPRINT,independently_verified:false});
  assert.equal(report.physical_qualification_verified, false);
  assert.ok(report.tests_reported.every(item => item.source === 'COMPANION' && !item.independently_verified));
  const replay = await runAutonomyRuntimeTick(env, { repository });
  assert.equal(replay.status, 'MAX3_GIT_COMMITTED');
  assert.deepEqual(replay.report, report);
  assert.deepEqual(await journal.get('max3-assignment-test'), mission);
  assert.deepEqual((await repository.get(job.id)).result_json.max3_report, report);
  env.MAX3_MIMO_MODEL_DIGEST = 'b'.repeat(64);
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_GIT_COMMITTED');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n, 2);
  await db.prepare("UPDATE dev_jobs SET result_json=json_set(result_json,'$.max3_report.ci_verified',json('true')) WHERE id=?")
    .bind(job.id).run();
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_GIT_RECONCILIATION_REQUIRED');
  await db.prepare("UPDATE dev_jobs SET result_json=json_set(result_json,'$.max3_report',json(?)) WHERE id=?")
    .bind(JSON.stringify(report), job.id).run();
  await db.prepare("UPDATE dev_jobs SET result_json=json_remove(result_json,'$.max3_git') WHERE id=?")
    .bind(job.id).run();
  await assert.rejects(runAutonomyRuntimeTick(env, { repository }), { code: 'MAX3_JOURNAL_RECONCILIATION_REQUIRED' });
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n, 2);
}, { roadmapId: 'MEL-AUDIT-03' }));

test('MAX3 refuses to queue Git until the owner provisions an expected signer', () => fixture(async context => {
  const {outcome}=await prepareAuditGit(context,{expectNoCommand:true,beforeGit:async ()=>{
    delete context.env.MAX3_GIT_SIGNER_FINGERPRINT;
  }});
  assert.equal(outcome.status,'MAX3_GIT_SIGNER_REQUIRED');
}, {roadmapId:'MEL-AUDIT-03'}));

test('MAX3 refuses an already reserved Git command after the expected signer changes', () => fixture(async context => {
  const {gitTick,gitCommand,deviceRequest}=await prepareAuditGit(context);
  context.env.MAX3_GIT_SIGNER_FINGERPRINT='SHA256:'+'y'.repeat(43);
  const claim=await (await maybeHandleComputerApi(deviceRequest('commands'),context.env)).json();
  assert.equal(claim.command,null);
  assert.equal(claim.blocked_command.id,gitCommand.id);
  assert.equal((await gitTick).status,'MAX3_GIT_FAILED');
}, {roadmapId:'MEL-AUDIT-03'}));

test('MAX3 refuses a reported Git success without the pinned signature evidence', () => fixture(async context => {
  const {env,repository}=context;
  const {gitTick,gitCommand,deviceRequest}=await prepareAuditGit(context);
  assert.equal((await (await maybeHandleComputerApi(deviceRequest('commands'),env)).json()).command.id,gitCommand.id);
  const response=await maybeHandleComputerApi(deviceRequest('result',{command_id:gitCommand.id,ok:true,result:{
    outputs:[{action:'sovereignty.source_control.max3_audit',roadmap_id:'MEL-AUDIT-03',commit_sha:'d'.repeat(40),base_sha:'c'.repeat(40),
      worker_sha:'a'.repeat(40),path:'src/diagnostics/domain-audit.js',tests:['max3-audit-regression','domain-audit'],
      result_ref:`refs/max3/${gitCommand.id}`,signature_verified:true,signer_fingerprint:'SHA256:'+'y'.repeat(43)}]
  }}),env);
  assert.equal(response.status,200);
  assert.equal((await gitTick).status,'MAX3_GIT_RESULT_INVALID');
  assert.equal((await repository.get('max3-assignment-test')).result_json.max3_git_result,undefined);
}, {roadmapId:'MEL-AUDIT-03'}));

test('MAX3 preserves an uncertain Git receipt when the reported commit is its own parent', () => fixture(async context => {
  const {db,env,repository}=context;
  const {gitTick,gitCommand,deviceRequest}=await prepareAuditGit(context);
  const p=JSON.parse(gitCommand.plan_json).steps[0].payload;
  assert.equal((await (await maybeHandleComputerApi(deviceRequest('commands'),env)).json()).command.id,gitCommand.id);
  const response=await maybeHandleComputerApi(deviceRequest('result',{command_id:gitCommand.id,ok:true,result:{
    outputs:[{action:'sovereignty.source_control.max3_audit',roadmap_id:p.max3_roadmap_id,commit_sha:p.max3_base_sha,
      base_sha:p.max3_base_sha,worker_sha:p.max3_worker_sha,path:p.proposal.path,
      tests:['max3-audit-regression','domain-audit'],result_ref:`refs/max3/${gitCommand.id}`,
      signature_verified:true,signer_fingerprint:env.MAX3_GIT_SIGNER_FINGERPRINT}]
  }}),env);
  assert.equal(response.status,200);
  assert.equal((await gitTick).status,'MAX3_GIT_RESULT_INVALID');
  const job=await repository.get('max3-assignment-test');
  assert.equal(job.result_json.max3_git.command_id,gitCommand.id);
  assert.equal(job.result_json.max3_git_result,undefined);
  assert.equal(job.result_json.max3_report,undefined);
  assert.equal((await runAutonomyRuntimeTick(env,{repository})).status,'MAX3_GIT_RESULT_INVALID');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n,2);
}, {roadmapId:'MEL-AUDIT-03'}));

test('MAX3 git admission and running authority do not depend on inference readiness', () => fixture(async context => {
  const { db, env } = context;
  const { gitTick, gitCommand, deviceRequest } = await prepareAuditGit(context, { beforeGit: async () => {
    await db.prepare(`UPDATE computer_devices SET metadata=json_set(metadata,
      '$.local_compute_enabled',json('false'),'$.local_compute_profile','off',
      '$.local_compute_telemetry.cpu_percent',100,'$.local_compute_telemetry.active_jobs',1)
      WHERE id='pc-1'`).run();
  } });
  assert.equal((await (await maybeHandleComputerApi(deviceRequest('commands'), env)).json()).command.id, gitCommand.id);
  const state = await (await maybeHandleComputerApi(deviceRequest(`control-state?command_id=${gitCommand.id}`), env)).json();
  assert.equal(state.permitted, true);
  await maybeHandleComputerApi(deviceRequest('result', { command_id: gitCommand.id, ok: false,
    error_code: 'TEST_ONLY_FAILURE', result: { outputs: [] } }), env);
  assert.equal((await gitTick).status, 'MAX3_GIT_FAILED');
}, { roadmapId: 'MEL-AUDIT-03' }));

for (const roadmapId of ['MEL-AUDIT-03','MEL-AUDIT-05','MEL-AUDIT-07','MEL-AUDIT-04','MEL-AUDIT-02','MEL-AUDIT-06','MEL-LIFE-01','MEL-MANIFEST-04','MEL-MANIFEST-05','MEL-MANIFEST-01']) test(`a simulated MiMo response drives the real Git adapter for ${roadmapId}`, t => fixture(async context => {
  const dir = await mkdtemp(path.join(tmpdir(), 'max3-full-git-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo'), remote = path.join(dir, 'remote.git');
  await mkdir(repo);
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(dir, 'init', '--bare', remote);
  git(repo, 'init', '-b', 'candidate/mel-clean-autonomy');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'user.email', 'test@localhost');
  await mkdir(path.join(repo, 'src/diagnostics'), { recursive: true });
  await mkdir(path.join(repo, 'tests'));
  const contract=auditEditContract(roadmapId);
  const source = ['MEL-AUDIT-07','MEL-AUDIT-04','MEL-AUDIT-02','MEL-AUDIT-06','MEL-LIFE-01','MEL-MANIFEST-04','MEL-MANIFEST-05','MEL-MANIFEST-01'].includes(roadmapId) ? preEditSource(contract.path) : `const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const time = value => value;
export function auditChat(events, { now }) {
  const week = events.filter(row => time(row?.created_at) >= now - WEEK_MS);
  return week.length ? [{ code: 'CHAT_RAW_TOOL_CALL_SHOWN',
    evidence_refs: week.map(row => ({ id: row.id })) }] : [];
}
const DAY_MS=24*60*60*1000;
export function auditCore({lastBackupAt}={}, {now=Date.now()}={}) {
  const findings=[];
  const backup = time(lastBackupAt);
  if(lastBackupAt===undefined)return findings;
  if(!backup || now-backup>3*DAY_MS) findings.push({code:'BACKUP_STALE',detail:backup?'ancienne sauvegarde':'aucune sauvegarde enregistrée'});
  return findings;
}
`;
  await writeFile(path.join(repo, 'package.json'), '{"type":"module"}\n');
  await mkdir(path.dirname(path.join(repo,contract.path)),{recursive:true});
  if(roadmapId==='MEL-AUDIT-04') await copyArchitectureMissionSources(repo);
  else if(['MEL-AUDIT-02','MEL-AUDIT-06'].includes(roadmapId)) await copyDevelopmentMissionSources(repo);
  else if(roadmapId==='MEL-LIFE-01') await copyLifeMissionSources(repo);
  else if(roadmapId==='MEL-MANIFEST-04') await copyBackupProofMissionSources(repo);
  else if(roadmapId==='MEL-MANIFEST-05') await copyDeepAuditMissionSources(repo);
  else if(roadmapId==='MEL-MANIFEST-01') await copyManifestReadinessMissionSources(repo);
  else if(roadmapId==='MEL-AUDIT-07') {
    for(const file of [contract.testPath,'src/diagnostics/self-audit-supervisor.js'])
      await writeFile(path.join(repo,file),await readFile(new URL('../../'+file,import.meta.url),'utf8'));
  } else await writeFile(path.join(repo,contract.testPath),"import test from 'node:test'; test('existing',()=>{});\n");
  await writeFile(path.join(repo,contract.path), source);
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'fixture');
  const sha = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'remote', 'add', 'fixture', remote);
  git(repo, 'push', 'fixture', 'candidate/mel-clean-autonomy');
  git(repo, 'config', `url.${pathToFileURL(remote).href}.insteadOf`, 'https://github.com/owner/repo.git');
  const signer=await makeFixtureSigner(dir,repo);
  context.env.MAX3_GIT_SIGNER_FINGERPRINT=signer.fingerprint;
  const { gitTick, gitCommand, deviceRequest } = await prepareAuditGit(context, { source, sha,
    beforeGit: async () => {
      await context.db.prepare(`UPDATE computer_devices SET metadata=json_set(metadata,
        '$.local_compute_enabled',json('false'),'$.local_compute_profile','off',
        '$.local_compute_telemetry.cpu_percent',100,'$.local_compute_telemetry.active_jobs',1)
        WHERE id='pc-1'`).run();
    } });
  assert.equal((await (await maybeHandleComputerApi(deviceRequest('commands'), context.env)).json()).command.id, gitCommand.id);
  const p = JSON.parse(gitCommand.plan_json).steps[0].payload;
  const proof = await executeMax3AuditEdit({ repoRoot: repo, repository: p.repository, branch: p.branch,
    baseSha: p.max3_base_sha, workerSha: p.max3_worker_sha, commandId: gitCommand.id, roadmapId:p.max3_roadmap_id, proposal: p.proposal,
    expectedSignerFingerprint:p.max3_signer_fingerprint,
    assertAuthority: async () => {
      const state = await maybeHandleComputerApi(deviceRequest(`control-state?command_id=${gitCommand.id}`), context.env);
      return state.ok && (await state.json()).permitted === true;
    } });
  assert.equal(p.max3_roadmap_id,roadmapId);
  assert.equal(proof.roadmap_id,roadmapId);
  assert.deepEqual(proof.tests,contract.tests);
  assert.equal(proof.path,contract.path);
  assert.equal(git(repo, 'rev-parse', `${proof.result_ref}^`), sha);
  const response = await maybeHandleComputerApi(deviceRequest('result', { command_id: gitCommand.id, ok: true,
    result: { outputs: [{ action: 'sovereignty.source_control.max3_audit', ...proof }] } }), context.env);
  assert.equal(response.status, 200);
  const outcome=await gitTick;
  assert.equal(outcome.commit_sha, proof.commit_sha);
  assert.equal(outcome.report.roadmap_id,roadmapId);
  assert.equal((await context.repository.get('max3-assignment-test')).result_json.max3_git_result.commit_sha, proof.commit_sha);
  assert.equal((await runAutonomyRuntimeTick(context.env, { repository: context.repository })).commit_sha, proof.commit_sha);
}, { roadmapId }));

test('MAX3 git claim rejects a revoked owner authorization', () => fixture(async context => {
  const { db, env } = context;
  const { gitTick, gitCommand, deviceRequest } = await prepareAuditGit(context);
  await db.prepare("UPDATE max3_authorizations SET status='REVOKED' WHERE owner_id='owner'").run();
  const claim = await (await maybeHandleComputerApi(deviceRequest('commands'), env)).json();
  assert.equal(claim.command, null);
  assert.equal(claim.blocked_command.id, gitCommand.id);
  assert.equal((await gitTick).status, 'MAX3_GIT_FAILED');
}, { roadmapId: 'MEL-AUDIT-03' }));

test('revocation stops an already claimed MAX3 git command', () => fixture(async context => {
  const { db, env } = context;
  const { gitTick, gitCommand, deviceRequest } = await prepareAuditGit(context);
  assert.equal((await (await maybeHandleComputerApi(deviceRequest('commands'), env)).json()).command.id, gitCommand.id);
  await db.prepare("UPDATE max3_authorizations SET status='REVOKED' WHERE owner_id='owner'").run();
  const state = await (await maybeHandleComputerApi(deviceRequest(`control-state?command_id=${gitCommand.id}`), env)).json();
  assert.equal(state.permitted, false);
  await maybeHandleComputerApi(deviceRequest('result', { command_id: gitCommand.id, ok: false,
    error_code: 'COMPUTER_REMOTE_COMMAND_REVOKED', result: { outputs: [] } }), env);
  assert.equal((await gitTick).status, 'MAX3_GIT_FAILED');
}, { roadmapId: 'MEL-AUDIT-03' }));

test('a git command cannot bypass the MAX3 fence by hiding its engine', () => fixture(async context => {
  const { db, env } = context;
  const { gitTick, gitCommand, deviceRequest } = await prepareAuditGit(context);
  const plan = JSON.parse(gitCommand.plan_json);
  delete plan.origin_engine;
  await db.prepare('UPDATE computer_commands SET plan_json=? WHERE id=?').bind(JSON.stringify(plan), gitCommand.id).run();
  const claim = await (await maybeHandleComputerApi(deviceRequest('commands'), env)).json();
  assert.equal(claim.command, null);
  assert.equal(claim.blocked_command.code, 'MAX3_GIT_AUTHORITY_REQUIRED');
  assert.equal((await gitTick).status, 'MAX3_GIT_RECONCILIATION_REQUIRED');
}, { roadmapId: 'MEL-AUDIT-03' }));

test('MAX3 rejects a scoped audit command if the approved launch changes before claim', () => fixture(async context => {
  const { db, env } = context;
  const sha = 'a'.repeat(40);
  await db.prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.launch_approved_sha',?) WHERE bridge_id='mel-autonomy-control'")
    .bind(sha).run();
  const source = preEditSource('src/diagnostics/domain-audit.js');
  const fetchImpl = auditSourceFetch(source);
  const { tick, deviceRequest } = await startCoder(context, { fetchImpl });
  await db.prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.launch_approved_sha',?) WHERE bridge_id='mel-autonomy-control'")
    .bind('b'.repeat(40)).run();
  const claim = await maybeHandleComputerApi(deviceRequest('commands'), env);
  assert.equal((await claim.json()).command, null);
  await tick;
}, { roadmapId: 'MEL-AUDIT-03' }));

test('MAX3 does not dispatch an audit edit without an approved launch SHA', () => fixture(async ({ db, env, repository, authorize }) => {
  await db.prepare("UPDATE computer_devices SET metadata=? WHERE id='pc-1'")
    .bind(JSON.stringify({ local_compute_profile: 'light' })).run();
  assert.equal((await authorize()).status, 200);
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_ASSIGNED');
  env.MAX3_CODER_ENABLED = 'true';
  env.MAX3_MIMO_MODEL_DIGEST = 'a'.repeat(64);
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_CODER_LAUNCH_SHA_REQUIRED');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n, 0);
}, { roadmapId: 'MEL-AUDIT-03' }));

test('MAX3 does not dispatch when the pinned audit source cannot be read', () => fixture(async ({ db, env, repository, authorize }) => {
  await db.prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.launch_approved_sha',?) WHERE bridge_id='mel-autonomy-control'")
    .bind('a'.repeat(40)).run();
  await db.prepare("UPDATE computer_devices SET metadata=? WHERE id='pc-1'")
    .bind(JSON.stringify({ local_compute_profile: 'light' })).run();
  assert.equal((await authorize()).status, 200);
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_ASSIGNED');
  env.MAX3_CODER_ENABLED = 'true';
  env.MAX3_MIMO_MODEL_DIGEST = 'a'.repeat(64);
  const fetchImpl = async url => new URL(url).pathname.includes('/git/ref/heads/')
    ? Response.json({ object: { sha: 'c'.repeat(40) } }) : new Response('', { status: 404 });
  const result = await runAutonomyRuntimeTick(env, { repository, fetchImpl });
  assert.equal(result.status, 'MAX3_CODER_SOURCE_UNAVAILABLE');
  assert.equal(result.code, 'CODE_READ_FAILED');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n, 0);
}, { roadmapId: 'MEL-AUDIT-03' }));

test('MAX3 does not dispatch when the candidate branch advances during source preparation', () => fixture(async ({ db, env, repository, authorize }) => {
  await db.prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.launch_approved_sha',?) WHERE bridge_id='mel-autonomy-control'")
    .bind('a'.repeat(40)).run();
  await db.prepare("UPDATE computer_devices SET metadata=? WHERE id='pc-1'")
    .bind(JSON.stringify({ local_compute_profile: 'light' })).run();
  assert.equal((await authorize()).status, 200);
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_ASSIGNED');
  env.MAX3_CODER_ENABLED = 'true';
  env.MAX3_MIMO_MODEL_DIGEST = 'a'.repeat(64);
  const source = preEditSource('src/diagnostics/domain-audit.js');
  const sourceFetch = auditSourceFetch(source);
  let headReads = 0;
  const fetchImpl = async url => {
    if (new URL(url).pathname.includes('/git/ref/heads/') && ++headReads === 2)
      return Response.json({ object: { sha: 'd'.repeat(40) } });
    return sourceFetch(url);
  };
  assert.equal((await runAutonomyRuntimeTick(env, { repository, fetchImpl })).status, 'MAX3_CODER_CANDIDATE_CHANGED');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n, 0);
}, { roadmapId: 'MEL-AUDIT-03' }));

test('MAX3 correction loop refuses an override read from an older remote revision', () => fixture(async ({ db, env, repository, authorize }) => {
  await db.prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.launch_approved_sha',?) WHERE bridge_id='mel-autonomy-control'")
    .bind('a'.repeat(40)).run();
  await db.prepare("UPDATE computer_devices SET metadata=? WHERE id='pc-1'")
    .bind(JSON.stringify({ local_compute_profile: 'light' })).run();
  assert.equal((await authorize()).status, 200);
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_ASSIGNED');
  env.MAX3_CODER_ENABLED = 'true';
  env.MAX3_ORCHESTRATOR_ENABLED = 'true';
  env.MAX3_MIMO_MODEL_DIGEST = 'a'.repeat(64);
  const source = preEditSource('src/diagnostics/domain-audit.js');
  let headReads = 0;
  const fetchImpl = async url => {
    const requested = new URL(url);
    if (requested.pathname.includes('/git/ref/heads/'))
      return Response.json({ object: { sha: (++headReads === 1 ? 'c' : 'd').repeat(40) } });
    const path = requested.pathname.split('/contents/')[1];
    assert.ok(path);
    const ref = requested.searchParams.get('ref');
    assert.match(ref, /^[cd]{40}$/);
    const content = path === 'src/diagnostics/domain-audit.js' ? source : '/* fixture context */';
    return Response.json({ type: 'file', path, encoding: 'base64',
      content: Buffer.from(content).toString('base64'), size: Buffer.byteLength(content) });
  };
  const result = await runAutonomyRuntimeTick(env, { repository, fetchImpl });
  assert.equal(result.status, 'MAX3_BLOCKED');
  assert.equal(result.waiting_on, 'MAX3_CODER_CONTEXT_BASE_MISMATCH');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n, 0);
}, { roadmapId: 'MEL-AUDIT-03' }));

test('MAX3 rejects a MiMo edit containing extra code', () => fixture(async context => {
  const { db, env, repository } = context;
  await db.prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.launch_approved_sha',?) WHERE bridge_id='mel-autonomy-control'")
    .bind('a'.repeat(40)).run();
  const source = preEditSource('src/diagnostics/domain-audit.js');
  const fetchImpl = auditSourceFetch(source);
  const { tick, command, deviceRequest } = await startCoder(context, { fetchImpl });
  assert.equal((await (await maybeHandleComputerApi(deviceRequest('commands'), env)).json()).command?.id, command.id);
  const response = await maybeHandleComputerApi(deviceRequest('result', { command_id: command.id, ok: true, result: {
    outputs: [{ action: 'sovereignty.ai.invoke', backend: 'ollama-localhost', model: 'mimo-v2.6:9b-q4_K_M',
      model_digest: 'a'.repeat(64), text: 'const week = events.filter(row => time(row?.created_at) >= now - WEEK_MS && time(row?.created_at) <= now); extra();',
      network_scope: 'localhost-only', ollama_cloud_disabled: true }],
  } }), env);
  assert.equal(response.status, 200);
  assert.equal((await tick).status, 'MAX3_CODER_EDIT_INVALID');
  assert.equal((await repository.get('max3-assignment-test')).result_json.max3_coder_result, undefined);
}, { roadmapId: 'MEL-AUDIT-03' }));

test('MAX3 does not publish an edit after the approved launch changes during inference', () => fixture(async context => {
  const { db, env, repository } = context;
  await db.prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.launch_approved_sha',?) WHERE bridge_id='mel-autonomy-control'")
    .bind('a'.repeat(40)).run();
  const source = preEditSource('src/diagnostics/domain-audit.js');
  const fetchImpl = auditSourceFetch(source);
  const { tick, command, deviceRequest } = await startCoder(context, { fetchImpl });
  assert.equal((await (await maybeHandleComputerApi(deviceRequest('commands'), env)).json()).command?.id, command.id);
  const response = await maybeHandleComputerApi(deviceRequest('result', { command_id: command.id, ok: true, result: {
    outputs: [{ action: 'sovereignty.ai.invoke', backend: 'ollama-localhost', model: 'mimo-v2.6:9b-q4_K_M',
      model_digest: 'a'.repeat(64), text: 'const week = events.filter(row => time(row?.created_at) >= now - WEEK_MS && time(row?.created_at) <= now);',
      network_scope: 'localhost-only', ollama_cloud_disabled: true }],
  } }), env);
  assert.equal(response.status, 200);
  await db.prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.launch_approved_sha',?) WHERE bridge_id='mel-autonomy-control'")
    .bind('b'.repeat(40)).run();
  const result = await tick;
  assert.equal(result.status, 'MAX3_CODER_RESULT_AUTHORITY_REQUIRED');
  assert.equal(result.code, 'MAX3_LAUNCH_CHANGED');
  assert.equal((await repository.get('max3-assignment-test')).result_json.max3_coder_result, undefined);
}, { roadmapId: 'MEL-AUDIT-03' }));

test('MAX3 dispatches one MiMo command through actual claim and records the answer without MAX2', () => fixture(async context => {
  const { db, env, repository } = context;
  const { tick, command, deviceRequest } = await startCoder(context);
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_CODER_QUEUED');
  const claim = await maybeHandleComputerApi(deviceRequest('commands'), env);
  const payload = await claim.json();
  assert.equal(payload.command.id, command.id, JSON.stringify(payload));
  assert.equal(payload.command.plan.origin_engine, 'MAX3');
  assert.equal(payload.command.plan.steps[0].payload.model, 'mimo-v2.6:9b-q4_K_M');
  assert.equal(isMax2PinnedCommand(payload.command.plan), false);
  assert.equal((await readMax2LocalCommandClaimFence({ env, row: command, plan: payload.command.plan })).ok, false);
  assert.equal((await (await maybeHandleComputerApi(deviceRequest('commands'), env)).json()).command, null);
  const control = await maybeHandleComputerApi(deviceRequest('control-state?command_id=' + command.id), env);
  assert.equal((await control.json()).permitted, true);
  const response = await maybeHandleComputerApi(deviceRequest('result', { command_id: command.id, ok: true, result: {
    outputs: [{ action: 'sovereignty.ai.invoke', backend: 'ollama-localhost', model: 'mimo-v2.6:9b-q4_K_M',
      model_digest: 'a'.repeat(64), text: 'Inspecter le test existant.', network_scope: 'localhost-only',
      ollama_cloud_disabled: true }],
  } }), env);
  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  const finished = await tick;
  assert.equal(finished.status, 'MAX3_CODER_ANSWERED');
  assert.equal(finished.response, 'Inspecter le test existant.');
  assert.equal(finished.context_admission_verified, false);
  const saved = await repository.get('max3-assignment-test');
  assert.equal(saved.result_json.max3_coder_result.text, 'Inspecter le test existant.');
  assert.equal(saved.status, 'MAX3_ASSIGNED');
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_CODER_ANSWERED');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n, 1);
}));

for (const scenario of ['disabled', 'revoked', 'missing-grant', 'stopped', 'forged', 'origin', 'model', 'digest', 'scope']) {
  test(`MAX3 claim rejects ${scenario} before execution`, () => fixture(async context => {
    const { db, env } = context;
    const { tick, command, deviceRequest } = await startCoder(context);
    if (scenario === 'disabled') env.MAX3_CODER_ENABLED = 'false';
    if (scenario === 'revoked') await db.prepare("UPDATE max3_authorizations SET status='REVOKED'").run();
    if (scenario === 'missing-grant') await db.prepare('DELETE FROM max3_authorizations').run();
    if (scenario === 'scope') await db.prepare("UPDATE max3_authorizations SET scope_json='{}'").run();
    if (scenario === 'stopped') await db.prepare("UPDATE dev_bridge_state SET status='PAUSED' WHERE bridge_id='mel-autonomy-control'").run();
    if (['forged', 'origin', 'model', 'digest'].includes(scenario)) {
      const plan = JSON.parse(command.plan_json);
      if (scenario === 'forged') plan.steps[0].payload.max3_job_id = 'another-job';
      if (scenario === 'origin') delete plan.origin_engine;
      if (scenario === 'model') plan.steps[0].payload.model = 'other-model';
      if (scenario === 'digest') plan.steps[0].payload.model_digest = 'b'.repeat(64);
      await db.prepare('UPDATE computer_commands SET plan_json=? WHERE id=?')
        .bind(JSON.stringify(plan), command.id).run();
    }
    const claim = await maybeHandleComputerApi(deviceRequest('commands'), env);
    const payload = await claim.json();
    assert.equal(payload.command, null, JSON.stringify(payload));
    const row = await db.prepare('SELECT status FROM computer_commands WHERE id=?').bind(command.id).first();
    assert.equal(row.status, 'FAILED');
    await tick;
  }));
}

test('revocation racing the claim prevents delivery', () => fixture(async context => {
    const { db, env } = context;
    const { tick, command, deviceRequest } = await startCoder(context);
    const prepare = db.prepare.bind(db);
    let intercepted = false;
    db.prepare = sql => {
      const statement = prepare(sql);
      if (sql.startsWith('UPDATE computer_commands SET status=?,claimed_at=?')) {
        const bind = statement.bind.bind(statement);
        statement.bind = (...values) => {
          bind(...values);
          const run = statement.run.bind(statement);
          statement.run = async () => {
            if (!intercepted) {
              intercepted = true;
              await prepare("UPDATE max3_authorizations SET status='REVOKED'").run();
            }
            return run();
          };
          return statement;
        };
      }
      return statement;
    };
    const claim = await maybeHandleComputerApi(deviceRequest('commands'), env);
    assert.equal((await claim.json()).command, null);
    assert.equal(intercepted, true);
    assert.equal((await prepare('SELECT status FROM computer_commands WHERE id=?').bind(command.id).first()).status, 'FAILED');
    await tick;
}));

test('MAX3 running command loses authority immediately on revocation', () => fixture(async context => {
  const { db, env } = context;
  const { tick, command, deviceRequest } = await startCoder(context);
  const claim = await maybeHandleComputerApi(deviceRequest('commands'), env);
  assert.equal((await claim.json()).command?.id, command.id);
  await db.prepare("UPDATE max3_authorizations SET status='REVOKED'").run();
  const control = await maybeHandleComputerApi(deviceRequest('control-state?command_id=' + command.id), env);
  assert.equal((await control.json()).permitted, false);
  await db.prepare("UPDATE computer_commands SET status='FAILED',error_code='STOPPED' WHERE id=?").bind(command.id).run();
  await tick;
}));

test('MAX3 running command loses authority on owner stop', () => fixture(async context => {
  const { db, env } = context;
  const { tick, command, deviceRequest } = await startCoder(context);
  assert.equal((await (await maybeHandleComputerApi(deviceRequest('commands'), env)).json()).command?.id, command.id);
  await db.prepare("UPDATE dev_bridge_state SET status='PAUSED' WHERE bridge_id='mel-autonomy-control'").run();
  const control = await maybeHandleComputerApi(deviceRequest('control-state?command_id=' + command.id), env);
  assert.equal((await control.json()).permitted, false);
  await db.prepare("UPDATE computer_commands SET status='FAILED',error_code='STOPPED' WHERE id=?").bind(command.id).run();
  await tick;
}));

test('revocation before result processing prevents publishing the answer to MEL', () => fixture(async context => {
  const { db, env, repository, job } = context;
  const { tick, command, deviceRequest } = await startCoder(context);
  assert.equal((await (await maybeHandleComputerApi(deviceRequest('commands'), env)).json()).command?.id, command.id);
  const response = await maybeHandleComputerApi(deviceRequest('result', { command_id: command.id, ok: true, result: {
    outputs: [{ action: 'sovereignty.ai.invoke', backend: 'ollama-localhost', model: 'mimo-v2.6:9b-q4_K_M',
      model_digest: 'a'.repeat(64), text: 'proposition', network_scope: 'localhost-only', ollama_cloud_disabled: true }],
  } }), env);
  assert.equal(response.status, 200);
  await db.prepare("UPDATE max3_authorizations SET status='REVOKED'").run();
  assert.equal((await tick).status, 'MAX3_CODER_RESULT_AUTHORITY_REQUIRED');
  assert.equal((await repository.get(job.id)).result_json.max3_coder_result, undefined);
}));

test('the runtime hands an assigned mission to the correction-loop driver only when the orchestrator flag is on', () => fixture(async ({ db, env, repository, job, authorize }) => {
  assert.equal((await authorize()).status, 200);
  assert.equal((await runAutonomyRuntimeTick(env, { repository })).status, 'MAX3_ASSIGNED');
  const calls = [];
  const max3Driver = async (driverEnv, driverJob, task, options) => {
    calls.push({ job: driverJob.id, roadmap: task.roadmapId, workerSha: options.workerSha });
    return { status: 'MAX3_WAITING', advanced: false, waiting_on: 'MAX3_CODER_QUEUED' };
  };
  const base = { ...env, MAX3_CODER_ENABLED: 'true', MAX3_MIMO_MODEL_DIGEST: 'a'.repeat(64) };
  await db.prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.launch_approved_sha',?) WHERE bridge_id='mel-autonomy-control'")
    .bind('d'.repeat(40)).run();
  // Flag off: the legacy single-edit path runs and the driver is never consulted.
  await runAutonomyRuntimeTick(base, { repository, max3Driver, fetchImpl: async () => new Response('{}', { status: 500 }) }).catch(() => {});
  assert.equal(calls.length, 0);
  const result = await runAutonomyRuntimeTick({ ...base, MAX3_ORCHESTRATOR_ENABLED: 'true' }, { repository, max3Driver });
  assert.equal(result.status, 'MAX3_WAITING');
  assert.deepEqual(calls, [{ job: job.id, roadmap: 'MEL-FOUNDER-02', workerSha: 'd'.repeat(40) }]);
  const mission = await new Max3MissionJournal(db).get(job.id);
  assert.equal(mission.state, 'READING_CONTEXT');
}));

test('MAX3 observes and persists exact-SHA CI only after a recorded Git receipt and never redispatches',()=>fixture(async context=>{
  const {db,env,repository}=context;
  const {gitTick,gitCommand,deviceRequest}=await prepareAuditGit(context);
  const p=JSON.parse(gitCommand.plan_json).steps[0].payload;
  const commit='d'.repeat(40),blob='e'.repeat(40);
  assert.equal((await (await maybeHandleComputerApi(deviceRequest('commands'),env)).json()).command.id,gitCommand.id);
  const receipt={action:'sovereignty.source_control.max3_audit',commit_sha:commit,base_sha:p.max3_base_sha,
    worker_sha:p.max3_worker_sha,path:p.proposal.path,roadmap_id:p.max3_roadmap_id,tests:['max3-audit-regression','domain-audit'],
    result_ref:`refs/max3/${gitCommand.id}`,signature_verified:true,signer_fingerprint:env.MAX3_GIT_SIGNER_FINGERPRINT};
  assert.equal((await maybeHandleComputerApi(deviceRequest('result',{command_id:gitCommand.id,ok:true,result:{outputs:[receipt]}}),env)).status,200);
  assert.equal((await gitTick).status,'MAX3_GIT_COMMITTED');
  const jobId='max3-assignment-test';
  const originalReport=(await repository.get(jobId)).result_json.max3_report;
  env.MAX3_CI_OBSERVATION_ENABLED='true';
  env.MAX3_CI_REQUIRED_POLICY_JSON=JSON.stringify([{workflow_id:11,job:'validate',step:'Suite'},{workflow_id:12,job:'runtime',step:'Native'}]);
  env.MEL_GITHUB_TOKEN='inert-fixture-token';
  let calls=0;
  let available=false;
  let conclusion='success';
  const fetchImpl=async url=>{
    calls++;
    const u=new URL(url),path=u.pathname;
    assert.equal(u.origin,'https://api.github.com');
    if(!available)return new Response(null,{status:404});
    if(path.endsWith('/commits/'+commit))return Response.json({sha:commit,parents:[{sha:p.max3_base_sha}],
      commit:{verification:{verified:true,reason:'valid'},message:'fix(audit): exclude future chat events\n\nCo-authored-by: copilot-swe-agent[bot] <198982749+Copilot@users.noreply.github.com>'},
      files:[{filename:p.proposal.path,status:'modified',sha:blob}]});
    if(path.includes('/contents/')){
      const isBase=u.searchParams.get('ref')===p.max3_base_sha;
      const content=isBase?p.proposal.before:p.proposal.after;
      return Response.json({path:p.proposal.path,type:'file',encoding:'base64',sha:isBase?'f'.repeat(40):blob,size:Buffer.byteLength(content),content:Buffer.from(content).toString('base64')});
    }
    if(path.endsWith('/actions/runs'))return Response.json({total_count:2,workflow_runs:[11,12].map(id=>({
      workflow_id:id,id:id+100,run_attempt:1,head_sha:commit,repository:{full_name:'owner/repo'},head_repository:{full_name:'owner/repo'},event:'pull_request',status:'completed',conclusion}))});
    const match=/\/actions\/runs\/(111|112)\/attempts\/1\/jobs$/.exec(path);
    assert.ok(match,path);
    const id=Number(match[1]);
    return Response.json({total_count:1,jobs:[{id:id+100,run_id:id,head_sha:commit,name:id===111?'validate':'runtime',
      status:'completed',conclusion:'success',steps:[{name:id===111?'Suite':'Native',status:'completed',conclusion:'success'}]}]});
  };
  assert.equal((await runAutonomyRuntimeTick(env,{repository,fetchImpl})).status,'MAX3_CI_REMOTE_UNAVAILABLE');
  const unavailable=(await repository.get(jobId)).result_json;
  assert.equal(unavailable.max3_ci_observation.verified,false);
  assert.equal(unavailable.max3_ci_observation.status,'MAX3_CI_REMOTE_UNAVAILABLE');
  assert.equal(unavailable.max3_ci_last_verified,null);
  available=true;
  const observed=await runAutonomyRuntimeTick(env,{repository,fetchImpl});
  assert.equal(observed.status,'MAX3_CI_OBSERVED');
  assert.equal(observed.ci_observation.verified,true);
  const persisted=await repository.get(jobId);
  assert.deepEqual(persisted.result_json.max3_ci_observation,observed.ci_observation);
  assert.deepEqual(persisted.result_json.max3_ci_last_verified,observed.ci_observation);
  assert.deepEqual(persisted.result_json.max3_report,originalReport);
  assert.equal(persisted.status,'MAX3_ASSIGNED');
  assert.equal((await runAutonomyRuntimeTick(env,{repository,fetchImpl})).status,'MAX3_CI_OBSERVED');
  assert.equal((await repository.get(jobId)).updated_at,persisted.updated_at);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n,2);
  conclusion='failure';
  const red=await runAutonomyRuntimeTick(env,{repository,fetchImpl});
  assert.equal(red.status,'MAX3_CI_RUN_NOT_SUCCESSFUL');
  const redPersisted=await repository.get(jobId);
  assert.equal(redPersisted.result_json.max3_ci_observation.verified,false);
  assert.equal(redPersisted.result_json.max3_ci_observation.commit_sha,commit);
  assert.deepEqual(redPersisted.result_json.max3_ci_last_verified,observed.ci_observation);
  assert.deepEqual(redPersisted.result_json.max3_report,originalReport);
  assert.equal((await runAutonomyRuntimeTick(env,{repository,fetchImpl})).status,'MAX3_CI_RUN_NOT_SUCCESSFUL');
  assert.equal((await repository.get(jobId)).updated_at,redPersisted.updated_at);
  available=false;
  assert.equal((await runAutonomyRuntimeTick(env,{repository,fetchImpl})).status,'MAX3_CI_REMOTE_UNAVAILABLE');
  assert.deepEqual((await repository.get(jobId)).result_json.max3_ci_last_verified,observed.ci_observation);
  available=true;conclusion='success';
  const recovered=await runAutonomyRuntimeTick(env,{repository,fetchImpl});
  assert.equal(recovered.status,'MAX3_CI_OBSERVED');
  assert.equal(recovered.ci_observation.verified,true);
  assert.deepEqual((await repository.get(jobId)).result_json.max3_ci_last_verified,recovered.ci_observation);
  const originalPolicy=env.MAX3_CI_REQUIRED_POLICY_JSON;
  // Expanding the policy makes the previous green insufficient, even though
  // the same two old workflows are still green for this exact receipt.
  env.MAX3_CI_REQUIRED_POLICY_JSON=JSON.stringify([...JSON.parse(originalPolicy),
    {workflow_id:13,job:'package',step:'Package validation'}]);
  const expanded=await runAutonomyRuntimeTick(env,{repository,fetchImpl});
  assert.equal(expanded.status,'MAX3_CI_RUN_MISSING');
  const expandedPersisted=(await repository.get(jobId)).result_json;
  assert.equal(expandedPersisted.max3_ci_observation.verified,false);
  assert.equal(expandedPersisted.max3_ci_last_verified,null);
  assert.deepEqual(expandedPersisted.max3_report,originalReport);
  assert.equal((await repository.get(jobId)).status,'MAX3_ASSIGNED');
  env.MAX3_CI_REQUIRED_POLICY_JSON=originalPolicy;
  const requalified=await runAutonomyRuntimeTick(env,{repository,fetchImpl});
  assert.equal(requalified.status,'MAX3_CI_OBSERVED');
  assert.equal(requalified.ci_observation.verified,true);
  assert.deepEqual((await repository.get(jobId)).result_json.max3_ci_last_verified,requalified.ci_observation);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n,2);
  const before=calls;
  await db.prepare("UPDATE dev_bridge_state SET status='PAUSED' WHERE bridge_id='mel-autonomy-control'").run();
  assert.equal((await runAutonomyRuntimeTick(env,{repository,fetchImpl})).status,'PAUSED');
  assert.equal(calls,before);
  assert.deepEqual((await repository.get(jobId)).result_json.max3_ci_observation,requalified.ci_observation);
},{roadmapId:'MEL-AUDIT-03'}));

test('MAX3 correction loop receives a live authority check and cannot advance after owner revocation',()=>fixture(async({db,env,repository,job,authorize})=>{
  assert.equal((await authorize()).status,200);
  assert.equal((await runAutonomyRuntimeTick(env,{repository})).status,'MAX3_ASSIGNED');
  env.MAX3_CODER_ENABLED='true';
  env.MAX3_ORCHESTRATOR_ENABLED='true';
  await db.prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.launch_approved_sha',?) WHERE bridge_id='mel-autonomy-control'").bind('a'.repeat(40)).run();
  const max3Driver=async(_env,_job,_task,{checkAuthority})=>{
    assert.equal(await checkAuthority(),true);
    await db.prepare("UPDATE max3_authorizations SET status='REVOKED'").run();
    assert.equal(await checkAuthority(),false);
    return {status:'MAX3_WAITING',advanced:false};
  };
  assert.equal((await runAutonomyRuntimeTick(env,{repository,max3Driver})).status,'MAX3_STOPPED');
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM computer_commands").first()).n,0);
  assert.equal((await new Max3MissionJournal(db).get(job.id)).state,'READING_CONTEXT');
  assert.equal((await repository.get(job.id)).result_json.max3_checkpoint,undefined);
}));
