import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from '../helpers/sqlite-d1.mjs';
import {ensureCompanionSovereigntyTables} from '../../src/portability/companion-sovereignty-executor.js';
import {planSha256} from '../../src/portability/atomic-dispatch.mjs';
import {createPeriodicCompanionReceiptStore} from '../../src/portability/periodic-companion-receipt-store.js';
import {assertPermissionGrant} from '../../src/security/permission-broker.js';
import {AUTONOMY_RUNTIME_LEASE_KEY} from '../../src/evolution/autonomy-runtime-lease.js';
import {makeMax2OneClickIntent,readMax2OneClickPolicy} from '../../src/evolution/max2-one-click-policy.js';
import {runAutonomyRuntimeTick} from '../../src/evolution/autonomy-runtime-core.js';
import {expectedDrainProbe,localDrainKey,isolateDrainedInference} from '../../src/evolution/max2-inference-drain.js';

const slot='companion-ai-prevalidation:remote-receipt';
const messages=[{role:'user',content:'private prompt'}];
async function setup(t,change=()=>{}){
 const db=sqliteD1({maintenanceFence:true});
 t.after(()=>db.close());
 const run=(sql,...args)=>db.prepare(sql).bind(...args).run();
 const now=Date.now(),deadline=now-3600000,leaseOwner='lease-1';
 const grant=crypto.randomUUID();
 const models=[{model:'local1',modelDigest:'d'.repeat(64)},{model:'local2',modelDigest:'e'.repeat(64)}];
 const env={DB:db,MEL_DEPLOYED_GIT_SHA:'a'.repeat(40),MEL_AUTONOMY_ENGINE:'MAX2_ONLY',
  MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true',
  MELITURGOS_USER:'owner',MELITURGOS_PASSWORD:'fixture',
  MEL_MAX2_ONE_CLICK_LOCAL_MODELS:JSON.stringify({deviceId:'pc',models})};
 const policy=readMax2OneClickPolicy(env);
 const control={paused:false,max_autonomy:true,owner_stopped:false,launch_approved_sha:env.MEL_DEPLOYED_GIT_SHA,
  owner_control_version:now-6000,launch_gate_digest:'f'.repeat(64)};
 control.max2_one_click_intent=makeMax2OneClickIntent(policy,control,now-6000);
 assert.ok(control.max2_one_click_intent);
 const r={command_id:'old',device_id:'pc',prepared_at:deadline-110000,deadline_at:deadline,action:'sovereignty.ai.invoke'};
 const state={schema:'mel.ai.remote-receipt/v1',status:'PREPARED',dispatch_phase:'DISPATCHING',
  source_sha:'b'.repeat(40),dispatch_attempt_id:'first',session_id:'session',receipt:r};
 const payload={messages,max_tokens:256,temperature:0,model:'local1',model_digest:models[0].modelDigest,local_only:true,
  required_compute_profile:'light',owner_inference_deadline_ms:deadline};
 const plan={schema:'mel.sovereignty.local-command/v1',internal_executor:true,owner_authorized:true,steps:[{action:r.action,payload}]};
 const proof={schema:'mel.devices.pc-control.v1',owner_authorized:true,permission_owner_id:'owner',permission_grant_id:grant,
  steps:[{action:'system.exec',payload:{command:expectedDrainProbe(deadline),timeout_ms:20000,require_local_powershell_permission:true,require_success_exit:true}}]};
 const output={action:'system.exec',exit_code:0,stdout:'MEL_DRAIN_V1 NO_PRIOR_OLLAMA '+(now-19000)+'\r\n'};
 const metadata={remote_access_enabled:true,local_compute_enabled:true,local_compute_profile:'light',
  command_queue_diag:{state:'idle',received_at:now-1000}};
 change({plan,state,control,metadata,proof,output,now});
 state.plan_sha256=await planSha256(JSON.stringify(plan));
 await ensureCompanionSovereigntyTables(db);
 await assertPermissionGrant(env,{owner:'owner',scope:'companion:powershell',resource:'pc',deviceId:'pc'});
 await run("INSERT INTO permission_grants VALUES(?,'owner','companion:powershell','pc','pc','ACTIVE','owner',?,?,NULL,'k','h')",grant,now-90000,now+60000);
 await run("CREATE TABLE computer_powershell_requests(owner_id TEXT,request_key TEXT,device_id TEXT,command_id TEXT)");
 await run("INSERT INTO computer_powershell_requests VALUES('owner',?,'pc','proof')",await localDrainKey(r));
 await run("INSERT INTO dev_bridge_state VALUES('mel-autonomy-control',?,'MAX_AUTONOMY',?)",now-6000,JSON.stringify(control));
 await run("INSERT INTO dev_bridge_state VALUES(?,?,?,?)",AUTONOMY_RUNTIME_LEASE_KEY,now+60000,'LEASED:'+leaseOwner,JSON.stringify({kind:'AUTONOMY_RUNTIME_LEASE',expires_at:now+60000}));
 await run("INSERT INTO computer_devices VALUES('pc','hash','test','windows','[]','[\"powershell\"]',0,1,?,?)",now-1000,JSON.stringify(metadata));
 await run("INSERT INTO computer_commands VALUES('old','pc','session',?,'RUNNING',?,?,NULL,NULL,NULL)",JSON.stringify(plan),r.prepared_at,r.prepared_at+2000);
 await run("INSERT INTO computer_commands VALUES('proof','pc','other',?,'SUCCEEDED',?,?,?,?,NULL)",JSON.stringify(proof),now-24000,now-21000,now-18000,JSON.stringify({outputs:[output]}));
 await run('CREATE TABLE mel_sovereignty_runtime_state(id TEXT PRIMARY KEY,state_json TEXT NOT NULL,updated_at INTEGER NOT NULL)');
 await run('INSERT INTO mel_sovereignty_runtime_state VALUES(?,?,?)',slot,JSON.stringify(state),deadline-110000);
 const current=()=>db.prepare('SELECT state_json FROM mel_sovereignty_runtime_state WHERE id=?').bind(slot).first();
 return {db,env,leaseOwner,run,current,original:JSON.stringify(state)};
}

test('authorized heartbeat isolates exactly once without completion, replay, or any new command',async t=>{
 const f=await setup(t);
 const tick=await runAutonomyRuntimeTick(f.env,{maxAutonomy:true,runtimeLeaseOwner:f.leaseOwner});
 assert.equal(tick.status,'MAX2_LOCAL_INFERENCE_ISOLATED');
 assert.equal(tick.advanced,false);assert.equal(tick.max2.replayAllowed,false);
 assert.equal(await f.current(),null);
 const archive=JSON.parse((await f.db.prepare('SELECT state_json FROM mel_sovereignty_runtime_state').first()).state_json);
 assert.equal(archive.outcome,'UNKNOWN');assert.equal(archive.replay_safe,false);
 assert.equal(JSON.stringify(archive.original),f.original);
 assert.doesNotMatch(JSON.stringify(archive),/private prompt|system.exec|Get-CimInstance/);
 const store=createPeriodicCompanionReceiptStore(f.db,'ai');
 assert.equal(await store.checkMax2Slot(messages),'MAX2_LOCAL_INFERENCE_REPLAY_BLOCKED');
 assert.equal(await store.checkMax2Slot([{role:'user',content:'different'}]),null);
 assert.equal(await f.db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first('n'),2);
 assert.equal(await f.db.prepare("SELECT status FROM computer_commands WHERE id='old'").first('status'),'RUNNING');
});

test('32 concurrent observations archive a single claim',async t=>{
 const f=await setup(t);
 const results=await Promise.all(Array.from({length:32},()=>isolateDrainedInference(f)));
 assert.equal(results.filter(Boolean).length,1);
});

for(const [name,change] of [
 ['owner stop',({control})=>{control.owner_stopped=true;}],
 ['same release',({state})=>{state.source_sha='a'.repeat(40);}],
 ['different model',({plan})=>{plan.steps[0].payload.model='other';}],
 ['extra operation',({plan})=>{plan.steps.push({action:'system.exec'});}],
 ['not local',({plan})=>{plan.steps[0].payload.local_only=false;}],
 ['clock mismatch',({output})=>{output.stdout='MEL_DRAIN_V1 REBOOTED 1000000000000';}],
 ['stale heartbeat',({metadata})=>{metadata.command_queue_diag.received_at-=30000;}],
 ['unflushed journal',({metadata})=>{metadata.command_queue_diag.state='receipt_pending';}],
 ['different probe',({proof})=>{proof.steps[0].payload.command='echo ok';}],
 ['inconclusive probe',({output})=>{output.stdout=output.stdout.replace('NO_PRIOR_OLLAMA','NO_LOADED_MODELS');}],
 ['failed probe',({output})=>{output.exit_code=1;}],
 ['fake stdout',({output})=>{output.stdout+='warning';}],
 ['changed deadline',({state})=>{state.receipt.deadline_at+=1;}],
 ['unbound plan',({state})=>{delete state.session_id;}],
]){
 test('preserve the old slot on '+name,async t=>{
  const f=await setup(t,change);
  assert.equal(await isolateDrainedInference(f),false);
  assert.equal((await f.current()).state_json,f.original);
 });
}

for(const [name,sql] of [
 ['late result',"UPDATE computer_commands SET status='FAILED',finished_at=1 WHERE id='old'"],
 ['local permission removed',"UPDATE computer_devices SET allowed_apps='[]'"],
 ['authority revoked',"UPDATE dev_bridge_state SET status='PAUSED' WHERE bridge_id='mel-autonomy-control'"],
 ['lease lost',"UPDATE dev_bridge_state SET status='LEASED:other' WHERE status LIKE 'LEASED:%'"],
 ['halt',"UPDATE computer_devices SET halted=1"],
 ['grant revoked',"UPDATE permission_grants SET status='REVOKED'"],
 ['proof changed',"UPDATE computer_commands SET result_json='{}' WHERE id='proof'"],
 ['maintenance',"INSERT INTO dev_bridge_state VALUES('mel-global-maintenance-fence',1,'PAUSED','{}')"],
 ['new journal pending',`UPDATE computer_devices SET metadata=json_set(metadata,'$.command_queue_diag.state','journal_delivery_failed')`]
]){
 test('atomic isolation refuses a race with '+name,async t=>{
  const f=await setup(t);
  const original=f.db.prepare.bind(f.db);
  let raced=false;
  f.db.prepare=query=>{
   if(query.startsWith('UPDATE mel_sovereignty_runtime_state SET id=')){
    original(sql).runSync();raced=true;
   }
   return original(query);
  };
  assert.equal(await isolateDrainedInference(f),false);
  assert.ok(raced);
  assert.equal((await f.current()).state_json,f.original);
 });
}

test('the atomic reservation blocks an identical prompt while a distinct request can be admitted',async t=>{
 const f=await setup(t,({metadata,now})=>Object.assign(metadata,{
  engine_version:'1.5.49',engine_heartbeat_at:now,local_only_ollama_contract:'v1',
  local_only_model_digest_contract:'v1',max2_observed_cpu_guard_contract:'v2',
  local_compute_telemetry:{observed_at:now,cpu_percent:15,free_ram_mb:8192,on_battery:false,user_busy:false,gpu_available:false,active_jobs:0}}));
 assert.equal(await isolateDrainedInference(f),true);
 const store=createPeriodicCompanionReceiptStore(f.db,'ai');
 let sent=0;
 const batch=f.db.batch.bind(f.db);
 f.db.batch=async statements=>{
  const result=await batch(statements);
  sent++;
  await f.run("UPDATE computer_commands SET status='FAILED',error_code='FIXTURE_TERMINAL_FAILURE',finished_at=? WHERE status='PENDING'",Date.now());
  return result;
 };
 const execute=store.createExecutor(f.env,{sourceSha:f.env.MEL_DEPLOYED_GIT_SHA,deviceId:'pc',timeoutMs:1000});
 const request=input=>execute({capability:'sovereignty.ai',action:'invoke',payload:{
  model:'local2',model_digest:'e'.repeat(64),local_only:true,required_compute_profile:'light',
  messages:input,max_tokens:200,temperature:0}});
 const denied=await request(messages);
 assert.equal(denied.code,'COMPANION_RECEIPT_SLOT_BUSY');
 assert.equal(sent,0);
 const fresh=await request([{role:'user',content:'other objective'}]);
 assert.equal(sent,1,JSON.stringify(fresh));
 assert.equal(fresh.ok,false);
 assert.equal(JSON.parse((await f.current()).state_json).diagnosis.outcome,'FAILED');
 assert.equal(await store.checkMax2Slot(messages),'MAX2_LOCAL_INFERENCE_REPLAY_BLOCKED');
 assert.equal((await request(messages)).code,'COMPANION_RECEIPT_SLOT_BUSY');
 assert.equal(sent,1);
});

test('the learning engine loads the distinction between local drain and execution outcome once',async()=>{
 const {BOOTSTRAP_CORRECTIONS}=await import('../../src/learning/bootstrap-corrections.js');
 const rows=BOOTSTRAP_CORRECTIONS.filter(x=>x.id==='codex-max2-isolation-inference-20261220');
 assert.equal(rows.length,1);
 assert.equal(rows[0].validated,true);
 assert.match(rows[0].after,/résultat inconnu.*interdire le rejeu/);
});
