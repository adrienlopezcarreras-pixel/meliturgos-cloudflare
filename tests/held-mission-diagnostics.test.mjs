import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { HELD_MISSION_SQL, sanitizeHeldMission } from '../scripts/read-held-mission-diagnostics.mjs';

async function tables(db){
  await db.prepare('CREATE TABLE dev_bridge_state (bridge_id TEXT, metadata_json TEXT)').run();
  await db.prepare('CREATE TABLE dev_jobs (id TEXT, status TEXT, error TEXT, result_json TEXT, plan_json TEXT, requested_by TEXT, optional_context TEXT, goal TEXT)').run();
  await db.prepare('CREATE TABLE mel_error_ledger (fingerprint TEXT, job_id TEXT, status TEXT, repairs INTEGER)').run();
  await db.prepare('CREATE TABLE mel_error_repair_snapshot (fingerprint TEXT, generation INTEGER, request_json TEXT)').run();
}

test('fixed SELECT reads only the held failed job and exports bounded metadata', async () => {
  const db = sqliteD1();
  try {
    await tables(db);
    await db.prepare('INSERT INTO dev_bridge_state VALUES (?,?)').bind('mel-autonomy-control', JSON.stringify({ repair: { job_id: 'held' } })).run();
    for (const id of ['held', 'other']) await db.prepare('INSERT INTO dev_jobs(id,status,error,result_json,plan_json) VALUES (?,?,?,?,?)').bind(id, 'FAILED', 'BOUNDED_REPAIR_EXHAUSTED', JSON.stringify({ runtime_retry: { attempts: 3 }, private_prompt: 'PRIVATE' }), '{}').run();
    const rows = (await db.prepare(HELD_MISSION_SQL).all()).results;
    assert.equal(rows.length, 1);
    const safe = sanitizeHeldMission(rows);
    assert.equal(safe.jobs[0].status, 'FAILED');
    assert.equal(safe.jobs[0].runtime_attempts, 3);
    assert.equal(JSON.stringify(safe).includes('PRIVATE'), false);
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM dev_jobs').first()).n, 2);
  } finally { db.close(); }
});
test('unstructured error text, extra rows and private fields are never exported', () => {
  const safe = sanitizeHeldMission([{ error: 'private message details', goal: 'PRIVATE', original_base_sha: 'unsafe' }, { status: 'PRIVATE' }]);
  assert.equal(safe.jobs.length, 1);
  assert.equal(safe.jobs[0].error, 'UNSTRUCTURED_VALUE_REDACTED');
  assert.equal(safe.jobs[0].original_base_sha, null);
  assert.equal(JSON.stringify(safe).includes('PRIVATE'), false);
});

test('release failure counts stay aggregate without a held repair or any exported job details',async()=>{
 const db=sqliteD1();
 try{
  await tables(db);
  const read=async()=>sanitizeHeldMission((await db.prepare(HELD_MISSION_SQL).all()).results);
  assert.equal((await read()).failure_scope.unscoped,0);
  for(const [id,status,requester,ctx] of [
   ['PRIVATE1','FAILED','mel-autonomy',{source:'error-ledger'}],
   ['PRIVATE2','FAILED','mel-autonomy',{source:'ecosystem-watch',roadmap_id:' '}],
   ['PRIVATE3','FAILED','mel-autonomy',{source:'PRIVATE'}],
   ['PRIVATE4','FAILED','mel-autonomy',null],
   ['PRIVATE5','FAILED','mel-autonomy',{source:'error-ledger',roadmap_id:'MEL-TEST-01'}],
   ['PRIVATE6','FAILED','owner-chat',{source:'error-ledger'}],
   ['PRIVATE7','QUEUED','mel-autonomy',{source:'error-ledger'}],
  ])await db.prepare('INSERT INTO dev_jobs VALUES(?,?,?,?,?,?,?,?)').bind(id,status,'PRIVATE_ERROR',
   ctx?'{"autonomy_blocked":true}':'bad','{}',requester,ctx?JSON.stringify(ctx):'bad','PRIVATE_GOAL').run();
  await db.prepare("INSERT INTO mel_error_ledger VALUES ('PRIVATE','PRIVATE1','QUEUED',2)").run();
  await db.prepare('INSERT INTO mel_error_repair_snapshot VALUES(?,?,?)').bind('PRIVATE',2,
    JSON.stringify({goal:'PRIVATE_GOAL',requestKey:'error-ledger:PRIVATE:2'})).run();
  const result=await read();
  assert.deepEqual(result.jobs,[]);
  assert.equal(result.failure_scope.unscoped,4);
  assert.equal(result.failure_scope.ledger,1);
  assert.equal(result.failure_scope.ledger_linked,1);
  assert.equal(result.failure_scope.ledger_snapshot,1);
  assert.equal(result.failure_scope.invalid_context,1);
  assert.equal(result.failure_scope.ecosystem,1);
  assert.equal(result.failure_scope.explicit_block,3);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
  assert.equal(sanitizeHeldMission([{n_ledger:'PRIVATE'}]).failure_scope.ledger,null);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM dev_jobs').first()).n,7);
 }finally{db.close();}
});
