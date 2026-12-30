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

for(const scenario of ['owner-stop','grant-revoked','maintenance','device-revoked','assignment-changed','control-epoch']) {
  test('journal CAS refuses '+scenario+' arriving after the runtime authority read', () => fixture(async ({db,env,repository,job,authorize}) => {
    assert.equal((await authorize()).status,200);
    assert.equal((await runMax3RuntimeTick(env,{repository})).status,'MAX3_ASSIGNED');
    const journal=new Max3MissionJournal(db);
    const before=await journal.get(job.id);
    assert.equal(before.state,'PLANNING');
    const prepare=db.prepare.bind(db);
    let injected=false,driverCalls=0;
    db.prepare=sql=>{
      const statement=prepare(sql);
      if(!/^UPDATE max3_missions SET version=/.test(sql))return statement;
      const run=statement.run.bind(statement);
      statement.run=async()=>{
        if(!injected){
          injected=true;
          if(scenario==='owner-stop')await prepare("UPDATE dev_bridge_state SET status='PAUSED',metadata_json=json_set(metadata_json,'$.owner_stopped',json('true'),'$.paused',json('true')) WHERE bridge_id='mel-autonomy-control'").run();
          if(scenario==='grant-revoked')await prepare("UPDATE max3_authorizations SET status='REVOKED' WHERE owner_id='owner'").run();
          if(scenario==='device-revoked')await prepare("UPDATE permission_device_bindings SET revoked_at=2 WHERE device_id='pc-1'").run();
          if(scenario==='assignment-changed')await prepare("UPDATE dev_jobs SET result_json=json_set(result_json,'$.max3_assignment.device_id','foreign') WHERE id=?").bind(job.id).run();
          if(scenario==='control-epoch')await prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.owner_control_version',2) WHERE bridge_id='mel-autonomy-control'").run();
          if(scenario==='maintenance')await prepare("INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES('mel-global-maintenance-fence',1,'PAUSED','{}')").run();
        }
        return run();
      };
      return statement;
    };
    const result=await runMax3RuntimeTick({...env,MAX3_CODER_ENABLED:'true',MAX3_ORCHESTRATOR_ENABLED:'true'},
      {repository,driver:async()=>{driverCalls++;return {status:'MAX3_WAITING',advanced:false};}});
    assert.equal(injected,true);
    assert.equal(result.status,'MAX3_STOPPED');
    assert.equal(result.advanced,false);
    assert.equal(driverCalls,0);
    assert.deepEqual(await journal.get(job.id),before);
  }));
}

test('STOP after assignment commit leaves the received journal intact; explicit resume reconciles the same assignment',()=>fixture(async({db,env,repository,job,authorize})=>{
  assert.equal((await authorize()).status,200);
  const prepare=db.prepare.bind(db);
  let interrupted=false;
  db.prepare=sql=>{
    const statement=prepare(sql);
    if(!/^UPDATE max3_missions SET version=/.test(sql))return statement;
    const run=statement.run.bind(statement);
    statement.run=async()=>{
      if(!interrupted){
        interrupted=true;
        await prepare("UPDATE dev_bridge_state SET status='PAUSED',metadata_json=? WHERE bridge_id='mel-autonomy-control'")
          .bind(JSON.stringify({paused:true,owner_stopped:true,owner_control_version:2})).run();
      }
      return run();
    };
    return statement;
  };
  assert.equal((await runMax3RuntimeTick(env,{repository})).status,'MAX3_STOPPED');
  assert.equal(interrupted,true);
  const journal=new Max3MissionJournal(db);
  assert.equal((await journal.get(job.id)).state,'RECEIVED');
  const assigned=await repository.get(job.id);
  assert.equal(assigned.status,'MAX3_ASSIGNED');
  assert.equal((await runMax3RuntimeTick(env,{repository})).status,'PAUSED');
  await prepare("UPDATE dev_bridge_state SET status='MAX_AUTONOMY',metadata_json=? WHERE bridge_id='mel-autonomy-control'")
    .bind(JSON.stringify({paused:false,max_autonomy:true,owner_control_version:3})).run();
  assert.equal((await runMax3RuntimeTick(env,{repository})).status,'MAX3_ASSIGNED');
  assert.equal((await journal.get(job.id)).state,'PLANNING');
  const resumed=await repository.get(job.id);
  assert.equal(resumed.result_json.max3_assignment.owner_control_version,3);
  assert.equal(resumed.result_json.max3_assignment.authorization_id,assigned.result_json.max3_assignment.authorization_id);
  assert.equal((await prepare("SELECT COUNT(*) AS n FROM permission_audit WHERE action='MAX3_JOB_ASSIGNED'").first()).n,1);
}));

test('STOP before recording an already received coder result preserves that receipt without advancing journal or rerunning the driver',()=>fixture(async({db,env,repository,job,authorize})=>{
  assert.equal((await authorize()).status,200);
  assert.equal((await runMax3RuntimeTick(env,{repository})).status,'MAX3_ASSIGNED');
  const active={...env,MAX3_CODER_ENABLED:'true',MAX3_ORCHESTRATOR_ENABLED:'true'};
  const wait={status:'MAX3_WAITING',advanced:false};
  await runMax3RuntimeTick(active,{repository,driver:async()=>wait});
  const journal=new Max3MissionJournal(db);
  const before=await journal.get(job.id);
  assert.equal(before.state,'READING_CONTEXT');
  const prepare=db.prepare.bind(db);
  let interrupted=false,driverCalls=0;
  db.prepare=sql=>{
    const statement=prepare(sql);
    if(!/^UPDATE max3_missions SET version=/.test(sql))return statement;
    const run=statement.run.bind(statement);
    statement.run=async()=>{
      if(!interrupted){
        interrupted=true;
        await prepare("UPDATE dev_bridge_state SET status='PAUSED',metadata_json=? WHERE bridge_id='mel-autonomy-control'")
          .bind(JSON.stringify({paused:true,owner_stopped:true,owner_control_version:2})).run();
      }
      return run();
    };
    return statement;
  };
  const id='33333333-3333-4333-8333-333333333333';
  const driver=async()=>{
    driverCalls++;
    await prepare("UPDATE dev_jobs SET result_json=json_set(result_json,'$.max3_coder',json(?),'$.max3_coder_result',json(?)) WHERE id=?")
      .bind(JSON.stringify({command_id:id}),JSON.stringify({command_id:id,text:'verified fixture'}),job.id).run();
    return wait;
  };
  const stopped=await runMax3RuntimeTick(active,{repository,driver});
  assert.equal(stopped.status,'MAX3_STOPPED');
  assert.equal(interrupted,true);
  assert.deepEqual(await journal.get(job.id),before);
  assert.equal((await repository.get(job.id)).result_json.max3_coder_result.command_id,id);
  assert.equal((await runMax3RuntimeTick(active,{repository,driver})).status,'PAUSED');
  assert.equal(driverCalls,1);
}));

test('two authorized ticks reconcile an interrupted journal without duplicating transitions',()=>fixture(async({db,env,repository,job,authorize})=>{
  assert.equal((await authorize()).status,200);
  assert.equal((await runMax3RuntimeTick(env,{repository})).status,'MAX3_ASSIGNED');
  await db.prepare("UPDATE max3_missions SET version=0,document=json_set(document,'$.version',0,'$.state','RECEIVED','$.history',json('[]')) WHERE id=?").bind(job.id).run();
  const ticks=await Promise.all([runMax3RuntimeTick(env,{repository}),runMax3RuntimeTick(env,{repository})]);
  assert.deepEqual(ticks.map(tick=>tick.status),['MAX3_ASSIGNED','MAX3_ASSIGNED']);
  const mission=await new Max3MissionJournal(db).get(job.id);
  assert.equal(mission.state,'PLANNING');
  assert.deepEqual(mission.history.map(event=>event.to),['VALIDATING','PLANNING']);
}));
