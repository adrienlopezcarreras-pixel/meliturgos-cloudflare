import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { boundedCouncilCall } from '../src/teachers/council-cancellation.js';
import { runCouncilReview, reviewVerificationEvidence } from '../src/evolution/council-review.js';
import { prepareDevelopmentRequest } from '../src/evolution/development-preflight.js';
import { D1DevJobRepository } from '../src/dev/d1-dev-job-repository.js';
import { setAutonomyControl } from '../src/evolution/autonomy-control.js';
import { tryAcquireAutonomyRuntimeLease, releaseAutonomyRuntimeLease } from '../src/evolution/autonomy-runtime-lease.js';
import { scopeRepairRepository } from '../src/evolution/autonomy-repair.js';

const SHA='a'.repeat(40);
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
const cancelled=()=>Object.assign(Error('TICK_CANCELLED'),{code:'TICK_CANCELLED'});
const result=decision=>({decision,reviews:[{model:'fixture',verdict:decision==='REJECTED'?'REJECT':'APPROVE',summary:'evidence',blocking:decision==='REJECTED'?['proof missing']:[]}]});

test('Council call aborts promptly and discards a late response from an uncooperative adapter', async()=>{
 const owner=new AbortController(), started=deferred(), late=deferred();
 let child;
 const pending=boundedCouncilCall(signal=>{child=signal;started.resolve();return late.promise;},{signal:owner.signal,timeoutMs:10000});
 await started.promise;
 owner.abort(cancelled());
 await assert.rejects(pending,{code:'TICK_CANCELLED'});
 assert.equal(child.aborted,true);
 late.resolve('late approval');
});

test('individual Council timeout aborts the provider without changing its timeout code',async()=>{
 let child;
 await assert.rejects(boundedCouncilCall(signal=>{child=signal;return new Promise(()=>{});},{timeoutMs:10,timeoutCode:'COUNCIL_PROVIDER_TIMEOUT'}),{code:'COUNCIL_PROVIDER_TIMEOUT'});
 assert.equal(child.aborted,true);
});

test('expired cycle cannot schedule another model batch or PC fallback',async()=>{
 const owner=new AbortController(), started=deferred(), late=deferred();
 const calls=[];let pc=0;
 const env={AI:{run:async(model,_input,options)=>{calls.push(options.signal);started.resolve();return late.promise;}}};
 const models=Array.from({length:8},(_,i)=>'@cf/fixture/model-'+i);
 const pending=runCouncilReview(env,{diff:'diff --git a/src/evolution/autonomy-runtime.js b/src/evolution/autonomy-runtime.js',models,signal:owner.signal,attempts:20,companion:async()=>{pc++;return null;}});
 await started.promise;
 owner.abort(cancelled());
 await assert.rejects(pending,{code:'TICK_CANCELLED'});
 assert.ok(calls.length>0&&calls.length<=4);
 assert.ok(calls.every(signal=>signal.aborted));
 assert.equal(pc,0);
 const count=calls.length;
 late.resolve({response:JSON.stringify({verdict:'APPROVE',summary:'late',blocking:[]})});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(calls.length,count);
});

test('pre-aborted preflight never starts provider discovery',async()=>{
 const owner=new AbortController();owner.abort(cancelled());
 let calls=0;
 await assert.rejects(prepareDevelopmentRequest({env:{},goal:'fixture',pool:{refreshHealth:async()=>{calls++;}},signal:owner.signal}),{code:'TICK_CANCELLED'});
 assert.equal(calls,0);
});

async function fixture(t){
 const DB=sqliteD1();t.after(()=>DB.close());
 const repository=new D1DevJobRepository(DB);
 const control=await setAutonomyControl(DB,{paused:false,max_autonomy:true});
 assert.equal((await tryAcquireAutonomyRuntimeLease({db:DB,owner:'council-tick'})).acquired,true);
 const created=await repository.create({id:'council-verification',goal:'Fixture vérification locale',requested_by:'mel-autonomy'});
 const job=await repository.update(created.id,{status:'TEACHER_APPROVED',result_json:{checkpoint:'keep'}});
 const owner=new AbortController();
 const scoped=repository.scopeAutonomyRuntimeWrites({owner:'council-tick',controlVersion:control.owner_control_version,signal:owner.signal});
 const key='council-review:verify:'+job.id+':'+SHA;
 const journal=()=>DB.prepare('SELECT * FROM dev_bridge_state WHERE bridge_id=?').bind(key).first();
 const run=review=>reviewVerificationEvidence({DB},{job,implementation:{candidate_sha:SHA},ciRunId:4242,review,repository:scoped,signal:owner.signal});
 return {DB,repository,job,owner,scoped,journal,run};
}

for(const mode of ['cancel','lease','stop','checkpoint']) test('late Council verdict cannot persist after '+mode,async t=>{
 const f=await fixture(t);const entered=deferred(), late=deferred();
 const pending=f.run(async()=>{entered.resolve();return late.promise;});
 await entered.promise;
 if(mode==='cancel')f.owner.abort(cancelled());
 if(mode==='lease')await releaseAutonomyRuntimeLease({db:f.DB,owner:'council-tick'});
 if(mode==='stop')await setAutonomyControl(f.DB,{paused:true,max_autonomy:false,reason:'owner-stop'});
 if(mode==='checkpoint')await f.repository.update(f.job.id,{result_json:{checkpoint:'newer'}},{expected:f.job});
 const before=await f.repository.get(f.job.id);
 late.resolve(result('APPROVED'));
 await assert.rejects(pending,mode==='cancel'?{code:'TICK_CANCELLED'}:{code:'JOB_UPDATE_CONFLICT'});
 assert.equal(await f.journal(),null);
 assert.deepEqual(await f.repository.get(f.job.id),before);
});

test('concurrent verification reviews publish only one verdict and reuse the receipt',async t=>{
 const f=await fixture(t);const entered=deferred(), late=deferred();let calls=0;
 const review=async()=>{if(++calls===2)entered.resolve();return late.promise;};
 const first=f.run(review),second=f.run(review);
 const settled=Promise.allSettled([first,second]);
 await entered.promise;late.resolve(result('APPROVED'));
 const rows=await settled;
 assert.equal(rows.filter(row=>row.status==='fulfilled').length,1);
 assert.equal(rows.filter(row=>row.status==='rejected'&&row.reason.code==='JOB_UPDATE_CONFLICT').length,1);
 const receipt=JSON.parse((await f.journal()).metadata_json);
 assert.equal(receipt.decision,'APPROVED');
 assert.ok(receipt.review_write_id);
 const cached=await f.run(async()=>{throw Error('must not reconsult');});
 assert.equal(cached.cached,true);
 assert.equal(cached.review_write_id,receipt.review_write_id);
});

test('rejected Council receipt and repair transition preserve concurrent evidence atomically',async t=>{
 const f=await fixture(t);
 const saved=await f.run(async()=>result('REJECTED'));
 assert.equal(saved.decision,'REJECTED');
 const stored=await f.repository.get(f.job.id);
 assert.equal(stored.status,'REPAIR_REQUIRED');
 assert.equal(stored.result_json.checkpoint,'keep');
 assert.equal(stored.result_json.council_review.verification_repair_required,true);
 assert.equal(JSON.parse((await f.journal()).metadata_json).review_write_id,saved.review_write_id);
});

test('repair repository cannot write a Council verdict for a different mission',async t=>{
 const f=await fixture(t);
 const scoped=scopeRepairRepository(f.scoped,'different-job');
 await assert.rejects(()=>scoped.persistVerificationCouncilVerdict(f.job.id,{}),{code:'AUTONOMY_REPAIR_JOB_OUT_OF_SCOPE'});
 assert.equal(await f.journal(),null);
});

test('database clock rejects a verdict after absolute cycle expiry even before lease release or local abort',async t=>{
 const f=await fixture(t);
 const record={decision:'APPROVED',mode:'VERIFY_EXISTING',head:SHA,jobs:[f.job.id],reviews:[],reviewed_at:Date.now(),attempts:1};
 await assert.rejects(()=>f.scoped.persistVerificationCouncilVerdict(f.job.id,{expected:f.job,record,signal:f.owner.signal,deadline:Date.now()-1}),{code:'JOB_UPDATE_CONFLICT'});
 assert.equal(f.owner.signal.aborted,false);
 assert.equal(await f.journal(),null);
 const saved=await f.scoped.persistVerificationCouncilVerdict(f.job.id,{expected:f.job,record,signal:f.owner.signal,deadline:Date.now()+60000});
 assert.ok(saved.review_write_id);
});
