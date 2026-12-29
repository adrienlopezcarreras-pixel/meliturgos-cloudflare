import { preEditSource } from '../helpers/max3-pre-edit.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from '../helpers/sqlite-d1.mjs';
import { D1DevJobRepository } from '../../src/dev/d1-dev-job-repository.js';
import { driveMax3Mission } from '../../src/max3/mission-driver.js';

const task = { roadmapId: 'MEL-X', contractRevision: 'rev-1', goal: 'Corriger le filtre', acceptance: ['tests verts'], files: ['src/a.js'] };
const FILE = [{ path: 'src/a.js', content: 'const a = 1;\n' }];

async function fixture(fn) {
  const db = sqliteD1();
  try {
    const repository = new D1DevJobRepository(db);
    await repository.init();
    await db.prepare(`INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json)
      VALUES('mel-autonomy-control',1,'MAX_AUTONOMY',?)`)
      .bind(JSON.stringify({ max_autonomy: true, paused: false, owner_control_version: 1, launch_approved_sha: 'a'.repeat(40) })).run();
    const job = await repository.create({ id: 'drv-1', requested_by: 'mel-autonomy', goal: 'g', optional_context: {} });
    await db.prepare('CREATE TABLE max3_authorizations(owner_id TEXT, authorization_id TEXT, device_id TEXT, repository TEXT, base_ref TEXT, scope_json TEXT, status TEXT)').run();
    await db.prepare('CREATE TABLE permission_device_bindings(owner_id TEXT, device_id TEXT, token_hash TEXT, revoked_at INTEGER)').run();
    await db.prepare("INSERT INTO max3_authorizations VALUES('owner','grant-1','pc-1','owner/repo','main',?,'ACTIVE')").bind(JSON.stringify({'MEL-X':'rev-1'})).run();
    await db.prepare("INSERT INTO permission_device_bindings VALUES('owner','pc-1','hash',NULL)").run();
    await db.prepare("INSERT INTO computer_devices(id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at) VALUES('pc-1','hash','PC','windows','[]','[]',0,1,1)").run();
    await db.prepare("UPDATE dev_jobs SET status='MAX3_ASSIGNED',result_json=? WHERE id='drv-1'")
      .bind(JSON.stringify({ max3_assignment: { owner:'owner', authorization_id:'grant-1', device_id:'pc-1',
        repository:'owner/repo', base_ref:'main', owner_control_version:1, job_created_at:job.created_at, task } })).run();
    await fn({ db, env: { DB: db }, job });
  } finally { db.close(); }
}

const state = async db => JSON.parse((await db.prepare("SELECT result_json FROM dev_jobs WHERE id='drv-1'").first()).result_json);

// Fake Companion/MiMo: results are keyed on the receipt stored in D1 like the real adapters.
function executors(script) {
  const calls = { coder: 0, git: 0, prompts: [] };
  const runCoder = async (env, job, t, { promptOverride }) => {
    calls.coder += 1; calls.prompts.push(promptOverride);
    const step = script.coder.shift();
    if (step.status !== 'MAX3_CODER_ANSWERED') {
      if (step.status === 'MAX3_CODER_EDIT_INVALID')
        await env.DB.prepare(`UPDATE dev_jobs SET result_json=json_set(result_json,'$.max3_coder',json(?)) WHERE id=?`)
          .bind(JSON.stringify({ command_id: `c${calls.coder}` }), job.id).run();
      return step;
    }
    await env.DB.prepare(`UPDATE dev_jobs SET result_json=json_set(result_json,'$.max3_coder',json(?),'$.max3_coder_result',json(?)) WHERE id=?`)
      .bind(JSON.stringify({ command_id: `c${calls.coder}` }), JSON.stringify({ command_id: `c${calls.coder}`, proposal: { path: 'src/a.js' } }), job.id).run();
    return step;
  };
  const runGit = async (env, job) => {
    calls.git += 1;
    const step = script.git.shift();
    if (['MAX3_GIT_COMMITTED', 'MAX3_GIT_FAILED', 'MAX3_GIT_RESULT_INVALID'].includes(step.status))
      await env.DB.prepare(`UPDATE dev_jobs SET result_json=json_set(result_json,'$.max3_git',json(?)) WHERE id=?`)
        .bind(JSON.stringify({ command_id: `g${calls.git}` }), job.id).run();
    return step;
  };
  return { calls, runCoder, runGit };
}
const common = ex => ({ workerSha: 'a'.repeat(40), readFile: async () => FILE, runCoder: ex.runCoder, runGit: ex.runGit });

test('the driver stops on a pending Companion step, resumes the same attempt and never double-dispatches', () => fixture(async ({ db, env, job }) => {
  const ex = executors({ coder: [{ status: 'MAX3_CODER_QUEUED' }, { status: 'MAX3_CODER_ANSWERED', response: 'const a = 2;' }],
    git: [{ status: 'MAX3_GIT_COMMITTED', commit_sha: 'b'.repeat(40), path: 'src/a.js', result_ref: 'refs/max3/x' }] });
  const first = await driveMax3Mission(env, job, task, common(ex));
  assert.equal(first.status, 'MAX3_WAITING');
  assert.equal(first.waiting_on, 'MAX3_CODER_QUEUED');
  assert.equal((await state(db)).max3_checkpoint.attempts.length, 1);
  const second = await driveMax3Mission(env, job, task, common(ex));
  assert.equal(second.status, 'MAX3_GIT_COMMITTED');
  const saved = await state(db);
  assert.equal(saved.max3_checkpoint.attempts.length, 1, 'the interrupted attempt was resumed, not duplicated');
  assert.equal(ex.calls.git, 1);
  assert.equal(saved.max3_mission_report.outcome, 'COMMITTED');
  assert.equal(saved.max3_mission_report.done, false);
  assert.equal(saved.max3_mission_report.model, 'mimo-v2.6:9b-q4_K_M');
  assert.match(ex.calls.prompts[0], /FICHIER src\/a\.js/);
  const third = await driveMax3Mission(env, job, task, common(ex));
  assert.deepEqual(third, second);
  assert.deepEqual(await state(db), saved);
  assert.equal(ex.calls.coder, 2);
  assert.equal(ex.calls.git, 1);

}));

test('a rejected coder proposal is archived atomically with the checkpoint and the new attempt commits', () => fixture(async ({ db, env, job }) => {
  const ex = executors({ coder: [{ status: 'MAX3_CODER_EDIT_INVALID', code: 'AssertionError: expected 2' }, { status: 'MAX3_CODER_ANSWERED', response: 'good' }],
    git: [{ status: 'MAX3_GIT_COMMITTED', commit_sha: 'c'.repeat(40), path: 'src/a.js', result_ref: 'refs/max3/y' }] });
  const result = await driveMax3Mission(env, job, task, common(ex));
  assert.equal(result.status, 'MAX3_GIT_COMMITTED');
  const saved = await state(db);
  assert.equal(saved.max3_attempt_archive.length, 1);
  assert.equal(saved.max3_checkpoint.attempts[0].result, 'FAILED');
  assert.equal(saved.max3_checkpoint.attempts[0].failure_kind, 'ASSERTION');
  assert.match(ex.calls.prompts[1], /ERREURS À CORRIGER/);
  assert.equal(saved.max3_mission_report.attempts.length, 2);
}));

test('an unverified Companion result blocks instead of retrying, and the owner stop prevents any dispatch', () => fixture(async ({ db, env, job }) => {
  const blocked = executors({ coder: [{ status: 'MAX3_CODER_RESULT_UNVERIFIED' }], git: [] });
  const result = await driveMax3Mission(env, job, task, common(blocked));
  assert.equal(result.status, 'MAX3_BLOCKED');
  assert.equal(blocked.calls.git, 0);
  await db.prepare("UPDATE dev_bridge_state SET metadata_json=? WHERE bridge_id='mel-autonomy-control'")
    .bind(JSON.stringify({ max_autonomy: true, paused: false, owner_stopped: true, owner_control_version: 1 })).run();
  const stopped = executors({ coder: [], git: [] });
  const after = await driveMax3Mission(env, await db.prepare("SELECT * FROM dev_jobs WHERE id='drv-1'").first(), task, common(stopped));
  assert.equal(after.status, 'MAX3_STOPPED');
  assert.equal(stopped.calls.coder, 0);
}));


test('uncertain Git outcomes preserve the receipt and block repeated commands across ticks', () => fixture(async ({ db, env, job }) => {
  const ex = executors({ coder: [{ status: 'MAX3_CODER_ANSWERED', response: 'good' }],
    git: [{ status: 'MAX3_GIT_RESULT_INVALID' }] });
  const result = await driveMax3Mission(env, job, task, common(ex));
  assert.equal(result.status, 'MAX3_BLOCKED');
  assert.equal(result.waiting_on, 'MAX3_GIT_RESULT_INVALID');
  const saved = await state(db);
  assert.equal(saved.max3_git.command_id, 'g1');
  assert.equal(saved.max3_attempt_archive, undefined);
  assert.deepEqual(await driveMax3Mission(env, job, task, common(ex)), result);
  assert.deepEqual(await state(db), saved);
  assert.equal(ex.calls.git, 1);
  assert.equal(ex.calls.coder, 1);
}));

test('the persisted checkpoint retires a rejected coder receipt before a new attempt can dispatch', () => fixture(async ({ db, env, job }) => {
  const ex = executors({ coder: [{ status: 'MAX3_CODER_EDIT_INVALID', code: 'SyntaxError' }], git: [] });
  let calls = 0;
  const interrupted = { ...common(ex), runCoder: async (...args) => {
    if (++calls === 1) return ex.runCoder(...args);
    const saved = await state(db);
    assert.equal(saved.max3_coder, undefined);
    assert.equal(saved.max3_attempt_archive[0].max3_coder.command_id, 'c1');
    assert.equal(saved.max3_checkpoint.attempts[0].result, 'FAILED');
    assert.equal(saved.max3_checkpoint.attempts[1].result, 'PENDING');
    throw new Error('simulated restart');
  } };
  await assert.rejects(driveMax3Mission(env, job, task, interrupted), /simulated restart/);
  const resumed = executors({ coder: [{ status: 'MAX3_CODER_ANSWERED', response: 'good' }],
    git: [{ status: 'MAX3_GIT_COMMITTED', commit_sha: 'd'.repeat(40), path: 'src/a.js', result_ref: 'refs/max3/z' }] });
  const result = await driveMax3Mission(env, job, task, common(resumed));
  assert.equal(result.status, 'MAX3_GIT_COMMITTED');
  assert.equal((await state(db)).max3_checkpoint.attempts.length, 2);
  assert.equal(resumed.calls.coder, 1);
  assert.equal(resumed.calls.git, 1);
}));


test('reserved coder receipt resumes while source is unavailable, observes only and respects STOP', () => fixture(async ({ db, env, job }) => {
  let dispatches = 0, polls = 0, reads = 0, git = 0;
  const receipt = { command_id: 'reserved-coder' };
  const options = { workerSha: 'a'.repeat(40),
    readFile: async () => { if (++reads !== 1) throw Error('GitHub offline'); return FILE; },
    runCoder: async (env, current, task, opts) => {
      if (opts.observeOnly) {
        polls++;
        assert.deepEqual(current.result_json.max3_coder, receipt);
        assert.equal(opts.promptOverride, undefined);
        await db.prepare("UPDATE dev_jobs SET result_json=json_set(result_json,'$.max3_coder_result',json(?)) WHERE id=?")
          .bind(JSON.stringify({ command_id: receipt.command_id, proposal: { path: 'src/a.js' } }), current.id).run();
        return { status: 'MAX3_CODER_ANSWERED', response: 'const a = 2;' };
      }
      dispatches++;
      assert.match(opts.promptOverride, /FICHIER src\/a\.js/);
      await db.prepare("UPDATE dev_jobs SET result_json=json_set(result_json,'$.max3_coder',json(?)) WHERE id=?")
        .bind(JSON.stringify(receipt), current.id).run();
      return { status: 'MAX3_CODER_QUEUED' };
    },
    runGit: async () => ++git === 1 ? { status: 'MAX3_GIT_BASE_UNAVAILABLE' } :
      { status: 'MAX3_GIT_COMMITTED', commit_sha: 'b'.repeat(40), path: 'src/a.js', result_ref: 'refs/max3/x' },
  };
  const first = await driveMax3Mission(env, job, task, options);
  assert.equal(first.waiting_on, 'MAX3_CODER_QUEUED');
  const originalProof=(await state(db)).max3_checkpoint.attempts[0].context;
  assert.match(originalProof.prompt_sha256,/^[a-f0-9]{64}$/);
  await db.prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.owner_stopped',json('true')) WHERE bridge_id='mel-autonomy-control'").run();
  assert.equal((await driveMax3Mission(env, job, task, options)).status, 'MAX3_STOPPED');
  assert.equal(polls, 0);
  await db.prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.owner_stopped',json('false')) WHERE bridge_id='mel-autonomy-control'").run();
  const resumed = await driveMax3Mission(env, job, task, options);
  assert.equal(resumed.status, 'MAX3_WAITING');
  assert.equal(resumed.waiting_on, 'MAX3_GIT_BASE_UNAVAILABLE');
  assert.deepEqual(await state(db).then(s=>s.max3_coder), receipt);
  assert.deepEqual({ dispatches, polls, reads, git }, {dispatches:1,polls:1,reads:1,git:1});
  assert.equal((await state(db)).max3_checkpoint.attempts.length, 1);
  assert.deepEqual((await state(db)).max3_checkpoint.attempts[0].context,originalProof);
  assert.equal((await driveMax3Mission(env, job, task, options)).status, 'MAX3_GIT_COMMITTED');
  assert.deepEqual({ dispatches, polls, reads, git }, {dispatches:1,polls:2,reads:1,git:2});
  assert.equal((await state(db)).max3_checkpoint.attempts.length, 1);
  assert.deepEqual((await state(db)).max3_checkpoint.attempts[0].context,originalProof);
}));

test('unreserved restart persists the new context proof before dispatch without duplicating attempts',()=>fixture(async({db,env,job})=>{
  const {createHash}=await import('node:crypto');
  const digest=value=>createHash('sha256').update(value).digest('hex');
  let reads=0;const observed=[];
  const options={workerSha:'a'.repeat(40),
    readFile:async()=>[{path:'src/a.js',content:'const a = '+(++reads)+';'}],
    runCoder:async(_env,current,_task,{promptOverride,observeOnly})=>{
      assert.notEqual(observeOnly,true);
      const persisted=(await state(db)).max3_checkpoint.attempts;
      assert.equal(persisted.length,1);
      const proof=persisted[0].context;
      assert.equal(proof.prompt_sha256,digest(promptOverride));
      assert.equal(proof.bytes,Buffer.byteLength(promptOverride));
      assert.equal(proof.manifest[0].sha256,digest('const a = '+reads+';'));
      assert.deepEqual(current.result_json.max3_checkpoint.attempts,persisted);
      observed.push(proof);
      return {status:'MAX3_CODER_NOT_SUBMITTED'};
    },
    runGit:async()=>assert.fail('no Git before command reservation')};
  assert.equal((await driveMax3Mission(env,job,task,options)).status,'MAX3_WAITING');
  assert.equal((await state(db)).max3_coder,undefined);
  assert.equal((await driveMax3Mission(env,job,task,options)).status,'MAX3_WAITING');
  assert.equal(observed.length,2);
  assert.notEqual(observed[0].prompt_sha256,observed[1].prompt_sha256);
  assert.deepEqual((await state(db)).max3_checkpoint.attempts[0].context,observed[1]);
}));

test('source outage before command reservation leaves a retryable checkpoint and no dispatch', () => fixture(async ({ db, env, job }) => {
  let calls = 0;
  const options = { workerSha: 'a'.repeat(40), readFile: async () => { throw Error('GitHub offline'); },
    runCoder: async () => { calls++; assert.fail('must not dispatch without source'); },
    runGit: async () => assert.fail('must not run Git without source') };
  const first = await driveMax3Mission(env, job, task, options);
  assert.equal(first.status, 'MAX3_WAITING');
  assert.equal(first.waiting_on, 'MAX3_CONTEXT_SOURCE_UNAVAILABLE');
  assert.equal((await state(db)).max3_checkpoint.attempts.length, 0);
  assert.equal((await state(db)).max3_coder, undefined);
  assert.equal(calls, 0);
  const saved = await state(db);
  const second = await driveMax3Mission(env, job, task, options);
  assert.equal(second.status, first.status);
  assert.equal(second.waiting_on, first.waiting_on);
  assert.deepEqual(await state(db), saved);
}));

for (const variant of ['missing','other-command']) test('a coder answer without an exact persisted proposal receipt blocks Git: '+variant, () => fixture(async ({db,env,job})=>{
  let coder=0;
  const options={workerSha:'a'.repeat(40),readFile:async()=>FILE,
    runCoder:async()=>{
      coder++;
      const receipt={command_id:'reserved-coder'};
      const result=variant==='missing'?{command_id:receipt.command_id,text:'advice only'}:
        {command_id:'other',proposal:{path:'src/a.js'}};
      await db.prepare("UPDATE dev_jobs SET result_json=json_set(result_json,'$.max3_coder',json(?),'$.max3_coder_result',json(?)) WHERE id=?")
        .bind(JSON.stringify(receipt),JSON.stringify(result),job.id).run();
      return {status:'MAX3_CODER_ANSWERED',response:'const a = 2;'};
    },
    runGit:async()=>assert.fail('never dispatch Git without the exact coder proposal receipt')};
  const first=await driveMax3Mission(env,job,task,options);
  assert.equal(first.status,'MAX3_BLOCKED');
  assert.equal(first.waiting_on,'MAX3_CODER_PROPOSAL_RECEIPT_REQUIRED');
  const persisted=await state(db);
  assert.equal(persisted.max3_checkpoint.terminal.outcome,'BLOCKED');
  assert.equal(persisted.max3_git,undefined);
  assert.equal(persisted.max3_mission_report,undefined);
  assert.deepEqual(await driveMax3Mission(env,job,task,options),first);
  assert.equal(coder,1);
}));

test('revocation while a coder result arrives preserves original D1 receipt and pending checkpoint',()=>fixture(async({db,env,job})=>{
  let active=true,reads=0,calls=0;
  const receipt={command_id:'inflight-coder'};
  const options={workerSha:'a'.repeat(40),checkAuthority:async()=>active,
    readFile:async()=>{reads++;return FILE;},
    runCoder:async()=>{
      calls++;
      await db.prepare("UPDATE dev_jobs SET result_json=json_set(result_json,'$.max3_coder',json(?)) WHERE id=?")
        .bind(JSON.stringify(receipt),job.id).run();
      active=false;
      return {status:'MAX3_CODER_EDIT_INVALID'};
    },
    runGit:async()=>assert.fail('Git after authority revoked')};
  const result=await driveMax3Mission(env,job,task,options);
  assert.equal(result.status,'MAX3_STOPPED');
  const persisted=await state(db);
  assert.deepEqual(persisted.max3_coder,receipt);
  assert.equal(persisted.max3_attempt_archive,undefined);
  assert.equal(persisted.max3_checkpoint.attempts[0].result,'PENDING');
  assert.equal(persisted.max3_mission_report,undefined);
  assert.equal((await driveMax3Mission(env,job,task,options)).status,'MAX3_STOPPED');
  assert.deepEqual(await state(db),persisted);
  assert.deepEqual({reads,calls},{reads:1,calls:1});
}));

test('a malformed repair lane or an unavailable authority check prevents any source or command operation',()=>fixture(async({db,env,job})=>{
  const options={workerSha:'a'.repeat(40),readFile:async()=>assert.fail('source read after STOP'),
    runCoder:async()=>assert.fail('coder after STOP'),runGit:async()=>assert.fail('Git after STOP')};
  assert.equal((await driveMax3Mission(env,job,task,{...options,checkAuthority:async()=>{throw Error('authority unavailable');}})).status,'MAX3_STOPPED');
  await db.prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.repair',json('{}')) WHERE bridge_id='mel-autonomy-control'").run();
  assert.equal((await driveMax3Mission(env,job,task,options)).status,'MAX3_STOPPED');
  assert.equal((await state(db)).max3_checkpoint,undefined);
}));

for (const [label,mutation] of [
  ['maintenance started', "INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES('mel-global-maintenance-fence',2,'PAUSED','{}')"],
  ['scope changed', "UPDATE max3_authorizations SET scope_json='{}'"],
  ['grant revoked', "UPDATE max3_authorizations SET status='REVOKED'"],
  ['device binding revoked', "UPDATE permission_device_bindings SET revoked_at=2"],
  ['owner STOP', "UPDATE dev_bridge_state SET status='PAUSED' WHERE bridge_id='mel-autonomy-control'"],
  ['launch changed', "UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.launch_approved_sha','other') WHERE bridge_id='mel-autonomy-control'"]
]) test('atomic checkpoint fence refuses '+label,()=>fixture(async({db,env,job})=>{
  const prepare=db.prepare.bind(db);
  let injected=false;
  db.prepare=sql=>{
    const statement=prepare(sql);
    if(sql.includes("UPDATE dev_jobs SET result_json=json_set(result_json,'$.max3_checkpoint'")){
      const run=statement.run.bind(statement);
      statement.run=async()=>{
        if(!injected){injected=true;await prepare(mutation).run();}
        return run();
      };
    }
    return statement;
  };
  const result=await driveMax3Mission(env,job,task,{workerSha:'a'.repeat(40),readFile:async()=>FILE,
    runCoder:async()=>assert.fail('dispatch after lost checkpoint authority'),
    runGit:async()=>assert.fail('Git after lost checkpoint authority')});
  assert.equal(injected,true);
  assert.equal(result.status,'MAX3_CHECKPOINT_WRITE_REFUSED');
  assert.equal((await state(db)).max3_checkpoint,undefined);
}));

for (const stage of ['archive','report']) test('revocation racing '+stage+' preserves durable evidence',()=>fixture(async({db,env,job})=>{
  const prepare=db.prepare.bind(db);
  let snapshot, injected=false;
  db.prepare=sql=>{
    const statement=prepare(sql);
    const target=stage==='archive' ? 'UPDATE dev_jobs SET result_json=?,updated_at=?' :
      "UPDATE dev_jobs SET result_json=json_set(result_json,'$.max3_mission_report'";
    if(sql.includes(target)){
      const run=statement.run.bind(statement);
      statement.run=async()=>{
        snapshot=await state(db);
        injected=true;
        await prepare("UPDATE max3_authorizations SET status='REVOKED'").run();
        return run();
      };
    }
    return statement;
  };
  const ex=stage==='archive' ? executors({coder:[{status:'MAX3_CODER_EDIT_INVALID'}],git:[]}) :
    executors({coder:[{status:'MAX3_CODER_ANSWERED',response:'good'}],
      git:[{status:'MAX3_GIT_COMMITTED',commit_sha:'b'.repeat(40),path:'src/a.js',result_ref:'refs/max3/x'}]});
  const result=await driveMax3Mission(env,job,task,common(ex));
  assert.equal(injected,true);
  assert.equal(result.status,'MAX3_CHECKPOINT_WRITE_REFUSED');
  assert.deepEqual(await state(db),snapshot);
  assert.equal(ex.calls.coder,1);
  assert.equal(ex.calls.git,stage==='archive'?0:1);
  assert.equal(snapshot.max3_mission_report,undefined);
}));

// Runtime integration: no replacement driver, coder or Git runner. Only the
// remote read response is a fixture; actual assignment, authorization, journal,
// driver and SQLite checkpoint use the production implementations.
for (const stage of ['checkpoint UPDATE','GitHub HEAD','first GitHub file','GitHub file fallback']) test(
  'owner revocation during '+stage+' stops the real runtime before further reads or dispatch', async () => {
  const {runMax3RuntimeTick,setMax3Authorization,revokeMax3Authorization}=await import('../../src/max3/runtime.js');
  const {flattenRoadmap}=await import('../../src/roadmap/master-roadmap.js');
  const {roadmapCodeMissionContext,roadmapCodeMissionGoal}=await import('../../src/evolution/roadmap-code-missions.js');
  const {Max3MissionJournal}=await import('../../src/max3/mission-journal.js');
  const db=sqliteD1();
  try{
    const repository=new D1DevJobRepository(db); await repository.init();
    await db.prepare(`INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json)
      VALUES('mel-autonomy-control',1,'MAX_AUTONOMY',?)`)
      .bind(JSON.stringify({max_autonomy:true,paused:false,owner_control_version:1,launch_approved_sha:'a'.repeat(40)})).run();
    await db.prepare('CREATE TABLE permission_device_bindings(owner_id TEXT,device_id TEXT,token_hash TEXT,revoked_at INTEGER)').run();
    await db.prepare('CREATE TABLE permission_audit(event_id TEXT PRIMARY KEY,owner_id TEXT,actor_id TEXT,grant_id TEXT,action TEXT,event_at INTEGER,details_json TEXT)').run();
    await db.prepare("INSERT INTO permission_device_bindings VALUES('owner','pc-1','hash',NULL)").run();
    await db.prepare("INSERT INTO computer_devices(id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at) VALUES('pc-1','hash','PC','windows','[]','[]',0,1,1)").run();
    const env={DB:db,MELITURGOS_USER:'owner',MELITURGOS_PASSWORD:'test-only',
      MEL_AUTONOMY_ENGINE:'MAX3_ONLY',MAX3_ASSIGNMENT_ENABLED:'true',
      MEL_GITHUB_REPOSITORY:'owner/repo',MEL_GITHUB_BRANCH:'main'};
    const item=flattenRoadmap().find(row=>row.id==='MEL-AUDIT-03');
    const job=await repository.create({id:'runtime-revoke-race',requested_by:'mel-autonomy',
      goal:roadmapCodeMissionGoal(item),optional_context:{roadmap_id:item.id,
        ...roadmapCodeMissionContext(item),work_mode:item.mode,required_proof:item.required_proof,source:'autonomy-supervisor'}});
    await setMax3Authorization({env,owner:'owner',actor:'owner',deviceId:'pc-1',repository:'owner/repo',baseRef:'main',roadmapIds:[item.id]});
    const assigned=await runMax3RuntimeTick(env,{repository});
    assert.equal(assigned.status,'MAX3_ASSIGNED');
    const before=(await repository.get(job.id)).result_json;
    env.MAX3_CODER_ENABLED='true';env.MAX3_ORCHESTRATOR_ENABLED='true';
    const originalPrepare=db.prepare.bind(db);
    let revoked=false,reads=0;
    db.prepare=sql=>{
      const statement=originalPrepare(sql);
      if(stage==='checkpoint UPDATE' && sql.includes("UPDATE dev_jobs SET result_json=json_set(result_json,'$.max3_checkpoint'")){
        const run=statement.run.bind(statement);
        statement.run=async()=>{
          if(!revoked){
            const result=await revokeMax3Authorization({env,owner:'owner',actor:'owner'});
            assert.equal(result.changed,true);revoked=true;
          }
          return run();
        };
      }
      return statement;
    };
    const fetchImpl=async url=>{
      reads++;
      const parsed=new URL(url);
      assert.equal(parsed.hostname,'api.github.com');
      if((stage==='GitHub HEAD' && reads===1) ||
          (['first GitHub file','GitHub file fallback'].includes(stage) && reads===2)) {
        const result=await revokeMax3Authorization({env,owner:'owner',actor:'owner'});
        assert.equal(result.changed,true);revoked=true;
        if(stage==='GitHub file fallback')return new Response(null,{status:503});
      }
      if(parsed.pathname.endsWith('/git/ref/heads/main'))return Response.json({object:{sha:'b'.repeat(40)}});
      assert.ok(parsed.pathname.startsWith('/repos/owner/repo/contents/'),url);
      assert.equal(parsed.searchParams.get('ref'),'b'.repeat(40));
      const body='const fixture = true;\n';
      return Response.json({type:'file',content:btoa(body),encoding:'base64',size:body.length});
    };
    const result=await runMax3RuntimeTick(env,{repository,fetchImpl});
    assert.equal(revoked,true);
    if(stage==='checkpoint UPDATE')assert.ok(reads>1);
    else assert.equal(reads,stage==='GitHub HEAD'?1:2,'no new network request after revocation, including raw fallback');
    assert.equal(result.status,'MAX3_STOPPED'); assert.equal(result.advanced,false);
    assert.deepEqual((await repository.get(job.id)).result_json,before);
    assert.equal((await new Max3MissionJournal(db).get(job.id)).state,'READING_CONTEXT');
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n,0);
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM permission_audit WHERE action='MAX3_AUTHORIZATION_REVOKED'").first()).n,1);
    const previousReads=reads;
    assert.equal((await runMax3RuntimeTick(env,{repository,fetchImpl})).status,'MAX3_AUTHORIZATION_REQUIRED');
    assert.equal(reads,previousReads);
  }finally{db.close();}
});

// Real adapter reservation/dispatch on SQLite. The Git case starts from a
// scoped proposal fixture, never from a physical or substituted model run.
for (const kind of ['coder','git']) for (const denial of [
  'revocation','owner STOP','device binding revoked','maintenance paused lowercase',null,'before source','during HEAD',
  ...(kind==='coder'?['during file','during file fallback','context proof exact','context proof wrong hash','context proof wrong bytes','context proof missing','context proof after reservation','context proof flag disabled']:[])
]) test(
  'MAX3 '+kind+' adapter '+(denial==='context proof exact'?'admits exact context proof and rejects subsequent changes':denial?'refuses '+denial:'admits a valid owner and dispatches exactly once'), async t => {
  const {runMax3RuntimeTick,setMax3Authorization,revokeMax3Authorization}=await import('../../src/max3/runtime.js');
  const {flattenRoadmap}=await import('../../src/roadmap/master-roadmap.js');
  const {roadmapCodeMissionContext,roadmapCodeMissionGoal}=await import('../../src/evolution/roadmap-code-missions.js');
  const {runMax3Coder}=await import('../../src/max3/coder.js');
  const {runMax3Git}=await import('../../src/max3/git-runner.js');
  const {auditEditContract}=await import('../../src/max3/audit-edit-contracts.js');
  const {readFile}=await import('node:fs/promises');
  const db=sqliteD1();
  try {
    const repository=new D1DevJobRepository(db); await repository.init();
    const worker='a'.repeat(40),base='b'.repeat(40),now=Date.now();
    const env={DB:db,MELITURGOS_USER:'owner',MELITURGOS_PASSWORD:'test-only',
      MEL_AUTONOMY_ENGINE:'MAX3_ONLY',MAX3_ASSIGNMENT_ENABLED:'true',
      MEL_GITHUB_REPOSITORY:'owner/repo',MEL_GITHUB_BRANCH:'main',
      MAX3_GIT_SIGNER_FINGERPRINT:'SHA256:'+'x'.repeat(43)};
    await db.prepare(`INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json)
      VALUES('mel-autonomy-control',1,'MAX_AUTONOMY',?)`)
      .bind(JSON.stringify({max_autonomy:true,paused:false,owner_control_version:1,launch_approved_sha:worker})).run();
    await db.prepare('CREATE TABLE permission_device_bindings(owner_id TEXT,device_id TEXT,token_hash TEXT,revoked_at INTEGER)').run();
    await db.prepare('CREATE TABLE permission_audit(event_id TEXT PRIMARY KEY,owner_id TEXT,actor_id TEXT,grant_id TEXT,action TEXT,event_at INTEGER,details_json TEXT)').run();
    await db.prepare("INSERT INTO permission_device_bindings VALUES('owner','pc-1','hash',NULL)").run();
    const metadata={remote_access_enabled:true,local_compute_enabled:true,local_compute_profile:'light',
      engine_version:'1.5.52',engine_heartbeat_at:now,local_only_ollama_contract:'v1',
      local_only_model_digest_contract:'v1',max2_observed_cpu_guard_contract:'v3',
      local_compute_telemetry:{observed_at:now,cpu_percent:5,free_ram_mb:8192,on_battery:false,user_busy:false,gpu_available:false,active_jobs:0}};
    await db.prepare("INSERT INTO computer_devices(id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at,metadata) VALUES('pc-1','hash','PC','windows','[]','[]',0,1,?,?)").bind(now,JSON.stringify(metadata)).run();
    const item=flattenRoadmap().find(row=>row.id==='MEL-AUDIT-03');
    const job=await repository.create({id:'reservation-'+kind,requested_by:'mel-autonomy',
      goal:roadmapCodeMissionGoal(item),optional_context:{roadmap_id:item.id,
        ...roadmapCodeMissionContext(item),work_mode:item.mode,required_proof:item.required_proof,source:'autonomy-supervisor'}});
    await setMax3Authorization({env,owner:'owner',actor:'owner',deviceId:'pc-1',repository:'owner/repo',baseRef:'main',roadmapIds:[item.id]});
    assert.equal((await runMax3RuntimeTick(env,{repository})).status,'MAX3_ASSIGNED');
    if(kind==='git'){
      const contract=auditEditContract(item.id);
      const proposal={base_sha:base,worker_sha:worker,path:contract.path,before:contract.before,after:contract.expected};
      await db.prepare("UPDATE dev_jobs SET result_json=json_set(result_json,'$.max3_coder_result',json(?)) WHERE id=?")
        .bind(JSON.stringify({command_id:'fixture-coder',proposal}),job.id).run();
    }
    const contextCase=denial?.startsWith('context proof');
    const source=preEditSource('src/diagnostics/domain-audit.js');
    let override={};
    if(contextCase){
      const {admitContext}=await import('../../src/max3/context-budget.js');
      const {sha256Hex}=await import('../../src/max3/sha256.js');
      const admitted=admitContext({instruction:'Scoped audit',files:[{path:'src/diagnostics/domain-audit.js',content:source}]});
      const proof={bytes:admitted.total_bytes,complete:admitted.complete,prompt_sha256:sha256Hex(admitted.content),manifest:admitted.manifest};
      if(['context proof wrong hash','context proof flag disabled'].includes(denial))proof.prompt_sha256='0'.repeat(64);
      if(denial==='context proof wrong bytes')proof.bytes++;
      env.MAX3_ORCHESTRATOR_ENABLED=denial==='context proof flag disabled'?'false':'true';
      if(denial!=='context proof missing')
        await db.prepare("UPDATE dev_jobs SET result_json=json_set(result_json,'$.max3_checkpoint',json(?)) WHERE id=?")
          .bind(JSON.stringify({attempts:[{strategy:'MINIMAL_EDIT',result:'PENDING',context:proof}]}),job.id).run();
      override={promptOverride:admitted.content,contextBaseSha:base};
    }
    const current=await repository.get(job.id),before=current.result_json;
    env.MAX3_CODER_ENABLED='true';env.MAX3_MIMO_MODEL_DIGEST='a'.repeat(64);
    const prepare=db.prepare.bind(db);
    let atReservation=0,dispatches=0,advance=false;
    const realNow=Date.now.bind(Date);
    // Bound a red test: if the previous implementation persisted a denied
    // receipt, expire its deadline before it can enter the polling loop.
    t.mock.method(Date,'now',()=>realNow()+(advance?121000:0));
    db.prepare=sql=>{
      const statement=prepare(sql);
      if(sql.includes("UPDATE dev_jobs") && sql.includes("'$.max3_"+kind+"'") && sql.includes('json_type(result_json')){
        const run=statement.run.bind(statement);
        statement.run=async()=>{
          atReservation++;
          if(denial==='revocation')assert.equal((await revokeMax3Authorization({env,owner:'owner',actor:'owner'})).changed,true);
          if(denial==='owner STOP')await prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.owner_stopped',json('true')) WHERE bridge_id='mel-autonomy-control'").run();
          if(denial==='maintenance paused lowercase')await prepare("INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES('mel-global-maintenance-fence',2,'paused','{}')").run();
          if(denial==='device binding revoked')await prepare("UPDATE permission_device_bindings SET revoked_at=1 WHERE device_id='pc-1'").run();
          const result=await run();
          if(denial==='context proof after reservation' && Number(result.meta.changes)===1)
            await prepare("UPDATE dev_jobs SET result_json=json_set(result_json,'$.max3_checkpoint.attempts[0].context.prompt_sha256',?) WHERE id=?")
              .bind('0'.repeat(64),job.id).run();
          if(denial && !contextCase && Number(result.meta.changes)===1)advance=true;
          return result;
        };
      }
      if(denial==='context proof after reservation' && sql.includes('SELECT status,result_json,error_code') && sql.includes('FROM computer_commands')){
        const first=statement.first.bind(statement);
        statement.first=async()=>{const row=await first();advance=true;return row;};
      }
      if(sql.includes('INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at)')){
        const run=statement.run.bind(statement);
        statement.run=async()=>{
          dispatches++;
          const result=await run();
          if(Number(result.meta.changes)===1){
            // A real queued row is marked failed in the fixture; no Companion runs.
            await prepare("UPDATE computer_commands SET status='FAILED',error_code='FIXTURE_NO_PHYSICAL_EXECUTION'").run();
          }else advance=true;
          return result;
        };
      }
      return statement;
    };
    const readDenial=denial==='before source'||denial?.startsWith('during ');
    let reads=0;
    const revokeRead=async()=>assert.equal((await revokeMax3Authorization({env,owner:'owner',actor:'owner'})).changed,true);
    if(denial==='before source')await revokeRead();
    const fetchImpl=async url=>{
      reads++;
      if((denial==='during HEAD'&&reads===1)||(['during file','during file fallback'].includes(denial)&&reads===2)){
        await revokeRead();
        if(denial==='during file fallback')return new Response(null,{status:503});
      }
      return new URL(url).pathname.endsWith('/git/ref/heads/main')
        ? Response.json({object:{sha:base}})
        : Response.json({type:'file',content:Buffer.from(source).toString('base64'),encoding:'base64',size:Buffer.byteLength(source)});
    };
    const result=kind==='coder'
      ? await runMax3Coder(env,current,current.result_json.max3_assignment.task,{workerSha:worker,fetchImpl,...override})
      : await runMax3Git(env,current,{workerSha:worker,fetchImpl});
    if(contextCase){
      const after=(await repository.get(job.id)).result_json;
      const commands=await db.prepare('SELECT * FROM computer_commands').all();
      if(denial==='context proof exact'){
        assert.equal(result.status,'MAX3_CODER_FAILED');
        assert.equal(atReservation,1);assert.equal(dispatches,1);assert.equal(commands.results.length,1);
        const row=commands.results[0],plan=JSON.parse(row.plan_json);
        assert.equal(plan.steps[0].payload.messages[0].content,override.promptOverride);
        assert.equal(plan.steps[0].payload.max3_context_sha256,after.max3_checkpoint.attempts[0].context.prompt_sha256);
        const {readMax3CommandFence}=await import('../../src/max3/command-authority.js');
        assert.equal((await readMax3CommandFence({env,row,plan})).ok,true);
        const succeeded={...row,status:'SUCCEEDED',finished_at:Date.now()};
        assert.equal((await readMax3CommandFence({env,row:succeeded,plan,mode:'result'})).ok,true);
        await prepare("UPDATE dev_jobs SET result_json=json_set(result_json,'$.max3_checkpoint.attempts[0].context.prompt_sha256',?) WHERE id=?").bind('0'.repeat(64),job.id).run();
        for(const [mode,command] of [['running',row],['result',succeeded]]){
          const fence=await readMax3CommandFence({env,row:command,plan,mode});
          assert.equal(fence.ok,false);
          assert.equal(fence.code,'MAX3_CODER_CONTEXT_PROOF_INVALID');
        }
        // Removing the checkpoint and disabling orchestration cannot downgrade
        // a plan-bound command into the older unbound route.
        await prepare("UPDATE dev_jobs SET result_json=json_remove(result_json,'$.max3_checkpoint') WHERE id=?").bind(job.id).run();
        env.MAX3_ORCHESTRATOR_ENABLED='false';
        assert.equal((await readMax3CommandFence({env,row,plan})).code,'MAX3_CODER_CONTEXT_PROOF_INVALID');
      } else if(denial==='context proof after reservation'){
        assert.equal(result.status,'MAX3_CODER_RECONCILIATION_REQUIRED');
        assert.equal(atReservation,1);assert.equal(dispatches,0);assert.equal(commands.results.length,0);
        assert.ok(after.max3_coder,'preserve uncertain receipt without replay');
      }else{
        assert.equal(result.status,'MAX3_CODER_CONTEXT_PROOF_INVALID');
        assert.equal(reads,0);assert.equal(atReservation,0);assert.equal(dispatches,0);
        assert.equal(commands.results.length,0);assert.deepEqual(after,before);
      }
      return;
    }
    if(readDenial) {
      const expected=denial==='before source'?0:denial==='during HEAD'?1:2;
      assert.equal(reads,expected,'no new network request after denial');
      assert.equal(atReservation,0);
      assert.equal(dispatches,0);
      assert.deepEqual((await repository.get(job.id)).result_json,before);
      assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n,0);
      return;
    }
    assert.equal(atReservation,1);
    const after=(await repository.get(job.id)).result_json;
    const commands=await db.prepare('SELECT * FROM computer_commands').all();
    if(denial){
      assert.deepEqual(after,before,'denied authority must not acquire an orphan receipt');
      assert.equal(dispatches,0); assert.equal(commands.results.length,0);
      assert.equal(result.status,kind==='coder'?'MAX3_CODER_NOT_SUBMITTED':'MAX3_GIT_NOT_SUBMITTED');
    }else{
      assert.equal(dispatches,1); assert.equal(commands.results.length,1);
      assert.equal(after['max3_'+kind].command_id,commands.results[0].id);
      assert.equal(result.status,kind==='coder'?'MAX3_CODER_FAILED':'MAX3_GIT_FAILED');
    }
  }finally{db.close();}
});

for (const stage of ['assignment','resume']) for(const [label,mutation] of [
  ['mixed-case maintenance pause',"INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES('mel-global-maintenance-fence',2,'pAuSeD','{}')"],
  ['changed repository',"UPDATE max3_authorizations SET repository='owner/other'"],
  ['changed base ref',"UPDATE max3_authorizations SET base_ref='other'"],
  ['changed scope snapshot',"UPDATE max3_authorizations SET scope_json=json_set(scope_json,'$.other','rev')"],
  ...(stage==='resume'?[
    ['removed task scope',"UPDATE max3_authorizations SET scope_json='{}'"],
    ['changed requester',"UPDATE dev_jobs SET requested_by='owner-chat'"],
    ['changed mission goal',"UPDATE dev_jobs SET goal='different'"],
    ['changed mission context',"UPDATE dev_jobs SET optional_context='{}'"],
    ['unchanged authorized snapshot',null]
  ]:[])
]) test('atomic '+stage+(mutation?' refuses ':' accepts ')+label, async () => {
  const {runMax3RuntimeTick,setMax3Authorization}=await import('../../src/max3/runtime.js');
  const {flattenRoadmap}=await import('../../src/roadmap/master-roadmap.js');
  const {roadmapCodeMissionContext,roadmapCodeMissionGoal}=await import('../../src/evolution/roadmap-code-missions.js');
  const {Max3MissionJournal}=await import('../../src/max3/mission-journal.js');
  const db=sqliteD1();
  try {
    const repository=new D1DevJobRepository(db); await repository.init();
    const worker='a'.repeat(40),now=Date.now();
    const env={DB:db,MELITURGOS_USER:'owner',MELITURGOS_PASSWORD:'test-only',
      MEL_AUTONOMY_ENGINE:'MAX3_ONLY',MAX3_ASSIGNMENT_ENABLED:'true',
      MEL_GITHUB_REPOSITORY:'owner/repo',MEL_GITHUB_BRANCH:'main',
      MAX3_GIT_SIGNER_FINGERPRINT:'SHA256:'+'x'.repeat(43)};
    await db.prepare(`INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json)
      VALUES('mel-autonomy-control',1,'MAX_AUTONOMY',?)`)
      .bind(JSON.stringify({max_autonomy:true,paused:false,owner_control_version:1,launch_approved_sha:worker})).run();
    await db.prepare('CREATE TABLE permission_device_bindings(owner_id TEXT,device_id TEXT,token_hash TEXT,revoked_at INTEGER)').run();
    await db.prepare('CREATE TABLE permission_audit(event_id TEXT PRIMARY KEY,owner_id TEXT,actor_id TEXT,grant_id TEXT,action TEXT,event_at INTEGER,details_json TEXT)').run();
    await db.prepare("INSERT INTO permission_device_bindings VALUES('owner','pc-1','hash',NULL)").run();
    const metadata={remote_access_enabled:true,local_compute_enabled:true,local_compute_profile:'light',
      engine_version:'1.5.52',engine_heartbeat_at:now,local_only_ollama_contract:'v1',
      local_only_model_digest_contract:'v1',max2_observed_cpu_guard_contract:'v3',
      local_compute_telemetry:{observed_at:now,cpu_percent:5,free_ram_mb:8192,on_battery:false,user_busy:false,gpu_available:false,active_jobs:0}};
    await db.prepare("INSERT INTO computer_devices(id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at,metadata) VALUES('pc-1','hash','PC','windows','[]','[]',0,1,?,?)").bind(now,JSON.stringify(metadata)).run();
    const item=flattenRoadmap().find(row=>row.id==='MEL-AUDIT-03');
    const job=await repository.create({id:'maintenance-'+stage,requested_by:'mel-autonomy',
      goal:roadmapCodeMissionGoal(item),optional_context:{roadmap_id:item.id,
        ...roadmapCodeMissionContext(item),work_mode:item.mode,required_proof:item.required_proof,source:'autonomy-supervisor'}});
    await setMax3Authorization({env,owner:'owner',actor:'owner',deviceId:'pc-1',repository:'owner/repo',baseRef:'main',roadmapIds:[item.id]});
    if (stage === 'resume') {
      assert.equal((await runMax3RuntimeTick(env, { repository })).status, 'MAX3_ASSIGNED');
      await db.prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.owner_control_version',3) WHERE bridge_id='mel-autonomy-control'").run();
    }
    let before=await repository.get(job.id);
    const journal=new Max3MissionJournal(db);
    await journal.initialize();
    const priorJournal=await journal.get(job.id);
    const prepare=db.prepare.bind(db), batch=db.batch.bind(db);
    let injected=false;
    db.prepare=sql=>{
      const statement=prepare(sql);
      statement.target=stage==='assignment'
        ? sql.includes("SET status='MAX3_ASSIGNED', result_json=json_object")
        : sql.includes("SET result_json=json_set(result_json,'$.max3_assignment.owner_control_version'");
      return statement;
    };
    db.batch=async statements=>{
      if(statements.some(s=>s.target)){
        injected=true;
        if(mutation)await prepare(mutation).run();
        // Preserve the deliberately mutated source row; a denied assignment
        // must not add its own result, version, or audit record.
        before=await repository.get(job.id);
      }
      return batch(statements);
    };
    const result=await runMax3RuntimeTick(env,{repository});
    assert.equal(injected,true);
    assert.equal(result.advanced,!mutation);
    if(mutation)assert.deepEqual(await repository.get(job.id),before);
    else assert.equal((await repository.get(job.id)).result_json.max3_assignment.owner_control_version,3);
    assert.deepEqual(await journal.get(job.id),priorJournal);
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM permission_audit WHERE action=?").bind(stage==='assignment'?'MAX3_JOB_ASSIGNED':'MAX3_ASSIGNMENT_RESUMED').first()).n,mutation?0:1);
  } finally {db.close();}
});

for (const stage of ['fresh','legacy','excessive','overrun']) test('runtime enforces persisted retry budget: '+stage,async()=>{
  const {runMax3RuntimeTick,setMax3Authorization}=await import('../../src/max3/runtime.js');
  const {flattenRoadmap}=await import('../../src/roadmap/master-roadmap.js');
  const {roadmapCodeMissionContext,roadmapCodeMissionGoal}=await import('../../src/evolution/roadmap-code-missions.js');
  const {Max3MissionJournal}=await import('../../src/max3/mission-journal.js');
  const db=sqliteD1();
  try {
    const repository=new D1DevJobRepository(db); await repository.init();
    const worker='a'.repeat(40),now=Date.now();
    const env={DB:db,MELITURGOS_USER:'owner',MELITURGOS_PASSWORD:'test-only',
      MEL_AUTONOMY_ENGINE:'MAX3_ONLY',MAX3_ASSIGNMENT_ENABLED:'true',
      MEL_GITHUB_REPOSITORY:'owner/repo',MEL_GITHUB_BRANCH:'main',
      MAX3_GIT_SIGNER_FINGERPRINT:'SHA256:'+'x'.repeat(43)};
    await db.prepare(`INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json)
      VALUES('mel-autonomy-control',1,'MAX_AUTONOMY',?)`)
      .bind(JSON.stringify({max_autonomy:true,paused:false,owner_control_version:1,launch_approved_sha:worker})).run();
    await db.prepare('CREATE TABLE permission_device_bindings(owner_id TEXT,device_id TEXT,token_hash TEXT,revoked_at INTEGER)').run();
    await db.prepare('CREATE TABLE permission_audit(event_id TEXT PRIMARY KEY,owner_id TEXT,actor_id TEXT,grant_id TEXT,action TEXT,event_at INTEGER,details_json TEXT)').run();
    await db.prepare("INSERT INTO permission_device_bindings VALUES('owner','pc-1','hash',NULL)").run();
    const metadata={remote_access_enabled:true,local_compute_enabled:true,local_compute_profile:'light',
      engine_version:'1.5.52',engine_heartbeat_at:now,local_only_ollama_contract:'v1',
      local_only_model_digest_contract:'v1',max2_observed_cpu_guard_contract:'v3',
      local_compute_telemetry:{observed_at:now,cpu_percent:5,free_ram_mb:8192,on_battery:false,user_busy:false,gpu_available:false,active_jobs:0}};
    await db.prepare("INSERT INTO computer_devices(id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at,metadata) VALUES('pc-1','hash','PC','windows','[]','[]',0,1,?,?)").bind(now,JSON.stringify(metadata)).run();
    const item=flattenRoadmap().find(row=>row.id==='MEL-AUDIT-03');
    const job=await repository.create({id:'budget-'+stage,requested_by:'mel-autonomy',
      goal:roadmapCodeMissionGoal(item),optional_context:{roadmap_id:item.id,
        ...roadmapCodeMissionContext(item),work_mode:item.mode,required_proof:item.required_proof,source:'autonomy-supervisor'}});
    await setMax3Authorization({env,owner:'owner',actor:'owner',deviceId:'pc-1',repository:'owner/repo',baseRef:'main',roadmapIds:[item.id]});

    assert.equal((await runMax3RuntimeTick(env,{repository})).status,'MAX3_ASSIGNED');
    const journal=new Max3MissionJournal(db);
    if(stage==='fresh'){
      assert.equal((await journal.get(job.id)).budget.maxAttempts,4);
    }else{
      await db.prepare("UPDATE max3_missions SET document=json_set(document,'$.budget.maxAttempts',?) WHERE id=?")
        .bind(stage==='excessive'?5:1,job.id).run();
    }
    if(stage==='overrun'){
      await db.prepare("UPDATE dev_jobs SET result_json=json_set(result_json,'$.max3_checkpoint',json(?)) WHERE id=?")
        .bind(JSON.stringify({attempts:[{result:'FAILED'},{result:'PENDING'}]}),job.id).run();
    }
    env.MAX3_CODER_ENABLED='true';env.MAX3_ORCHESTRATOR_ENABLED='true';
    let calls=0;
    const driver=async(env,job,task,options)=>{
      calls++;
      if(stage==='excessive'||stage==='overrun') assert.fail('driver dispatched despite invalid budget');
      const limit=stage==='fresh'?4:1;
      assert.equal(options.maxAttempts,limit);
      const ex=executors({coder:Array.from({length:limit},()=>({status:'MAX3_CODER_EDIT_INVALID',code:'SyntaxError'})),git:[]});
      const result=await driveMax3Mission(env,job,task,{...options,...common(ex),readFile:async()=>task.files.map(path=>({path,content:'const fixture = true;\n'}))});
      assert.equal(result.status,'MAX3_ESCALATED');
      assert.ok(ex.calls.coder<=limit);
      assert.equal(ex.calls.git,0);
      if(stage==='legacy') assert.equal(ex.calls.coder,1);
      return result;
    };
    const result=await runMax3RuntimeTick(env,{repository,driver});
    if(stage==='excessive'||stage==='overrun'){
      assert.equal(calls,0);
      assert.equal(result.status,'MAX3_ATTEMPT_BUDGET_RECONCILIATION_REQUIRED');
      assert.equal(result.advanced,false);
    }else{
      assert.equal(calls,1);
      assert.equal(result.status,'MAX3_ESCALATED');
      assert.equal((await journal.get(job.id)).budget.maxAttempts,stage==='fresh'?4:1);
    }
  }finally{db.close();}
});
