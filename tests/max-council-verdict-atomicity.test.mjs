import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { D1DevJobRepository } from '../src/dev/d1-dev-job-repository.js';
import { setAutonomyControl } from '../src/evolution/autonomy-control.js';
import { tryAcquireAutonomyRuntimeLease, releaseAutonomyRuntimeLease } from '../src/evolution/autonomy-runtime-lease.js';
import { scopeRepairRepository } from '../src/evolution/autonomy-repair.js';

const head = 'a'.repeat(40);
async function fixture(t) {
  const db = sqliteD1();
  t.after(() => db.close());
  const repository = new D1DevJobRepository(db);
  const control = await setAutonomyControl(db, { paused:false, max_autonomy:true, launch_approved_sha:head });
  await repository.create({ id:'council-atomic', requested_by:'mel-autonomy', goal:'atomic verification' });
  const job = await repository.update('council-atomic', { status:'TEACHER_APPROVED', result_json:{ evidence:'preserve' } });
  const owner = 'council-atomic-cycle';
  assert.equal((await tryAcquireAutonomyRuntimeLease({db,owner})).acquired,true);
  const controller = new AbortController();
  const scoped = repository.scopeAutonomyRuntimeWrites({owner,controlVersion:control.owner_control_version,signal:controller.signal});
  const key = 'council-review:verify:'+job.id+':'+head;
  const read = () => db.prepare('SELECT metadata_json FROM dev_bridge_state WHERE bridge_id=?').bind(key).first();
  const input = (decision='APPROVED') => ({expected:job, priorMetadata:null, signal:controller.signal,
    record:{ decision,mode:'VERIFY_EXISTING',head,jobs:[job.id],reviews:[{model:'test',verdict:'REJECT',blocking:['fixture']}],reviewed_at:Date.now(),attempts:1 },
    verificationEvidence:{ status:'COUNCIL_REVIEWED',code:decision,candidate_sha:head } });
  return {db,repository,job,owner,controller,scoped,read,input};
}

test('Council approval cannot replace a concurrently committed verdict',async t=>{
  const f=await fixture(t);
  const first=await f.scoped.persistVerificationCouncilVerdict(f.job.id,f.input());
  assert.ok(first.review_write_id);
  await assert.rejects(()=>f.scoped.persistVerificationCouncilVerdict(f.job.id,f.input('REJECTED')), {code:'JOB_UPDATE_CONFLICT'});
  assert.equal(JSON.parse((await f.read()).metadata_json).review_write_id,first.review_write_id);
  assert.deepEqual(await f.repository.get(f.job.id),f.job);
});

test('Council rejection journals and changes the exact job without destroying evidence',async t=>{
  const f=await fixture(t);
  const verdict=await f.scoped.persistVerificationCouncilVerdict(f.job.id,f.input('REJECTED'));
  const job=await f.repository.get(f.job.id);
  assert.equal(job.status,'REPAIR_REQUIRED');
  assert.equal(job.result_json.evidence,'preserve');
  assert.equal(job.result_json.council_review.decision,'REJECTED');
  assert.equal(JSON.parse((await f.read()).metadata_json).review_write_id,verdict.review_write_id);
});

test('Council cannot publish after its lease is released or its signal aborted',async t=>{
  const f=await fixture(t);
  await releaseAutonomyRuntimeLease({db:f.db,owner:f.owner});
  await assert.rejects(()=>f.scoped.persistVerificationCouncilVerdict(f.job.id,f.input('REJECTED')), {code:'JOB_UPDATE_CONFLICT'});
  f.controller.abort(new Error('TEST_CYCLE_EXPIRED'));
  await assert.rejects(()=>f.scoped.persistVerificationCouncilVerdict(f.job.id,f.input()),/TEST_CYCLE_EXPIRED/);
  assert.equal(await f.read(),null);
  assert.deepEqual(await f.repository.get(f.job.id),f.job);
});

test('repair scope refuses Council verdicts for another mission',async t=>{
  const f=await fixture(t);
  const scoped=scopeRepairRepository(f.scoped,'different-job');
  await assert.rejects(()=>scoped.persistVerificationCouncilVerdict(f.job.id,f.input('REJECTED')), {code:'AUTONOMY_REPAIR_JOB_OUT_OF_SCOPE'});
  assert.equal(await f.read(),null);
  assert.deepEqual(await f.repository.get(f.job.id),f.job);
});
