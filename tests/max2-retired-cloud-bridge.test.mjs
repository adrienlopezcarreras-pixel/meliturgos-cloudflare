import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { D1DevJobRepository } from '../src/dev/d1-dev-job-repository.js';
import { maybeDispatchCloudBridge, readyJobsFromD1, localBridgeFallbackAllowed } from '../src/evolution/cloud-bridge-dispatch.js';

async function prepared(repository,id,requested_by,extra={}) {
  await repository.create({id,requested_by,goal:'Isolated fixture'});
  return repository.update(id,{
    status:'TEACHER_APPROVED',
    files_json:[{path:'src/value.js',content:'export const value=2;'}],
    tests_json:[{command:'test:smoke'}],
    result_json:{
      teacher_bridge:{status:'ANSWERED',request:{request_id:'teacher'},
        review:{request_id:'teacher',verdict:'APPROVE_PLAN',development_allowed:true}},
      implementation_proposal:{status:'READY'},
      bridge_preparation:{status:'READY',teacher_request_id:'teacher',
        candidate_branch:'candidate/mel-clean-autonomy',candidate_sha:'a'.repeat(40),
        created_at:new Date().toISOString()},
      ...extra,
    },
  });
}

for(const mode of [
  {MEL_AUTONOMY_ENGINE:'MAX2_ONLY',MEL_MAX2_RETIRED:'true'},
  {MEL_AUTONOMY_ENGINE:'MAX3_ONLY',MEL_MAX2_RETIRED:'false'},
]) test('scheduled cloud relay excludes retired autonomous and receipt-bound jobs: '+mode.MEL_AUTONOMY_ENGINE,async t=>{
  const DB=sqliteD1();t.after(()=>DB.close());const repo=new D1DevJobRepository(DB);
  const old=await prepared(repo,'legacy-autonomy','mel-autonomy');
  const mislabeled=await prepared(repo,'legacy-receipt','professor',{max2_repair_revision:{fixture:true}});
  const env={DB,...mode,MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true',MEL_COMPANION_FALLBACK_ALLOWED:'true'};
  const noRelay={async enqueue(){throw Error('retired work reached relay');}};
  const noReady=await maybeDispatchCloudBridge(env,{status:'MAX2_RETIRED'},{relay:noRelay});
  assert.equal(noReady.status,'SKIPPED_NOT_READY');
  const ordinary=await prepared(repo,'independent-owner-job','professor');
  // Exercise the scheduled dispatch function that does not trust a tick's status.
  const enqueues=[];
  const result=await maybeDispatchCloudBridge(env,{status:'MAX3_ASSIGNED'},{relay:{async enqueue(request){enqueues.push(request);return {id:'independent-relay'};}}});
  assert.equal(result.status,'DISPATCH_QUEUED');
  assert.deepEqual(enqueues.map(x=>x.inputs.job_id),[ordinary.id]);
  assert.deepEqual((await readyJobsFromD1(DB,{env})).map(x=>x.id),[ordinary.id]);
  for(const job of [old,mislabeled]){
    assert.equal((await repo.get(job.id)).status,'TEACHER_APPROVED');
    const receipt=await DB.prepare('SELECT status FROM dev_bridge_state WHERE bridge_id=?').bind('cloud-bridge-dispatch:'+job.id).first();
    assert.equal(receipt,null);
    assert.equal(await localBridgeFallbackAllowed({...mode,MEL_COMPANION_FALLBACK_ALLOWED:'true',get DB(){throw Error('retired fallback touched D1');}},job),false);
  }
});

test('legacy backlog cannot consume the SQL dispatch candidate limit',async t=>{
  const DB=sqliteD1();t.after(()=>DB.close());const repo=new D1DevJobRepository(DB);
  const sample=await prepared(repo,'legacy-template','mel-autonomy');
  // Use actual D1 rows, not a transport stub; keep all old READY rows before the independent job.
  const row=await DB.prepare('SELECT * FROM dev_jobs WHERE id=?').bind(sample.id).first();
  const columns=Object.keys(row);
  const statement='INSERT INTO dev_jobs('+columns.join(',')+') VALUES('+columns.map(()=>'?').join(',')+')';
  for(let i=0;i<101;i++) await DB.prepare(statement).bind(...columns.map(c=>c==='id'?'legacy-clone-'+i:c==='updated_at'?1:row[c])).run();
  const independent=await prepared(repo,'independent-after-backlog','professor');
  const ready=await readyJobsFromD1(DB,{env:{DB,MEL_AUTONOMY_ENGINE:'MAX3_ONLY'}});
  assert.deepEqual(ready.map(x=>x.id),[independent.id]);
});

test('receipt-bound backlog with alternate owner label cannot starve independent claims or relay',async t=>{
  const DB=sqliteD1();t.after(()=>DB.close());const repo=new D1DevJobRepository(DB);
  const old=await prepared(repo,'receipt-template','professor',{max2_repair_revision:{fixture:true}});
  const row=await DB.prepare('SELECT * FROM dev_jobs WHERE id=?').bind(old.id).first();
  const columns=Object.keys(row);
  const statement='INSERT INTO dev_jobs('+columns.join(',')+') VALUES('+columns.map(()=>'?').join(',')+')';
  for(let i=0;i<101;i++) await DB.prepare(statement).bind(...columns.map(c=>c==='id'?'receipt-clone-'+i:c==='updated_at'?1:row[c])).run();
  await DB.prepare(statement).bind(...columns.map(c=>c==='id'?'malformed-historical-row':c==='result_json'?'{':c==='updated_at'?1:row[c])).run();
  const independent=await prepared(repo,'independent-after-receipts','professor');
  assert.deepEqual((await readyJobsFromD1(DB,{env:{DB,MEL_AUTONOMY_ENGINE:'MAX3_ONLY'}})).map(x=>x.id),[independent.id]);
  assert.equal(await repo.claimPrepared(old.id,{excludeAutonomy:true}),null);
  assert.equal((await repo.claim({excludeAutonomy:true}))?.id,independent.id);
  assert.equal((await repo.get(old.id)).status,'TEACHER_APPROVED');
});

test('queued historical receipt never enters the legacy manual claim lane',async t=>{
  for(const db of [null,sqliteD1()]){
    if(db)t.after(()=>db.close());
    const repo=new D1DevJobRepository(db,{memoryStore:new Map()});
    const old=await repo.create({id:'old-queued',requested_by:'professor',goal:'historical'});
    await repo.update(old.id,{result_json:{max2_local_journal:[{}]}});
    const ordinary=await repo.create({id:'independent-queued',requested_by:'professor',goal:'independent'});
    assert.equal((await repo.claim({excludeAutonomy:true}))?.id,ordinary.id);
    assert.equal((await repo.get(old.id)).status,'QUEUED');
  }
});
