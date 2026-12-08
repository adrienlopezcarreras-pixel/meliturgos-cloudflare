import test from 'node:test';
import assert from 'node:assert/strict';
import {max2ZeroCostFixture} from '../helpers/max2-zero-cost-fixture.mjs';
import {sqliteD1} from '../helpers/sqlite-d1.mjs';
import {D1DevJobRepository} from '../../src/dev/d1-dev-job-repository.js';
import {withRuntimeNeuronMeter} from '../../src/augmentio/neuron-meter-entry.js';
import {installNeuronCutoverSchema,initializeTrackedNeuronMeter,admitTrackedLegacyCall,closeTrackedLegacyCall} from '../../src/augmentio/neuron-cutover.js';
import {readNeuronBudget,measureTextNeurons} from '../../src/augmentio/neuron-budget.js';
import {createMax2ProviderOperation,createMax2ProviderJournal} from '../../src/evolution/max2-provider-journal.js';

const workerSha='a'.repeat(40), candidateSha='b'.repeat(40), model='@cf/openai/gpt-oss-20b';
const now=Date.parse('2026-12-03T10:00:00Z'),day='2026-12-03';
const inputs={messages:[{role:'user',content:'isolated test'}],max_tokens:512};
const output={response:'A bounded proposal',usage:{prompt_tokens:1000,completion_tokens:500,total_tokens:1500}};
const measured=measureTextNeurons(model,output.usage);

async function fixture(fn){
 const db=sqliteD1();
 try{
  const repository=new D1DevJobRepository(db);
  const job=await repository.create({id:'job-max2',goal:'isolated provider journal',requested_by:'mel-autonomy'});
  const approved=await repository.update(job.id,{status:'TEACHER_APPROVED',result_json:{teacher_bridge:{status:'ANSWERED',
   request:{request_id:'teacher-1',candidate:{branch:'candidate/mel-clean-autonomy',sha:candidateSha}},
   review:{request_id:'teacher-1',development_allowed:true,verdict:'APPROVE_PLAN'}}}});
  const args={jobId:job.id,nodeId:'plan-1',jobRevision:approved.updated_at,candidateSha,teacherRequestId:'teacher-1',ownerControlVersion:1,workerSha,model,inputs,reservedNeurons:100};
  const operation=await createMax2ProviderOperation(args);
  await installNeuronCutoverSchema(db);await initializeTrackedNeuronMeter(db,{workerSha});
  const journal=createMax2ProviderJournal({db,repository,operation});
  const open=()=>admitTrackedLegacyCall(db,{workerSha,id:operation.receiptId,now,day,cap:5300});
  const observed={receiptId:operation.receiptId,workerSha,day,model,output,measuredNeurons:measured};
  await fn({db,repository,operation,journal,open,observed,args});
 }finally{db.close();}
}

test('actual canonical D1 journal joins the metered call and accounts exactly once',()=>fixture(async({db,repository,operation,journal})=>{
 let calls=0;
 const env=withRuntimeNeuronMeter({DB:db,MEL_NEURON_METER_MODE:'TRACKED_LEGACY',MEL_WORKERS_AI_ZERO_COST_PROOF_JSON:max2ZeroCostFixture(now,[model]),AI:{run:async()=>{calls++;return output;}}},{background:true,buildSha:workerSha,now:()=>now});
 assert.equal((await journal.observe()).kind,'NOT_STARTED');
 const result=await env.AI.runMax2Tracked(model,inputs,{receiptId:operation.receiptId,reservedNeurons:operation.reservedNeurons,verifyFence:async()=>true,journalResult:journal.journalResult});
 assert.equal(result.measuredNeurons,measured);
 const evidence=await journal.observe();
 assert.equal(evidence.kind,'MAX2_PROVIDER_RESULT_OBSERVED');assert.equal(evidence.text,output.response);
 assert.equal(evidence.replayAllowed,false);assert.equal(evidence.activationAuthorized,false);
 const persisted=await repository.get(operation.jobId);
 assert.equal(persisted.result_json.max2_provider_journal.length,1);
 assert.equal((await readNeuronBudget(db,{now})).calls,1);
 assert.equal((await journal.observe()).resultDigest,evidence.resultDigest);
 assert.equal(calls,1);
}));

test('journal records interrupted settlement without authorizing retry',()=>fixture(async({db,journal,open,observed})=>{
 assert.equal((await open()).kind,'COMMITTED');
 assert.equal((await journal.observe()).code,'MAX2_PROVIDER_OUTCOME_UNKNOWN');
 assert.equal(await journal.journalResult(observed),true);
 assert.equal((await journal.observe()).code,'MAX2_PROVIDER_JOURNALED_UNSETTLED');
 assert.equal((await readNeuronBudget(db,{now})).calls,0);
 assert.equal(await journal.journalResult(observed),false);
}));

test('foreign result and stale revision cannot enter canonical journal',()=>fixture(async({repository,journal,open,observed,operation})=>{
 await open();
 assert.equal(await journal.journalResult({...observed,workerSha:'c'.repeat(40)}),false);
 await repository.update(operation.jobId,{goal:'changed'});
 assert.equal(await journal.journalResult(observed),false);
 assert.equal((await journal.observe()).code,'MAX2_PROVIDER_OUTCOME_UNKNOWN');
}));

test('corrupted journal and unverified accounting are not result evidence',()=>fixture(async({db,repository,operation,journal,open,observed})=>{
 await open();
 assert.equal(await journal.journalResult(observed),true);
 await closeTrackedLegacyCall(db,{workerSha,id:operation.receiptId,now,state:'ACCOUNTED',spent:measured+1});
 assert.equal((await journal.observe()).code,'MAX2_PROVIDER_ACCOUNTING_UNVERIFIED');
 const job=await repository.get(operation.jobId);
 const records=job.result_json.max2_provider_journal;
 await repository.update(job.id,{result_json:{...job.result_json,max2_provider_journal:[{...records[0],text:'tampered'}]}});
 assert.equal((await journal.observe()).code,'MAX2_PROVIDER_JOURNAL_INVALID');
}));

test('operation identity binds request and SHA without permitting revision-based replay',()=>fixture(async({args,operation})=>{
 assert.equal((await createMax2ProviderOperation({...args,jobRevision:args.jobRevision+1})).receiptId,operation.receiptId);
 assert.notEqual((await createMax2ProviderOperation({...args,inputs:{...inputs,max_tokens:513}})).receiptId,operation.receiptId);
 assert.notEqual((await createMax2ProviderOperation({...args,candidateSha:'c'.repeat(40)})).receiptId,operation.receiptId);
 await assert.rejects(createMax2ProviderOperation({...args,inputs:{...inputs,stream:true}}),{code:'MAX2_PROVIDER_OPERATION_INVALID'});
}));

test('credential-shaped output is not retained and never becomes usable evidence',()=>fixture(async({db,journal,open,observed,operation,repository})=>{
 await open();
 const unsafe={...observed,output:{...output,response:'Bearer '+'fixture'+'123456789'}};
 assert.equal(await journal.journalResult(unsafe),true);
 await closeTrackedLegacyCall(db,{workerSha,id:operation.receiptId,now,state:'ACCOUNTED',spent:measured});
 assert.equal((await journal.observe()).code,'MAX2_PROVIDER_RESULT_UNUSABLE');
 const job=await repository.get(operation.jobId);
 assert.equal(job.result_json.max2_provider_journal[0].text,null);
}));

test('restart settles a journaled result exactly once without a provider binding',()=>fixture(async({db,journal,open,observed})=>{
 assert.equal((await open()).kind,'COMMITTED');
 assert.equal(await journal.journalResult(observed),true);
 assert.equal((await journal.reconcile({verifyFence:async()=>false,now:()=>now})).code,'MAX2_PROVIDER_RECOVERY_FENCE_LOST');
 assert.equal((await readNeuronBudget(db,{now})).calls,0);
 const recover=()=>journal.reconcile({verifyFence:async()=>true,now:()=>now});
 const first=await recover();
 assert.equal(first.kind,'MAX2_PROVIDER_RESULT_OBSERVED');
 assert.equal(first.text,output.response);
 assert.equal((await recover()).resultDigest,first.resultDigest);
 assert.equal((await readNeuronBudget(db,{now})).calls,1);
}));
test('recovery cannot settle unknown or tampered provider output',()=>fixture(async({db,journal,open,observed,repository,operation})=>{
 await open();
 const recover=()=>journal.reconcile({verifyFence:async()=>true,now:()=>now});
 assert.equal((await recover()).code,'MAX2_PROVIDER_OUTCOME_UNKNOWN');
 assert.equal(await journal.journalResult(observed),true);
 const job=await repository.get(operation.jobId);
 const [record]=job.result_json.max2_provider_journal;
 await repository.update(job.id,{result_json:{...job.result_json,max2_provider_journal:[{...record,measuredNeurons:1}]}});
 assert.equal((await recover()).code,'MAX2_PROVIDER_JOURNAL_INVALID');
 assert.equal((await readNeuronBudget(db,{now})).calls,0);
}));

import {runMax2CandidateProviderStep} from '../../src/evolution/max2-provider-step.js';
import {tryAcquireAutonomyRuntimeLease} from '../../src/evolution/autonomy-runtime-lease.js';

async function stepFixture(fn){
 return fixture(async context=>{
  const {db,repository,operation}=context;
  await db.prepare("INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)")
    .bind('mel-autonomy-control',now,'MAX_AUTONOMY',JSON.stringify({paused:false,max_autonomy:true,owner_control_version:1,launch_approved_sha:workerSha})).run();
  assert.equal((await tryAcquireAutonomyRuntimeLease({db,owner:'max2-test',now})).acquired,true);
  let calls=0;
  const env=withRuntimeNeuronMeter({DB:db,MEL_NEURON_METER_MODE:'TRACKED_LEGACY',MEL_WORKERS_AI_ZERO_COST_PROOF_JSON:max2ZeroCostFixture(now,[model]),AI:{run:async()=>{calls++;return output;}}},{background:true,buildSha:workerSha,now:()=>now});
  const args={env,repository,leaseOwner:'max2-test',operation,inputs,executionPolicy:'METERED_CLOUD',
    verifyOwnerCutover:async()=>true,verifyRuntimeFence:async()=>true,now:()=>now};
  const run=(overrides={})=>runMax2CandidateProviderStep({...args,...overrides});
  await fn({...context,run,env,calls:()=>calls});
 });
}

test('candidate provider step uses canonical owner, lease, job, meter and journal; terminal replay is read only',()=>stepFixture(async({run,calls,db})=>{
 const first=await run();
 assert.equal(first.kind,'MAX2_PROVIDER_RESULT_OBSERVED',JSON.stringify(first));
 assert.equal(first.text,output.response);
 const next=await run({env:{DB:db}});
 assert.equal(next.resultDigest,first.resultDigest);
 assert.equal(calls(),1);
 assert.equal((await readNeuronBudget(db,{now})).calls,1);
}));
test('local-only and missing explicit cutover cannot use cloud step',()=>stepFixture(async({run,calls,db})=>{
 assert.equal((await run({executionPolicy:'LOCAL_ONLY'})).code,'MAX2_CLOUD_POLICY_DENIED');
 assert.equal((await run({verifyOwnerCutover:undefined})).code,'MAX2_PROVIDER_AUTHORITY_REQUIRED');
 assert.equal((await run({verifyOwnerCutover:async()=>false})).code,'MAX2_PROVIDER_STEP_FENCE_LOST');
 assert.equal((await run({leaseOwner:'other'})).code,'MAX2_PROVIDER_STEP_FENCE_LOST');
 assert.equal(calls(),0);
 assert.equal((await readNeuronBudget(db,{now})).calls,0);
}));
test('durable local binding blocks cloud even without DAG or current PC flag',()=>stepFixture(async({run,calls,db,repository,operation,args})=>{
 const job=await repository.get(operation.jobId);
 for(const local of [{max2_local_journal:[{operationId:'local-bound'}]},{max2_local_journal:{invalid:true}},{max2_implementation_intent:{executionPolicy:'LOCAL_ONLY'}}]){
  await repository.update(job.id,{result_json:{...job.result_json,...local}});
  const updated=await repository.get(job.id);
  const op=await createMax2ProviderOperation({...args,jobRevision:updated.updated_at});
  assert.equal((await run({operation:op})).code,'MAX2_CLOUD_POLICY_DENIED');
  assert.equal((await run({operation:op,observeOnly:true})).code,'MAX2_CLOUD_POLICY_DENIED');
 }
 assert.equal(calls(),0);
 assert.equal((await readNeuronBudget(db,{now})).calls,0);
}));
test('candidate step rejects owner stop and unknown control before any provider invocation',()=>stepFixture(async({run,calls,db})=>{
 await db.prepare("UPDATE dev_bridge_state SET status='UNKNOWN' WHERE bridge_id='mel-autonomy-control'").run();
 assert.equal((await run()).code,'MAX2_PROVIDER_STEP_FENCE_LOST');
 await db.prepare("UPDATE dev_bridge_state SET status='MAX_AUTONOMY',metadata_json=json_set(metadata_json,'$.owner_stopped',json('true')) WHERE bridge_id='mel-autonomy-control'").run();
 assert.equal((await run()).code,'MAX2_PROVIDER_STEP_FENCE_LOST');
 assert.equal(calls(),0);
}));
test('candidate step resumes unsettled durable journal without a provider binding',()=>stepFixture(async({run,calls,db,open,journal,observed})=>{
 await open();assert.equal(await journal.journalResult(observed),true);
 assert.equal((await run({env:{DB:db}})).kind,'MAX2_PROVIDER_RESULT_OBSERVED');
 assert.equal(calls(),0);
 assert.equal((await readNeuronBudget(db,{now})).calls,1);
}));
test('candidate step refuses changed request and revision before dispatch',()=>stepFixture(async({run,calls,repository,operation})=>{
 assert.equal((await run({inputs:{...inputs,max_tokens:513}})).code,'MAX2_PROVIDER_OPERATION_MISMATCH');
 await repository.update(operation.jobId,{goal:'new revision'});
 assert.equal((await run()).code,'MAX2_PROVIDER_JOB_REVISION_CHANGED');
 assert.equal(calls(),0);
}));

import {createWorkDag,DevJobWorkDagStore} from '../../src/work/work-dag.js';
import {runMax2CandidateDag} from '../../src/evolution/max2-candidate-dag.js';
test('metered candidate DAG completes with exactly one canonical charge and terminal replay read only',()=>stepFixture(async({env,db,repository,operation,calls})=>{
 const seed=new DevJobWorkDagStore(repository,operation.jobId);
 await seed.save(createWorkDag({id:'metered-dag',jobId:operation.jobId,goal:'metered qualification',candidateBranch:'candidate/mel-clean-autonomy',
  candidateSha,nodes:[{id:operation.nodeId,kind:'TASK',idempotent:true,payload:{schema:'mel.max2.receipt-step/v1',
   policy:'METERED_CLOUD',phase:'IMPLEMENT',model,outputLimit:inputs.max_tokens,reservedNeurons:operation.reservedNeurons,
   requestDigest:operation.requestDigest}}]}));
 const run=(overrides={})=>runMax2CandidateDag({env,jobId:operation.jobId,candidateSha,workerSha,ownerControlVersion:1,
  teacherRequestId:'teacher-1',leaseOwner:'max2-test',executionPolicy:'METERED_CLOUD',verifyOwnerCutover:async()=>true,
  verifyRuntimeFence:async()=>true,now:()=>now,inputsByNode:{[operation.nodeId]:inputs},...overrides});
 assert.equal((await run({executionPolicy:'LOCAL_ONLY'})).code,'MAX2_DAG_CONTRACT_INVALID');
 assert.equal((await run({inputsByNode:{[operation.nodeId]:{...inputs,max_tokens:513}}})).code,'MAX2_DAG_REQUEST_MISMATCH');
 assert.equal(calls(),0);
 const waiting=await seed.load();
 assert.equal(waiting.nodes[0].attempts,1);
 const result=await run();
 assert.equal(result.kind,'MAX2_DAG_RECEIPT_OBSERVED',JSON.stringify(result));
 assert.equal(result.releaseAuthorized,false);
 const terminal=await seed.load();
 assert.equal(terminal.nodes[0].attempts,1);
 assert.equal((await run({env:{DB:db}})).kind,'MAX2_DAG_RECEIPT_OBSERVED');
 assert.deepEqual(await seed.load(),terminal);
 assert.equal(calls(),1);
 assert.equal((await readNeuronBudget(db,{now})).calls,1);
}));

test('read-only provider observation never admits new inference or settles an OPEN result',()=>stepFixture(async({run,db,calls,open,journal,observed})=>{
 assert.equal((await run({observeOnly:true})).code,'MAX2_PROVIDER_RECEIPT_ABSENT');
 assert.equal(calls(),0);
 await open();
 assert.equal(await journal.journalResult(observed),true);
 assert.equal((await run({observeOnly:true})).code,'MAX2_PROVIDER_JOURNALED_UNSETTLED');
 assert.equal((await readNeuronBudget(db,{now})).calls,0);
 assert.equal(calls(),0);
}));
test('completed DAG refuses a changed provider journal without retrying the charge',()=>stepFixture(async({env,db,repository,operation,calls})=>{
 const seed=new DevJobWorkDagStore(repository,operation.jobId);
 await seed.save(createWorkDag({id:'terminal-proof-dag',jobId:operation.jobId,goal:'terminal evidence',
  candidateBranch:'candidate/mel-clean-autonomy',candidateSha,nodes:[{id:operation.nodeId,kind:'TASK',idempotent:true,
   payload:{schema:'mel.max2.receipt-step/v1',policy:'METERED_CLOUD',phase:'PLAN',model,outputLimit:inputs.max_tokens,
    reservedNeurons:operation.reservedNeurons,requestDigest:operation.requestDigest}}]}));
 const run=()=>runMax2CandidateDag({env,jobId:operation.jobId,candidateSha,workerSha,ownerControlVersion:1,
  teacherRequestId:'teacher-1',leaseOwner:'max2-test',executionPolicy:'METERED_CLOUD',
  verifyOwnerCutover:async()=>true,verifyRuntimeFence:async()=>true,now:()=>now,inputsByNode:{[operation.nodeId]:inputs}});
 const first=await run();
 assert.equal(first.kind,'MAX2_DAG_RECEIPT_OBSERVED',JSON.stringify(first));
 const terminal=await seed.load();
 const current=await repository.get(operation.jobId);
 const [record]=current.result_json.max2_provider_journal;
 await repository.update(current.id,{result_json:{...current.result_json,max2_provider_journal:[{...record,text:'tampered terminal result'}]}});
 assert.equal((await run()).code,'MAX2_PROVIDER_JOURNAL_INVALID');
 assert.equal(calls(),1);
 assert.equal((await readNeuronBudget(db,{now})).calls,1);
 assert.deepEqual(await seed.load(),terminal);
}));

test('planning evidence requires two distinct models, exact context and durable terminal receipts without another charge',()=>stepFixture(async({db,repository,operation,args})=>{
 const model2='@cf/zai-org/glm-4.7-flash';
 const second=await createMax2ProviderOperation({...args,nodeId:'plan-2',model:model2});
 let calls=0;
 const env=withRuntimeNeuronMeter({DB:db,MEL_NEURON_METER_MODE:'TRACKED_LEGACY',
  MEL_WORKERS_AI_ZERO_COST_PROOF_JSON:max2ZeroCostFixture(now,[model,model2]),AI:{run:async()=>{calls++;return output;}}},
  {background:true,buildSha:workerSha,now:()=>now});
 const seed=new DevJobWorkDagStore(repository,operation.jobId);
 await seed.save(createWorkDag({id:'multi-plan-dag',jobId:operation.jobId,goal:'independent plans',
  candidateBranch:'candidate/mel-clean-autonomy',candidateSha,nodes:[operation,second].map(o=>({id:o.nodeId,kind:'TASK',idempotent:true,
   payload:{schema:'mel.max2.receipt-step/v1',policy:'METERED_CLOUD',phase:'PLAN',model:o.model,
    outputLimit:inputs.max_tokens,reservedNeurons:o.reservedNeurons,requestDigest:o.requestDigest}}))}));
 const run=(overrides={})=>runMax2CandidateDag({env,jobId:operation.jobId,candidateSha,workerSha,ownerControlVersion:1,
  teacherRequestId:'teacher-1',leaseOwner:'max2-test',executionPolicy:'METERED_CLOUD',
  verifyOwnerCutover:async()=>true,verifyRuntimeFence:async()=>true,now:()=>now,
  inputsByNode:{[operation.nodeId]:inputs,[second.nodeId]:inputs},...overrides});
 const read=(overrides={})=>run({planningEvidenceOnly:true,expectedPlanningMessages:inputs.messages,...overrides});
 assert.equal((await read()).code,'MAX2_PLANNING_RECEIPTS_INCOMPLETE');
 assert.equal(calls,0);
 assert.equal((await run()).kind,'MAX2_DAG_STEP_PERSISTED');
 assert.equal((await read()).code,'MAX2_PLANNING_RECEIPTS_INCOMPLETE');
 assert.equal(calls,1);
 assert.equal((await run()).kind,'MAX2_DAG_RECEIPT_OBSERVED');
 const terminal=await seed.load();
 const result=await read({env:{DB:db}});
 assert.equal(result.kind,'MAX2_PLANNING_EVIDENCE_OBSERVED',JSON.stringify(result));
 assert.deepEqual(result.providersAttempted,['workers-ai:'+model,'workers-ai:'+model2]);
 assert.equal(result.candidates.length,2);
 assert.equal(result.activationAuthorized,false);
 assert.equal((await read({expectedPlanningMessages:[{role:'user',content:'changed context'}]})).code,'MAX2_PLANNING_CONTEXT_MISMATCH');
 assert.equal(calls,2);
 assert.equal((await readNeuronBudget(db,{now})).calls,2);
 assert.deepEqual(await seed.load(),terminal);
}));

test('green PC mode denies explicitly metered candidate dispatch',()=>stepFixture(async({run,env,calls,db})=>{
 assert.equal((await run({env:{...env,MEL_INFERENCE:'local-pc'}})).code,'MAX2_CLOUD_POLICY_DENIED');
 assert.equal(calls(),0);assert.equal((await readNeuronBudget(db,{now})).calls,0);
}));

import {prepareMax2ReceiptDag} from '../../src/evolution/max2-candidate-dag.js';
test('approved candidate creates exactly one canonical DAG without a provider call; resumes with same identity',()=>stepFixture(async({env,db,repository,operation,calls})=>{
 const authority={env,jobId:operation.jobId,candidateSha,workerSha,ownerControlVersion:1,
  teacherRequestId:'teacher-1',leaseOwner:'max2-test',executionPolicy:'METERED_CLOUD',
  verifyOwnerCutover:async()=>true,verifyRuntimeFence:async()=>true,now:()=>now};
 const steps=[{nodeId:operation.nodeId,phase:'PLAN',model,inputs,reservedNeurons:100}];
 const seed=(overrides={})=>prepareMax2ReceiptDag({...authority,steps,...overrides});
 assert.equal((await seed({verifyOwnerCutover:async()=>false})).code,'MAX2_DAG_FENCE_LOST');
 assert.equal((await seed({env:{...env,MEL_INFERENCE:'local-pc'}})).code,'MAX2_CLOUD_POLICY_DENIED');
 assert.equal((await repository.get(operation.jobId)).result_json.work_dag,undefined);
 const first=await seed();
 assert.equal(first.kind,'MAX2_DAG_PREPARED',JSON.stringify(first));
 const checkpoint=(await repository.get(operation.jobId)).result_json.work_dag;
 assert.equal(checkpoint.max2_authority.workerSha,workerSha);
 assert.equal(checkpoint.nodes[0].payload.requestDigest,operation.requestDigest);
 const again=await seed();
 assert.equal(again.kind,'MAX2_DAG_ALREADY_PREPARED');assert.equal(again.dagId,first.dagId);
 assert.equal((await seed({steps:[{...steps[0],inputs:{...inputs,max_tokens:513}}]})).code,'MAX2_EXISTING_DAG_RECONCILIATION_REQUIRED');
 assert.deepEqual((await repository.get(operation.jobId)).result_json.work_dag,checkpoint);
 assert.equal(calls(),0);
 const result=await runMax2CandidateDag({...authority,inputsByNode:{[operation.nodeId]:inputs}});
 assert.equal(result.kind,'MAX2_DAG_RECEIPT_OBSERVED',JSON.stringify(result));assert.equal(calls(),1);
 assert.equal((await readNeuronBudget(db,{now})).calls,1);
}));
test('candidate seeding cannot replace an existing legacy DAG',()=>stepFixture(async({env,repository,operation,calls})=>{
 const store=new DevJobWorkDagStore(repository,operation.jobId);
 const legacy=await store.save(createWorkDag({id:'legacy',jobId:operation.jobId,goal:'legacy',
  candidateBranch:'candidate/mel-clean-autonomy',candidateSha,nodes:[{id:'one',kind:'AUGMENTIO',idempotent:true}]}));
 const result=await prepareMax2ReceiptDag({env,jobId:operation.jobId,candidateSha,workerSha,ownerControlVersion:1,
  teacherRequestId:'teacher-1',leaseOwner:'max2-test',executionPolicy:'METERED_CLOUD',verifyOwnerCutover:async()=>true,
  verifyRuntimeFence:async()=>true,now:()=>now,steps:[{nodeId:operation.nodeId,phase:'PLAN',model,inputs,reservedNeurons:100}]});
 assert.equal(result.code,'MAX2_EXISTING_DAG_RECONCILIATION_REQUIRED');assert.deepEqual(await store.load(),legacy);assert.equal(calls(),0);
}));
