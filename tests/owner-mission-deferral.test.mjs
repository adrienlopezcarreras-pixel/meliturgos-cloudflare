import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { D1DevJobRepository } from '../src/dev/d1-dev-job-repository.js';
import { deferHistory, target, waitingOrder, deferralBlock } from '../src/evolution/owner-mission-deferral.js';
import { isSecondPassQueued, activeAutonomyMission } from '../src/evolution/provider-exhaustion-rotation.js';

const body = { schema:'mel.owner-mission-deferral/v1', job_id:target, roadmap_id:'MEL-UI-AUDIT-03',
  expected_updated_at:100, owner_control_version:42 };

function fixture(t, race) {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  sql.exec(`
    CREATE TABLE dev_jobs(id TEXT PRIMARY KEY, created_at INTEGER, updated_at INTEGER,status TEXT,
      requested_by TEXT,goal TEXT,optional_context TEXT,plan_json TEXT,files_json TEXT,patch_json TEXT,
      tests_json TEXT,result_json TEXT,candidate_branch TEXT,approval_status TEXT,error TEXT);
    CREATE TABLE dev_bridge_state(bridge_id TEXT PRIMARY KEY,last_seen INTEGER,status TEXT,metadata_json TEXT);
    CREATE TABLE computer_commands(status TEXT,finished_at INTEGER);
    CREATE TABLE work_dag_run_leases(lease_until INTEGER);
    INSERT INTO dev_bridge_state VALUES ('mel-autonomy-control',42,'RUNNING','{"owner_control_version":42,"paused":false}');
  `);
  const result = { teacher_bridge:{status:'ANSWERED',request:{request_id:'req'},
    review:{request_id:'req',development_allowed:true,verdict:'APPROVE_PLAN'}}, autonomy_proofs:{id:'proof'} };
  for (let i=0;i<4;i++) {
    sql.prepare("INSERT INTO dev_jobs VALUES(?,?,100,?,'mel-autonomy','goal',?,'{}','[1]','{}','[2]',?,NULL,'PENDING',NULL)")
      .run(i ? 'peer'+i : target, i+1, i ? 'QUEUED' : 'TEACHER_APPROVED',
        JSON.stringify({roadmap_id:i ? 'other'+i : body.roadmap_id,priority:'P0'}),JSON.stringify(i ? {} : result));
  }
  const events = [];
  const db = {prepare(query) {
    const stmt = sql.prepare(query);
    const bind = (...args) => ({
      first:() => stmt.get(...args),
      all:() => ({results:stmt.all(...args)}),
      run:() => {
        if (query.startsWith('UPDATE dev_jobs')) race?.(sql);
        return {meta:stmt.run(...args)};
      },
    });
    return {bind, ...bind()};
  }};
  const repo = new D1DevJobRepository(db,{evolutionLedger:{append:e=>events.push(e)}});
  repo.ready = Promise.resolve();
  return {repo,sql,events};
}

test('one audited second pass, three intact peers, exact replay and no new claim',async t=>{
  const {repo,events} = fixture(t);
  const before = await repo.listActiveAutonomyJobs();
  assert.equal(activeAutonomyMission(before).id,target);
  const receipt = await deferHistory(repo,body);
  assert.equal(receipt.code,'MISSION_DEFERRED');
  const after = waitingOrder(await repo.listActiveAutonomyJobs());
  assert.equal(after.length,4);
  assert.deepEqual(after.slice(0,3),before.slice(1));
  const last = after.at(-1);
  assert.equal(last.id,target);
  assert.equal(last.optional_context.priority,'P2');
  assert.equal(isSecondPassQueued(last),true);
  assert.equal(activeAutonomyMission(after),null);
  for (const key of ['plan_json','files_json','patch_json','tests_json'])
    assert.deepEqual(last[key],before[0][key]);
  for (const [key,value] of Object.entries(before[0].result_json)) assert.deepEqual(last.result_json[key],value);
  assert.equal((await deferHistory(repo,body)).code,'ALREADY_DEFERRED');
  assert.equal((await deferHistory(repo,{...body,expected_updated_at:101})).ok,false);
  assert.deepEqual(await repo.get(target),last);
  assert.equal(events.length,1);
});

for (const [name,query] of Object.entries({
  stop:"UPDATE dev_bridge_state SET status='PAUSED' WHERE bridge_id='mel-autonomy-control'",
  version:"UPDATE dev_bridge_state SET metadata_json='{}',last_seen=43 WHERE bridge_id='mel-autonomy-control'",
  patch:"UPDATE dev_jobs SET patch_json='[3]' WHERE id=?",
  lease:"INSERT INTO work_dag_run_leases VALUES(9999999999999)",
  command:"INSERT INTO computer_commands VALUES('RUNNING',NULL)",
  claim:"UPDATE dev_jobs SET status='CLAIMED' WHERE id=?",
})) test('concurrent '+name+' vetoes transition at write time',async t=>{
  const {repo,events} = fixture(t,sql=>sql.prepare(query).run(...(query.includes('?')?[target]:[])));
  assert.equal((await deferHistory(repo,body)).code,'MISSION_CHANGED_OR_ACTIVITY_UNVERIFIED');
  const row=await repo.get(target);
  assert.equal(row.result_json.owner_deferral,undefined);
  assert.equal(row.optional_context.priority,'P0');
  if(name==='patch')assert.deepEqual(row.patch_json,[3]);
  assert.equal(events.length,0);
});

test('wrong ID, STOP and uncertain handoffs never authorize a report',async t=>{
  const {repo,sql,events}=fixture(t);
  const job=await repo.get(target);
  for(const key of ['work_dag','dev_bridge','bridge_preparation','max3_assignment','teacher_bridge'])
    assert.ok(deferralBlock({...job,result_json:{...job.result_json,[key]:{status:'UNKNOWN'}}}));
  assert.equal((await deferHistory(repo,{...body,job_id:'peer1'})).ok,false);
  sql.exec("UPDATE dev_bridge_state SET status='PAUSED'");
  assert.equal((await deferHistory(repo,body)).code,'OWNER_CONTROL_CHANGED_OR_STOPPED');
  assert.deepEqual(await repo.get(target),job);
  assert.equal(events.length,0);
});

test('owner endpoint requires authentication, JSON and the exact durable revision',async t=>{
  const {maybeHandleAutonomyApi}=await import('../src/evolution/autonomy-api.js');
  const {repo,events}=fixture(t);
  const env={MELITURGOS_USER:'test',MELITURGOS_PASSWORD:'pw',DB:repo.db};
  const url='https://mel.example/api/gen2/autonomy/defer-history';
  const headers={'content-type':'application/json',authorization:'Basic '+btoa('test:pw')};
  const send=(data,overrides={})=>maybeHandleAutonomyApi(new Request(url,
    {method:'POST',headers,body:JSON.stringify(data),...overrides}),env,{repository:repo});
  assert.equal((await send(body,{headers:{}})).status,401);
  assert.equal((await send(body,{headers:{...headers,'content-type':'text/plain'}})).status,415);
  assert.equal((await send({...body,expected_updated_at:99})).status,409);
  assert.equal(events.length,0);
  assert.equal((await (await send(body)).json()).code,'MISSION_DEFERRED');
  assert.equal(events.length,1);
});
