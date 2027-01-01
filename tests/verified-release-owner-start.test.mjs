import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {sqliteD1} from './helpers/sqlite-d1.mjs';
import {getAutonomyControl,setAutonomyControl} from '../src/evolution/autonomy-control.js';
import {maybeHandleReleaseLaunchBootstrap} from '../src/evolution/release-launch-bootstrap.js';
import {REPAIR_RELEASE_GATES} from '../src/evolution/verified-repair-release.js';
import {cloudReady} from '../src/max3/cloud.js';

const SHA='a'.repeat(40),REPOSITORY='adrienlopezcarreras-pixel/meliturgos-cloudflare';
const ROOT=`https://api.github.com/repos/${REPOSITORY}/actions/runs/99`;
async function fixture(t){
 const DB=sqliteD1();t.after(()=>DB.close());
 const control=await setAutonomyControl(DB,{paused:true,max_autonomy:false,source:'owner-ui',reason:'owner-stop'});
 return {DB,control};
}
async function invoke(f,{body={},identity={},run={},jobs=null,prepare=null,setControl=null,deployedSha=SHA}={}){
 const requestBody={phase:'verified-repair-complete',owner_start:true,expected_owner_control_version:f.control.owner_control_version,...body};
 const request=new Request('https://mel.test/api/internal/release-launch-bootstrap?expected_sha='+deployedSha,{
  method:'POST',headers:{'content-type':'application/json','x-mel-github-oidc':'signed-fixture','x-mel-github-read-token':'private-fixture'},body:JSON.stringify(requestBody),
 });
 const previous=globalThis.fetch;
 let reads=0,prepared=0,ticks=0;
 globalThis.fetch=async url=>{
  reads++;assert.ok([ROOT,ROOT+'/jobs?per_page=100'].includes(String(url)));
  return Response.json(String(url)===ROOT
   ?{id:99,head_sha:deployedSha,repository:{full_name:REPOSITORY},actor:{login:REPOSITORY.split('/')[0]},path:'.github/workflows/deploy-cloudflare-release.yml',event:'workflow_dispatch',...run}
   :(jobs||{total_count:REPAIR_RELEASE_GATES.length+1,jobs:[...REPAIR_RELEASE_GATES.map(name=>({name,status:'completed',conclusion:'success'})),{name:'resume-verified-repair',status:'in_progress',conclusion:null}]}));
 };
 try{
  const response=await maybeHandleReleaseLaunchBootstrap(request,{DB:f.DB,MEL_DEPLOYED_GIT_SHA:deployedSha},{
   authorizeOidc:async(_request,_env,options)=>{
    if(requestBody.phase==='verified-owner-release-start')assert.equal(options.requireOwnerDispatch,true);
    return {ok:true,identity:{ok:true,repository:REPOSITORY,sha:deployedSha,run_id:99,event_name:'workflow_dispatch',actor:REPOSITORY.split('/')[0],...identity}};
   },
   prepare:async()=>{prepared++;return prepare?prepare():{ok:true,readiness:{launch_ready:true,candidate_sha:SHA,evaluated_at:'2026-11-05T12:00:00.000Z'}};},
   ...(setControl?{setControl}:{}),
   runAutonomyTick:async()=>{ticks++;throw new Error('owner callback must not execute a mission');},
  });
  return {response,body:await response.json(),reads,prepared,ticks};
 }finally{globalThis.fetch=previous;}
}

function nativeJobs(version){
 const jobs=REPAIR_RELEASE_GATES.map(name=>({name,status:'completed',conclusion:name==='full-autonomy-certification'?'skipped':'success'}));
 jobs.find(job=>job.name==='deploy').steps=[{name:'Confirm native owner grant version '+version,status:'completed',conclusion:'success'}];
 jobs.push({name:'resume-verified-repair',status:'completed',conclusion:'skipped'},
  {name:'owner-start-after-native-health',status:'in_progress',conclusion:null});
 return {total_count:jobs.length,jobs};
}

test('native owner start requires an independent exact-version grant and all native health jobs',async t=>{
 const f=await fixture(t),version=f.control.owner_control_version;
 const ready=async()=>({ok:true,readiness:{launch_ready:true,candidate_sha:SHA,gate_digest:'c'.repeat(64)}});
 for(const change of ['missing','wrong-version','skipped','failed-health','missing-health','failed-certification','callback-finished','duplicate-grant','other-running','other-callback-success','wrong-actor','wrong-run-event']){
  const jobs=nativeJobs(version),options={body:{phase:'verified-owner-release-start'},jobs,prepare:ready};
  const deploy=jobs.jobs.find(job=>job.name==='deploy');
  if(change==='missing')deploy.steps=[];
  if(change==='wrong-version')deploy.steps[0].name='Confirm native owner grant version '+(version+1);
  if(change==='skipped')deploy.steps[0].conclusion='skipped';
  if(change==='failed-health')jobs.jobs.find(job=>job.name==='post-release-health-gate / summary').conclusion='failure';
  if(change==='missing-health'){jobs.jobs=jobs.jobs.filter(job=>job.name!=='post-release-health-gate / summary');jobs.total_count--;}
  if(change==='failed-certification')jobs.jobs.find(job=>job.name==='full-autonomy-certification').conclusion='failure';
  if(change==='callback-finished')jobs.jobs.find(job=>job.name==='owner-start-after-native-health').status='completed';
  if(change==='duplicate-grant')deploy.steps.push({...deploy.steps[0]});
  if(change==='other-running'){jobs.jobs.push({name:'other',status:'in_progress'});jobs.total_count++;}
  if(change==='other-callback-success')jobs.jobs.find(job=>job.name==='resume-verified-repair').conclusion='success';
  if(change==='wrong-actor')options.run={actor:{login:'someone-else'}};
  if(change==='wrong-run-event')options.run={event:'push'};
  const result=await invoke(f,options);
  assert.equal(result.response.status,409,change);
  assert.equal(result.prepared,0,change);
  assert.deepEqual(await getAutonomyControl(f.DB),f.control,change);
 }
 const result=await invoke(f,{body:{phase:'verified-owner-release-start'},jobs:nativeJobs(version),prepare:ready});
 assert.equal(result.response.status,200);
 assert.equal(result.body.owner_started,true);
 assert.equal(cloudReady({MEL_AUTONOMY_ENGINE:'MAX3_ONLY',MAX3_CLOUD_ENABLED:'true',MAX3_ASSIGNMENT_ENABLED:'false'},await getAutonomyControl(f.DB),SHA),true);
 assert.equal(result.ticks,0);
});

test('native owner start respects later STOP and requires the exact acknowledged version and launch digest',async t=>{
 const f=await fixture(t),version=f.control.owner_control_version;
 const options={body:{phase:'verified-owner-release-start'},jobs:nativeJobs(version)};
 const invalid=await invoke(f,{...options,prepare:async()=>({ok:true,readiness:{launch_ready:true,candidate_sha:SHA}})});
 assert.equal(invalid.body.status,'OWNER_START_LAUNCH_GATE_BLOCKED');
 assert.deepEqual(await getAutonomyControl(f.DB),f.control);
 const wrong=await invoke(f,{...options,body:{...options.body,expected_owner_control_version:version+1}});
 assert.equal(wrong.response.status,409);
 assert.equal(wrong.prepared,0);
 let stopped;
 const concurrent=await invoke(f,{...options,prepare:async()=>{
  stopped=await setAutonomyControl(f.DB,{paused:true,max_autonomy:false,source:'owner-ui',reason:'owner-stop'});
  return {ok:true,readiness:{launch_ready:true,candidate_sha:SHA,gate_digest:'c'.repeat(64)}};
 }});
 assert.equal(concurrent.body.owner_command,'SUPERSEDED');
 assert.deepEqual(await getAutonomyControl(f.DB),stopped);
 const later=await invoke(f,options);
 assert.equal(later.body.owner_command,'SUPERSEDED');
 assert.equal(later.prepared,0);
});

test('native owner start cannot clear a repair hold or an inherited MAX2 reauthorization fence',async t=>{
 const f=await fixture(t),version=f.control.owner_control_version;
 const options={body:{phase:'verified-owner-release-start'},jobs:nativeJobs(version)};
 for(const [field,value,expected] of [
  ['repair',JSON.stringify({schema:'invalid'}),'OWNER_START_REPAIR_HOLD_UNRESOLVED'],
  ['max2_release_reauthorization_required','true','OWNER_START_MAX2_REAUTH_REQUIRED'],
 ]){
  await f.DB.prepare(`UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,?,json(?)) WHERE bridge_id='mel-autonomy-control'`)
   .bind('$.'+field,value).run();
  const before=await getAutonomyControl(f.DB),result=await invoke(f,options);
  assert.equal(result.response.status,409);
  assert.equal(result.body.status,expected);
  assert.equal(result.prepared,0);
  assert.deepEqual(await getAutonomyControl(f.DB),before);
  await f.DB.prepare("UPDATE dev_bridge_state SET metadata_json=json_remove(metadata_json,?) WHERE bridge_id='mel-autonomy-control'")
   .bind('$.'+field).run();
 }
});

test('native owner start does not override a safety pause with unchanged owner version',async t=>{
 const f=await fixture(t),version=f.control.owner_control_version;
 const options={body:{phase:'verified-owner-release-start'},jobs:nativeJobs(version)};
 for(const [source,reason] of [['watchdog','incident'],['release-rollback-restore','restore-predeploy-autonomy-state'],['unknown','unexpected']]){
  await f.DB.prepare(`UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.source',?,'$.reason',?) WHERE bridge_id='mel-autonomy-control'`)
   .bind(source,reason).run();
  const before=await getAutonomyControl(f.DB),result=await invoke(f,options);
  assert.equal(result.body.status,'OWNER_START_SAFETY_PAUSE_UNRESOLVED',source);
  assert.equal(result.prepared,0);
  assert.deepEqual(await getAutonomyControl(f.DB),before);
 }
});

test('a concurrent safety pause wins over native owner start',async t=>{
 const f=await fixture(t);
 f.control=await setAutonomyControl(f.DB,{paused:false,max_autonomy:true,source:'owner-ui-launch-gate',launch_approved_sha:SHA});
 const version=f.control.owner_control_version;
 await setAutonomyControl(f.DB,{paused:true,max_autonomy:false,source:'release-predeploy-binder',reason:'predeploy-release-safety'});
 let stopped;
 const result=await invoke(f,{body:{phase:'verified-owner-release-start'},jobs:nativeJobs(version),prepare:async()=>{
  stopped=await setAutonomyControl(f.DB,{paused:true,max_autonomy:false,source:'release-rollback-restore',reason:'restore-predeploy-autonomy-state'});
  return {ok:true,readiness:{launch_ready:true,candidate_sha:SHA,gate_digest:'c'.repeat(64)}};
 }});
 assert.equal(stopped.owner_control_version,version);
 assert.equal(result.body.status,'OWNER_START_CONTROL_CHANGED');
 assert.deepEqual(await getAutonomyControl(f.DB),stopped);
});

test('native start does not report an active control as ready without a launch digest',async t=>{
 const f=await fixture(t);
 f.control=await setAutonomyControl(f.DB,{paused:false,max_autonomy:true,source:'owner-ui-launch-gate',launch_approved_sha:SHA});
 const result=await invoke(f,{body:{phase:'verified-owner-release-start'},jobs:nativeJobs(f.control.owner_control_version),
  prepare:async()=>({ok:true,readiness:{launch_ready:true,candidate_sha:SHA,gate_digest:'c'.repeat(64)}})});
 assert.equal(result.body.owner_started,true);
 assert.equal((await getAutonomyControl(f.DB)).launch_gate_digest,'c'.repeat(64));
});

test('concurrent native callbacks cannot both replace the owner control',async t=>{
 const f=await fixture(t),version=f.control.owner_control_version;
 let entered=0,release;
 const both=new Promise(resolve=>{release=resolve;});
 const prepare=async()=>{
  if(++entered===2)release();
  await both;
  return {ok:true,readiness:{launch_ready:true,candidate_sha:SHA,gate_digest:'c'.repeat(64)}};
 };
 const options={body:{phase:'verified-owner-release-start'},jobs:nativeJobs(version),prepare};
 const results=await Promise.all([invoke(f,options),invoke(f,options)]);
 assert.equal(results.filter(result=>result.body.owner_started===true).length,1);
 assert.equal(results.filter(result=>result.body.owner_command==='SUPERSEDED').length,1);
 assert.equal((await getAutonomyControl(f.DB)).launch_approved_sha,SHA);
});

test('simulated successive native releases each require their own SHA and owner-version grant',async t=>{
 const f=await fixture(t);
 for(const deployedSha of ['a','b','c'].map(s=>s.repeat(40))){
  const version=f.control.owner_control_version;
  const options={deployedSha,body:{phase:'verified-owner-release-start'},jobs:nativeJobs(version),
   prepare:async()=>({ok:true,readiness:{launch_ready:true,candidate_sha:deployedSha,gate_digest:'c'.repeat(64)}})};
  const wrong=await invoke(f,{...options,run:{head_sha:'d'.repeat(40)}});
  assert.equal(wrong.response.status,409);
  const started=await invoke(f,options);
  assert.equal(started.body.owner_started,true);
  f.control=await getAutonomyControl(f.DB);
  assert.equal(f.control.launch_approved_sha,deployedSha);
  await setAutonomyControl(f.DB,{paused:true,max_autonomy:false,source:'release-predeploy-binder',reason:'predeploy-release-safety'});
 }
});

test('default callback and explicit false leave an owner STOP unchanged',async t=>{
 const f=await fixture(t);
 for(const owner_start of [undefined,false]){
  const result=await invoke(f,{body:{owner_start}});
  assert.equal(result.response.status,200);assert.equal(result.body.resumed,false);
  assert.deepEqual(await getAutonomyControl(f.DB),f.control);
  assert.equal(result.prepared,0);assert.equal(result.ticks,0);
 }
});
for(const identity of [{actor:'github-actions[bot]'},{actor:'another-owner'},{event_name:'push'},{event_name:'schedule'}])test('explicit owner start denies a non-owner or non-manual signed workflow: '+JSON.stringify(identity),async t=>{
 const f=await fixture(t),result=await invoke(f,{identity});
 assert.equal(result.response.status,403);assert.equal(result.body.code,'OWNER_START_MANUAL_OWNER_REQUIRED');
 assert.equal(result.reads,0);assert.equal(result.prepared,0);assert.equal(result.ticks,0);
 assert.deepEqual(await getAutonomyControl(f.DB),f.control);
});
for(const version of [undefined,null,0,-1,'12',1.5,Number.MAX_SAFE_INTEGER+1])test('owner start refuses invalid owner version '+String(version),async t=>{
 const f=await fixture(t),result=await invoke(f,{body:{expected_owner_control_version:version}});
 assert.equal(result.response.status,400);assert.equal(result.body.code,'OWNER_START_VERSION_INVALID');
 assert.equal(result.reads,0);assert.equal(result.prepared,0);
 assert.deepEqual(await getAutonomyControl(f.DB),f.control);
});
test('a future invented owner version cannot authorize a start',async t=>{
 const f=await fixture(t),result=await invoke(f,{body:{expected_owner_control_version:f.control.owner_control_version+100000}});
 assert.equal(result.response.status,409);assert.equal(result.body.status,'OWNER_START_VERSION_MISMATCH');
 assert.equal(result.prepared,0);assert.deepEqual(await getAutonomyControl(f.DB),f.control);
});
test('an owner command superseded by a newer STOP preserves it without failing a healthy release',async t=>{
 const f=await fixture(t);
 const stopped=await setAutonomyControl(f.DB,{paused:true,max_autonomy:false,source:'owner-ui',reason:'owner-stop'});
 const result=await invoke(f);
 assert.equal(result.response.status,200);assert.equal(result.body.owner_command,'SUPERSEDED');
 assert.equal(result.body.resumed,false);assert.equal(result.prepared,0);assert.equal(result.ticks,0);
 assert.deepEqual(await getAutonomyControl(f.DB),stopped);
});
test('failed health or mismatched release identity never reach launch preparation',async t=>{
 const f=await fixture(t);
 for(const options of [{run:{head_sha:'b'.repeat(40)}},{jobs:{total_count:0,jobs:[]}},{identity:{sha:'b'.repeat(40)}}]){
  const result=await invoke(f,options);
  assert.equal(result.response.status,409);assert.equal(result.prepared,0);assert.equal(result.ticks,0);
  assert.deepEqual(await getAutonomyControl(f.DB),f.control);
 }
});
test('owner start retains the full launch gate and exact deployed SHA',async t=>{
 const f=await fixture(t);
 for(const prepared of [{ok:false,readiness:{launch_ready:true,candidate_sha:SHA}},{ok:true,readiness:{launch_ready:false,candidate_sha:SHA}},{ok:true,readiness:{launch_ready:true,candidate_sha:'b'.repeat(40)}}]){
  const result=await invoke(f,{prepare:async()=>prepared});
  assert.equal(result.response.status,409);assert.equal(result.body.status,'OWNER_START_LAUNCH_GATE_BLOCKED');
  assert.deepEqual(await getAutonomyControl(f.DB),f.control);assert.equal(result.ticks,0);
 }
});
test('unresolved or malformed repair holds cannot be erased by owner start',async t=>{
 const f=await fixture(t);
 for(const repair of [{schema:'mel.autonomy-repair/v1',job_id:'held-job',owner_control_version:f.control.owner_control_version,started_at:Date.now()},{schema:'invalid'}]){
  await f.DB.prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.repair',json(?)) WHERE bridge_id='mel-autonomy-control'").bind(JSON.stringify(repair)).run();
  const before=await getAutonomyControl(f.DB),result=await invoke(f);
  assert.equal(result.response.status,409);assert.equal(result.body.status,'OWNER_START_REPAIR_HOLD_UNRESOLVED');
  assert.deepEqual(await getAutonomyControl(f.DB),before);assert.equal(result.prepared,0);
 }
});
test('STOP during launch readiness wins the final control CAS and is reported as superseded',async t=>{
 const f=await fixture(t);let stopped;
 const result=await invoke(f,{prepare:async()=>{
  stopped=await setAutonomyControl(f.DB,{paused:true,max_autonomy:false,source:'owner-ui',reason:'owner-stop'});
  return {ok:true,readiness:{launch_ready:true,candidate_sha:SHA}};
 }});
 assert.equal(result.response.status,200);assert.equal(result.body.owner_command,'SUPERSEDED');
 assert.equal(result.body.resumed,false);assert.equal(result.ticks,0);
 assert.deepEqual(await getAutonomyControl(f.DB),stopped);
});
test('unrelated control write failures remain failures rather than successful starts',async t=>{
 const f=await fixture(t),result=await invoke(f,{setControl:async()=>{throw new Error('D1 unavailable');}});
 assert.equal(result.response.status,409);assert.equal(result.body.resumed,false);
 assert.deepEqual(await getAutonomyControl(f.DB),f.control);
});
test('matching explicit owner command persists a new owner intent after proven health, without running a mission',async t=>{
 const f=await fixture(t);
 // Technical release writes advance the row CAS clock but not owner intent.
 await setAutonomyControl(f.DB,{paused:true,max_autonomy:false,source:'release-predeploy-binder',reason:'predeploy-release-safety'});
 const result=await invoke(f),started=await getAutonomyControl(f.DB);
 assert.equal(result.response.status,200);assert.equal(result.body.owner_started,true);assert.equal(result.body.resumed,true);
 assert.equal(started.paused,false);assert.equal(started.max_autonomy,true);assert.equal(started.launch_approved_sha,SHA);
 assert.equal(started.source,'owner-release-command');assert.ok(started.owner_control_version>f.control.owner_control_version);
 assert.equal(result.prepared,1);assert.equal(result.ticks,0);
 assert.ok(!JSON.stringify(result.body).includes('private-fixture'));
 // A later STOP is still authoritative and is never undone by a default callback.
 const stopped=await setAutonomyControl(f.DB,{paused:true,max_autonomy:false,source:'owner-ui',reason:'owner-stop'});
 const again=await invoke(f,{body:{owner_start:false}});
 assert.equal(again.body.resumed,false);assert.deepEqual(await getAutonomyControl(f.DB),stopped);
});
test('a verified owner release command with a launch digest is accepted by MAX3 Cloud',async t=>{
 const f=await fixture(t);
 const result=await invoke(f,{prepare:async()=>({ok:true,readiness:{
  launch_ready:true,candidate_sha:SHA,gate_digest:'c'.repeat(64),
 }})});
 const control=await getAutonomyControl(f.DB);
 assert.equal(result.body.owner_started,true);
 const env={MEL_AUTONOMY_ENGINE:'MAX3_ONLY',MAX3_CLOUD_ENABLED:'true',MAX3_ASSIGNMENT_ENABLED:'false'};
 assert.equal(cloudReady(env,control,SHA),true);
 assert.equal(cloudReady(env,{...control,owner_stopped:true},SHA),false);
 assert.equal(cloudReady(env,control,'b'.repeat(40)),false);
});
test('already-active MAX is idempotent after proofs and does not churn owner intent',async t=>{
 const f=await fixture(t);
 f.control=await setAutonomyControl(f.DB,{paused:false,max_autonomy:true,source:'owner-ui-launch-gate',launch_approved_sha:SHA});
 const result=await invoke(f);
 assert.equal(result.response.status,200);assert.equal(result.body.owner_command,'ALREADY_ACTIVE');
 assert.equal(result.body.resumed,false);assert.equal(result.prepared,0);assert.equal(result.ticks,0);
 assert.deepEqual(await getAutonomyControl(f.DB),f.control);
});

test('canonical release owner-start opt-in defaults off and keeps the final callback read-only',async()=>{
 const source=(await readFile(new URL('../.github/workflows/deploy-cloudflare-release.yml',import.meta.url),'utf8')).replace(/\r\n/g,'\n');
 assert.match(source,/owner_start_after_verified_release:\n[\s\S]*?default: false\n\s+type: boolean/);
 assert.match(source,/expected_owner_control_version:\n[\s\S]*?type: string/);
 const start=source.indexOf('\n  resume-verified-repair:');
 assert.ok(start>=0);
 const followingJob=source.slice(start+1).search(/\n  [a-z][a-z0-9-]*:\n/);
 const callback=source.slice(start,followingJob<0?undefined:start+1+followingJob);
 assert.match(callback,/^\n  resume-verified-repair:/);
 assert.match(source.slice(start+1+followingJob),/\n  backup-recovery:/);
 assert.match(callback,/needs: \[deploy, post-release-health, full-autonomy-certification\]/);
 assert.match(callback,/actions: read/);assert.doesNotMatch(callback,/actions: write/);
 assert.match(callback,/test "\$START_EVENT" = "workflow_dispatch"/);
 assert.match(callback,/test "\$START_ACTOR" = "\$REPOSITORY_OWNER"/);
 assert.match(callback,/Number\.isSafeInteger\(version\)/);
 assert.match(callback,/--data-binary @verified-repair-request\.json/);
 assert.doesNotMatch(callback,/workflow_dispatch[^\n]*dispatches|wrangler deploy|runAutonomyTick/);
});
