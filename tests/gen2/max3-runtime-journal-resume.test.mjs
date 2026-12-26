import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from '../helpers/sqlite-d1.mjs';
import { D1DevJobRepository } from '../../src/dev/d1-dev-job-repository.js';
import { flattenRoadmap } from '../../src/roadmap/master-roadmap.js';
import { roadmapCodeMissionContext, roadmapCodeMissionGoal } from '../../src/evolution/roadmap-code-missions.js';
import { maybeHandlePermissionBroker } from '../../src/security/permission-broker.js';
import { runMax3RuntimeTick } from '../../src/max3/runtime.js';
import { Max3MissionJournal } from '../../src/max3/mission-journal.js';

function request(path, body, authenticated = true) {
  return new Request(`https://mel.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json',
      ...(authenticated ? { authorization: `Basic ${btoa('owner:password')}` } : {}) },
    body: JSON.stringify(body),
  });
}

async function fixture(fn, { createJob = true, roadmapId = 'MEL-LIFE-01' } = {}) {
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


test('orchestrated runtime records only the verified coder receipt, not a queued or failed attempt', () => fixture(async ({ db, env, repository, job, authorize }) => {
  assert.equal((await authorize()).status, 200);
  assert.equal((await runMax3RuntimeTick(env, { repository })).status, 'MAX3_ASSIGNED');
  const active = { ...env, MAX3_CODER_ENABLED: 'true', MAX3_ORCHESTRATOR_ENABLED: 'true' };
  const first = '11111111-1111-4111-8111-111111111111';
  const second = '22222222-2222-4222-8222-222222222222';
  const journal = new Max3MissionJournal(db);
  const tick = driver => runMax3RuntimeTick(active, { repository, driver });
  const wait = { status: 'MAX3_WAITING', advanced: false };
  await tick(async () => {
    await db.prepare("UPDATE dev_jobs SET result_json=json_set(result_json,'$.max3_coder',json(?)) WHERE id=?")
      .bind(JSON.stringify({ command_id: first }), job.id).run();
    return wait;
  });
  assert.equal((await journal.get(job.id)).state, 'READING_CONTEXT');
  await tick(async () => {
    await db.prepare("UPDATE dev_jobs SET result_json=json_set(result_json,'$.max3_attempt_archive',json(?),'$.max3_coder',json(?)) WHERE id=?")
      .bind(JSON.stringify([{ max3_coder: { command_id: first } }]), JSON.stringify({ command_id: second }), job.id).run();
    return wait;
  });
  assert.equal((await journal.get(job.id)).state, 'READING_CONTEXT');
  await tick(async () => {
    await db.prepare("UPDATE dev_jobs SET result_json=json_set(result_json,'$.max3_coder_result',json(?)) WHERE id=?")
      .bind(JSON.stringify({ command_id: second, text: 'verified example' }), job.id).run();
    return wait;
  });
  const verified = await journal.get(job.id);
  assert.equal(verified.state, 'CODING');
  assert.equal(verified.history.at(-1).evidence, 'command:' + second);
  await tick(async () => wait);
  assert.deepEqual(await journal.get(job.id), verified);
}));

test('runtime supplies canonical consultation only under its flag and refuses a revoked assignment before dispatch', () => fixture(async ({ db, env, repository, job, authorize }) => {
  assert.equal((await authorize()).status, 200);
  assert.equal((await runMax3RuntimeTick(env, { repository })).status, 'MAX3_ASSIGNED');
  const active = { ...env, MAX3_CODER_ENABLED: 'true', MAX3_ORCHESTRATOR_ENABLED: 'true' };
  const wait = { status: 'MAX3_WAITING', advanced: false };
  let driverCalls = 0;
  await runMax3RuntimeTick(active, { repository, driver: async (_env, _job, _task, options) => {
    driverCalls++;
    assert.equal(options.consult, null);
    return wait;
  } });
  await runMax3RuntimeTick({ ...active, MAX3_CHATGPT_CONSULT_ENABLED: 'true' }, { repository,
    driver: async (_env, _job, _task, options) => {
      driverCalls++;
      assert.equal(typeof options.consult, 'function');
      await db.prepare("UPDATE max3_authorizations SET status='REVOKED' WHERE owner_id=?").bind('owner').run();
      await assert.rejects(options.consult({ key: job.id + ':2', question: 'Diagnostic' }),
        { code: 'MAX3_CHATGPT_AUTHORITY_REVOKED' });
      return wait;
    } });
  assert.equal(driverCalls, 2);
}));
