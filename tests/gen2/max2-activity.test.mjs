import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from '../helpers/sqlite-d1.mjs';
import {D1DevJobRepository} from '../../src/dev/d1-dev-job-repository.js';
import {buildExecutionActivity,localMissionStage} from '../../src/evolution/max2-activity.js';
import {createGen2Runtime} from '../../src/core/orchestrator/gen2-runtime.js';
import {maybeHandleAutonomyApi} from '../../src/evolution/autonomy-api.js';

function state(){
 const now=Date.now(),job={id:'active',requested_by:'mel-autonomy',queue_state:'ACTIVE',updated_at:now-5000,
  status:'TEACHER_APPROVED',pipeline:[]};
 return {job,raw:{...job,result_json:{}},activity:{control:{paused:false},watchdog:{},max2:{package_enabled:true}},
  access:{allowed:true,grant:{executionPolicy:'LOCAL_ONLY',localPublication:true,
    teacherRequestId:'review',candidateSha:'a'.repeat(40)}},now};
}

test('MAX2 distinguishes mandate, plan, intent, command and qualification without counting a delivery',()=>{
 const f=state(),stage=()=>localMissionStage(f)?.phase;
 f.access.allowed=false;f.access.code='MAX2_OWNER_CUTOVER_REQUIRED';assert.equal(stage(),'GRANT');
 f.access.allowed=true;f.access.grant.localPublication=false;assert.equal(stage(),'EVIDENCE');
 f.access.grant.localPublication=true;f.activity.max2.package_enabled=false;assert.equal(stage(),'CONFIGURATION');
 f.activity.max2.package_enabled=true;assert.equal(stage(),'PLANNING');
 const r=f.raw.result_json;
 r.implementation_proposal={status:'READY',teacher_request_id:'old',candidate_sha:'a'.repeat(40),max2_receipt_proof:{executionPolicy:'LOCAL_ONLY'}};
 assert.equal(stage(),'PLANNING');
 r.implementation_proposal.teacher_request_id='review';assert.equal(stage(),'PLAN');
 r.max2_implementation_intent={executionPolicy:'LOCAL_ONLY',nodeId:'max2-implement-1',receiptId:'operation'};
 assert.equal(stage(),'INTENT');
 r.max2_local_journal=[{nodeId:'max2-implement-1',operationId:'another',commandId:'private-command'}];
 assert.equal(stage(),'INTENT');
 r.max2_local_journal[0].operationId='operation';assert.equal(stage(),'RECEIPT');
 assert.doesNotMatch(JSON.stringify(localMissionStage(f)),/private-command/);
 f.job.pipeline.push({key:'package',done:true});
 r.bridge_preparation={max2_receipt_proof:{}};assert.equal(stage(),'PACKAGE');
 assert.equal(localMissionStage(f).blocked,true);
 f.activity.control.paused=true;assert.equal(stage(),undefined);
});

test('an old or unrelated watchdog does not pin the next mission to an error',()=>{
 const f=state();
 const watch={last_tick_at:new Date(f.now).toISOString(),last_job_id:f.job.id,
  last_job_status:f.job.status,last_block_reason:'MENTOR_CODE_SYNTAX_INVALID'};
 for(const code of ['MAX2_REVIEW_DEVICE_CHANGED','MAX2_ONE_CLICK_POLICY_UNAVAILABLE']){
  f.activity.watchdog={...watch,last_block_reason:code};
  assert.equal(localMissionStage(f).phase,'BLOCKED');assert.match(localMissionStage(f).message,/PC/);
 }
 f.activity.watchdog=watch;
 assert.equal(localMissionStage(f).phase,'BLOCKED');
 for(const patch of [{last_job_id:'previous'},{last_job_status:'PLANNING'},{last_tick_at:new Date(f.now-6000).toISOString()},
  {last_tick_at:new Date(f.now+1000).toISOString()},{last_block_reason:'unknown private message'}]){
  f.activity.watchdog={...watch,...patch};assert.equal(localMissionStage(f).phase,'PLANNING');
 }
 f.raw.updated_at++;assert.equal(localMissionStage(f).phase,'REFRESH');
 f.job.queue_state='WAITING';assert.equal(localMissionStage(f),null);
});

test('activity API and the chat status capability describe the same local mission and exclude the passive queue',async t=>{
 const DB=sqliteD1();t.after(()=>DB.close());
 const repository=new D1DevJobRepository(DB);
 const secret=crypto.randomUUID();
 const env={DB,MELITURGOS_USER:'fixture',MELITURGOS_PASSWORD:secret,MEL_AUTONOMY_ENGINE:'MAX2_ONLY',
  MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true'};
 const make=async id=>repository.create({id,requested_by:'mel-autonomy',goal:'Test local receipt',optional_context:{roadmap_id:id}});
 const current=await make('active-mission');
 await repository.update(current.id,{status:'WAITING_TEACHER'},{expected:current});
 await repository.create({id:'next-mission',requested_by:'owner-chat',goal:'A different future mission'});
 const now=Date.now();
 await DB.prepare('INSERT OR REPLACE INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)')
  .bind('mel-autonomy-control',now,'MAX_AUTONOMY',JSON.stringify({paused:false,max_autonomy:true,updated_at:now})).run();
 const url='http://mel/api/gen2/autonomy/activity';
 const unauth=await maybeHandleAutonomyApi(new Request(url),env,{repository});
 assert.equal(unauth.status,401);
 const res=await maybeHandleAutonomyApi(new Request(url,{headers:{authorization:'Basic '+btoa('fixture:'+secret)}}),env,{repository});
 assert.equal(res.status,200);
 const view=await res.json();
 assert.equal(view.execution_policy.required_path,'LOCAL_ONLY');
 assert.equal(view.max2.package_enabled,false);
 assert.equal(view.pc_executor.required,true);
 assert.equal(view.pc_executor.local_coder,false);
 const active=view.jobs.find(j=>j.queue_state==='ACTIVE');
 assert.equal(active?.max2_stage,'TEACHER');
 assert.equal(active.max2_blocked,false);
 const runtime=createGen2Runtime({env});
 const status=await runtime.bus.execute('autonomy.status',{}, {owner:'test',permissions:[],requestId:'max2-read-activity'});
 assert.equal(status.work.active_jobs.length,1);
 assert.equal(status.work.active_jobs[0].current_step,active.status_text);
 assert.deepEqual(status.work.max2,view.max2);
 const old=await buildExecutionActivity({DB},{repository});
 assert.equal(old.max2,undefined);
 assert.equal(old.execution_policy.required_path,'cloud');
 assert.equal((await repository.get(current.id)).status,'WAITING_TEACHER');
});

test('two activity panels share a bounded poll and recover after an outage without stale overwrites',async()=>{
 const {onRequestGet}=await import('../../src/pages/full-interface-v2.js');
 const {runInNewContext}=await import('node:vm');
 const page=await (await onRequestGet()).text();
 const start=page.indexOf('let activityTimer=');
 const code=page.slice(start,page.indexOf('const mobilePause=',start));
 const timers=new Set(),requests=[];
 function panel(){
  return {hidden:false,innerHTML:'',stale:0,
   querySelector(s){return s==='.act-sec'?this.innerHTML:s==='.act-stale'?this.stale:null;},
   insertAdjacentHTML(position,html){assert.equal(position,'afterbegin');assert.match(html,/Dernier état connu/);this.stale++}};
 }
 const desktop=panel(),mobile=panel(),shell={hidden:false};
 const doc={hidden:false};
 const context={document:doc,qs:s=>({'#desktopActivityPanel':shell,'#desktopActivityBody':desktop,'#mobileActivityPanel':mobile})[s],
  renderPcMode(){},activityMarkup(d){desktop.stale=mobile.stale=0;return d.step;},
  fetchJsonWithTimeout:(url,options,ms)=>new Promise((resolve,reject)=>requests.push({url,ms,resolve,reject})),
  setInterval:(fn,ms)=>{assert.equal(ms,15000);timers.add(fn);return fn},clearInterval:fn=>timers.delete(fn)};
 const show=runInNewContext(code+'\nshowActivity',context);
 const open=show(desktop),newer=show(mobile);
 assert.equal(requests[1].url,'/api/gen2/autonomy/activity');
 assert.equal(requests[1].ms,12000);
 requests[1].resolve({ok:true,step:'identified'});await newer;
 requests[0].resolve({ok:true,step:'obsolete'});await open;
 assert.equal(timers.size,1);
 const poll=[...timers][0];
 const flush=()=>new Promise(resolve=>setImmediate(resolve));
 doc.hidden=true;poll();assert.equal(requests.length,2);
 doc.hidden=false;poll();poll();assert.equal(requests.length,3);
 requests[2].reject(Error('HTTP 503'));await flush();
 poll();requests[3].resolve({ok:false});await flush();
 for(const p of [desktop,mobile]){
  assert.equal(p.stale,1);
  assert.equal(p.innerHTML,'identified');
 }
 poll();requests[4].resolve({ok:true,step:'receipt'});await flush();
 for(const p of [desktop,mobile])assert.equal(p.innerHTML,'receipt');
 shell.hidden=mobile.hidden=true;
 poll();assert.equal(timers.size,0);assert.equal(requests.length,5);
});

test('MAX2 activity explains fresh CPU and RAM refusals without publishing device metadata',async t=>{
 const {ensureCompanionSovereigntyTables}=await import('../../src/portability/companion-sovereignty-executor.js');
 const DB=sqliteD1();t.after(()=>DB.close());
 const repository=new D1DevJobRepository(DB);
 await ensureCompanionSovereigntyTables(DB);
 const env={DB,MEL_AUTONOMY_ENGINE:'MAX2_ONLY'};
 const now=Date.now();
 const device={engine_heartbeat_at:now,engine_version:'1.5.50',max2_observed_cpu_guard_contract:'v3',
  remote_access_enabled:true,local_only_ollama_contract:'v1',local_only_model_digest_contract:'v1',
  local_compute_enabled:true,local_compute_profile:'balanced'};
 await DB.prepare('INSERT INTO computer_devices(id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at,metadata) VALUES(?,?,?,?,?,?,?,?,?,?)')
  .bind('pc-test','fixture','pc','windows','[]','[]',0,now,now,'{}').run();
 async function report(sample,engine={}){
  const telemetry={observed_at:now,cpu_percent:79.9,free_ram_mb:4096,on_battery:false,user_busy:false,
   gpu_available:false,active_jobs:0,private_note:'sensitive_value',...sample};
  await DB.prepare('UPDATE computer_devices SET metadata=? WHERE id=?')
   .bind(JSON.stringify({...device,...engine,local_compute_telemetry:telemetry}),'pc-test').run();
  const {pc_executor:pc,max2}=await buildExecutionActivity(env,{repository,now});
  assert.doesNotMatch(JSON.stringify({pc,max2}),/sensitive_value|pc-test/);
  assert.equal(max2.executor_online,pc.online);
  return pc;
 }
 const ready=await report({});
 assert.equal(ready.local_coder,true);
 assert.equal(ready.max2_resource_notice,undefined);
 assert.match((await report({cpu_percent:80})).max2_resource_notice,/80 %.*80 %/);
 assert.match((await report({free_ram_mb:4095})).max2_resource_notice,/4095 Mio.*4096 Mio/);
 assert.match((await report({cpu_percent:74.5},{engine_version:'1.5.49',max2_observed_cpu_guard_contract:'v2',
  local_compute_profile:'light'})).max2_resource_notice,/74,5 %.*70 %/);
 assert.equal((await report({cpu_percent:95,observed_at:now-60000})).max2_resource_notice,undefined);
 assert.equal((await report({cpu_percent:120})).max2_resource_notice,undefined);
 assert.equal((await report({free_ram_mb:-1})).max2_resource_notice,undefined);
});

test('MAX2 chat keeps measured PC conditions separate from a past or paused mission',async()=>{
 const {formatVerifiedAutonomyRuntimeResponse:format}=await import('../../src/api/response-grounding.js');
 const sample={kind:'PC_CPU_BUSY',cpu_percent:82.5,threshold_percent:80,private_note:'PRIVATE_VALUE'};
 const report=(local_observation,options={},local_ready=false)=>format({
  control:{paused:true,owner_stopped:true,max_autonomy:false},work:{
   max2:{runtime_enabled:true,local_ready,local_observation},active_jobs:[],waiting:0,
   watchdog:{last_block_reason:'MAX2_LOCAL_TEACHER_RECEIPT_UNVERIFIED',last_tick_at:new Date().toISOString()}
  }
 },{operation:'status',...options});
 for(const options of [{},{nextMission:true},{incidentKey:'repair-current'},{max2Read:'pc'},{max2Read:'diagnostic'}]){
  const answer=report(sample,options);
  assert.match(answer,/pause/);
  assert.match(answer,/82,5 %.*80 %/);
  assert.doesNotMatch(answer,/PRIVATE_VALUE|RECEIPT_UNVERIFIED|Dernier cycle observé/);
  for(const obs of [{...sample,cpu_percent:'PRIVATE_VALUE'},{...sample,cpu_percent:101},
   {...sample,threshold_percent:82},{kind:'PROFILE',profile:'PRIVATE_VALUE'},{kind:'PRIVATE_VALUE'},null])
   assert.doesNotMatch(report(obs,options),/PRIVATE_VALUE|82,5 %|101 %/);
  assert.doesNotMatch(report(sample,options,true),/82,5 %/);
 }
});

test('the PC indicator needs both a connected executor and a ready local coder',async()=>{
 const {onRequestGet}=await import('../../src/pages/full-interface-v2.js');
 const {runInNewContext}=await import('node:vm');
 const page=await (await onRequestGet()).text();
 const start=page.indexOf('function renderPcMode(');
 const button={classList:{toggle(){}},setAttribute(k,v){this[k]=v;}};
 const label={};
 const render=runInNewContext('('+page.slice(start,page.indexOf('async function refreshPcMode',start))+')',
   {qs:k=>k==='#pcMode'?button:k==='#pcModeLabel'?label:null});
 for(const online of [true,false])for(const local_coder of [true,false]){
  render({online,local_coder,role:'local_inference'});
  assert.equal(button['aria-pressed'],String(online&&local_coder));
  if(!online&&local_coder)assert.match(button.title,/pont d’exécution à confirmer/);
 }
 render({online:true,local_coder:true,max2_profile:'balanced'});
 assert.match(button.title,/Équilibré 35 %/);
 render({online:true,local_coder:false,local_coder_reason:'PC_CPU_BUSY'});
 assert.match(label.textContent,/en attente/);
 render({online:true,local_coder:false,local_coder_reason:'PC_CPU_BUSY',max2_resource_notice:'CPU à 82 %'});
 assert.match(button.title,/82 %/);
 render({online:true,local_coder:false,local_coder_reason:'INSUFFICIENT_FREE_RAM',max2_resource_notice:'1200 Mio libres'});
 assert.match(label.textContent,/en attente/);
 assert.match(button.title,/1200 Mio/);
 assert.equal(button['aria-pressed'],'false');
 render({online:true,local_coder:false,max2_profile_update:true});
 assert.match(button.title,/1\.5\.50/);
 assert.match(label.textContent,/1\.5\.50/);
 assert.equal(button['aria-pressed'],'false');
 assert.match(button.title,/35 %.*60 %/);
 render({online:false,local_coder:false,max2_profile_update:true});
 assert.doesNotMatch(label.textContent,/1\.5\.50/);
 assert.match(button.title,/hors ligne/);
 render({online:true,local_coder:false,local_coder_reason:'COMPUTE_BUSY',max2_profile_update:true});
 assert.match(label.textContent,/en attente/);
 render(null);
 assert.match(label.textContent,/en attente/);
 assert.equal(button['aria-pressed'],'false');
});

test('a current Teacher device mismatch is readable in activity and never follows the next job',()=>{
 const f=state();
 f.job.status=f.raw.status='WAITING_TEACHER';
 f.activity.watchdog={last_tick_at:new Date(f.now).toISOString(),last_job_id:f.job.id,last_job_status:f.job.status,
   last_block_reason:'MAX2_LOCAL_TEACHER_DEVICE_MISMATCH'};
 assert.equal(localMissionStage(f).phase,'BLOCKED');
 assert.match(localMissionStage(f).message,/Teacher.*PC/);
 f.activity.watchdog.last_job_id='unrelated';
 assert.equal(localMissionStage(f).phase,'TEACHER');
});

test('a matching Teacher receipt block takes precedence over the generic grant message',()=>{
 const f=state();
 f.access={allowed:false,code:'MAX2_OWNER_CUTOVER_REQUIRED'};
 const w=f.activity.watchdog={last_job_id:f.job.id,last_job_status:f.job.status,
  last_tick_at:new Date(f.now).toISOString(),last_block_reason:'MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED'};
 const block=localMissionStage(f);
 assert.equal(block.phase,'BLOCKED');assert.equal(block.blocked,true);
 assert.match(block.message,/reçu Teacher/i);assert.match(block.message,/inspection/i);
 w.last_block_reason='MAX2_CONTENTION_RETRY_EXHAUSTED';
 assert.match(localMissionStage(f).message,/Aucune commande envoyée/);
 w.last_block_reason='MAX2_LOCAL_PLAN_RESULT_INCOMPLETE';
 assert.equal(localMissionStage(f).blocked,true);
 assert.match(localMissionStage(f).message,/incomplète.*reçu.*Teacher/);
 w.last_block_reason='MAX2_LOCAL_TERMINAL_FAILURE';
 assert.match(localMissionStage(f).message,/échoué/);
 w.last_job_id='other';assert.equal(localMissionStage(f).phase,'GRANT');
 w.last_job_id=f.job.id;f.activity.control.updated_at=f.now+1;
 assert.equal(localMissionStage(f).phase,'GRANT');
});
test('planning-only activity reports bound response counts without claiming delivery or replay',()=>{
 const f=state(),grant=f.access.grant;
 grant.localPublication=false;
 const r=f.raw.result_json;
 r.work_dag={job_id:f.job.id,candidate_sha:grant.candidateSha,max2_execution_policy:'LOCAL_ONLY',
  max2_authority:{schema:'mel.max2.dag-authority/v1',executionPolicy:'LOCAL_ONLY',jobId:f.job.id,
   candidateSha:grant.candidateSha,teacherRequestId:grant.teacherRequestId,workerSha:'c'.repeat(40),ownerControlVersion:2},
  nodes:[1,2].map(i=>({id:'max2-plan-'+i,status:'PENDING',payload:{phase:'PLAN',policy:'LOCAL_ONLY'}}))};
 Object.assign(grant,{workerSha:'c'.repeat(40),ownerControlVersion:2});
 r.max2_local_journal=[];
 for(let i=0;i<2;i++){
  const n=r.work_dag.nodes[i],operationId='private-operation-'+i;
  r.max2_local_journal.push({nodeId:n.id,operationId});
  n.status='RUNNING';assert.match(localMissionStage(f).message,new RegExp(i+'/2'));
  n.status='COMPLETED';n.result={resultDigest:String(i).repeat(64)};
  n.artifacts=[{type:'MAX2_RECEIPT',lane:'LOCAL_ONLY',receiptId:operationId,resultDigest:n.result.resultDigest}];
  const result=localMissionStage(f);
  assert.equal(result.phase,'EVIDENCE');assert.match(result.message,new RegExp((i+1)+'/2'));
  assert.doesNotMatch(result.message,/livré|validé|private-operation/);
 }
 assert.equal(localMissionStage(f).blocked,true);
 f.activity.watchdog={last_job_id:f.job.id,last_job_status:f.job.status,
   last_tick_at:new Date(f.now).toISOString(),last_block_reason:'MAX2_PLANNING_QUALITY_NOT_PROVEN'};
 assert.equal(localMissionStage(f).phase,'BLOCKED');
 f.activity.watchdog.last_block_reason='MAX2_LOCAL_PLANNING_ONLY_COMPLETE';
 const complete=localMissionStage(f);
 assert.match(complete.message,/planification terminée.*code/i);
 assert.match(complete.message,/2\/2/);
 assert.equal(complete.blocked,true);
 f.activity.watchdog.last_job_id='another';
 assert.doesNotMatch(localMissionStage(f).message,/planification terminée/i);
 f.activity.watchdog.last_job_id=f.job.id;
 const oldDigest=r.work_dag.nodes[1].result.resultDigest;
 r.work_dag.nodes[1].result.resultDigest='c'.repeat(64);
 assert.doesNotMatch(localMissionStage(f).message,/planification terminée/i);
 r.work_dag.nodes[1].result.resultDigest=oldDigest;
 f.activity.watchdog={};
 r.work_dag.nodes[1].result.resultDigest='d'.repeat(64);
 assert.match(localMissionStage(f).message,/1\/2/);
 grant.ownerControlVersion++;
 assert.doesNotMatch(localMissionStage(f).message,/2\/2/);
});

test('Activity prioritizes an owner pause and never blames the current mission for a stale heartbeat',async()=>{
 const {onRequestGet}=await import('../../src/pages/full-interface-v2.js');
 const {runInNewContext}=await import('node:vm');
 const page=await (await onRequestGet()).text();
 const start=page.indexOf('function activityTime(');
 const render=runInNewContext(page.slice(start,page.indexOf('let activityTimer',start))+';activityMarkup',
  {esc:v=>String(v??''),finiteMetric:n=>Number.isFinite(n)?n:null});
 const f=state();
 const activity={ok:true,jobs:[{...f.job,max2_stage:'EVIDENCE',max2_blocked:true,status_text:'Planification terminée.'}],
  control:{paused:false,max_autonomy:true},max2:{runtime_enabled:true,package_enabled:false},
  watchdog:{last_job_id:f.job.id,last_job_status:f.job.status,last_tick_at:new Date(f.now).toISOString(),
   status:'WAITING_EXTERNAL',last_block_reason:'MAX2_LOCAL_PLANNING_ONLY_COMPLETE'}};
 const ready={...activity.watchdog,last_block_reason:'MAX2_LOCAL_TEACHER_RETRY_READY'};
 const pending=render({...activity,watchdog:ready});
 assert.match(pending,/Nouvelle revue Teacher prévue au prochain cycle · MAX2_LOCAL_TEACHER_RETRY_READY/);
 assert.doesNotMatch(pending,/Raison du blocage/);
 assert.match(render({...activity,watchdog:{...ready,status:'BLOCKED',last_block_reason:'MAX2_LOCAL_TERMINAL_FAILURE'}}),
   /Raison du blocage · MAX2_LOCAL_TERMINAL_FAILURE/);
 const {formatVerifiedAutonomyRuntimeResponse:answer}=await import('../../src/api/response-grounding.js');
 for(const [scope,visible,reply] of [['CANDIDATE_PENDING',/attente de Teacher/,/revue Teacher/],
   ['PLAN',/plan en cours de contrôle/,/plan est en cours de contrôle/],['OBSERVE',/démarrage du codeur à vérifier/,/confirmer le démarrage du codeur/]]){
  const control={...activity.control,max2_scope:scope};
  const text=render({...activity,control});
  assert.match(text,visible);
  const chat=answer({control,work:{max2:activity.max2,access:{scope}}},{operation:'status'});
  assert.match(chat,reply);
  for(const output of [text,chat])assert.doesNotMatch(output,/préparation (du|de) code (est )?désactivée|mandat limité|mandat distinct|code livré/i);
  const pause=render({...activity,control:{...control,paused:true}});
  assert.match(pause,/préparation du code en pause/);
  assert.doesNotMatch(pause,visible);
 }
 const current=render(activity);
 const pressure=render({...activity,pc_executor:{max2_resource_notice:'Charge totale du PC à 82 %.'}});
 assert.match(pressure,/Charge totale du PC à 82 %/);
 assert.match(current,/MAX2 local · en attente/i);
 assert.doesNotMatch(current,/progression et autorisation à vérifier/);
 assert.match(current,/Planification terminée/);
 const stale=render({...activity,watchdog:{...activity.watchdog,last_job_id:'other'}});
 assert.doesNotMatch(stale,/MAX2_LOCAL_PLANNING_ONLY_COMPLETE/);
 const paused=render({...activity,control:{paused:true,reason:'OWNER_STOP'},survival:{active:true}});
 assert.match(paused,/En pause/);
 for(const status of ['LEASE_BUSY','BLOCKED','WAITING_EXTERNAL']){
  const watchdog={...activity.watchdog,status,tripped:true,consecutive_stalls:53,counters:{blocked_ticks:53}};
  const stopped=render({...activity,control:{paused:true,reason:'owner-stop'},watchdog});
  assert.match(stopped,/PAUSED/);
  assert.match(stopped,/53 cycles bloqués/);
  assert.doesNotMatch(stopped,/LEASE_BUSY|BLOCKED|WAITING_EXTERNAL|bloqué après|Le bail|rendu le bail|MAX2_LOCAL_PLANNING/);
  const cancelled=render({...activity,activity_list_epoch:f.now+1,watchdog,jobs:[]});
  assert.match(cancelled,/prochain cycle/);
  assert.doesNotMatch(cancelled,/LEASE_BUSY|BLOCKED|WAITING_EXTERNAL|bloqué après|Le bail|rendu le bail|MAX2_LOCAL_PLANNING/);
 }
 assert.doesNotMatch(paused,/elle décide tout|MAX2_LOCAL_PLANNING_ONLY_COMPLETE|MAX2 local · en attente/);
 const release=render({...activity,control:{paused:true,reason:'predeploy-release-safety',max_remembered:true}});
 assert.doesNotMatch(release,/puis MAX reprend|levée automatiquement/);
});

test('Teacher activity distinguishes pending, unavailable proof and an exhausted retry budget',()=>{
 const f=state();
 f.job.status=f.raw.status='WAITING_TEACHER';
 const w=f.activity.watchdog={last_job_id:f.job.id,last_job_status:f.job.status,last_tick_at:new Date(f.now).toISOString()};
 for(const [code,blocked,reason] of [
  ['MAX2_LOCAL_TEACHER_COMMAND_PENDING',false,/enregistrée/],
  ['MAX2_LOCAL_TEACHER_OUTCOME_UNKNOWN',true,/inconnu/],
  ['MAX2_LOCAL_TEACHER_RECEIPT_UNVERIFIED',true,/rapprocher/],
  ['MAX2_LOCAL_TEACHER_RETRY_LIMIT',true,/limite/],
  ['MAX2_LOCAL_TEACHER_RETRY_READY',false,/aucun plan validé/i],
  ['MAX2_LOCAL_TEACHER_VERDICT_FORMAT_RETRY',false,/format.*verdict.*aucun plan validé/i],
  ['MAX2_LOCAL_TEACHER_CPU_COOLDOWN',false,/processeur/],
  ['MAX2_LOCAL_TEACHER_CPU_PARKED',false,/autre mission/],
  ['MAX2_TEACHER_CPU_REINSPECTION_QUEUED',false,/plus court/],
  ['MAX2_LOCAL_TEACHER_NOT_SUBMITTED_ARCHIVED',false,/avant l’envoi à Teacher/],
  ['INSUFFICIENT_FREE_RAM',false,/mémoire/],['PC_CPU_BUSY',false,/processeur/],
  ['LOCAL_AI_ENGINE_OFFLINE',false,/hors ligne/],['LOCAL_AI_COMPUTE_BUSY',false,/occupé/],
  ['COMPUTE_TELEMETRY_STALE',false,/mesure/],['PC_PRIORITY',false,/priorité/],
  ['LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE',false,/Équilibré et Performances.*MAX2 v3/],
 ]){
  w.last_block_reason=code;
  const stage=localMissionStage(f);
  assert.equal(stage.blocked,blocked);
  assert.match(stage.message,reason);
 }
 w.last_job_id='other';
 assert.equal(localMissionStage(f).phase,'TEACHER');
});

test('a version mismatch before Teacher is an external wait, not an instruction to retry or a PC fault',async()=>{
 const f=state(),code='MAX2_LOCAL_TEACHER_RELEASE_PENDING';
 f.job.status=f.raw.status='WAITING_TEACHER';
 f.activity.watchdog={last_tick_at:new Date(f.now).toISOString(),last_job_id:f.job.id,
  last_job_status:f.job.status,last_block_reason:code};
 const shown=localMissionStage(f);
 assert.equal(shown.blocked,false);
 assert.match(shown.message,/version candidate/i);
 assert.match(shown.message,/mandat/);
 const {max2Decision,max2RepairDetail}=await import('../../src/evolution/max2-coordination.js');
 assert.equal(max2Decision(code).replay,false);
 assert.equal(max2RepairDetail(code),null);
 const {explainCitedMax2Diagnostic}=await import('../../src/evolution/max2-chat-diagnostic.js');
 assert.match(explainCitedMax2Diagnostic(code,null,'État indisponible.'),/version candidate/i);
});

test('after Teacher, the UI distinguishes a changed version from a missing head without claiming a PC fault',async()=>{
 const {max2Decision,max2RepairDetail}=await import('../../src/evolution/max2-coordination.js');
 const {explainCitedMax2Diagnostic}=await import('../../src/evolution/max2-chat-diagnostic.js');
 for(const [code,description] of [
  ['MAX2_LOCAL_APPROVED_RELEASE_PENDING',/version candidate/i],
  ['MAX2_LOCAL_APPROVED_HEAD_UNCONFIRMED',/branche candidate/i]
 ]){
  const f=state();
  f.access={allowed:false,code:'MAX2_OWNER_CUTOVER_REQUIRED'};
  f.activity.watchdog={status:'WAITING_EXTERNAL',last_tick_at:new Date(f.now).toISOString(),
    last_job_id:f.job.id,last_job_status:f.job.status,last_block_reason:code};
  const shown=localMissionStage(f);
  assert.equal(shown.blocked,false);
  assert.match(shown.message,description);
  assert.match(shown.message,/reçu/);
  const decision=max2Decision(code);
  assert.equal(decision.blocked,false);
  assert.equal(decision.replay,false);
  assert.equal(max2RepairDetail(code),null);
  assert.match(explainCitedMax2Diagnostic(code,null,'État indisponible.'),description);
  f.activity.watchdog.last_job_id='other';
  assert.equal(localMissionStage(f).phase,'GRANT');
  f.activity.control.paused=true;
  assert.equal(localMissionStage(f),null);
 }
});

test('short French diagnostics consult the maintenance fence and retain the actual blocker',async()=>{
 const {inferAutonomyControlIntent}=await import('../../src/evolution/chat-intent.js');
 const {maintenanceDiagnostic}=await import('../../src/evolution/max2-chat-diagnostic.js');
 for(const q of ["poutuquoi c'est bloqué ?","pourquoi c’est bloqué ?","c'est quoi le mode maintenance ?",
    'tu as accès à tout, mode maintenance ou pas','si je veux te faire sortir du mode maintenance je fais comment ?'])
  assert.deepEqual(inferAutonomyControlIntent(q),{id:'autonomy.status',input:{}},q);
 const db=row=>({prepare:()=>({bind:()=>({first:async()=>row})})});
 const why='MAX2_LOCAL_TERMINAL_FAILURE';
 assert.match(await maintenanceDiagnostic(db(null),why),/aucune maintenance.*\n\nMAX2_LOCAL_TERMINAL_FAILURE/);
 assert.match(await maintenanceDiagnostic(db({status:'PAUSED',metadata_json:JSON.stringify({lease_id:'test',expires_at:Date.now()+60000})}),why),/maintenance est en cours/);
 assert.match(await maintenanceDiagnostic(null,why),/ne peux pas confirmer/);
});
