import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { D1DevJobRepository } from '../src/dev/d1-dev-job-repository.js';
import { runAutonomyRuntimeTick } from '../src/evolution/autonomy-runtime.js';
import { setAutonomyControl } from '../src/evolution/autonomy-control.js';
import { tryAcquireAutonomyRuntimeLease } from '../src/evolution/autonomy-runtime-lease.js';
import { readNeuronBudget } from '../src/augmentio/neuron-budget.js';

const SHA='a'.repeat(40), BRANCH='candidate/mel-clean-autonomy', JOB='budget-existing-job', REQUEST='budget-existing-request';
async function fixture(t,{paused=false,approved=true,green=true}={}){
 const DB=sqliteD1();t.after(()=>DB.close());
 const repository=new D1DevJobRepository(DB);
 await setAutonomyControl(DB,{paused,max_autonomy:!paused,launch_approved_sha:approved?SHA:'b'.repeat(40)});
 const created=await repository.create({id:JOB,requested_by:'mel-autonomy',goal:'Existing verified implementation'});
 const job=await repository.update(created.id,{status:'TEACHER_APPROVED',result_json:{
  teacher_bridge:{status:'ANSWERED',request:{request_id:REQUEST},review:{request_id:REQUEST,verdict:'APPROVE_PLAN',development_allowed:true}},
  implementation_proposal:{status:'READY',teacher_request_id:REQUEST,candidate_branch:BRANCH,
   providers_attempted:['workers-ai:a','workers-ai:b'],inspected_files:[{path:'src/evolution/autonomy-runtime.js',sha:'source-sha'}],
   selected:{provider:'workers-ai',model:'a',text:'existing plan'},production_touched:false,candidate_write_performed:false}
 }});
 await readNeuronBudget(DB);
 const day=new Date().toISOString().slice(0,10);
 await DB.prepare('INSERT INTO mel_ai_neuron_budget(day,neurons,calls) VALUES(?,?,?)').bind(day,9000,10).run();
 let inference=0,benchmark=0;const calls=[];
 const env={DB,MEL_DEPLOYED_GIT_SHA:SHA,MEL_GITHUB_BRANCH:BRANCH,MEL_TEACHER_BRANCH:BRANCH,
  MEL_GITHUB_REPOSITORY:'owner/repo',AI:{run:async()=>{inference++;throw Error('NO_AI_ALLOWED');}}};
 const completion={kind:'MEL_WORK_COMPLETION',status:'COMPLETED',job_id:JOB,request_id:REQUEST,candidate_sha:SHA,
  candidate_branch:BRANCH,ci_run_id:4242,tests:[{name:'full candidate suite',passed:true}],summary:'candidate verified'};
 const options={repository,roadmap:[],localPcReady:async()=>({ok:false,code:'LOCAL_COMPUTE_DISABLED'}),
  benchmarkEvaluator:async()=>{benchmark++;throw Error('NO_BENCHMARK_ALLOWED');},
  fetchImpl:async url=>{
   calls.push(String(url));
   if(String(url).includes('teacher-bridge/completions.jsonl'))return new Response(JSON.stringify(completion)+'\n');
   if(String(url).includes('/actions/runs/4242'))return Response.json({name:'full-candidate-ci',head_sha:SHA,head_branch:BRANCH,status:'completed',conclusion:green?'success':'failure'});
   return new Response('not found',{status:404});
  }};
 return {DB,repository,job,env,options,calls,get inference(){return inference;},get benchmark(){return benchmark;}};
}

test('MAX reconciles an already qualified completion at exhausted budget without inference or new mission',async t=>{
 const f=await fixture(t);const before=await readNeuronBudget(f.DB);
 const tick=await runAutonomyRuntimeTick(f.env,f.options);
 assert.equal(tick.budget_passive_reconciliation,true,JSON.stringify(tick));
 assert.equal(tick.advanced,true);
 assert.ok(tick.progress.events.includes('JOB_COMPLETED'));
 assert.equal((await f.repository.get(JOB)).status,'COMPLETED');
 assert.equal((await f.repository.list()).length,1);
 assert.equal(f.inference,0);assert.equal(f.benchmark,0);
 assert.deepEqual(await readNeuronBudget(f.DB),before);
});

test('exhausted budget does not waive exact successful CI evidence',async t=>{
 const f=await fixture(t,{green:false});
 const tick=await runAutonomyRuntimeTick(f.env,f.options);
 assert.equal(tick.budget_passive_reconciliation,true);
 assert.equal(tick.advanced,false);
 assert.equal((await f.repository.get(JOB)).status,'TEACHER_APPROVED');
 assert.equal(f.inference,0);assert.equal(f.benchmark,0);
});

for(const mode of ['stop','stale-launch','lease-busy','focused'])test('budget reconciliation respects '+mode,async t=>{
 const f=await fixture(t,{paused:mode==='stop',approved:mode!=='stale-launch'});
 if(mode==='lease-busy')assert.equal((await tryAcquireAutonomyRuntimeLease({db:f.DB,owner:'other'})).acquired,true);
 const tick=await runAutonomyRuntimeTick(f.env,{...f.options,...(mode==='focused'?{onlyJobId:'other-job'}:{})});
 assert.equal(tick.budget_passive_reconciliation,undefined);
 assert.equal(tick.status,mode==='stop'?'PAUSED':mode==='lease-busy'?'SKIPPED_LEASE_BUSY':'AI_BUDGET_EXHAUSTED');
 assert.deepEqual(await f.repository.get(JOB),f.job);
 assert.equal(f.inference,0);assert.equal(f.benchmark,0);assert.equal(f.calls.length,0);
});

test('passive reconciliation never overwrites a checkpoint committed while CI evidence is being read',async t=>{
 const f=await fixture(t);const original=f.options.fetchImpl;
 let changed=false;
 const tick=await runAutonomyRuntimeTick(f.env,{...f.options,fetchImpl:async(url,init)=>{
   if(!changed&&String(url).includes('/actions/runs/4242')){
     changed=true;
     await f.repository.update(JOB,{result_json:{...f.job.result_json,checkpoint:'newer-proof'}},{expected:f.job});
   }
   return original(url,init);
 }});
 assert.equal(changed,true);
 assert.equal(tick.advanced,false);
 assert.equal((await f.repository.get(JOB)).result_json.checkpoint,'newer-proof');
 assert.equal((await f.repository.get(JOB)).status,'TEACHER_APPROVED');
 assert.equal(tick.completions.rejected[0]?.code,'JOB_UPDATE_CONFLICT');
 assert.equal(f.inference,0);
});
