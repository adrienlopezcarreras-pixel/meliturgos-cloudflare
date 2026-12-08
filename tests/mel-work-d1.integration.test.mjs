import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { D1DevJobRepository } from '../src/dev/d1-dev-job-repository.js';

test('D1 mel.work.v1 permits only one concurrent lease claim for a queued task', async () => {
  const db = sqliteD1();
  try {
    const repository = new D1DevJobRepository(db);
    const job = await repository.create({ id: 'mel-work-d1-race-01', requested_by: 'via-test', goal: 'D1 lease race' });
    const claims = await Promise.all([
      repository.claimMelWork(job.id, { agentId: 'via-win-01', idempotencyKey: 'claim:d1-race:via', now: 10_000_000, leaseMs: 60_000 }),
      repository.claimMelWork(job.id, { agentId: 'companion-win-01', idempotencyKey: 'claim:d1-race:companion', now: 10_000_000, leaseMs: 60_000 }),
    ]);
    assert.equal(claims.filter(Boolean).length, 1);
    const persisted = await repository.get(job.id);
    assert.ok(['via-win-01', 'companion-win-01'].includes(persisted.result_json.mel_work.lease.agent_id));
  } finally {
    db.close();
  }
});

test('D1 mel.work.v1 enforces lease owner, expiry and checkpoint sequence in conditional writes', async () => {
  const db = sqliteD1();
  try {
    const repository = new D1DevJobRepository(db);
    const job = await repository.create({ id: 'mel-work-d1-checkpoint-01', requested_by: 'companion-test', goal: 'D1 checkpoint' });
    const lease = await repository.claimMelWork(job.id, {
      agentId: 'companion-win-01', idempotencyKey: 'claim:d1-checkpoint:1', now: 20_000_000, leaseMs: 60_000,
    });
    assert.ok(lease);
    assert.equal(await repository.heartbeatMelWork(job.id, {
      agentId: 'other-agent', idempotencyKey: 'claim:d1-checkpoint:1', now: 20_010_000, leaseMs: 60_000,
    }), null);
    const checkpoint = await repository.checkpointMelWork(job.id, {
      agentId: 'companion-win-01', idempotencyKey: 'claim:d1-checkpoint:1', now: 20_020_000,
      checkpoint: { sequence: 1, phase: 'compile', progress: 40, source_sha: 'd'.repeat(40) },
    });
    assert.equal(checkpoint.sequence, 1);
    // Explicit contract error for replay; verify that persisted progress is unchanged.
    await assert.rejects(() => repository.checkpointMelWork(job.id, {
      agentId: 'companion-win-01', idempotencyKey: 'claim:d1-checkpoint:1', now: 20_030_000,
      checkpoint: { sequence: 1, phase: 'replay', progress: 50, source_sha: 'd'.repeat(40) },
    }), { code: 'MEL_WORK_CHECKPOINT_NOT_MONOTONIC' });
    assert.deepEqual((await repository.get(job.id)).result_json.mel_work.checkpoint, checkpoint);
    assert.equal(await repository.heartbeatMelWork(job.id, {
      agentId: 'companion-win-01', idempotencyKey: 'claim:d1-checkpoint:1', now: 20_060_000, leaseMs: 60_000,
    }), null, 'expired lease cannot be renewed');

  } finally {
    db.close();
  }
});

test('D1 mel.work.v1 requires an active exact-device Broker grant at claim and every later boundary', async () => {
  const db = sqliteD1();
  try {
    const permissionEnv = { DB: db, MELITURGOS_USER: 'adrien', MELITURGOS_PASSWORD: 'test-primary-secret' };
    const repository = new D1DevJobRepository(db, { permissionEnv });
    const job = await repository.create({ id: 'mel-work-d1-broker-guard-01', requested_by: 'via-test', goal: 'Broker enforcement' });
    const permission = { owner: 'adrien', deviceId: 'VIA-PC-01' };
    const now = Date.now();
    assert.equal(await repository.claimMelWork(job.id, {
      agentId: 'via-win-01', idempotencyKey: 'claim:broker-guard:1', now, leaseMs: 60_000,
      permission: { owner: 'adrien', deviceId: 'VIA-PC-01' },
    }), null, 'missing Broker grant denies claim');

    await db.prepare(`INSERT INTO permission_grants
      (grant_id,owner_id,scope,resource,device_id,status,issued_by,created_at,expires_at,revoked_at,idempotency_key,request_hash)
      VALUES(?,?,?,?,?,'ACTIVE',?,?,?,NULL,?,?)`).bind(
        '11111111-1111-4111-8111-111111111111','adrien','mel:execute','VIA-PC-01','VIA-PC-01',
        'adrien',now,now+300_000,'mel-work-broker-guard-01','hash',
      ).run();
    const lease = await repository.claimMelWork(job.id, {
      agentId: 'via-win-01', idempotencyKey: 'claim:broker-guard:1', now: Date.now(), leaseMs: 60_000,
      permission,
    });
    assert.ok(lease, 'active exact-device Broker grant permits claim');
    assert.equal(await repository.heartbeatMelWork(job.id, {
      agentId: 'via-win-01', idempotencyKey: 'claim:broker-guard:1', now: Date.now(), leaseMs: 60_000,
      permission: { owner: 'adrien', deviceId: 'OTHER-PC' },
    }), null, 'wrong device blocks heartbeat');

    await db.prepare("UPDATE permission_grants SET status='REVOKED',revoked_at=? WHERE grant_id=?")
      .bind(Date.now(),'11111111-1111-4111-8111-111111111111').run();
    assert.equal(await repository.heartbeatMelWork(job.id, {
      agentId: 'via-win-01', idempotencyKey: 'claim:broker-guard:1', now: Date.now(), leaseMs: 60_000,
      permission,
    }), null, 'revocation blocks heartbeat immediately');
    assert.equal(await repository.checkpointMelWork(job.id, {
      agentId: 'via-win-01', idempotencyKey: 'claim:broker-guard:1', now: Date.now(), permission,
      checkpoint: { sequence: 1, phase: 'resume', progress: 10, source_sha: 'e'.repeat(40) },
    }), null, 'revocation blocks checkpoint');
    const restarted = new D1DevJobRepository(db, { permissionEnv });
    assert.equal(await restarted.claimMelWork(job.id, {
      agentId: 'via-win-01', idempotencyKey: 'claim:broker-guard:2', now: lease.expires_at + 1, permission,
    }), null, 'revoked grant cannot acquire a fresh lease after reconstruction');
    assert.equal(await restarted.finalizeMelWork(job.id, {
      agentId: 'via-win-01', idempotencyKey: 'claim:broker-guard:1', outcome: 'COMPLETED', permission,
    }), null, 'revoked grant cannot finalize after reconstruction');
  } finally {
    db.close();
  }
});

test('D1 lease cannot be replayed or mutated by a different owner or device', async () => {
  const db = sqliteD1();
  try {
    const repo = new D1DevJobRepository(db);
    const job = await repo.create({ id: 'mel-work-identity-01', requested_by: 'test', goal: 'identity isolation' });
    const args = { agentId: 'via-01', idempotencyKey: 'claim:identity:1', now: 50_000_000, leaseMs: 60_000, permission: { owner: 'owner-a', deviceId: 'pc-a' } };
    assert.ok(await repo.claimMelWork(job.id, args));
    for (const permission of [{owner:'owner-b',deviceId:'pc-a'},{owner:'owner-a',deviceId:'pc-b'}]) {
      const wrong = {...args, permission};
      assert.equal(await repo.claimMelWork(job.id, wrong), null);
      assert.equal(await repo.heartbeatMelWork(job.id, wrong), null);
      assert.equal(await repo.checkpointMelWork(job.id, {...wrong, checkpoint:{}}), null);
      assert.equal(await repo.finalizeMelWork(job.id, {...wrong, outcome:'COMPLETED'}), null);
    }
    assert.ok(await repo.heartbeatMelWork(job.id, args));
  } finally { db.close(); }
});

test('expired lease cannot be renewed by replaying its key', async () => {
  const db = sqliteD1();
  try {
    const repo = new D1DevJobRepository(db);
    const job = await repo.create({id:'mel-work-expired-key-01',requested_by:'test',goal:'expired key'});
    const args = {agentId:'via-01',idempotencyKey:'claim:expired:1',now:50_000_000,leaseMs:60_000};
    const lease = await repo.claimMelWork(job.id,args);
    assert.ok(lease);
    const later = {...args,now:lease.expires_at+1};
    assert.equal(await repo.claimMelWork(job.id,later),null);
    assert.equal(await repo.heartbeatMelWork(job.id,later),null);
    assert.ok(await repo.claimMelWork(job.id,{...later,idempotencyKey:'claim:expired:2'}));
    assert.equal(await repo.heartbeatMelWork(job.id,later),null);
  } finally {db.close();}
});

test('historical lease keys remain rejected across repository reconstruction', async () => {
  const db = sqliteD1();
  try {
    let repo = new D1DevJobRepository(db);
    const job = await repo.create({id:'mel-work-history-01',requested_by:'test',goal:'historical replay'});
    const args = {agentId:'via-01',idempotencyKey:'claim:history:1',now:50_000_000,leaseMs:60_000};
    const first = await repo.claimMelWork(job.id,args);
    assert.ok(first);
    repo = new D1DevJobRepository(db);
    const second = await repo.claimMelWork(job.id,{...args,idempotencyKey:'claim:history:2',now:first.expires_at+1});
    assert.ok(second);
    repo = new D1DevJobRepository(db);
    assert.equal(await repo.claimMelWork(job.id,{...args,now:second.expires_at+1}),null);
    assert.ok(await repo.claimMelWork(job.id,{...args,idempotencyKey:'claim:history:3',now:second.expires_at+1}));
  } finally {db.close();}
});

test('checkpoint survives repository reconstruction and a fresh lease', async () => {
  const db = sqliteD1();
  try {
    let repo = new D1DevJobRepository(db);
    const job = await repo.create({id:'mel-work-resume-01',requested_by:'test',goal:'resume checkpoint'});
    const args = {agentId:'via-01',idempotencyKey:'claim:resume:1',now:50_000_000,leaseMs:60_000};
    const lease = await repo.claimMelWork(job.id,args);
    assert.ok(lease);
    await repo.checkpointMelWork(job.id,{...args,checkpoint:{sequence:1,phase:'compile',progress:40,source_sha:'d'.repeat(40)}});
    repo = new D1DevJobRepository(db);
    const next = {...args,idempotencyKey:'claim:resume:2',now:lease.expires_at+1};
    assert.ok(await repo.claimMelWork(job.id,next));
    assert.equal((await repo.get(job.id)).result_json.mel_work.checkpoint.sequence,1);
    assert.equal((await repo.checkpointMelWork(job.id,{...next,checkpoint:{sequence:2,phase:'compile',progress:60,source_sha:'d'.repeat(40)}})).sequence,2);
  } finally {db.close();}
});

test('concurrent heartbeats never shorten the persisted lease', async () => {
  const db = sqliteD1();
  try {
    const repo = new D1DevJobRepository(db);
    const job = await repo.create({id:'mel-work-heartbeat-race-01',requested_by:'test',goal:'heartbeat race'});
    const args = {agentId:'via-01',idempotencyKey:'claim:heartbeat:1',now:50_000_000,leaseMs:60_000};
    const lease = await repo.claimMelWork(job.id,args);
    assert.ok(lease);
    const results = await Promise.all([repo.heartbeatMelWork(job.id,{...args,now:args.now+10000,leaseMs:60000}),repo.heartbeatMelWork(job.id,{...args,now:args.now+5000,leaseMs:60000})]);
    assert.ok(results.every(Boolean));
    assert.equal((await repo.get(job.id)).result_json.mel_work.lease.expires_at,args.now+70000);
    assert.equal((await repo.heartbeatMelWork(job.id,{...args,now:args.now+1000})).expires_at,args.now+70000);
  } finally {db.close();}
});

test('D1 mel.work.v1 can lease a job already claimed by the canonical MEL scheduler', async () => {
  const db = sqliteD1();
  try {
    const repository = new D1DevJobRepository(db);
    const job = await repository.create({ id: 'mel-work-d1-scheduler-claimed-01', requested_by: 'mel-autonomy', goal: 'scheduler handoff' });
    await repository.update(job.id, { status: 'CLAIMED' });
    const lease = await repository.claimMelWork(job.id, {
      agentId: 'via-win-01', idempotencyKey: 'claim:scheduler-claimed:1', now: 40_000_000, leaseMs: 60_000,
    });
    assert.ok(lease, 'claimed job with JSON null result must persist its lease');
    assert.equal(lease.agent_id, 'via-win-01');
    const persisted = await repository.get(job.id);
    assert.deepEqual(persisted.result_json.mel_work.lease, lease);
    assert.equal(persisted.status, 'CLAIMED', 'task lease must not mutate canonical scheduler status');
  } finally {
    db.close();
  }
});

test('D1 mel.work.v1 returns the same lease for concurrent identical idempotency keys', async () => {
  const db = sqliteD1();
  try {
    const repository = new D1DevJobRepository(db);
    const job = await repository.create({ id: 'mel-work-d1-idempotent-race-01', requested_by: 'via-test', goal: 'same-key race' });
    const claims = await Promise.all([
      repository.claimMelWork(job.id, { agentId: 'via-win-01', idempotencyKey: 'claim:same-key:1', now: 50_000_000, leaseMs: 60_000 }),
      repository.claimMelWork(job.id, { agentId: 'via-win-01', idempotencyKey: 'claim:same-key:1', now: 50_000_000, leaseMs: 60_000 }),
    ]);
    assert.ok(claims.every(Boolean));
    assert.equal(claims[0].agent_id, claims[1].agent_id);
    assert.equal(claims[0].idempotency_key, claims[1].idempotency_key);
    assert.equal(claims[0].issued_at, claims[1].issued_at);
    assert.equal(claims[0].expires_at, claims[1].expires_at);
  } finally {
    db.close();
  }
});

test('D1 mel.work.v1 owner STOP fence prevents a new lease claim', async () => {
  const db = sqliteD1();
  try {
    const repository = new D1DevJobRepository(db);
    const job = await repository.create({ id: 'mel-work-d1-stop-01', requested_by: 'via-test', goal: 'STOP fence' });
    await db.prepare(`INSERT INTO dev_bridge_state(bridge_id,status,metadata_json,last_seen)
      VALUES('mel-autonomy-control','PAUSED','{"paused":true,"source":"owner-ui","reason":"owner-stop"}',?)`)
      .bind(30_000_000).run();
    const lease = await repository.claimMelWork(job.id, {
      agentId: 'via-win-01', idempotencyKey: 'claim:d1-stop:1', now: 30_000_000, leaseMs: 60_000,
    });
    assert.equal(lease, null);
    assert.equal((await repository.get(job.id)).result_json?.mel_work?.lease, undefined);
  } finally {
    db.close();
  }
});

test('D1 owner STOP prevents late MEL WORK finalization without changing the saved lease', async () => {
  for (const outcome of ['COMPLETED','FAILED']) {
    const db = sqliteD1();
    try {
      const repository = new D1DevJobRepository(db);
      const job = await repository.create({ id: 'mel-work-final-stop-'+outcome, requested_by:'via-test', goal:'STOP during execution' });
      const args = {agentId:'via-win-01',idempotencyKey:'claim:final-stop:1',now:50_000_000,leaseMs:60_000};
      const lease = await repository.claimMelWork(job.id,args);
      assert.ok(lease);
      await repository.checkpointMelWork(job.id,{...args,checkpoint:{sequence:1,phase:'compile',progress:40,source_sha:'d'.repeat(40)}});
      const before = await repository.get(job.id);
      await db.prepare(`INSERT INTO dev_bridge_state(bridge_id,status,metadata_json,last_seen)
        VALUES('mel-autonomy-control','PAUSED','{"paused":true,"source":"owner-ui","reason":"owner-stop"}',?)`).bind(args.now+1).run();
      const restarted = new D1DevJobRepository(db);
      assert.equal(await restarted.finalizeMelWork(job.id,{...args,now:args.now+2,outcome}),null);
      const after = await restarted.get(job.id);
      assert.equal(after.status,before.status);
      assert.deepEqual(after.result_json,before.result_json);
    } finally {db.close();}
  }
});

test('MEL WORK binds the original grant and rejects a replacement on the existing lease', async () => {
  const db = sqliteD1();
  try {
    const permissionEnv = { DB: db, MELITURGOS_USER: 'adrien', MELITURGOS_PASSWORD: 'test-primary-secret' };
    const repository = new D1DevJobRepository(db,{permissionEnv});
    const job=await repository.create({id:'mel-work-grant-generation',requested_by:'via-test',goal:'grant generation'});
    const now=Date.now();
    const oldGrant='11111111-1111-4111-8111-111111111111', newGrant='22222222-2222-4222-8222-222222222222';
    const permission={owner:'adrien',deviceId:'VIA-PC-01'};
    const args={agentId:'via-win-01',idempotencyKey:'claim:grant-generation:1',now,leaseMs:60000,permission};
    assert.equal(await repository.claimMelWork(job.id,args),null);
    const insert=async(id,at)=>db.prepare("INSERT INTO permission_grants(grant_id,owner_id,scope,resource,device_id,status,issued_by,created_at,expires_at,revoked_at,idempotency_key,request_hash) VALUES(?,?,?,?,?,'ACTIVE',?,?,?,NULL,?,?)").bind(id,'adrien','mel:execute','VIA-PC-01','VIA-PC-01','adrien',at,now+300000,id,'hash').run();
    await insert(oldGrant,now);
    const lease=await repository.claimMelWork(job.id,args);
    assert.equal(lease.grant_id,oldGrant);
    await db.prepare("UPDATE permission_grants SET status='REVOKED',revoked_at=? WHERE grant_id=?").bind(Date.now(),oldGrant).run();
    await insert(newGrant,now+1);
    const restarted=new D1DevJobRepository(db,{permissionEnv});
    const replacement={...args,now:now+2,permission:{...permission,grantId:newGrant}};
    assert.equal(await restarted.claimMelWork(job.id,replacement),null);
    assert.equal(await restarted.heartbeatMelWork(job.id,replacement),null);
    assert.equal(await restarted.checkpointMelWork(job.id,{...replacement,checkpoint:{sequence:1,phase:'resume',progress:10,source_sha:'e'.repeat(40)}}),null);
    assert.equal(await restarted.finalizeMelWork(job.id,{...replacement,outcome:'COMPLETED'}),null);
    assert.equal((await restarted.get(job.id)).result_json.mel_work.lease.grant_id,oldGrant);
    const next=await restarted.claimMelWork(job.id,{...replacement,idempotencyKey:'claim:grant-generation:2',now:lease.expires_at+1});
    assert.equal(next.grant_id,newGrant);
  } finally {db.close();}
});


test('MEL WORK denies same-key replay while owner STOP is active', async () => {
  const db=sqliteD1();
  try {
    const repo=new D1DevJobRepository(db);
    const job=await repo.create({id:'mel-work-stop-replay-01',requested_by:'via-test',goal:'STOP replay fence'});
    const args={agentId:'via-win-01',idempotencyKey:'claim:stop-replay:1',now:Date.now(),leaseMs:60000};
    const lease=await repo.claimMelWork(job.id,args);
    assert.ok(lease);
    assert.deepEqual(await repo.claimMelWork(job.id,args),lease);
    await db.prepare("INSERT INTO dev_bridge_state(bridge_id,status,metadata_json,last_seen) VALUES('mel-autonomy-control','PAUSED','{}',?)").bind(args.now+1).run();
    const restarted=new D1DevJobRepository(db);
    assert.equal(await restarted.claimMelWork(job.id,{...args,now:args.now+2}),null);
    assert.equal(await restarted.heartbeatMelWork(job.id,{...args,now:args.now+2}),null);
    assert.deepEqual((await restarted.get(job.id)).result_json.mel_work.lease,lease);
  } finally {db.close();}
});

test('MEL WORK refuses live-lease mutations after an external job status transition in memory and D1', async () => {
  for (const useD1 of [false, true]) {
    const db = useD1 ? sqliteD1() : null;
    try {
      const repository = new D1DevJobRepository(db);
      for (const status of ['CANCELLED', 'FAILED', 'COMPLETED', 'PLANNING']) {
        const job = await repository.create({ id: 'status-fence-' + status, requested_by: 'via-test', goal: 'status fence' });
        const options = { agentId: 'companion-win-01', idempotencyKey: 'claim:status-fence:' + status, now: 20_000_000, leaseMs: 60_000 };
        assert.ok(await repository.claimMelWork(job.id, options));
        await repository.update(job.id, { status });
        const before = await repository.get(job.id);
        assert.equal(before.status, status);
        assert.ok(before.result_json.mel_work.lease.expires_at > options.now + 1000);
        const later = { ...options, now: options.now + 1000 };
        assert.equal(await repository.heartbeatMelWork(job.id, later), null, status + ': heartbeat');
        assert.equal(await repository.checkpointMelWork(job.id, {
          ...later, checkpoint: { sequence: 1, phase: 'resume', progress: 10, source_sha: 'e'.repeat(40) },
        }), null, status + ': checkpoint');
        assert.equal(await repository.finalizeMelWork(job.id, { ...later, outcome: 'COMPLETED' }), null, status + ': finalize');
        assert.deepEqual(await repository.get(job.id), before);
      }
    } finally { db?.close(); }
  }
});
