import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from '../helpers/sqlite-d1.mjs';
import {D1DevJobRepository} from '../../src/dev/d1-dev-job-repository.js';
import {createMax2CanonicalFence} from '../../src/evolution/max2-canonical-fence.js';
import {AUTONOMY_RUNTIME_LEASE_KEY} from '../../src/evolution/autonomy-runtime-lease.js';
import {MAINTENANCE_FENCE_ID} from '../../src/maintenance/maintenance-gate.js';
import {ensureCompanionSovereigntyTables} from '../../src/portability/companion-sovereignty-executor.js';
import {tryAcquireAutonomyRuntimeLease} from '../../src/evolution/autonomy-runtime-lease.js';
import {createMax2LocalOperation,runMax2LocalCandidateStep} from '../../src/evolution/max2-local-step.js';
import {evaluateQueuedOptionalComputeClaim} from '../../src/devices/companion-compute-admission.js';
import {evaluateMax2PreflightContextBudget} from '../../src/evolution/max2-context-budget.js';
import {max2ContextualTeacherReply} from '../helpers/max2-context-evidence.mjs';
const workerSha='a'.repeat(40),candidateSha='b'.repeat(40),model='qwen2.5:1.5b';
const inputs={messages:[{role:'user',content:'isolated test'}],max_tokens:64};
const syntheticPreflight=async({operation,inputs:payload,profile})=>({
 kind:'FITS',operationId:operation.operationId,requestDigest:operation.requestDigest,
 deviceId:operation.deviceId,modelDigest:operation.modelDigest,profile,
 outputTokens:payload.max_tokens,observedAt:Date.now()
});
async function fixture(fn){
 const db=sqliteD1();
 try{
  const now=Date.now();
  const repository=new D1DevJobRepository(db);
  const job=await repository.create({id:'job-local',goal:'local test',requested_by:'mel-autonomy'});
  const approved=await repository.update(job.id,{status:'TEACHER_APPROVED',result_json:{teacher_bridge:{status:'ANSWERED',
   request:{request_id:'teacher-1',candidate:{branch:'candidate/mel-clean-autonomy',sha:candidateSha}},
   review:{request_id:'teacher-1',development_allowed:true,verdict:'APPROVE_PLAN'}}}});
  const args={jobId:job.id,nodeId:'plan-1',candidateSha,ownerControlVersion:1,phase:'PLAN',policy:'LOCAL_ONLY',jobRevision:approved.updated_at,workerSha,teacherRequestId:'teacher-1',deviceId:'pc-1',model,modelDigest:'d'.repeat(64),inputs};
  const operation=await createMax2LocalOperation(args);
  await db.prepare("INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)")
    .bind('mel-autonomy-control',now,'MAX_AUTONOMY',JSON.stringify({paused:false,max_autonomy:true,owner_control_version:1,launch_approved_sha:workerSha})).run();
  assert.equal((await tryAcquireAutonomyRuntimeLease({db,owner:'local-test',now})).acquired,true);
  await ensureCompanionSovereigntyTables(db);
  const telemetry={observed_at:now,cpu_percent:8,free_ram_mb:8192,on_battery:false,user_busy:false,gpu_available:false,active_jobs:0};
  const metadata={engine_heartbeat_at:now,engine_version:'1.5.45',max2_observed_cpu_guard_contract:'v1',remote_access_enabled:true,local_only_ollama_contract:'v1',local_only_model_digest_contract:'v1',local_compute_enabled:true,local_compute_profile:'light',local_compute_gpu_enabled:false,local_compute_telemetry:telemetry};
  await db.prepare('INSERT INTO computer_devices(id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at,metadata) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .bind('pc-1','fixture','pc','windows','[]','[]',0,now,now,JSON.stringify(metadata)).run();
  let dispatches=0;
  // Real atomic SQLite queue; simulated device completion only AFTER commit.
  // Never connect to a real PC or invoke Ollama or Workers AI.
  const batch=db.batch.bind(db);
  db.batch=async statements=>{
   const result=await batch(statements);
   const rows=(await db.prepare("SELECT * FROM computer_commands WHERE status='PENDING'").all()).results;
   for(const row of rows){
    dispatches++;
    const plan=JSON.parse(row.plan_json);
    const window=plan.steps[0].payload.owner_inference_deadline_ms-row.created_at;
    assert.ok(window>=100000&&window<=110000,`Candidate CPU-light inference window ${window}`);
    assert.equal(evaluateQueuedOptionalComputeClaim({plan,device:{halted:0,metadata},now:Date.now()}).ok,true);
    const persisted=await repository.get(job.id);
    assert.equal(persisted.result_json.max2_local_journal.filter(receipt=>receipt.commandId===row.id).length,1);
    const output={outputs:[max2ContextualTeacherReply(plan.steps[0].payload,'fixture answer')]};
    await db.prepare("UPDATE computer_commands SET status='SUCCEEDED',claimed_at=created_at,result_json=?,finished_at=? WHERE id=?")
      .bind(JSON.stringify(output),Date.now(),row.id).run();
   }
   return result;
  };
  const env={DB:db,AI:{run:async()=>{throw Error('cloud must never run');}}};
  const run=(overrides={})=>runMax2LocalCandidateStep({env,repository,operation,inputs,leaseOwner:'local-test',verifyOwnerCutover:async()=>true,verifyRuntimeFence:async()=>true,...overrides});
  await fn({run,db,repository,operation,metadata,dispatches:()=>dispatches,args});
 }finally{db.close();}
}
test('one fresh canonical read retains STOP, maintenance, lease and holder checks without leaking control into job',()=>fixture(async({db,repository,operation,dispatches})=>{
 const original=await repository.get(operation.jobId);
 const rows=await repository.readMax2FenceRows(operation.jobId,{canonical:true});
 assert.deepEqual(rows.job,{...original});
 let reads=0,grants=0,steps=0;
 const prepare=db.prepare.bind(db);
 db.prepare=sql=>{reads++;return prepare(sql);};
 const fence=createMax2CanonicalFence({db,repository,operation,leaseOwner:'local-test',
  verifyOwnerCutover:async()=>{grants++;return true;},verifyRuntimeFence:async()=>{steps++;return true;}});
 assert.equal(await fence(),true);
 assert.deepEqual([reads,grants,steps],[1,1,1]);
 const stop=value=>prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.owner_stopped',json(?)) WHERE bridge_id='mel-autonomy-control'").bind(value).run();
 await stop('true');
 assert.equal(await fence(),false);
 await stop('false');
 await prepare("INSERT INTO dev_bridge_state(bridge_id,status,last_seen,metadata_json) VALUES(?,'PAUSED',1,'{}')").bind(MAINTENANCE_FENCE_ID).run();
 assert.equal(await fence(),false);
 await prepare("UPDATE dev_bridge_state SET status='CLEAR' WHERE bridge_id=?").bind(MAINTENANCE_FENCE_ID).run();
 assert.equal(await fence(),true);
 await prepare("UPDATE dev_jobs SET requested_by='test' WHERE id=?").bind(operation.jobId).run();
 assert.equal(await fence(),false);
 await prepare("UPDATE dev_jobs SET requested_by='mel-autonomy' WHERE id=?").bind(operation.jobId).run();
 await prepare("UPDATE dev_bridge_state SET status='LEASED:other' WHERE bridge_id=?").bind(AUTONOMY_RUNTIME_LEASE_KEY).run();
 assert.equal(await fence(),false);
 await prepare("UPDATE dev_bridge_state SET status='LEASED:local-test',last_seen=1 WHERE bridge_id=?").bind(AUTONOMY_RUNTIME_LEASE_KEY).run();
 assert.equal(await fence(),false);
 await prepare('DELETE FROM dev_bridge_state WHERE bridge_id=?').bind(AUTONOMY_RUNTIME_LEASE_KEY).run();
 assert.equal(await fence(),false);
 assert.deepEqual([reads,grants,steps,dispatches()],[8,2,2,0]);
}));
test('local candidate binds durable receipt before atomic Companion dispatch and reuses result without replay',()=>fixture(async({run,dispatches,db})=>{
 const result=await run();
 assert.equal(result.kind,'MAX2_LOCAL_RESULT_OBSERVED',JSON.stringify(result));
 assert.equal(result.text,'fixture answer');
 assert.equal(result.cloudFallbackAllowed,false);
 assert.equal(result.cloudConsumptionVerified,false);
 assert.equal((await run()).resultDigest,result.resultDigest);
 assert.equal(dispatches(),1);
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n,1);
}));
test('stale or mismatched preflight evidence cannot dispatch',()=>fixture(async({run,dispatches,db})=>{
 for(const patch of [{observedAt:Date.now()-16000},{requestDigest:'0'.repeat(64)}]){
  const contextPreflight=async args=>({...await syntheticPreflight(args),...patch});
  assert.equal((await run({contextPreflight})).code,'MAX2_CONTEXT_PREFLIGHT_UNVERIFIED');
 }
 assert.equal(dispatches(),0);
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n,0);
}));
test('effective allocation, not theoretical context, blocks an oversized prompt before dispatch',()=>fixture(async({run,dispatches,db})=>{
 const theoreticalContextTokens=32768,observedContextTokens=16384,promptTokens=17000,overheadTokens=128;
 assert.ok(promptTokens+inputs.max_tokens+overheadTokens<theoreticalContextTokens);
 let preflights=0;
 const result=await run({contextPreflight:async({operation,profile})=>{
  preflights++;
  const observedAt=Date.now(),promptBytes=60000;
  const expected={model:operation.model,modelDigest:operation.modelDigest,promptDigest:operation.requestDigest,
   deviceId:operation.deviceId,preflightId:'synthetic-preflight',templateDigest:'c'.repeat(64),
   optionsDigest:'e'.repeat(64),requestedContextTokens:observedContextTokens};
  const budget=evaluateMax2PreflightContextBudget({expected,now:observedAt,promptBytes,transportLimitBytes:100000,
   outputTokens:inputs.max_tokens,overheadTokens,
   allocation:{...expected,status:'OBSERVED',phase:'PREFLIGHT',observedAt,observedContextTokens},
   tokenization:{...expected,kind:'EXACT_RENDERED_PROMPT',phase:'PREFLIGHT',observedAt,promptTokens,promptBytes}});
  assert.equal(budget.kind,'DECOMPOSE');
  assert.equal(budget.availablePromptTokens,observedContextTokens-inputs.max_tokens-overheadTokens);
  return {...budget,operationId:operation.operationId,requestDigest:operation.requestDigest,
   deviceId:operation.deviceId,modelDigest:operation.modelDigest,profile,outputTokens:inputs.max_tokens,observedAt};
 }});
 assert.equal(result.code,'MAX2_ROADMAP_PLAN_CONTEXT',JSON.stringify(result));
 assert.equal(preflights,1);
 assert.equal(dispatches(),0);
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n,0);
}));
test('local candidate refuses busy CPU, missing cutover and changed request without dispatch',()=>fixture(async({run,dispatches,db,metadata})=>{
 assert.equal((await run({verifyOwnerCutover:async()=>false})).code,'MAX2_LOCAL_FENCE_BLOCKED');
 assert.equal((await run({inputs:{...inputs,max_tokens:65}})).code,'MAX2_LOCAL_OPERATION_MISMATCH');
 await db.prepare('UPDATE computer_devices SET metadata=? WHERE id=?').bind(JSON.stringify({...metadata,local_compute_profile:'balanced'}),'pc-1').run();
 assert.equal((await run()).code,'MAX2_LOCAL_COMPUTE_WAIT');
 assert.equal(dispatches(),0);
}));
test('MAX2 local step surfaces five exhausted pre-admission CAS attempts without creating a mission receipt or command',()=>fixture(async({run,dispatches,db})=>{
 const now=Date.now();
 await db.prepare(`CREATE TABLE IF NOT EXISTS mel_sovereignty_runtime_state(id TEXT PRIMARY KEY,state_json TEXT NOT NULL,updated_at INTEGER NOT NULL)`).run();
 const held={schema:'mel.source-control.remote-receipt/v1',status:'PREPARED',dispatch_phase:'RESERVED',
  source_sha:'c'.repeat(40),receipt:{command_id:'held-command',device_id:'other-pc',
   action:'sovereignty.source_control.health',prepared_at:now,deadline_at:now+60000}};
 await db.prepare('INSERT INTO mel_sovereignty_runtime_state(id,state_json,updated_at) VALUES(?,?,?)')
  .bind('companion-source-control-prevalidation:remote-receipt',JSON.stringify(held),now).run();
 const result=await run();
 assert.equal(result.code,'MAX2_CONTENTION_RETRY_EXHAUSTED',JSON.stringify(result));
 assert.equal(result.executionOutcome,'NOT_SUBMITTED');
 assert.equal(result.deviceReported,false);
 assert.equal(result.attempts,5);
 assert.equal(result.acquisitionAttemptIds.length,5);
 assert.equal(new Set(result.acquisitionAttemptIds).size,5);
 assert.equal(dispatches(),0);
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n,0);
 const job=await db.prepare('SELECT result_json FROM dev_jobs WHERE id=?').bind('job-local').first();
 assert.equal(JSON.parse(job.result_json).max2_local_journal,undefined);
 const stillHeld=await db.prepare('SELECT state_json FROM mel_sovereignty_runtime_state WHERE id=?')
  .bind('companion-source-control-prevalidation:remote-receipt').first();
 assert.equal(stillHeld.state_json,JSON.stringify(held),'competing receipt must remain byte-identical');
}));

test('unknown or altered local command never triggers a replacement command',()=>fixture(async({run,dispatches,db})=>{
 const result=await run();
 assert.equal(result.kind,'MAX2_LOCAL_RESULT_OBSERVED');
 await db.prepare("UPDATE computer_commands SET status='RUNNING',finished_at=NULL WHERE id=?").bind(result.commandId).run();
 assert.equal((await run()).code,'MAX2_LOCAL_COMMAND_IN_PROGRESS');
 await db.prepare("UPDATE computer_commands SET status='SUCCEEDED',session_id='wrong-session' WHERE id=?").bind(result.commandId).run();
 assert.equal((await run()).code,'MAX2_LOCAL_OUTCOME_UNKNOWN');
 assert.equal(dispatches(),1);
}));
test('explicit light claim refuses increased profile or load but preserves other commands',()=>{
 const now=Date.now();
 const device={halted:0,metadata:{engine_heartbeat_at:now,engine_version:'1.5.45',max2_observed_cpu_guard_contract:'v1',local_compute_enabled:true,local_compute_profile:'light',
 local_compute_telemetry:{observed_at:now,cpu_percent:8,free_ram_mb:8192,on_battery:false,user_busy:false,gpu_available:false,active_jobs:0}}};
 const plan={schema:'mel.sovereignty.local-command/v1',steps:[{action:'sovereignty.ai.invoke',payload:{required_compute_profile:'light',owner_inference_deadline_ms:now+12000}}]};
 assert.equal(evaluateQueuedOptionalComputeClaim({plan,device,now}).ok,true);
 for(const patch of [{engine_version:'1.5.44'},{max2_observed_cpu_guard_contract:null},{local_compute_profile:'balanced'},{local_compute_telemetry:{...device.metadata.local_compute_telemetry,cpu_percent:15}}]){
  assert.equal(evaluateQueuedOptionalComputeClaim({plan,device:{...device,metadata:{...device.metadata,...patch}},now}).ok,false);
 }
});

// The two shipped engine copies must retain the same owner-profile guard.
import {readFile} from 'node:fs/promises';
test('MAX2 light-profile guard is present in both distributed engine copies before Ollama bootstrap',async()=>{
 const a=await readFile(new URL('../../assets/MEL-Computer-Companion.ps1',import.meta.url));
 const d=await readFile(new URL('../../dist/MEL-Computer-Companion.ps1',import.meta.url));
 assert.deepEqual(a,d);
 const source=a.toString('utf8');
 const start=source.indexOf('function Assert-SovereigntyAiPreflight(');
 const end=source.indexOf('function Perform-SovereigntyAi(',start);
 assert.ok(start>=0&&end>start);
 const guard=source.slice(start,end);
 assert.match(guard,/required_compute_profile/);
 assert.match(guard,/\$profile -cne "light"/);
 assert.match(guard,/throw "LOCAL_COMPUTE_REQUIRED_LIGHT_PROFILE_UNAVAILABLE"/);
 const invoke=source.slice(end,source.indexOf('switch ($operation)',end));
 assert.ok(invoke.indexOf('Assert-SovereigntyAiPreflight')<invoke.indexOf('Get-SovereigntyLocalAiState'));
 assert.equal(invoke.split('Assert-SovereigntyAiPreflight').length-1,2);
});

import {createWorkDag,DevJobWorkDagStore} from '../../src/work/work-dag.js';
import {runMax2CandidateDag,prepareMax2ReceiptDag} from '../../src/evolution/max2-candidate-dag.js';
import {runMax2DecompositionPlanningTick} from '../../src/evolution/max2-mission-decomposition.js';
test('decomposition forwards an available preflight provider before dispatch',()=>fixture(async({db,repository,operation,dispatches})=>{
 const modelSpecs=[{model,modelDigest:'d'.repeat(64),deviceId:'pc-1',outputLimit:64},
  {model:'other-local:1b',modelDigest:'e'.repeat(64),deviceId:'pc-1',outputLimit:64}];
 const authority={jobId:operation.jobId,candidateSha,workerSha,ownerControlVersion:1,
  teacherRequestId:'teacher-1',leaseOwner:'local-test',executionPolicy:'LOCAL_ONLY',missionDecomposition:true,
  modelSpecs,verifyOwnerCutover:async()=>true,verifyRuntimeFence:async()=>true};
 const tick=async contextPreflight=>runMax2DecompositionPlanningTick({
  env:{DB:db},job:await repository.get(operation.jobId),authority,modelSpecs,contextPreflight});
 const oversized=async args=>({...await syntheticPreflight(args),kind:'DECOMPOSE',code:'MAX2_ROADMAP_PLAN_CONTEXT'});
 assert.equal((await tick(oversized)).kind,'MAX2_DAG_PREPARED');
 assert.equal((await tick(oversized)).code,'MAX2_ROADMAP_PLAN_CONTEXT');
 assert.equal(dispatches(),0);
 await tick(syntheticPreflight);
 assert.equal(dispatches(),1);
}));
test('canonical local DAG waits without checkpoint churn, resumes once and never requires a cloud binding',()=>fixture(async({db,repository,operation,metadata,dispatches})=>{
 const seed=new DevJobWorkDagStore(repository,operation.jobId);
 await seed.save(createWorkDag({id:'local-dag',jobId:operation.jobId,goal:'local qualification',
  candidateBranch:'candidate/mel-clean-autonomy',candidateSha,nodes:[{id:operation.nodeId,kind:'TASK',idempotent:true,
   payload:{schema:'mel.max2.receipt-step/v1',policy:'LOCAL_ONLY',phase:'PLAN',model,deviceId:operation.deviceId,
    modelDigest:operation.modelDigest,outputLimit:inputs.max_tokens,requestDigest:operation.requestDigest}}]}));
 const run=(overrides={})=>runMax2CandidateDag({env:{DB:db},jobId:operation.jobId,candidateSha,workerSha,ownerControlVersion:1,
  teacherRequestId:'teacher-1',leaseOwner:'local-test',executionPolicy:'LOCAL_ONLY',verifyOwnerCutover:async()=>true,
  verifyRuntimeFence:async()=>true,inputsByNode:{[operation.nodeId]:inputs},...overrides});
 await db.prepare('UPDATE computer_devices SET metadata=? WHERE id=?').bind(JSON.stringify({...metadata,local_compute_profile:'balanced'}),'pc-1').run();
 assert.equal((await run()).code,'MAX2_LOCAL_COMPUTE_WAIT');
 const waiting=await seed.load();
 assert.equal(waiting.nodes[0].status,'RUNNING');
 assert.equal(waiting.nodes[0].attempts,1);
 assert.equal((await run()).code,'MAX2_LOCAL_COMPUTE_WAIT');
 assert.deepEqual(await seed.load(),waiting);
 assert.equal(dispatches(),0);
 await db.prepare('UPDATE computer_devices SET metadata=? WHERE id=?').bind(JSON.stringify(metadata),'pc-1').run();
 const done=await run();
 assert.equal(done.kind,'MAX2_DAG_RECEIPT_OBSERVED',JSON.stringify(done));
 assert.equal(done.receipt.status,'COMPLETED');
 assert.equal(done.activationAuthorized,false);
 const terminal=await seed.load();
 assert.equal(terminal.nodes[0].attempts,1);
 assert.equal((await run()).kind,'MAX2_DAG_RECEIPT_OBSERVED');
 assert.deepEqual(await seed.load(),terminal);
 assert.equal(dispatches(),1);
}));

test('local read-only observation cannot create a queue command and terminal DAG rechecks its source',()=>fixture(async({run,db,repository,operation,dispatches})=>{
 assert.equal((await run({observeOnly:true})).code,'MAX2_LOCAL_RECEIPT_ABSENT');
 assert.equal(dispatches(),0);
 const seed=new DevJobWorkDagStore(repository,operation.jobId);
 await seed.save(createWorkDag({id:'local-proof-dag',jobId:operation.jobId,goal:'terminal local evidence',
  candidateBranch:'candidate/mel-clean-autonomy',candidateSha,nodes:[{id:operation.nodeId,kind:'TASK',idempotent:true,
   payload:{schema:'mel.max2.receipt-step/v1',policy:'LOCAL_ONLY',phase:'PLAN',model,deviceId:operation.deviceId,
    modelDigest:operation.modelDigest,outputLimit:inputs.max_tokens,requestDigest:operation.requestDigest}}]}));
 const tick=()=>runMax2CandidateDag({env:{DB:db},jobId:operation.jobId,candidateSha,workerSha,ownerControlVersion:1,
  teacherRequestId:'teacher-1',leaseOwner:'local-test',executionPolicy:'LOCAL_ONLY',verifyOwnerCutover:async()=>true,
  verifyRuntimeFence:async()=>true,inputsByNode:{[operation.nodeId]:inputs}});
 const first=await tick();
 assert.equal(first.kind,'MAX2_DAG_RECEIPT_OBSERVED',JSON.stringify(first));
 const terminal=await seed.load();
 const current=await repository.get(operation.jobId);
 const [record]=current.result_json.max2_local_journal;
 await db.prepare("UPDATE computer_commands SET session_id='different-session' WHERE id=?").bind(record.commandId).run();
 assert.equal((await tick()).code,'MAX2_LOCAL_OUTCOME_UNKNOWN');
 assert.equal(dispatches(),1);
 assert.deepEqual(await seed.load(),terminal);
}));

test('strict local admission refuses old engine and missing consent; cloud tags are invalid',()=>fixture(async({run,db,metadata,args,dispatches})=>{
 await assert.rejects(createMax2LocalOperation({...args,model:'example:cloud'}),/MAX2_LOCAL_OPERATION_INVALID/);
 for(const patch of [{local_only_ollama_contract:null},{remote_access_enabled:false}]){
  await db.prepare('UPDATE computer_devices SET metadata=? WHERE id=?').bind(JSON.stringify({...metadata,...patch}),'pc-1').run();
  assert.equal((await run()).code,'MAX2_LOCAL_COMPUTE_WAIT');
 }
 assert.equal(dispatches(),0);
}));
test('localhost alone does not establish a strict local result',()=>fixture(async({run,db,dispatches})=>{
 const result=await run();
 assert.equal(result.kind,'MAX2_LOCAL_RESULT_OBSERVED',JSON.stringify(result));
 const row=await db.prepare('SELECT result_json FROM computer_commands WHERE id=?').bind(result.commandId).first();
 const value=JSON.parse(row.result_json);
 value.outputs[0].ollama_cloud_disabled=false;
 await db.prepare('UPDATE computer_commands SET result_json=? WHERE id=?').bind(JSON.stringify(value),result.commandId).run();
 assert.equal((await run()).code,'MAX2_LOCAL_RESULT_UNVERIFIED');
 assert.equal(dispatches(),1);
}));

test('pinned model identity binds the manifest digest and cannot use an older Companion',()=>fixture(async({run,db,metadata,args,dispatches})=>{
 const modelDigest='d'.repeat(64);
 const pinned=await createMax2LocalOperation({...args,modelDigest});
 const other=await createMax2LocalOperation({...args,modelDigest:'e'.repeat(64)});
 assert.notEqual(pinned.operationId,other.operationId);
 assert.notEqual(pinned.requestDigest,other.requestDigest);
 await assert.rejects(createMax2LocalOperation({...args,modelDigest:'unverified'}),/MAX2_LOCAL_OPERATION_INVALID/);
 delete metadata.local_only_model_digest_contract;
 await db.prepare('UPDATE computer_devices SET metadata=? WHERE id=?').bind(JSON.stringify(metadata),'pc-1').run();
 assert.equal((await run({operation:pinned})).code,'MAX2_LOCAL_COMPUTE_WAIT');
 assert.equal(dispatches(),0);
 // A digest-capable old engine still must not start MAX2 without the CPU guard.
 metadata.local_only_model_digest_contract='v1';
 metadata.engine_version='1.5.44';
 await db.prepare('UPDATE computer_devices SET metadata=? WHERE id=?').bind(JSON.stringify(metadata),'pc-1').run();
 assert.equal((await run({operation:pinned})).code,'MAX2_LOCAL_COMPUTE_WAIT');
 assert.equal(dispatches(),0);
 // Synthetic upgraded engine, not a claim about a real Companion.
 metadata.engine_version='1.5.45';
 await db.prepare('UPDATE computer_devices SET metadata=? WHERE id=?').bind(JSON.stringify(metadata),'pc-1').run();
 const result=await run({operation:pinned});
 assert.equal(result.kind,'MAX2_LOCAL_RESULT_OBSERVED',JSON.stringify(result));
 assert.equal(result.modelDigest,modelDigest);
 const row=await db.prepare('SELECT plan_json,result_json FROM computer_commands WHERE id=?').bind(result.commandId).first();
 assert.equal(JSON.parse(row.plan_json).steps[0].payload.model_digest,modelDigest);
 const changed=JSON.parse(row.result_json);
 changed.outputs[0].model_digest='e'.repeat(64);
 await db.prepare('UPDATE computer_commands SET result_json=? WHERE id=?').bind(JSON.stringify(changed),result.commandId).run();
 assert.equal((await run({operation:pinned})).code,'MAX2_LOCAL_RESULT_UNVERIFIED');
 assert.equal(dispatches(),1);
}));

test('two pinned local model manifests produce separate read-only planning evidence, never cloud provider proof',()=>fixture(async({db,metadata,operation,dispatches})=>{
 metadata.local_only_model_digest_contract='v1';
 metadata.engine_version='1.5.45';
 await db.prepare('UPDATE computer_devices SET metadata=? WHERE id=?').bind(JSON.stringify(metadata),'pc-1').run();
 const env={DB:db,AI:{run:async()=>{throw Error('cloud must never run');}}};
 const authority={env,jobId:operation.jobId,candidateSha,workerSha,ownerControlVersion:1,
  teacherRequestId:'teacher-1',leaseOwner:'local-test',executionPolicy:'LOCAL_ONLY',
  verifyOwnerCutover:async()=>true,verifyRuntimeFence:async()=>true};
 const steps=[{nodeId:'plan-1',phase:'PLAN',model,deviceId:operation.deviceId,modelDigest:'d'.repeat(64),inputs},
  {nodeId:'plan-2',phase:'PLAN',model:'other-local:1b',deviceId:operation.deviceId,modelDigest:'e'.repeat(64),inputs}];
 assert.equal((await prepareMax2ReceiptDag({...authority,steps})).kind,'MAX2_DAG_PREPARED');
 const inputsByNode=Object.fromEntries(steps.map(s=>[s.nodeId,s.inputs]));
 const tick=()=>runMax2CandidateDag({...authority,inputsByNode});
 const evidence=()=>runMax2CandidateDag({...authority,inputsByNode,planningEvidenceOnly:true,expectedPlanningMessages:inputs.messages});
 assert.equal((await evidence()).code,'MAX2_PLANNING_RECEIPTS_INCOMPLETE');
 let result;
 for(let i=0;i<4;i++){result=await tick();if(result.kind==='MAX2_DAG_RECEIPT_OBSERVED')break;}
 assert.equal(result.kind,'MAX2_DAG_RECEIPT_OBSERVED',JSON.stringify(result));
 assert.equal(dispatches(),2);
 const proof=await evidence();
 assert.equal(proof.kind,'MAX2_LOCAL_PLANNING_EVIDENCE_OBSERVED',JSON.stringify(proof));
 assert.deepEqual(proof.modelsAttempted,steps.map(s=>({model:s.model,modelDigest:s.modelDigest})));
 assert.deepEqual(proof.providersAttempted,[]);
 assert.equal(proof.cloudFallbackAllowed,false);
 assert.equal(proof.activationAuthorized,false);
 assert.equal(proof.cloudConsumptionVerified,false);
 assert.equal((await evidence()).kind,proof.kind);
 assert.equal(dispatches(),2);
}));
test('version 8 emits and verifies one implementation-model planning receipt',()=>fixture(async({db,metadata,operation,dispatches,repository})=>{
 metadata.local_only_model_digest_contract='v1';
 metadata.engine_version='1.5.45';
 await db.prepare('UPDATE computer_devices SET metadata=? WHERE id=?').bind(JSON.stringify(metadata),'pc-1').run();
 const current=await repository.get(operation.jobId);
 await repository.update(current.id,{result_json:{...current.result_json,teacher_bridge:{
  ...current.result_json.teacher_bridge,request:{...current.result_json.teacher_bridge.request,
   spec:{local_planning_prompt_version:8}}}}},{expected:current});
 const authority={env:{DB:db},jobId:operation.jobId,candidateSha,workerSha,ownerControlVersion:1,
  teacherRequestId:'teacher-1',leaseOwner:'local-test',executionPolicy:'LOCAL_ONLY',
  verifyOwnerCutover:async()=>true,verifyRuntimeFence:async()=>true};
 const spec={nodeId:'max2-plan-1',phase:'PLAN',model,deviceId:operation.deviceId,
  modelDigest:'d'.repeat(64),inputs};
 assert.equal((await prepareMax2ReceiptDag({...authority,steps:[spec]})).kind,'MAX2_DAG_PREPARED');
 const inputsByNode={'max2-plan-1':inputs};
 const tick=()=>runMax2CandidateDag({...authority,inputsByNode});
 const evidence=()=>runMax2CandidateDag({...authority,inputsByNode,planningEvidenceOnly:true,expectedPlanningMessages:inputs.messages});
 assert.equal((await evidence()).code,'MAX2_PLANNING_RECEIPTS_INCOMPLETE');
 let result;
 for(let i=0;i<3;i++){result=await tick();if(result.kind==='MAX2_DAG_RECEIPT_OBSERVED')break;}
 assert.equal(result.kind,'MAX2_DAG_RECEIPT_OBSERVED',JSON.stringify(result));
 const proof=await evidence();
 assert.equal(proof.kind,'MAX2_LOCAL_PLANNING_EVIDENCE_OBSERVED',JSON.stringify(proof));
 assert.deepEqual(proof.modelsAttempted,[{model,modelDigest:'d'.repeat(64)}]);
 assert.equal(proof.candidates.length,1);
 assert.deepEqual(proof.providersAttempted,[]);
 assert.equal(proof.cloudFallbackAllowed,false);
 assert.equal(dispatches(),1);
}));
test('different Ollama names with the same manifest digest cannot qualify local planning evidence',()=>fixture(async({db,metadata,operation,dispatches})=>{
 metadata.local_only_model_digest_contract='v1';
 metadata.engine_version='1.5.45';
 await db.prepare('UPDATE computer_devices SET metadata=? WHERE id=?').bind(JSON.stringify(metadata),'pc-1').run();
 const authority={env:{DB:db},jobId:operation.jobId,candidateSha,workerSha,ownerControlVersion:1,
  teacherRequestId:'teacher-1',leaseOwner:'local-test',executionPolicy:'LOCAL_ONLY',
  verifyOwnerCutover:async()=>true,verifyRuntimeFence:async()=>true};
 const steps=[{nodeId:'plan-1',phase:'PLAN',model,deviceId:operation.deviceId,modelDigest:'d'.repeat(64),inputs},
  {nodeId:'plan-2',phase:'PLAN',model:'alias-local:1b',deviceId:operation.deviceId,modelDigest:'d'.repeat(64),inputs}];
 assert.equal((await prepareMax2ReceiptDag({...authority,steps})).kind,'MAX2_DAG_PREPARED');
 const inputsByNode=Object.fromEntries(steps.map(s=>[s.nodeId,s.inputs]));
 let result;
 for(let i=0;i<4;i++){result=await runMax2CandidateDag({...authority,inputsByNode});if(result.kind==='MAX2_DAG_RECEIPT_OBSERVED')break;}
 assert.equal(result.kind,'MAX2_DAG_RECEIPT_OBSERVED',JSON.stringify(result));
 const proof=await runMax2CandidateDag({...authority,inputsByNode,planningEvidenceOnly:true,expectedPlanningMessages:inputs.messages});
 assert.equal(proof.code,'MAX2_LOCAL_INDEPENDENT_ADAPTER_PROOF_REQUIRED');
 assert.equal(dispatches(),2);
}));


import {readMax2LocalCommandClaimFence} from '../../src/evolution/max2-local-command-fence.js';
import {normalizeMax2CutoverRequest,sealMax2OwnerCutover} from '../../src/evolution/max2-owner-cutover.js';
import {signWorkDagCheckpoint} from '../../src/work/work-dag.js';
import {planSha256} from '../../src/portability/atomic-dispatch.mjs';
async function pinnedClaimFixture(fn){
 return fixture(async({db,repository,metadata,operation})=>{
  const now=Date.now(),nodeId='max2-plan-1',deviceId='pc-1',modelDigest='d'.repeat(64),launchGateDigest='c'.repeat(64);
  metadata.engine_version='1.5.45';metadata.local_only_model_digest_contract='v1';
  metadata.local_compute_telemetry.observed_at=now;metadata.engine_heartbeat_at=now;
  await db.prepare('UPDATE computer_devices SET metadata=?,last_seen_at=? WHERE id=?').bind(JSON.stringify(metadata),now,deviceId).run();
  const spec={deviceId,model,modelDigest,outputLimit:inputs.max_tokens};
  const other={...spec,model:'other-local:1b',modelDigest:'e'.repeat(64)};
  const request=normalizeMax2CutoverRequest({schema:'mel.max2.cutover-request/v1',confirm:true,jobId:operation.jobId,
   workerSha,candidateSha,teacherRequestId:'teacher-1',safetyReviewDigest:launchGateDigest,executionPolicy:'LOCAL_ONLY',
   modelSpecs:[spec,other],implementationSpec:spec,ttlMinutes:15});
  const control={paused:false,max_autonomy:true,owner_control_version:1,launch_approved_sha:workerSha,
   launch_gate_digest:launchGateDigest,updated_at:now-1};
  control.max2_cutover=sealMax2OwnerCutover(request,control);
  await db.prepare("UPDATE dev_bridge_state SET last_seen=?,metadata_json=? WHERE bridge_id='mel-autonomy-control'").bind(now,JSON.stringify(control)).run();
  const env={DB:db,MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true',MEL_DEPLOYED_GIT_SHA:workerSha};
  const authority={env,jobId:operation.jobId,candidateSha,workerSha,ownerControlVersion:1,teacherRequestId:'teacher-1',
   leaseOwner:'local-test',executionPolicy:'LOCAL_ONLY',verifyOwnerCutover:async()=>true,verifyRuntimeFence:async()=>true};
  const steps=[{nodeId,phase:'PLAN',...spec,inputs},{nodeId:'max2-plan-2',phase:'PLAN',...other,inputs}];
  assert.equal((await prepareMax2ReceiptDag({...authority,steps})).kind,'MAX2_DAG_PREPARED');
  const before=await repository.get(operation.jobId),dag=structuredClone(before.result_json.work_dag);
  dag.nodes[0].status='RUNNING';dag.nodes[0].attempts=1;
  const checkpoint=await signWorkDagCheckpoint(dag);
  const op=await createMax2LocalOperation({...authority,jobRevision:before.updated_at,nodeId,phase:'PLAN',policy:'LOCAL_ONLY',
   deviceId,model,modelDigest,inputs});
  const deadlineAt=Date.now()+20000;
  const plan={schema:'mel.sovereignty.local-command/v1',owner_authorized:true,internal_executor:true,
   steps:[{id:'sovereignty-1',action:'sovereignty.ai.invoke',payload:{model,model_digest:modelDigest,messages:inputs.messages,
    max_tokens:inputs.max_tokens,temperature:0,local_only:true,required_compute_profile:'light',owner_inference_deadline_ms:deadlineAt}}]};
  const planJson=JSON.stringify(plan),row={id:'max2-claim-test',device_id:deviceId,session_id:'session-claim-test',plan_json:planJson};
  const record={schema:'mel.max2.local-receipt/v1',nodeId,operationId:op.operationId,deviceId,commandId:row.id,
   sessionId:row.session_id,planDigest:await planSha256(planJson),deadlineAt,leaseOwner:'local-test'};
  await repository.update(before.id,{result_json:{...before.result_json,work_dag:checkpoint,max2_local_journal:[record]}},{expected:before});
  await db.prepare('INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES(?,?,?,?,?,?)')
   .bind(row.id,deviceId,row.session_id,planJson,'PENDING',now).run();
  const read=(overrides={})=>readMax2LocalCommandClaimFence({env,row,plan,...overrides});
  const claim=async fence=>Number((await db.prepare("UPDATE computer_commands SET status='RUNNING' WHERE id=? AND status='PENDING'"+fence.sql)
   .bind(row.id,...fence.bindings).run()).meta.changes);
  await fn({read,claim,db,row,plan,control,env,metadata});
 });
}
test('pinned local claim joins grant, exact receipt, command and signed DAG to the active lease',()=>pinnedClaimFixture(async({read,claim,row,db})=>{
 const f=await read();assert.equal(f.ok,true,JSON.stringify(f));assert.equal(f.required,true);
 assert.equal(await claim(f),1);
 assert.equal((await db.prepare('SELECT status FROM computer_commands WHERE id=?').bind(row.id).first()).status,'RUNNING');
}));
test('STOP between pinned local admission and atomic Windows claim denies execution',()=>pinnedClaimFixture(async({read,claim,db,control,row})=>{
 const f=await read();assert.equal(f.ok,true,JSON.stringify(f));
 await db.prepare("UPDATE dev_bridge_state SET status='PAUSED',metadata_json=? WHERE bridge_id='mel-autonomy-control'")
  .bind(JSON.stringify({...control,paused:true,owner_stopped:true})).run();
 assert.equal(await claim(f),0);
 assert.equal((await read()).ok,false);
 assert.equal((await db.prepare('SELECT status FROM computer_commands WHERE id=?').bind(row.id).first()).status,'PENDING');
}));
test('pinned local claim fails closed on changed session, disabled feature, lost lease or local opt-out',()=>pinnedClaimFixture(async({read,claim,db,row,env,metadata})=>{
 assert.equal((await read({row:{...row,session_id:'other-session'}})).ok,false);
 assert.equal((await read({env:{...env,MEL_MAX2_LOCAL_RUNTIME_ENABLED:'false'}})).ok,false);
 const f=await read();assert.equal(f.ok,true,JSON.stringify(f));
 await db.prepare('UPDATE computer_devices SET metadata=? WHERE id=?').bind(JSON.stringify({...metadata,remote_access_enabled:false}),row.device_id).run();
 assert.equal(await claim(f),0);assert.equal((await read()).ok,false);
 await db.prepare('UPDATE computer_devices SET metadata=? WHERE id=?').bind(JSON.stringify(metadata),row.device_id).run();
 await db.prepare("UPDATE dev_bridge_state SET status='RELEASED',last_seen=0 WHERE bridge_id='runtime-lease:autonomy-heartbeat'").run();
 assert.equal((await read()).ok,false);
 assert.equal((await readMax2LocalCommandClaimFence({plan:{steps:[{action:'sovereignty.ai.invoke',payload:{}}]}})).required,false);
}));


test('running pinned local command checks continuing owner authorization, not a second idle-slot claim',()=>pinnedClaimFixture(async({read,claim,db,row,metadata,control})=>{
 const f=await read();assert.equal(f.ok,true,JSON.stringify(f));
 assert.equal(await claim(f),1);
 const runningMetadata={...metadata,local_compute_telemetry:{...metadata.local_compute_telemetry,active_jobs:1}};
 await db.prepare('UPDATE computer_devices SET metadata=? WHERE id=?').bind(JSON.stringify(runningMetadata),row.device_id).run();
 assert.equal((await read()).ok,false);
 const active=await read({mode:'running'});
 assert.equal(active.ok,true,JSON.stringify(active));
 await db.prepare("UPDATE dev_bridge_state SET status='PAUSED',metadata_json=? WHERE bridge_id='mel-autonomy-control'")
  .bind(JSON.stringify({...control,paused:true,owner_stopped:true})).run();
 assert.equal((await read({mode:'running'})).ok,false);
 assert.equal(await db.prepare("SELECT id FROM computer_commands WHERE id=? AND status='RUNNING'"+active.sql)
   .bind(row.id,...active.bindings).first(),null);
}));

test('MAX2 distinguishes exact claim wait and terminal failure without replay or cloud fallback',()=>fixture(async({run,dispatches,db})=>{
 const result=await run();
 assert.equal(result.kind,'MAX2_LOCAL_RESULT_OBSERVED');
 const id=result.commandId;
 for(const [status,claimed,finished,expected] of [
  ['PENDING',null,null,'MAX2_LOCAL_PENDING_CLAIM'],
  ['CLAIMED','created_at',null,'MAX2_LOCAL_COMMAND_IN_PROGRESS'],
  ['FAILED',null,'created_at','MAX2_LOCAL_FAILED_WITHOUT_RECORDED_CLAIM'],
  ['FAILED','created_at','created_at','MAX2_LOCAL_TERMINAL_FAILURE'],
  ['FAILED','created_at','created_at+86400000','MAX2_LOCAL_OUTCOME_UNKNOWN'],
  ['FAILED',null,null,'MAX2_LOCAL_OUTCOME_UNKNOWN']
 ]){
  await db.prepare(`UPDATE computer_commands SET status=?,claimed_at=${claimed??'NULL'},finished_at=${finished??'NULL'} WHERE id=?`).bind(status,id).run();
  const observed=await run();
  assert.equal(observed.code,expected,JSON.stringify(observed));
  assert.equal(observed.kind,'WAIT');
  assert.equal(observed.replayAllowed,false);
  assert.equal(observed.cloudFallbackAllowed,false);
  assert.equal(observed.activationAuthorized,false);
 }
 await db.prepare("UPDATE computer_commands SET status='FAILED',finished_at=created_at,session_id='wrong-session' WHERE id=?").bind(id).run();
 assert.equal((await run()).code,'MAX2_LOCAL_OUTCOME_UNKNOWN');
 assert.equal(dispatches(),1);
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n,1);
}));


test('v2 claim accepts ordinary PC load but retains Companion overload and resource limits',()=>{
 const now=Date.now();const metadata={engine_heartbeat_at:now,engine_version:'1.5.46',max2_observed_cpu_guard_contract:'v2',local_compute_enabled:true,local_compute_profile:'light',local_compute_telemetry:{observed_at:now,cpu_percent:25,free_ram_mb:8192,on_battery:false,user_busy:true,gpu_available:false,active_jobs:0}};
 const plan={schema:'mel.sovereignty.local-command/v1',steps:[{action:'sovereignty.ai.invoke',payload:{required_compute_profile:'light',owner_inference_deadline_ms:now+12000}}]};
 const check=(patch={})=>evaluateQueuedOptionalComputeClaim({plan,device:{halted:0,metadata:{...metadata,local_compute_telemetry:{...metadata.local_compute_telemetry,...patch}}},now});
 assert.equal(check().ok,true);assert.equal(check({cpu_percent:69.9}).ok,true);assert.equal(check({cpu_percent:70}).code,'LOCAL_AI_PC_CPU_BUSY');assert.equal(check({free_ram_mb:1024}).ok,false);assert.equal(check({active_jobs:1}).ok,false);
});

test('schema mode binds operation identity and rejects tampering',()=>fixture(async({args,run,dispatches,operation})=>{
 const scoped={...inputs,schema_mode:'implement-v1'};
 const op=await createMax2LocalOperation({...args,inputs:scoped});
 assert.notEqual(op.requestDigest,operation.requestDigest);
 assert.notEqual(op.operationId,operation.operationId);
 await assert.rejects(createMax2LocalOperation({...args,inputs:{...inputs,schema_mode:'unknown'}}));
 await assert.rejects(createMax2LocalOperation({...args,phase:'IMPLEMENT',inputs:scoped}));
 assert.equal((await run({operation:op,inputs})).code,'MAX2_LOCAL_OPERATION_MISMATCH');
 assert.equal(dispatches(),0);
}));
test('structured planning refuses older engine before dispatch',()=>fixture(async({args,run,dispatches})=>{
 const scoped={...inputs,schema_mode:'implement-v1'};
 const operation=await createMax2LocalOperation({...args,inputs:scoped});
 assert.equal((await run({operation,inputs:scoped})).code,'MAX2_LOCAL_PLAN_TRANSPORT_UNAVAILABLE');
 assert.equal(dispatches(),0);
}));
test('stored partial MAX2 results are not candidate proof and do not dispatch again',()=>fixture(async({run,db,dispatches})=>{
 const valid=await run();
 assert.equal(valid.kind,'MAX2_LOCAL_RESULT_OBSERVED');
 const row=await db.prepare('SELECT result_json FROM computer_commands WHERE id=?').bind(valid.commandId).first();
 const update=async change=>{
  const result=JSON.parse(row.result_json);
  Object.assign(result.outputs[0],change);
  await db.prepare('UPDATE computer_commands SET result_json=? WHERE id=?').bind(JSON.stringify(result),valid.commandId).run();
  return run({observeOnly:true});
 };
 for(const bad of [{truncated:true},{done:false},{ok:'true'},{eval_count:64},{done_reason:'length'},
     {finish_reason:'max_tokens'},{done_reason:'stop',truncated:true},{eval_count:65,done_reason:'stop'}]){
  const observed=await update(bad);
  assert.equal(observed.code,'MAX2_LOCAL_RESULT_UNVERIFIED');
  assert.equal(observed.replayAllowed,false);
  assert.equal(observed.cloudFallbackAllowed,false);
  assert.equal(observed.text,undefined);
 }
 const complete=await update({ok:true,done:true,done_reason:'stop',eval_count:63,truncated:false});
 assert.equal(complete.kind,'MAX2_LOCAL_RESULT_OBSERVED');
 assert.equal(complete.text,valid.text);
 assert.equal(dispatches(),1);
}));

test('a SUCCEEDED plan requires a consistent recorded claim and cannot be replayed after a contradictory receipt',()=>fixture(async({run,dispatches,db})=>{
 const result=await run();
 assert.equal(result.kind,'MAX2_LOCAL_RESULT_OBSERVED');
 const id=result.commandId;
 const original=await db.prepare('SELECT created_at,finished_at FROM computer_commands WHERE id=?').bind(id).first();
 for(const claim of [null,original.created_at-1,original.finished_at+1]){
  await db.prepare('UPDATE computer_commands SET claimed_at=? WHERE id=?').bind(claim,id).run();
  const observations=await Promise.all(Array.from({length:16},()=>run()));
  for(const observed of observations){
   assert.equal(observed.code,'MAX2_LOCAL_RESULT_UNVERIFIED');
   assert.equal(observed.text,undefined);
  }
  assert.equal(dispatches(),1);
 }
 await db.prepare("UPDATE computer_commands SET claimed_at=created_at,error_code='CONFLICT' WHERE id=?").bind(id).run();
 assert.equal((await run()).code,'MAX2_LOCAL_RESULT_UNVERIFIED');
 await db.prepare('UPDATE computer_commands SET error_code=NULL WHERE id=?').bind(id).run();
 assert.equal((await run()).resultDigest,result.resultDigest);
 assert.equal(dispatches(),1);
}));

import {assertRunningHeartbeat} from '../helpers/max2-running-heartbeat.mjs';
test('MAX2 heartbeat during the running command check uses the device read time',()=>pinnedClaimFixture(async f=>{
 await assertRunningHeartbeat({...f,fence:await f.read(),expectPlan:true});
}));

import {MAX2_RUNNING_BEAT_SQL,MAX2_DEVICE_NOW_SQL} from '../../src/evolution/max2-running-heartbeat.js';
test('MAX2 heartbeat during the last SQL check expires at 35s and never accepts a future sample',()=>fixture(async({db})=>{
 // All uses of SQLite 'now' within the same statement share one instant.
 const sql='SELECT 1 AS permitted WHERE 1=1'+MAX2_RUNNING_BEAT_SQL.replace('?', '('+MAX2_DEVICE_NOW_SQL+' - ?)');
 for(const [age,allowed] of [[-1,false],[0,true],[34999,true],[35000,false],[35001,false]]){
  assert.equal((await db.prepare(sql).bind(age).first())?.permitted===1,allowed,'age '+age);
 }
}));

for(const profile of ['light','balanced','performance'])test('v3 '+profile+' persists the exact profile once across an owner setting change',()=>fixture(async({run,db,metadata,args,dispatches})=>{
 Object.assign(metadata,{engine_version:'1.5.50',max2_observed_cpu_guard_contract:'v3',
  local_only_model_digest_contract:'v1',local_compute_profile:profile,max2_structured_plan_contract:'v1'});
 metadata.local_compute_telemetry.cpu_percent=79.9;
 const save=()=>db.prepare('UPDATE computer_devices SET metadata=? WHERE id=?').bind(JSON.stringify(metadata),'pc-1').run();
 await save();
 const operation=await createMax2LocalOperation({...args,modelDigest:'d'.repeat(64)});
 const result=await run({operation});
 assert.equal(result.kind,'MAX2_LOCAL_RESULT_OBSERVED',JSON.stringify(result));
 const row=await db.prepare('SELECT plan_json FROM computer_commands WHERE id=?').bind(result.commandId).first();
 const plan=JSON.parse(row.plan_json);
 assert.equal(plan.steps[0].payload.required_compute_profile,profile);
 metadata.local_compute_profile=profile==='light'?'performance':'light';
 await save();
 assert.equal(evaluateQueuedOptionalComputeClaim({plan,device:{halted:0,metadata}}).ok,false);
 assert.equal((await run({operation})).resultDigest,result.resultDigest,'read historical evidence, never resend');
 plan.steps[0].payload.required_compute_profile=metadata.local_compute_profile;
 await db.prepare('UPDATE computer_commands SET plan_json=? WHERE id=?').bind(JSON.stringify(plan),result.commandId).run();
 assert.equal((await run({operation})).code,'MAX2_LOCAL_OUTCOME_UNKNOWN');
 assert.equal(dispatches(),1);
}));

test('pinned plan failure distinguishes an incomplete output, another failure and an uncertain result',()=>fixture(async({run,db,metadata,args,dispatches})=>{
 const operation=await createMax2LocalOperation({...args,modelDigest:'d'.repeat(64)});
 metadata.local_only_model_digest_contract='v1';
 metadata.engine_version='1.5.45';
 await db.prepare('UPDATE computer_devices SET metadata=? WHERE id=?').bind(JSON.stringify(metadata),'pc-1').run();
 const first=await run({operation});
 assert.equal(first.kind,'MAX2_LOCAL_RESULT_OBSERVED');
 await db.prepare("UPDATE computer_commands SET status='FAILED',error_code='SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE',result_json=NULL WHERE id=?").bind(first.commandId).run();
 const incomplete=await run({operation});
 assert.equal(incomplete.code,'MAX2_LOCAL_PLAN_RESULT_INCOMPLETE');
 assert.equal(incomplete.replayAllowed,false);
 await db.prepare("UPDATE computer_commands SET error_code='OTHER' WHERE id=?").bind(first.commandId).run();
 const failed=await run({operation});
 assert.equal(failed.code,'MAX2_LOCAL_TERMINAL_FAILURE');
 await db.prepare("UPDATE computer_commands SET error_code='SOVEREIGNTY_AI_OWNER_AUTHORITY_CHECK_UNAVAILABLE' WHERE id=?").bind(first.commandId).run();
 for(const observeOnly of [true,false]){
  const unavailable=await run({operation,observeOnly});
  assert.equal(unavailable.code,'MAX2_LOCAL_AUTHORITY_CHECK_UNAVAILABLE');
  assert.equal(unavailable.replayAllowed,false);
  assert.equal(unavailable.cloudFallbackAllowed,false);
  assert.equal(unavailable.activationAuthorized,false);
 }
 assert.equal(dispatches(),1);
 await db.prepare("UPDATE computer_commands SET error_code='SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE',finished_at=NULL WHERE id=?").bind(first.commandId).run();
 assert.equal((await run({operation})).code,'MAX2_LOCAL_OUTCOME_UNKNOWN');
 assert.equal(dispatches(),1);
}));

 test('local operation enforces the UTF-8 context budget across messages before dispatch',()=>fixture(async({args,run,dispatches,db})=>{
 const payload=(n)=>({...inputs,messages:[{role:'system',content:'é'.repeat(500)},{role:'user',content:'é'.repeat(n)}]});
 const exact=payload(700);
 assert.equal(new TextEncoder().encode(exact.messages.map(m=>m.content).join('')).length,2400);
 await createMax2LocalOperation({...args,inputs:exact});
 const oversized=payload(701);
 await assert.rejects(createMax2LocalOperation({...args,inputs:oversized}),/MAX2_LOCAL_OPERATION_INVALID/);
 const result=await run({inputs:oversized});
 assert.equal(result.kind,'WAIT');
 assert.equal(result.replayAllowed,false);
 assert.equal(dispatches(),0);
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n,0);
}));


test('CPU recovery rejects incomplete evidence without touching storage',async()=>{
 const {inspectCpuPlanAbort}=await import('../../src/evolution/max2-plan-cpu.js');
 const valid={now:1,job:{result_json:{}},record:{},op:{},payload:{},row:{plan_json:'{}'}};
 for(const key of ['job','record','op','payload','row']){
  assert.equal(await inspectCpuPlanAbort({...valid,[key]:null}),null,key);
 }
 for(const plan_json of [null,undefined,42,{}]){
  assert.equal(await inspectCpuPlanAbort({...valid,row:{plan_json}}),null);
 }
});


test('French autonomy goals locate relevant English source paths',async()=>{
 const {rankGoalPaths}=await import('../../src/evolution/autonomy-implementation-planner.js');
 const paths=['src/work/work-dag.js','src/evolution/passive-state-recovery.js','src/evolution/autonomy-implementation-planner.js','src/evolution/max2-incident-learning.js','src/dev/unrelated.js'];
 for(const [goal,path] of [['décomposition','src/work/work-dag.js'],['récupération','src/evolution/passive-state-recovery.js'],['planification','src/evolution/autonomy-implementation-planner.js'],['apprentissage','src/evolution/max2-incident-learning.js']]){
  assert.equal(rankGoalPaths(goal,paths,1)[0],path,goal);
 }
});

test('pinned implementation in progress cannot be replaced by a different model or digest',()=>fixture(async({run,db,metadata,args,dispatches,repository})=>{
 metadata.local_only_model_digest_contract='v1';
 await db.prepare('UPDATE computer_devices SET metadata=? WHERE id=?').bind(JSON.stringify(metadata),'pc-1').run();
 const pinned=await createMax2LocalOperation({...args,nodeId:'max2-implement-1',phase:'IMPLEMENT',modelDigest:'d'.repeat(64)});
 const result=await run({operation:pinned});
 assert.equal(result.kind,'MAX2_LOCAL_RESULT_OBSERVED',JSON.stringify(result));
 const row=await db.prepare('SELECT result_json,finished_at FROM computer_commands WHERE id=?').bind(result.commandId).first();
 await db.prepare("UPDATE computer_commands SET status='RUNNING',finished_at=NULL,result_json=NULL WHERE id=?").bind(result.commandId).run();
 const before=await repository.get(args.jobId);
 assert.equal((await run({operation:pinned})).code,'MAX2_LOCAL_COMMAND_IN_PROGRESS');
 for(const patch of [{model:'qwen2.5-coder:1.5b'},{modelDigest:'e'.repeat(64)}]){
  const replacement=await createMax2LocalOperation({...args,nodeId:pinned.nodeId,phase:'IMPLEMENT',modelDigest:pinned.modelDigest,...patch});
  const blocked=await run({operation:replacement});
  assert.equal(blocked.code,'MAX2_LOCAL_RECEIPT_MISMATCH');
  assert.equal(blocked.replayAllowed,false);
  assert.equal(blocked.cloudFallbackAllowed,false);
 }
 assert.deepEqual(await repository.get(args.jobId),before);
 await db.prepare("UPDATE computer_commands SET status='SUCCEEDED',finished_at=?,result_json=? WHERE id=?").bind(row.finished_at,row.result_json,result.commandId).run();
 const resumed=await run({operation:pinned});
 assert.equal(resumed.resultDigest,result.resultDigest);
 assert.equal(resumed.modelDigest,pinned.modelDigest);
 assert.equal(dispatches(),1);
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n,1);
}));

test('verified local receipt exposes only normalized inference metrics',()=>fixture(async({run,db,dispatches})=>{
 const initial=await run();assert.equal(initial.kind,'MAX2_LOCAL_RESULT_OBSERVED');
 assert.equal(initial.performance.prompt_token_evidence,'OLLAMA_POST_INFERENCE_EVAL_COUNT');
 const row=await db.prepare('SELECT result_json FROM computer_commands WHERE id=?').bind(initial.commandId).first();
 const value=JSON.parse(row.result_json);
 value.outputs[0].inference_metrics={evaluated_prompt_tokens:100,prompt_eval_duration_ns:1000,prompt_token_evidence:'OLLAMA_POST_INFERENCE_EVAL_COUNT',output_tokens:24,eval_duration_ns:1200000000,tokens_per_second:20,gpu_evidence:'OLLAMA_VRAM_RESIDENCY_REPORTED',gpu_vram_bytes:2147483648};
 const update=()=>db.prepare('UPDATE computer_commands SET result_json=? WHERE id=?').bind(JSON.stringify(value),initial.commandId).run();
 await update();
 const observed=await run();assert.equal(observed.kind,'MAX2_LOCAL_RESULT_OBSERVED');
 assert.deepEqual(observed.performance,value.outputs[0].inference_metrics);
 value.outputs[0].inference_metrics.gpu_vram_bytes=-1;
 await update();
 const invalid=await run();assert.equal(invalid.performance.gpu_evidence,'UNVERIFIED');
 assert.equal(invalid.performance.gpu_vram_bytes,null);
 value.outputs[0].ollama_cloud_disabled=false;
 await update();
 const blocked=await run();assert.equal(blocked.code,'MAX2_LOCAL_RESULT_UNVERIFIED');
 assert.equal(blocked.performance,undefined);
 assert.equal(dispatches(),1);
}));
