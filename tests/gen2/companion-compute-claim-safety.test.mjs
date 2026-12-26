import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {evaluateQueuedOptionalComputeClaim as check,isTransientPinnedLocalAiClaimDelay} from '../../src/devices/companion-compute-admission.js';
const now=1700000000000;
const telemetry={observed_at:now-2000,cpu_percent:18,free_ram_mb:8192,on_battery:false,user_busy:false,gpu_available:false,active_jobs:0};
const device={halted:0,metadata:{local_compute_enabled:true,local_compute_profile:'light',engine_heartbeat_at:now-5000,local_compute_telemetry:telemetry}};
const plan={schema:'mel.sovereignty.local-command/v1',steps:[{action:'sovereignty.ai.invoke',payload:{owner_inference_deadline_ms:now+12000}}]};
test('fresh approved AI claim is admitted; unrelated PC commands unaffected',()=>{
 assert.deepEqual(check({plan,device,now}),{ok:true,reason:'LOCAL_AI_ADMITTED'});
 assert.equal(check({plan:{schema:'other',steps:[{action:'file.read'}]},device:{halted:1},now}).ok,true);
});
test('stale or revoked AI work never reaches Windows execution',()=>{
 const verdicts=[
  check({plan:{...plan,steps:[{...plan.steps[0],payload:{owner_inference_deadline_ms:now-1}}]},device,now}),
  check({plan,device:{...device,metadata:{...device.metadata,local_compute_enabled:false}},now}),
  check({plan,device:{...device,metadata:{...device.metadata,local_compute_telemetry:{...telemetry,observed_at:now-10001}}},now}),
  check({plan,device:{...device,metadata:{...device.metadata,engine_heartbeat_at:now-36000}},now}),
  check({plan,device:{...device,halted:1},now}),
  check({plan:{...plan,steps:[...plan.steps,{action:'sovereignty.source_control.health'}]},device,now}),
  check({plan:{...plan,steps:[{...plan.steps[0],payload:{owner_inference_deadline_ms:now+121000}}]},device,now})
 ];
 for(const row of verdicts)assert.equal(row.ok,false,row.code);
 assert.deepEqual(verdicts.map(v=>v.code),[
  'LOCAL_AI_REQUEST_EXPIRED','LOCAL_AI_LOCAL_COMPUTE_DISABLED','LOCAL_AI_COMPUTE_TELEMETRY_STALE',
  'LOCAL_AI_ENGINE_OFFLINE','LOCAL_AI_OWNER_HALT','LOCAL_AI_PLAN_INVALID','LOCAL_AI_REQUEST_EXPIRED']);
});
test('only transient CPU pressure defers an exact signed MAX2 command',()=>{
 const plan={schema:'mel.sovereignty.local-command/v1',owner_authorized:true,internal_executor:true,
  steps:[{action:'sovereignty.ai.invoke',payload:{local_only:true,model_digest:'a'.repeat(64),
   required_compute_profile:'light',owner_inference_deadline_ms:now+110000}}]};
 const green={halted:0,metadata:{remote_access_enabled:true,local_compute_enabled:true,
  local_compute_profile:'light',local_only_ollama_contract:'v1',local_only_model_digest_contract:'v1',
  engine_version:'1.5.49',max2_observed_cpu_guard_contract:'v2'}};
 const check=(code,device=green,p=plan,time=now)=>isTransientPinnedLocalAiClaimDelay({plan:p,device,code,now:time});
 for(const code of ['LOCAL_AI_COMPUTE_TELEMETRY_STALE','LOCAL_AI_COMPUTE_BUSY','LOCAL_AI_PC_CPU_BUSY',
  'LOCAL_AI_INSUFFICIENT_FREE_RAM','LOCAL_AI_ENGINE_OFFLINE',
  'MAX2_LOCAL_TEACHER_COMPUTE_WAIT','MAX2_LOCAL_COMMAND_COMPUTE_WAIT'])assert.equal(check(code),true,code);
 for(const code of ['LOCAL_AI_OWNER_HALT','LOCAL_AI_LOCAL_COMPUTE_DISABLED','LOCAL_AI_REQUEST_EXPIRED',
  'MAX2_LOCAL_COMMAND_AUTHORITY_REQUIRED','LOCAL_AI_STRICT_ENGINE_REQUIRED'])assert.equal(check(code),false,code);
 const code='LOCAL_AI_COMPUTE_BUSY';
 assert.equal(check(code,{...green,halted:1}),false,'STOP');
 assert.equal(check(code,{...green,metadata:{...green.metadata,remote_access_enabled:false}}),false,'opt out');
 assert.equal(check(code,{...green,metadata:{...green.metadata,local_compute_enabled:false}}),false,'compute opt out');
 assert.equal(check(code,{...green,metadata:{...green.metadata,local_compute_profile:'off'}}),false,'owner profile');
 assert.equal(check(code,{...green,metadata:{...green.metadata,local_only_model_digest_contract:null}}),false,'digest contract');
 assert.equal(check(code,green,{...plan,owner_authorized:false}),false,'permission');
 assert.equal(check(code,green,{...plan,steps:[{...plan.steps[0],payload:{...plan.steps[0].payload,local_only:false}}]}),false,'no fallback');
 assert.equal(check(code,green,plan,now+110000),false,'expired');
 assert.equal(check(code,green,plan,now-20000),false,'overlong');
});
function hasClaimFence(s){
 const fence=s.indexOf('const commandFence=isMax3Command(plan)');
 const call=s.indexOf('const computeVerdict=commandFence.ok?evaluateQueuedOptionalComputeClaim(',fence+1);
 const deferred=s.indexOf('if(!isMax3Command(plan)&&isMax2PinnedCommand(plan)&&isTransientPinnedLocalAiClaimDelay({',call+1);
 const claim=s.indexOf('const update=await env.DB.prepare("UPDATE computer_commands SET status=?,claimed_at=?',call+1);
 if(!(fence>=0&&call>fence&&deferred>call&&claim>deferred))return false;
 const guard=s.slice(call,claim);
 const end=s.indexOf('.run();',claim);
 if(end<claim)return false;
 const sql=s.slice(claim,end+7);
 return s.slice(fence,call).includes('readMax3CommandFence({env,row:r,plan})')
  && s.slice(fence,call).includes('readMax2LocalCommandClaimFence({env,row:r,plan})')
  && /\}\):commandFence;/.test(guard)
  && /if\(!computeVerdict\.ok\)/.test(guard)
  && /blocked_command:\{id:r\.id,code:computeVerdict\.code\}/.test(guard)
  && /COMPUTER_CLAIM_REVALIDATION_RACE/.test(guard)
  && /status=\?/.test(guard)
  && /COMPUTER_COMMAND_STATUS\.FAILED/.test(guard)
  && /status=\? AND EXISTS \(SELECT 1 FROM computer_devices WHERE id=\? AND halted=0\)/.test(sql)
  && /\+grantFence\+max3Identity\+commandFence\.sql/.test(sql)
  && /\.bind\(\.\.\.claimBindings,\.\.\.commandFence\.bindings\)/.test(sql);
}
test('claim endpoint revalidates before atomic PENDING to RUNNING update',async()=>{
 const s=await readFile(new URL('../../src/devices/computer-companion-api.js',import.meta.url),'utf8');
 assert.equal(hasClaimFence(s),true,'MAX2 and optional-compute fences must precede the atomic claim and remain bound to its SQL');
 for(const [from,to] of [
  [
    "readMax2LocalCommandClaimFence({env,row:r,plan})",
    "{ok:true}"
  ],
  [
    "}):commandFence;",
    "}):{ok:true};"
  ],
  [
    "if(!computeVerdict.ok)",
    "if(false)"
  ],
  [
    "+grantFence+max3Identity+commandFence.sql",
    "+grantFence"
  ],
  [
    "...claimBindings,...commandFence.bindings",
    "...claimBindings"
  ]
]){
  assert.ok(s.includes(from),'negative fixture must alter the actual source');
  assert.equal(hasClaimFence(s.replace(from,to)),false,'removed protection: '+from);
 }
});

test('legacy Ollama producer uses an existing exact grant and real claim/result routes never replay a terminal rejection',async()=>{
 const {sqliteD1}=await import('../helpers/sqlite-d1.mjs');
 const {maybeHandleComputerApi}=await import('../../src/devices/computer-companion-api.js');
 const {maybeHandlePermissionBroker}=await import('../../src/security/permission-broker.js');
 const {runLocalPcModel}=await import('../../src/models/local-pc-model.js');
 const DB=sqliteD1();
 try {
  const env={DB,MELITURGOS_USER:'fixture-owner',MELITURGOS_PASSWORD:'fixture-password'};
  const id='legacy-ollama-fixture';
  const base='https://mel.test';
  const basic='Basic '+Buffer.from('fixture-owner:fixture-password').toString('base64');
  const ownerRequest=(path,body,key)=>new Request(base+path,{method:'POST',
    headers:{authorization:basic,'content-type':'application/json',...(key?{'idempotency-key':key}:{})},body:JSON.stringify(body)});
  const pairCode=await maybeHandleComputerApi(ownerRequest('/api/computer/v1/pair-code',{}),env);
  assert.equal(pairCode.status,200);
  const pair=await maybeHandleComputerApi(new Request(base+'/api/computer/v1/pair',{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify({pair_code:(await pairCode.json()).code,computer_id:id,
      name:'Synthetic Windows',platform:'windows',version:'2.3.23',allowed_apps:['powershell']})}),env);
  assert.equal(pair.status,200);
  const token=(await pair.json()).token;
  const deviceRequest=(path,body)=>new Request(base+path,{method:body===undefined?'GET':'POST',
    headers:{authorization:'Bearer '+token,'x-mel-computer-id':id,...(body===undefined?{}:{'content-type':'application/json'})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  const stamp=Date.now();
  await DB.prepare('UPDATE computer_devices SET allowed_apps=?,metadata=?,last_seen_at=? WHERE id=?')
    .bind('["powershell"]',JSON.stringify({remote_access_enabled:true,local_compute_enabled:true,engine_heartbeat_at:stamp}),stamp,id).run();
  const count=async()=>Number((await DB.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n);
  const args={env,messages:[{role:'user',content:'Synthetic text only'}]};
  const denied=await runLocalPcModel({...args,sleep:async()=>assert.fail('ungranted command must not poll')});
  assert.equal(denied.code,'PERMISSION_GRANT_REQUIRED');
  assert.equal(await count(),0);
  const issued=await maybeHandlePermissionBroker(ownerRequest('/api/permissions/v1/grants',
    {scope:'companion:powershell',resource:id,device_id:id,ttl_seconds:3600},'legacy-fixture-exact-grant-0001'),env);
  assert.equal(issued.status,201);
  const grant=(await issued.json()).grant.id;
  let commandId;
  const outcome=await runLocalPcModel({...args,sleep:async()=>{
    assert.equal(await count(),1);
    const response=await maybeHandleComputerApi(deviceRequest('/api/computer/v1/commands'),env);
    assert.equal(response.status,200);
    const claimed=(await response.json()).command;
    assert.ok(claimed?.id,'real claim must return the authorized plan');
    commandId=claimed.id;
    assert.equal(claimed.plan.permission_grant_id,grant);
    assert.equal(claimed.plan.permission_owner_id,'fixture-owner');
    assert.equal(claimed.plan.steps[0].payload.require_local_powershell_permission,true);
    const revoked=await maybeHandlePermissionBroker(ownerRequest('/api/permissions/v1/grants/'+grant+'/revoke',{}),env);
    assert.equal(revoked.status,200);
    // No script, subprocess, Ollama or real Windows action is executed.
    const rejected=await maybeHandleComputerApi(deviceRequest('/api/computer/v1/result',{
      command_id:commandId,ok:true,result:{outputs:[{action:'system.exec',exit_code:0,stdout:'synthetic',stderr:''}]}
    }),env);
    assert.equal(rejected.status,409);
    assert.equal((await rejected.json()).code,'PERMISSION_GRANT_REVOKED');
  }});
  assert.equal(outcome.ok,false);
  assert.equal(outcome.code,'PERMISSION_GRANT_REVOKED');
  const row=await DB.prepare('SELECT status,claimed_at,finished_at,error_code,result_json FROM computer_commands WHERE id=?').bind(commandId).first();
  assert.equal(row.status,'FAILED');
  assert.ok(row.claimed_at>0&&row.finished_at>=row.claimed_at);
  assert.equal(row.result_json,null);
  const empty=await maybeHandleComputerApi(deviceRequest('/api/computer/v1/commands'),env);
  assert.equal(empty.status,200);
  assert.equal((await empty.json()).command,null);
  assert.equal(await count(),1);
 } finally { DB.close(); }
});

test('MAX2 profile and CPU matrix isolates v3 from legacy and ordinary compute', async()=>{
 const {runningHeartbeatValid}=await import('../../src/evolution/max2-running-heartbeat.js');
 const profiles=['light','balanced','performance'];
 let cases=0;
 for(const [guard,version,threshold] of [['v1','1.5.45',15],['v2','1.5.49',70],['v3','1.5.50',80]]){
  for(const actual of profiles)for(const required of [...profiles,'off','toString']){
   const payload={required_compute_profile:required,local_only:true,model_digest:'a'.repeat(64),owner_inference_deadline_ms:now+110000};
   const p={...plan,internal_executor:true,owner_authorized:true,steps:[{action:'sovereignty.ai.invoke',payload}]};
   const metadata={...device.metadata,engine_version:version,max2_observed_cpu_guard_contract:guard,
    local_only_ollama_contract:'v1',local_only_model_digest_contract:'v1',remote_access_enabled:true,local_compute_profile:actual};
   const eligible=actual===required&&(guard==='v3'||actual==='light');
   assert.equal(runningHeartbeatValid(metadata,now,now,required),eligible);
   for(let tenth=0;tenth<=1000;tenth++){
    const cpu_percent=tenth/10;
    metadata.local_compute_telemetry={...telemetry,cpu_percent};
    const pc={halted:0,metadata};
    const observed=check({plan:p,device:pc,now});
    assert.equal(observed.ok,eligible&&cpu_percent<threshold,JSON.stringify({actual,required,guard,cpu_percent}));
    assert.equal(isTransientPinnedLocalAiClaimDelay({plan:p,device:pc,code:observed.code,now}),eligible&&cpu_percent>=threshold);
    assert.equal(check({plan,device:pc,now}).ok,cpu_percent<70,'ordinary compute must keep its own limit');
    cases++;
   }
  }
 }
 assert.equal(cases,45045);
});
