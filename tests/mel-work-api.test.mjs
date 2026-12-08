import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { maybeHandleMelWorkApi } from '../src/work/mel-work-api.js';
import { assertPermissionGrant } from '../src/security/permission-broker.js';
import { D1DevJobRepository } from '../src/dev/d1-dev-job-repository.js';

function env(db) {
  return { DB: db, MELITURGOS_USER: 'adrien', MELITURGOS_PASSWORD: 'primary-test-secret' };
}
function request(path, body, auth = 'Basic ' + btoa('adrien:primary-test-secret')) {
  return new Request('https://mel.test' + path, {
    method: 'POST',
    headers: { authorization: auth, 'content-type': 'application/json', 'idempotency-key': body.idempotency_key || 'mel-work-api-idempotency-0001' },
    body: JSON.stringify(body),
  });
}
async function seedGrant(db, now = Date.now()) {
  await assertPermissionGrant({ DB: db, MELITURGOS_USER: 'adrien', MELITURGOS_PASSWORD: 'primary-test-secret' }, {
    owner: 'adrien', scope: 'mel:execute', resource: 'VIA-PC-01', deviceId: 'VIA-PC-01',
  }, now);
  await db.prepare(`INSERT INTO permission_grants
    (grant_id,owner_id,scope,resource,device_id,status,issued_by,created_at,expires_at,revoked_at,idempotency_key,request_hash)
    VALUES(?,?,?,?,?,'ACTIVE',?,?,?,NULL,?,?)`).bind(
      '22222222-2222-4222-8222-222222222222','adrien','mel:execute','VIA-PC-01','VIA-PC-01',
      'adrien',now,now+300_000,'mel-work-api-grant-01','hash',
    ).run();
}
async function seedJobOwner(db, job, owner = 'adrien') {
  await db.prepare('INSERT INTO permission_job_bindings(job_id,job_created_at,owner_id) VALUES(?,?,?)').bind(job.id,job.created_at,owner).run();
}
async function seedBinding(db, now = Date.now()) {
  // The canonical job repository has already run the D1 migrations.
  // Populate the real computer_devices schema, not a shadow fixture table.
  await db.prepare("INSERT INTO computer_devices(id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at,metadata) VALUES(?,?,?,?,?,?,0,?,?,'{}')")
    .bind('VIA-PC-01','fixture-token-generation-a','MEL WORK fixture','windows','[]','[]',now,now).run();
  await db.prepare('INSERT INTO permission_device_bindings(device_id,owner_id,token_hash,created_at,revoked_at) VALUES(?,?,?,?,NULL)').bind('VIA-PC-01','adrien','fixture-token-generation-a',now).run();
}

test('mel.work.v1 API rejects unauthenticated callers before touching jobs', async () => {
  const db = sqliteD1();
  try {
    const job = await new D1DevJobRepository(db).create({ id: 'mel-work-api-auth-01', requested_by: 'via-test', goal: 'auth test' });
    const response = await maybeHandleMelWorkApi(new Request('https://mel.test/api/mel/work/v1/jobs/' + job.id + '/claim', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agent_id: 'via-01', device_id: 'VIA-PC-01' }),
    }), env(db));
    assert.equal(response.status, 401);
    assert.equal((await new D1DevJobRepository(db).get(job.id)).result_json?.mel_work?.lease, undefined);
  } finally { db.close(); }
});

test('mel.work.v1 API derives owner from credentials and rechecks exact-device grant at claim and heartbeat', async () => {
  const db = sqliteD1();
  try {
    const e = env(db);
    const repo = new D1DevJobRepository(db);
    const job = await repo.create({ id: 'mel-work-api-exact-device-01', requested_by: 'via-test', goal: 'exact device test' });
    await seedGrant(db);
    await seedJobOwner(db,job);
    await seedBinding(db);
    const path = '/api/mel/work/v1/jobs/' + job.id + '/claim';
    const denied = await maybeHandleMelWorkApi(request(path, {
      agent_id: 'via-win-01', device_id: 'OTHER-PC', idempotency_key: 'claim:wrong-device:1',
    }), e);
    assert.equal(denied.status, 403);
    const accepted = await maybeHandleMelWorkApi(request(path, {
      owner: 'spoofed-owner', agent_id: 'via-win-01', device_id: 'VIA-PC-01', idempotency_key: 'claim:exact-device:1',
    }), e);
    assert.equal(accepted.status, 200);
    const lease = (await accepted.json()).result;
    assert.equal(lease.agent_id, 'via-win-01');

    await db.prepare("UPDATE permission_grants SET status='REVOKED',revoked_at=? WHERE grant_id=?")
      .bind(Date.now(), '22222222-2222-4222-8222-222222222222').run();
    const heartbeat = await maybeHandleMelWorkApi(request('/api/mel/work/v1/jobs/' + job.id + '/heartbeat', {
      agent_id: 'via-win-01', device_id: 'VIA-PC-01', idempotency_key: 'claim:exact-device:1',
    }), e);
    assert.equal(heartbeat.status, 403);
  } finally { db.close(); }
});

test('mel.work.v1 API refuses wildcard grant and malformed job identifiers', async () => {
  const db = sqliteD1();
  try {
    const e = env(db);
    // WHATWG URL removes dot segments before the handler sees the path.
    // Outside this handler's namespace it must fall through, not claim a job.
    const normalizedRoute = await maybeHandleMelWorkApi(request('/api/mel/work/v1/jobs/../claim', {
      agent_id: 'via-win-01', device_id: 'VIA-PC-01',
    }), e);
    assert.equal(normalizedRoute, null);
    for (const invalidId of ['bad%20id', '%2F', '*']) {
      const badRoute = await maybeHandleMelWorkApi(request('/api/mel/work/v1/jobs/' + invalidId + '/claim', {
        agent_id: 'via-win-01', device_id: 'VIA-PC-01',
      }), e);
      assert.equal(badRoute.status, 404);
      assert.equal((await badRoute.json()).code, 'MEL_WORK_ROUTE_INVALID');
    }
    const job = await new D1DevJobRepository(db).create({ id: 'mel-work-api-wildcard-01', requested_by: 'via-test', goal: 'wildcard' });
    const response = await maybeHandleMelWorkApi(request('/api/mel/work/v1/jobs/' + job.id + '/claim', {
      agent_id: 'via-win-01', device_id: '*', idempotency_key: 'claim:wildcard:1',
    }), e);
    assert.equal(response.status, 403);
  } finally { db.close(); }
});

test('mel.work.v1 completion and failure are lease-bound terminal transitions', async () => {
  const db = sqliteD1();
  try {
    const e = env(db);
    const repo = new D1DevJobRepository(db);
    // Initialize the canonical D1 migrations before inserting the bound device fixture.
    await repo.init();
    await seedGrant(db);
    await seedBinding(db);
    const permission = { owner: 'adrien', deviceId: 'VIA-PC-01' };
    const completedJob = await repo.create({ id: 'mel-work-api-complete-01', requested_by: 'via-test', goal: 'complete' });
    await seedJobOwner(db,completedJob);
    const claimBody = { agent_id: 'via-win-01', device_id: 'VIA-PC-01', idempotency_key: 'claim:complete:1' };
    const claim = await maybeHandleMelWorkApi(request('/api/mel/work/v1/jobs/' + completedJob.id + '/claim', claimBody), e);
    assert.equal(claim.status, 200);
    const completed = await maybeHandleMelWorkApi(request('/api/mel/work/v1/jobs/' + completedJob.id + '/complete', {
      ...claimBody, evidence: { test: 'finished' },
    }), e);
    assert.equal(completed.status, 200);
    assert.equal((await repo.get(completedJob.id)).status, 'COMPLETED');
    assert.equal(await repo.heartbeatMelWork(completedJob.id, {
      agentId: 'via-win-01', idempotencyKey: claimBody.idempotency_key, permission,
    }), null, 'terminal job cannot renew its lease');

    const failedJob = await repo.create({ id: 'mel-work-api-fail-01', requested_by: 'via-test', goal: 'fail' });
    await seedJobOwner(db,failedJob);
    const failBody = { agent_id: 'via-win-01', device_id: 'VIA-PC-01', idempotency_key: 'claim:fail:1' };
    assert.equal((await maybeHandleMelWorkApi(request('/api/mel/work/v1/jobs/' + failedJob.id + '/claim', failBody), e)).status, 200);
    const failed = await maybeHandleMelWorkApi(request('/api/mel/work/v1/jobs/' + failedJob.id + '/fail', {
      ...failBody, evidence: { reason: 'test failure' },
    }), e);
    assert.equal(failed.status, 200);
    assert.equal((await repo.get(failedJob.id)).status, 'FAILED');
  } finally { db.close(); }
});

import app from '../src/index.js';

test('canonical worker mounts Permission Center and mel.work.v1 API routes', async () => {
  const env = { MELITURGOS_USER: 'adrien', MELITURGOS_PASSWORD: 'primary-test-secret' };
  const permissionCenter = await app.fetch(new Request('https://mel.test/permission-center'), env, {});
  assert.equal(permissionCenter.status, 401, 'Permission Center route is mounted and requires Broker credentials');
  const workRoute = await app.fetch(new Request('https://mel.test/api/mel/work/v1/jobs/job-01/claim', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agent_id: 'via-01', device_id: 'VIA-PC-01' }),
  }), env, {});
  assert.equal(workRoute.status, 401, 'mel.work.v1 route is mounted and rejects unauthenticated callers');
});

test('MEL API rejects a removed secondary device before repository access', async () => {
  const e = { MELITURGOS_USER: 'adrien', MELITURGOS_PASSWORD: 'primary-test-secret', MEL_PERMISSION_SECONDARY_USER: 'second-owner', MEL_PERMISSION_SECONDARY_OWNER_ID: 'owner-two', MEL_PERMISSION_SECONDARY_PASSWORD: 'secondary-test-secret-0123456789abcdef', MEL_PERMISSION_SECONDARY_DEVICE_IDS: 'OTHER-PC' };
  const auth = 'Basic ' + btoa('second-owner:' + e.MEL_PERMISSION_SECONDARY_PASSWORD);
  for (const op of ['claim','heartbeat','checkpoint','complete','fail']) {
    const result = await maybeHandleMelWorkApi(request('/api/mel/work/v1/jobs/job-01/' + op, { agent_id: 'via-01', device_id: 'VIA-PC-01' }, auth), e, { repository: { permissionEnv: e } });
    assert.equal(result.status, 403);
    assert.equal((await result.json()).code, 'PERMISSION_DEVICE_NOT_ALLOWED');
  }
});


test('MEL API requires a live owner-bound device association at every boundary', async () => {
  const db=sqliteD1();
  try {
    const e=env(db),repo=new D1DevJobRepository(db);
    const job=await repo.create({id:'mel-work-api-live-binding-01',requested_by:'via-test',goal:'live binding fence'});
    await seedGrant(db);
    await seedJobOwner(db,job);
    const body={agent_id:'via-win-01',device_id:'VIA-PC-01',idempotency_key:'claim:live-binding:1',requireBoundDevice:false};
    const call=(op,extra={})=>maybeHandleMelWorkApi(request('/api/mel/work/v1/jobs/'+job.id+'/'+op,{...body,...extra}),e);
    assert.equal((await call('claim')).status,403);
    await seedBinding(db);
    assert.equal((await call('claim')).status,200);
    const before=(await repo.get(job.id)).result_json;
    for(const [sql,undo] of [
      ["UPDATE computer_devices SET halted=1","UPDATE computer_devices SET halted=0"],
      ["UPDATE computer_devices SET token_hash='fixture-token-generation-b'","UPDATE computer_devices SET token_hash='fixture-token-generation-a'"],
      ["UPDATE permission_device_bindings SET revoked_at=1","UPDATE permission_device_bindings SET revoked_at=NULL"]
    ]){
      await db.prepare(sql).run();
      for(const op of ['claim','heartbeat','checkpoint','complete','fail']) {
        assert.equal((await call(op,{checkpoint:{sequence:1,phase:'resume',progress:10,source_sha:'e'.repeat(40)}})).status,403,op);
      }
      assert.deepEqual((await repo.get(job.id)).result_json,before);
      await db.prepare(undo).run();
    }
    // Force a token rotation after the initial grant/binding read, immediately
    // before the conditional job write. The SQL fence must reject completion.
    const prepare=db.prepare.bind(db);
    let injected=false;
    db.prepare=(sql)=>{
      const stmt=prepare(sql);
      if(sql.startsWith('UPDATE dev_jobs SET status=?,result_json=json_set')){
        const run=stmt.run.bind(stmt);
        stmt.run=async()=>{
          if(!injected){injected=true;await prepare("UPDATE computer_devices SET token_hash='fixture-token-generation-c'").run()}
          return run();
        };
      }
      return stmt;
    };
    try{
      assert.equal((await call('complete')).status,403);
      assert.equal(injected,true);
      assert.deepEqual((await repo.get(job.id)).result_json,before);
    }finally{db.prepare=prepare}
  } finally {db.close();}
});


test('bound device token authenticates only its exact MEL WORK device, with explicit enablement and grant', async()=>{
  const db=sqliteD1();
  try{
    const e=env(db),repo=new D1DevJobRepository(db);
    const job=await repo.create({id:'mel-work-device-token-01',requested_by:'via-test',goal:'device credential boundary'});
    await seedGrant(db);
    await seedJobOwner(db,job);await seedBinding(db);
    const token='a'.repeat(43),newToken='b'.repeat(43);
    const digest=async token=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token)))].map(x=>x.toString(16).padStart(2,'0')).join('');
    const hash=await digest(token),newHash=await digest(newToken);
    await db.prepare('UPDATE computer_devices SET token_hash=?').bind(hash).run();
    await db.prepare('UPDATE permission_device_bindings SET token_hash=?').bind(hash).run();
    const body={agent_id:'via-win-01',device_id:'VIA-PC-01',idempotency_key:'claim:device-token:1'};
    const call=(op,extra={},credential=token)=>app.fetch(new Request('https://mel.test/api/mel/work/v1/jobs/'+job.id+'/'+op,{
      method:'POST',headers:{authorization:'Bearer '+credential,'x-mel-computer-id':'VIA-PC-01','content-type':'application/json'},
      body:JSON.stringify({...body,...extra})
    }),e,{});
    assert.equal((await call('claim')).status,401,'device mode is disabled by default');
    e.MEL_WORK_DEVICE_AUTH_ENABLED='true';
    assert.equal((await call('claim',{},'z'.repeat(43))).status,401);
    assert.equal((await call('claim',{device_id:'OTHER-PC'})).status,403);
    const accepted=await call('claim',{owner:'spoofed'});
    assert.equal(accepted.status,200);
    const lease=(await accepted.json()).result;
    assert.equal(lease.owner_id,'adrien');assert.equal(lease.device_id,'VIA-PC-01');
    assert.equal('credentialHash' in lease,false);
    // Rotate both records after authentication, but before final SQL update:
    // matching each other is insufficient; the original credential must match too.
    const prepare=db.prepare.bind(db);
    let injected=false;
    db.prepare=(sql)=>{
      const stmt=prepare(sql);
      if(sql.startsWith('UPDATE dev_jobs SET status=?,result_json=json_set')){
        const run=stmt.run.bind(stmt);
        stmt.run=async()=>{
          if(!injected){injected=true;await prepare('UPDATE computer_devices SET token_hash=?').bind(newHash).run();await prepare('UPDATE permission_device_bindings SET token_hash=?').bind(newHash).run()}
          return run();
        };
      }
      return stmt;
    };
    try{
      assert.equal((await call('complete')).status,403);
      assert.equal(injected,true);
      assert.equal((await repo.get(job.id)).status,'QUEUED');
    }finally{db.prepare=prepare}
    assert.equal((await call('heartbeat')).status,401);
    await db.prepare("UPDATE permission_grants SET status='REVOKED'").run();
    assert.equal((await call('heartbeat',{},newToken)).status,403);
  }finally{db.close()}
});


test('MEL WORK denies unassigned and foreign jobs and fences assignment changes during writes', async()=>{
 const db=sqliteD1();
 try{
  const e=env(db),repo=new D1DevJobRepository(db);
  const own=await repo.create({id:'job-owned-01',requested_by:'via-test',goal:'owned'});
  const foreign=await repo.create({id:'job-foreign-01',requested_by:'via-test',goal:'foreign'});
  const unassigned=await repo.create({id:'job-unassigned-01',requested_by:'via-test',goal:'unassigned'});
  await seedGrant(db);await seedBinding(db);await seedJobOwner(db,own);await seedJobOwner(db,foreign,'other-owner');
  const body={agent_id:'via-win-01',device_id:'VIA-PC-01',idempotency_key:'claim:job-owner:1',owner:'other-owner',requireJobOwner:false};
  const call=(job,op)=>maybeHandleMelWorkApi(request('/api/mel/work/v1/jobs/'+job.id+'/'+op,body),e);
  for(const job of [foreign,unassigned])for(const op of ['claim','heartbeat','checkpoint','complete','fail'])assert.equal((await call(job,op)).status,403,job.id+':'+op);
  assert.equal((await call(own,'claim')).status,200);
  const before=await repo.get(own.id);
  const prepare=db.prepare.bind(db);let injected=false;
  db.prepare=(sql)=>{
    const stmt=prepare(sql);
    if(sql.startsWith('UPDATE dev_jobs SET status=?,result_json=json_set')){
      const run=stmt.run.bind(stmt);
      stmt.run=async()=>{if(!injected){injected=true;await prepare("UPDATE permission_job_bindings SET owner_id='other-owner' WHERE job_id=?").bind(own.id).run()}return run()};
    }
    return stmt;
  };
  try{assert.equal((await call(own,'complete')).status,403);assert.equal(injected,true);assert.deepEqual((await repo.get(own.id)).result_json,before.result_json)}finally{db.prepare=prepare}
  await db.prepare("UPDATE permission_job_bindings SET owner_id='adrien',job_created_at=job_created_at+1 WHERE job_id=?").bind(own.id).run();
  assert.equal((await call(own,'heartbeat')).status,403,'historical binding cannot follow a recreated job');
 }finally{db.close()}
});


test('explicit job assignment is primary-only, generation-bound, opt-in, audited and idempotent',async()=>{
 const db=sqliteD1();
 try{
  const e=env(db),repo=new D1DevJobRepository(db);
  const own=await repo.create({id:'job-assign-dedicated',requested_by:'mel-work',goal:'dedicated fixture'});
  const legacy=await repo.create({id:'job-assign-legacy',requested_by:'mel-autonomy',goal:'existing queue'});
  const foreign=await repo.create({id:'job-assign-foreign',requested_by:'mel-work',goal:'foreign fixture'});
  await seedGrant(db);await seedJobOwner(db,foreign,'other-owner');
  const secondaryPassword='s'.repeat(40);
  Object.assign(e,{MEL_PERMISSION_SECONDARY_USER:'other',MEL_PERMISSION_SECONDARY_OWNER_ID:'other-owner',MEL_PERMISSION_SECONDARY_PASSWORD:secondaryPassword,MEL_PERMISSION_SECONDARY_DEVICE_IDS:'OTHER-PC'});
  const call=(job,extra={},auth='Basic '+btoa('adrien:primary-test-secret'))=>app.fetch(request('/api/permissions/v1/jobs/'+job.id+'/assign',{confirm:true,job_created_at:job.created_at,...extra},auth),e,{});
  assert.equal((await call(own)).status,501);
  e.MEL_WORK_JOB_ASSIGNMENT_ENABLED='true';
  assert.equal((await call(own,{confirm:false})).status,400);
  assert.equal((await call(own,{owner_id:'other-owner'})).status,400);
  assert.equal((await call(own,{job_created_at:own.created_at+1})).status,409);
  assert.equal((await call(legacy)).status,409);
  assert.equal((await call(foreign)).status,409);
  assert.equal((await call(own,{},'Basic '+btoa('other:'+secondaryPassword))).status,403);
  const first=await call(own);assert.equal(first.status,201);
  assert.deepEqual(await first.json(),{ok:true,job_id:own.id,job_created_at:own.created_at,owner:'adrien',replayed:false});
  const replay=await call(own);assert.equal(replay.status,200);assert.equal((await replay.json()).replayed,true);
  const audits=(await db.prepare("SELECT * FROM permission_audit WHERE action='JOB_BOUND'").all()).results;
  assert.equal(audits.length,1);assert.equal(audits[0].owner_id,'adrien');
  assert.equal(JSON.parse(audits[0].details_json).job_id,own.id);
  const {exportD1SystemState}=await import('../src/backup/system-backup-runtime.js');
  const exported=await exportD1SystemState(db);
  const bindings=exported.tables.find(t=>t.name==='permission_job_bindings');
  assert.equal(bindings.rowCount,2);
  assert.ok(bindings.rows.some(b=>b.job_id===own.id&&b.owner_id==='adrien'&&b.job_created_at===own.created_at));
 }finally{db.close()}
});

test('MEL WORK rejects conflicting idempotency keys before any repository operation', async () => {
  const e = env(null);
  let calls = 0;
  const capture = async (_jobId, options) => {
    calls++;
    return { key: options.idempotencyKey };
  };
  const repository = { permissionEnv: e, claimMelWork: capture, heartbeatMelWork: capture,
    checkpointMelWork: capture, finalizeMelWork: capture };
  const call = (operation, header, bodyKey) => {
    const headers = { authorization: 'Basic ' + btoa('adrien:primary-test-secret'),
      'content-type': 'application/json' };
    if (header !== null) headers['idempotency-key'] = header;
    return maybeHandleMelWorkApi(new Request('https://mel.test/api/mel/work/v1/jobs/job-01/' + operation, {
      method: 'POST', headers,
      body: JSON.stringify({ agent_id: 'via-01', device_id: 'VIA-PC-01',
        idempotency_key: bodyKey }),
    }), e, { repository });
  };
  for (const op of ['claim', 'heartbeat', 'checkpoint', 'complete', 'fail']) {
    const conflict = await call(op, 'retry-header-0001', 'retry-payload-0002');
    assert.equal(conflict.status, 400, op);
    assert.equal((await conflict.json()).code, 'MEL_WORK_IDEMPOTENCY_KEY_CONFLICT');
  }
  assert.equal(calls, 0);
  for (const [header, body] of [['retry-key-0001', undefined], [null, 'retry-key-0001'],
    ['retry-key-0001', 'retry-key-0001']]) {
    const accepted = await call('claim', header, body);
    assert.equal(accepted.status, 200);
    assert.equal((await accepted.json()).result.key, 'retry-key-0001');
  }
  assert.equal(calls, 3);
});
