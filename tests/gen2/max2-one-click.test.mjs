import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeMax2OneClickPolicy,readMax2OneClickPolicy,makeMax2OneClickIntent,max2OneClickIntentMatches,normalizeMax2OneClickIntent} from '../../src/evolution/max2-one-click-policy.js';
import {consumeMax2OneClickIntent} from '../../src/evolution/max2-one-click-consumer.js';
import {readMax2OwnerCutover,refreshExpiredMax2OwnerCutover} from '../../src/evolution/max2-owner-cutover.js';
import {AUTONOMY_RUNTIME_LEASE_KEY} from '../../src/evolution/autonomy-runtime-lease.js';
import {MAINTENANCE_FENCE_ID} from '../../src/maintenance/maintenance-gate.js';
import {sqliteD1} from '../helpers/sqlite-d1.mjs';
const sha='a'.repeat(40),candidate='b'.repeat(40),digest='c'.repeat(64);
import {LOCAL_PC_MODEL,LOCAL_PC_CODER_MODEL} from '../../src/models/local-pc-model.js';
const models=[{model:LOCAL_PC_MODEL,modelDigest:'d'.repeat(64)},{model:LOCAL_PC_CODER_MODEL,modelDigest:'e'.repeat(64)}];
const envFor=(overrides={})=>({MEL_AUTONOMY_ENGINE:'MAX2_ONLY',MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true',
 MEL_DEPLOYED_GIT_SHA:sha,MEL_MAX2_ONE_CLICK_LOCAL_MODELS:JSON.stringify({deviceId:'pc',models}),...overrides});
const owner=now=>({paused:false,max_autonomy:true,owner_control_version:now,updated_at:now,
 launch_approved_sha:sha,launch_gate_digest:digest,status:'MAX_AUTONOMY',source:'owner-ui-launch-gate'});
test('one click policy pins distinct local manifests and cannot enable publication or remote models',()=>{
 const p=readMax2OneClickPolicy(envFor());assert.ok(p);
 assert.equal(p.executionPolicy,'LOCAL_ONLY');assert.equal(p.localPublication,false);
 assert.equal(p.modelSpecs[0].outputLimit,256);assert.deepEqual(p.implementationSpec,p.modelSpecs[1]);
 for(const x of [{MEL_AUTONOMY_ENGINE:'MAX1'},{MEL_MAX2_LOCAL_RUNTIME_ENABLED:'false'},
  {MEL_MAX2_ONE_CLICK_LOCAL_MODELS:'{}'},{MEL_MAX2_ONE_CLICK_LOCAL_MODELS:JSON.stringify({deviceId:'pc',models:[models[0],models[0]]})},
  {MEL_MAX2_ONE_CLICK_LOCAL_MODELS:JSON.stringify({deviceId:'pc',models:[models[0],{...models[1],model:'cloud:latest'}]})}])
   assert.equal(readMax2OneClickPolicy(envFor(x)),null);
});
test('one-click implementation must be the exact configured second local model',()=>{
 const p=readMax2OneClickPolicy(envFor());assert.ok(p);
 assert.deepEqual(normalizeMax2OneClickPolicy(p),p);
 const now=Date.now(),control=owner(now),intent=makeMax2OneClickIntent(p,control,now);
 for(const implementationSpec of [p.modelSpecs[0],{...p.implementationSpec,model:'other-local:1b'},
  {...p.implementationSpec,modelDigest:'f'.repeat(64)}, {...p.implementationSpec,model:p.implementationSpec.model.toUpperCase()}]){
  const policy={...p,implementationSpec};
  assert.equal(normalizeMax2OneClickPolicy(policy),null);
  assert.equal(makeMax2OneClickIntent(policy,control,now),null);
  assert.equal(normalizeMax2OneClickIntent({...intent,policy}),null);
  assert.equal(max2OneClickIntentMatches({...intent,policy},control,p,now),false);
 }
});
test('pending delegation is bounded by exact owner control, SHA, gate, policy and 24 hours',()=>{
 const now=Date.now(),c=owner(now),p=readMax2OneClickPolicy(envFor()),i=makeMax2OneClickIntent(p,c,now);
 assert.ok(normalizeMax2OneClickIntent(i));assert.ok(max2OneClickIntentMatches(i,c,p,now));
 for(const patch of [{paused:true},{owner_stopped:true},{owner_control_version:now+1},{launch_approved_sha:candidate},
  {launch_gate_digest:'f'.repeat(64)},{repair:{}},{max2_cutover:{}},{max2_release_reauthorization_required:true}])
   assert.equal(max2OneClickIntentMatches(i,{...c,...patch},p,now),false);
 assert.equal(max2OneClickIntentMatches(i,c,p,i.expiresAt),false);
 assert.equal(max2OneClickIntentMatches(i,c,{...p,localPublication:true},now),false);
});
async function fixture({cpu=10,ram=8192,teacher=true,lease='lease-1',stop=false,engineVersion='1.5.45',cpuGuard='v1',adaptive=false}={}){
 const now=Date.now()-50,db=sqliteD1({maintenanceFence:true});
 await db.prepare('CREATE TABLE dev_jobs (id TEXT PRIMARY KEY,status TEXT,requested_by TEXT,updated_at INTEGER,plan_json TEXT,result_json TEXT,optional_context TEXT,goal TEXT)').run();
 await db.prepare('CREATE TABLE computer_devices(id TEXT PRIMARY KEY,platform TEXT,halted INTEGER,last_seen_at INTEGER,metadata TEXT)').run();
 const env=envFor({DB:db,...(adaptive?{MEL_MAX2_ONE_CLICK_LOCAL_MODELS:JSON.stringify({deviceId:'pc',models,adaptiveImplementation:true})}:{})}),control=owner(now),policy=readMax2OneClickPolicy(env);
 control.max2_one_click_intent=makeMax2OneClickIntent(policy,control,now);
 if(stop){control.paused=true;control.owner_stopped=true;}
 const bridge={status:teacher?'ANSWERED':'WAITING_TEACHER',request:{type:'MEL_TEACHER_REVIEW_REQUEST',request_id:'teacher-1',
  target_sha:candidate,candidate:{branch:'candidate/mel-clean-autonomy',sha:candidate},provenance:{job_id:'job-1'},
  spec:{execution_policy:'LOCAL_ONLY',code_generation_allowed:false},council:{status:'DEGRADED',development_allowed:false}},
  evidence:{execution_policy:'LOCAL_ONLY',candidate_sha:candidate},
  review:{request_id:'teacher-1',target_sha:candidate,verdict:'APPROVE_PLAN',development_allowed:true}};
 const job={id:'job-1',goal:'Exercise claim CAS',status:'TEACHER_APPROVED',requested_by:'mel-autonomy',updated_at:now,
  plan_json:{max2_execution_policy:'LOCAL_ONLY',preflight:{execution_policy:'LOCAL_ONLY',provider_invocation_attempted:false,
   cloud_fallback_allowed:false,council:{degraded:true,development_allowed:false}}},result_json:{teacher_bridge:bridge}};
 const insert=async(id,status,lastSeen,meta)=>db.prepare('INSERT INTO dev_bridge_state VALUES(?,?,?,?)').bind(id,lastSeen,status,JSON.stringify(meta)).run();
 await insert('mel-autonomy-control',control.status,now,control);
 await insert(AUTONOMY_RUNTIME_LEASE_KEY,'LEASED:'+lease,now+60000,{kind:'AUTONOMY_RUNTIME_LEASE',expires_at:now+60000});
 await insert(MAINTENANCE_FENCE_ID,'CLEAR',now,{});
 await db.prepare('INSERT INTO dev_jobs VALUES(?,?,?,?,?,?,NULL,?)').bind(job.id,job.status,job.requested_by,now,JSON.stringify(job.plan_json),JSON.stringify(job.result_json),job.goal).run();
 const metadata={remote_access_enabled:true,local_compute_enabled:true,local_compute_profile:'light',
  local_only_ollama_contract:'v1',local_only_model_digest_contract:'v1',engine_version:engineVersion,
  max2_observed_cpu_guard_contract:cpuGuard,engine_heartbeat_at:now,
  local_compute_telemetry:{observed_at:now,cpu_percent:cpu,free_ram_mb:ram,on_battery:false,user_busy:false,gpu_available:false,active_jobs:0}};
 await db.prepare('INSERT INTO computer_devices VALUES(?,?,?,?,?)').bind('pc','windows',0,now,JSON.stringify(metadata)).run();
 const snapshot=async()=>JSON.parse((await db.prepare('SELECT metadata_json FROM dev_bridge_state WHERE bridge_id=?').bind('mel-autonomy-control').first()).metadata_json);
 const run=()=>consumeMax2OneClickIntent({env,job,runtimeLeaseOwner:'lease-1'});
 return {db,env,job,control,snapshot,run};
}
test('real SQLite CAS consumes one explicit delegation into an exact local grant, once only',async()=>{
 const f=await fixture();try{
  const result=await f.run();assert.equal(result.ok,true,JSON.stringify(result));
  const next=await f.snapshot();assert.equal(next.max2_one_click_intent,undefined);
  assert.equal(next.max2_cutover.localPublication,false);assert.equal(next.max2_cutover.executionPolicy,'LOCAL_ONLY');
  assert.equal(next.max2_cutover.ownerControlVersion,f.control.owner_control_version);
  assert.equal(next.max2_one_click_review.teacherRequestId,'teacher-1');
  const auth=await readMax2OwnerCutover(f.db,f.job);assert.equal(auth.allowed,true,JSON.stringify(auth));
  assert.equal((await f.run()).ok,false);assert.deepEqual(await f.snapshot(),next);
 }finally{f.db.close();}
});
test('CPU, RAM, Teacher, STOP and lease blockers leave the stored delegation unchanged',async()=>{
 for(const opts of [{cpu:15},{ram:1024},{teacher:false},{lease:'other'},{stop:true}]){
  const f=await fixture(opts);try{const before=await f.snapshot();assert.equal((await f.run()).ok,false,JSON.stringify(opts));
   assert.deepEqual(await f.snapshot(),before);}finally{f.db.close();}
 }
});
test('canonical mission revision mismatch cannot consume the delegation',async()=>{
 const f=await fixture();try{await f.db.prepare('UPDATE dev_jobs SET updated_at=updated_at+1').run();
  const before=await f.snapshot();assert.equal((await f.run()).ok,false);assert.deepEqual(await f.snapshot(),before);
 }finally{f.db.close();}
});

// Cross-PR regression: the one-click CAS must use the actual advertised
// Companion engine contract, not restore the retired global 15% threshold.
test('one-click grants use Companion v2 resource boundaries while preserving legacy and STOP fences',async()=>{
 for(const opts of [
  {cpu:15,engineVersion:'1.5.46',cpuGuard:'v2',allowed:true},
  {cpu:69,engineVersion:'1.5.46',cpuGuard:'v2',allowed:true},
  {cpu:70,engineVersion:'1.5.46',cpuGuard:'v2',allowed:false},
  {cpu:15,engineVersion:'1.5.46',cpuGuard:'v1',allowed:false},
  {cpu:10,engineVersion:'1.5.45',cpuGuard:'v2',allowed:false},
  {cpu:20,engineVersion:'1.5.46',cpuGuard:'v2',stop:true,allowed:false},
  {cpu:20,engineVersion:'1.5.46',cpuGuard:'v2',ram:1024,allowed:false},
 ]){
  const f=await fixture(opts);try{
   const before=await f.snapshot(),result=await f.run(),after=await f.snapshot();
   assert.equal(result.ok,opts.allowed,JSON.stringify({opts,result}));
   if(opts.allowed){
    assert.equal(after.max2_one_click_intent,undefined);
    assert.equal(after.max2_cutover.executionPolicy,'LOCAL_ONLY');
    assert.equal(after.max2_cutover.localPublication,false);
    assert.equal((await f.run()).ok,false);
    assert.deepEqual(await f.snapshot(),after);
   }else assert.deepEqual(after,before);
  }finally{f.db.close();}
 }
});

test('expired one-click renewal rechecks the owner, lease, maintenance and mission revision at write time',async()=>{
 for(const race of ['none','lease','maintenance','job','stop']){
  const f=await fixture();try{
   assert.ok((await f.run()).ok);
   const saved=await f.snapshot(), g=saved.max2_cutover, now=Date.now();
   g.approvedAt=now-120*60000;g.expiresAt=now;
   const store=c=>f.db.prepare('UPDATE dev_bridge_state SET metadata_json=? WHERE bridge_id=?').bind(JSON.stringify(c),'mel-autonomy-control').run();
   await store(saved);
   const db={prepare(sql){
    if(!sql.startsWith('UPDATE'))return f.db.prepare(sql);
    return {bind(...args){return {async run(){
     if(race==='lease')await f.db.prepare('UPDATE dev_bridge_state SET status=? WHERE bridge_id=?').bind('LEASED:other',AUTONOMY_RUNTIME_LEASE_KEY).run();
     if(race==='maintenance')await f.db.prepare('UPDATE dev_bridge_state SET status=? WHERE bridge_id=?').bind('PAUSED',MAINTENANCE_FENCE_ID).run();
     if(race==='job')await f.db.prepare('UPDATE dev_jobs SET updated_at=updated_at+1 WHERE id=?').bind(f.job.id).run();
     if(race==='stop')await store({...saved,owner_stopped:true});
     return f.db.prepare(sql).bind(...args).run();
    }}}};
   }};
   const result=await refreshExpiredMax2OwnerCutover(db,f.job,{now,workerSha:sha,policy:readMax2OneClickPolicy(f.env),leaseOwner:'lease-1',deviceId:'pc'});
   assert.equal(result.ok,race==='none',race+' '+JSON.stringify(result));
   const after=await f.snapshot();
   if(race==='none')assert.deepEqual(after.max2_cutover,{...g,approvedAt:now,expiresAt:now+120*60000});
   else assert.deepEqual(after,race==='stop'?{...saved,owner_stopped:true}:saved);
  }finally{f.db.close();}
 }
});

test('production one-click policy requires the private device binding and never accepts a replacement from request input',async()=>{
 const {readFile}=await import('node:fs/promises');
 const {vars:production}=JSON.parse(await readFile(new URL('../../wrangler.jsonc',import.meta.url),'utf8'));
 assert.equal(production.MEL_AUTONOMY_ENGINE,'MAX3_ONLY');
 assert.equal(readMax2OneClickPolicy(production),null);
 assert.equal(readMax2OneClickPolicy({...production,MEL_MAX2_ONE_CLICK_DEVICE_ID:'pc-test-1'}),null);
 // Exercise the historical binding independently of the production selector.
 const vars={...production,MEL_AUTONOMY_ENGINE:'MAX2_ONLY'};
 const manifest=JSON.parse(vars.MEL_MAX2_ONE_CLICK_LOCAL_MODELS);
 const name='MEL_MAX2_ONE_CLICK_DEVICE_ID';
 assert.equal(Object.hasOwn(manifest,'deviceId'),false);
 assert.equal(manifest.deviceBinding,name);
 assert.equal(readMax2OneClickPolicy(vars),null);
 const policy=readMax2OneClickPolicy({...vars,[name]:'pc-test-1'});
 assert.equal(policy.implementationSpec.deviceId,'pc-test-1');
 assert.equal(policy.executionPolicy,'LOCAL_ONLY');
 assert.equal(policy.localPublication,false);
 for(const [i,m] of policy.modelSpecs.entries()){
  assert.equal(m.deviceId,'pc-test-1');
  assert.equal(m.model,manifest.models[i].model);
  assert.equal(m.modelDigest,manifest.models[i].modelDigest);
 }
 for(const device of [null,'','pc new','pc\n','../pc',true,'x'.repeat(181)]) {
  assert.equal(readMax2OneClickPolicy({...vars,[name]:device}),null);
 }
 for(const patch of [{deviceBinding:'OTHER'},{deviceBinding:null},{deviceId:'pc-old'}]){
  const mixed={...vars,[name]:'pc-test-1',OTHER:'pc-untrusted',MEL_MAX2_ONE_CLICK_LOCAL_MODELS:JSON.stringify({...manifest,...patch})};
  assert.equal(readMax2OneClickPolicy(mixed),null);
 }
 // Older explicit policies stay pinned. The private binding is not a generic override.
 assert.equal(readMax2OneClickPolicy(envFor({[name]:'pc-new'})).implementationSpec.deviceId,'pc');
});

test('a new device requires new owner consent and never inherits an old delegation',async t=>{
 const {readMax2LocalReleasePreflight}=await import('../../src/evolution/max2-local-only-policy.js');
 const f=await fixture();t.after(()=>f.db.close());
 const original=await f.snapshot();
 const privateEnv=envFor({DB:f.db,MEL_MAX2_ONE_CLICK_LOCAL_MODELS:JSON.stringify({deviceBinding:'MEL_MAX2_ONE_CLICK_DEVICE_ID',models})});
 const config=device=>({...privateEnv,MEL_MAX2_ONE_CLICK_DEVICE_ID:device});
 const old=await readMax2LocalReleasePreflight(config('previous'));
 assert.equal(old.local_readiness,'WAIT');assert.equal(old.reason,'MAX2_REVIEW_DEVICE_CHANGED');
 assert.equal(old.activation_authorized,false);assert.equal(old.provider_invocation_attempted,false);
 assert.ok(!JSON.stringify(old).includes('previous'));
 const blank=await readMax2LocalReleasePreflight(privateEnv);
 assert.equal(blank.local_readiness,'WAIT');assert.equal(blank.reason,'MAX2_ONE_CLICK_POLICY_UNAVAILABLE');
 const current=await readMax2LocalReleasePreflight(config('pc'));
 assert.equal(current.local_readiness,'READY');assert.equal(current.activation_authorized,false);
 const now=Date.now(),ownerRecord=owner(now);
 const retired=makeMax2OneClickIntent(readMax2OneClickPolicy(config('previous')),ownerRecord,now);
 assert.equal(max2OneClickIntentMatches(retired,ownerRecord,readMax2OneClickPolicy(config('pc')),now),false);
 Object.assign(f.env,config('previous'));
 assert.equal((await f.run()).ok,false);assert.deepEqual(await f.snapshot(),original);
});

test('prior device goes offline between consent and execution without authorizing a new one',async t=>{
 const f=await fixture();t.after(()=>f.db.close());
 const before=await f.snapshot();
 Object.assign(f.env,{MEL_MAX2_ONE_CLICK_LOCAL_MODELS:JSON.stringify({deviceBinding:'MEL_MAX2_ONE_CLICK_DEVICE_ID',models}),
   MEL_MAX2_ONE_CLICK_DEVICE_ID:'pc'});
 await f.db.prepare("UPDATE computer_devices SET id='replacement' WHERE id='pc'").run();
 assert.equal((await f.run()).code,'MAX2_REVIEW_DEVICE_CHANGED');
 assert.deepEqual(await f.snapshot(),before);
 f.env.MEL_MAX2_ONE_CLICK_DEVICE_ID='replacement';
 assert.equal((await f.run()).code,'MAX2_ONE_CLICK_INTENT_REQUIRED');
 assert.deepEqual(await f.snapshot(),before);
});

test('completed work frees the next local mission once, a pending execution retains its receipt',async t=>{
 const {advanceCompletedLocalMission}=await import('../../src/evolution/max2-continuity.js');
 const {readAutonomyControl}=await import('../../src/evolution/autonomy-control.js');
 const f=await fixture(); t.after(()=>f.db.close());
 assert.equal((await f.run()).ok,true);
 f.env.MEL_MAX2_LOCAL_TEACHER_ENABLED='true';
 const control=await readAutonomyControl(f.db);
 const release=owner=>advanceCompletedLocalMission({env:f.env,control,owner});
 assert.ok((await release('lease-1')).max2_cutover);
 await f.db.prepare('UPDATE dev_jobs SET status=? WHERE id=?').bind('COMPLETED',f.job.id).run();
 assert.ok((await release('wrong')).max2_cutover);
 const all=await Promise.all(Array.from({length:8},()=>release('lease-1')));
 const after=await readAutonomyControl(f.db);
 assert.ok(all.every(x=>x.updated_at===after.updated_at));
 assert.equal(after.max2_cutover,undefined);
 assert.equal(after.max2_one_click_review,undefined);
 assert.equal(after.max2_one_click_intent.workerSha,sha);
 assert.equal(after.owner_control_version,control.owner_control_version);
 assert.equal((await f.db.prepare('SELECT count(*) n FROM dev_jobs').first()).n,1);
});

 test('adaptive one-click rejects incomplete hardware telemetry without consuming owner intent',async()=>{
 for(const field of ['cpu_percent','free_ram_mb','active_jobs','observed_at','gpu_available']){
  const f=await fixture({adaptive:true});try{
   assert.equal(readMax2OneClickPolicy(f.env).adaptiveImplementation,true);
   const row=await f.db.prepare('SELECT metadata FROM computer_devices WHERE id=?').bind('pc').first();
   const metadata=JSON.parse(row.metadata);delete metadata.local_compute_telemetry[field];
   await f.db.prepare('UPDATE computer_devices SET metadata=? WHERE id=?').bind(JSON.stringify(metadata),'pc').run();
   const before=await f.snapshot();assert.equal((await f.run()).ok,false,field);
   assert.deepEqual(await f.snapshot(),before,field);
  }finally{f.db.close();}
 }
});

test('adaptive one-click persists the exact selected model in review and grant',async()=>{
 const f=await fixture({adaptive:true});try{
  const policy=readMax2OneClickPolicy(f.env);
  assert.equal(policy.adaptiveImplementation,true);
  const result=await f.run();assert.equal(result.ok,true,JSON.stringify(result));
  const saved=await f.snapshot();
  assert.equal(saved.max2_one_click_intent,undefined);
  assert.deepEqual(saved.max2_one_click_review.selectedImplementationSpec,policy.implementationSpec);
  assert.deepEqual(saved.max2_cutover.implementationSpec,policy.implementationSpec);
  assert.equal(saved.max2_cutover.executionPolicy,'LOCAL_ONLY');
  assert.equal(saved.max2_cutover.localPublication,false);
  assert.equal((await readMax2OwnerCutover(f.db,f.job)).allowed,true);
  assert.equal((await f.run()).ok,false);
  assert.deepEqual(await f.snapshot(),saved);
 }finally{f.db.close();}
});

test('expired adaptive grant renewal preserves the reviewed pin',async()=>{
 const f=await fixture({adaptive:true});try{
  const result=await f.run();assert.equal(result.ok,true,JSON.stringify(result));
  const saved=await f.snapshot(),g=saved.max2_cutover,now=Date.now();
  const pin=saved.max2_one_click_review.selectedImplementationSpec;
  assert.deepEqual(g.implementationSpec,pin);
  g.approvedAt=now-120*60000;g.expiresAt=now;
  await f.db.prepare('UPDATE dev_bridge_state SET metadata_json=? WHERE bridge_id=?').bind(JSON.stringify(saved),'mel-autonomy-control').run();
  const renewed=await refreshExpiredMax2OwnerCutover(f.db,f.job,{now,workerSha:sha,policy:readMax2OneClickPolicy(f.env),leaseOwner:'lease-1',deviceId:'pc'});
  assert.equal(renewed.ok,true,JSON.stringify(renewed));
  const after=await f.snapshot();
  assert.deepEqual(after.max2_cutover,{...g,approvedAt:now,expiresAt:now+120*60000});
  assert.deepEqual(after.max2_cutover.implementationSpec,pin);
  assert.deepEqual(after.max2_one_click_review,saved.max2_one_click_review);
 }finally{f.db.close();}
});

test('adaptive renewal rejects substituted implementation pins without changing stored authority',async()=>{
 for(const substitution of ['model','digest','device']){
  const f=await fixture({adaptive:true});try{
   assert.equal((await f.run()).ok,true);
   const saved=await f.snapshot(),g=saved.max2_cutover,now=Date.now();
   const policy=readMax2OneClickPolicy(f.env);
   g.approvedAt=now-120*60000;g.expiresAt=now;
   const original=g.implementationSpec;
   g.implementationSpec=substitution==='model'?policy.modelSpecs.find(s=>s.model!==original.model):
    {...original,...(substitution==='digest'?{modelDigest:'f'.repeat(64)}:{deviceId:'other-pc'})};
   await f.db.prepare('UPDATE dev_bridge_state SET metadata_json=? WHERE bridge_id=?').bind(JSON.stringify(saved),'mel-autonomy-control').run();
   const before=await f.snapshot();
   const result=await refreshExpiredMax2OwnerCutover(f.db,f.job,{now,workerSha:sha,policy,leaseOwner:'lease-1',deviceId:'pc'});
   assert.equal(result.ok,false,substitution);
   assert.deepEqual(await f.snapshot(),before,substitution);
  }finally{f.db.close();}
 }
});
