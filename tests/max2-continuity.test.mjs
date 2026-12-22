import test from 'node:test';
import {createHash} from 'node:crypto';
import {preparePredeployRelease} from '../release-tools/predeploy-backup-binder/worker.js';
import {candidateLaunch} from '../src/evolution/max2-candidate-qualification.js';
import {sealMax2OwnerCutover} from '../src/evolution/max2-owner-cutover.js';
import assert from 'node:assert/strict';
import {sqliteD1} from './helpers/sqlite-d1.mjs';
import {getAutonomyControl,setOwnerMaxAutonomy,setAutonomyControl} from '../src/evolution/autonomy-control.js';
import {readMax2OneClickPolicy,max2OneClickIntentMatches} from '../src/evolution/max2-one-click-policy.js';
import {resumeLocalSchedule} from '../src/evolution/max2-continuity.js';
import {runAutonomyRuntimeTick} from '../src/evolution/autonomy-runtime.js';

const sha='a'.repeat(40),nextSha='b'.repeat(40),digest='c'.repeat(64);
async function fixture(t){
 const DB=sqliteD1({maintenanceFence:true});
 t.after(()=>DB.close());
 const env={DB,MEL_AUTONOMY_ENGINE:'MAX2_ONLY',MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true',
  MEL_MAX2_LOCAL_TEACHER_ENABLED:'true',MEL_DEPLOYED_GIT_SHA:sha,MEL_MAX2_ONE_CLICK_LOCAL_MODELS:JSON.stringify({
  deviceId:'test-pc',models:[{model:'local1',modelDigest:'d'.repeat(64)},{model:'local2',modelDigest:'e'.repeat(64)}]})};
 const policy=readMax2OneClickPolicy(env);
 const current=await getAutonomyControl(DB);
 const launch=await setOwnerMaxAutonomy(DB,{enabled:true,paused:false,source:'owner-ui-launch-gate',
  expected_updated_at:current.updated_at,launch_approved_sha:sha,launch_gate_digest:digest,max2_one_click_policy:policy});
 assert.ok(max2OneClickIntentMatches(launch.max2_one_click_intent,launch,policy));
 const pause=(source,reason)=>setAutonomyControl(DB,{source,reason,paused:true,max_autonomy:false,launch_approved_sha:null,launch_gate_digest:null});
 const stop=()=>setOwnerMaxAutonomy(DB,{enabled:false,paused:true,source:'owner-ui',reason:'owner-stop'});
 const prepare=async()=>({ok:true,readiness:{launch_ready:true,candidate_sha:env.MEL_DEPLOYED_GIT_SHA,gate_digest:'f'.repeat(64)}});
 const resume=(control,fn=prepare)=>resumeLocalSchedule({env,sha:env.MEL_DEPLOYED_GIT_SHA,control,prepare:fn});
 const restore=async(control,fn=prepare)=>{
  const {maybeHandleReleaseLaunchBootstrap}=await import('../src/evolution/release-launch-bootstrap.js');
  env.MEL_LAUNCH_BOOTSTRAP_TOKEN='a'.repeat(64);
  return maybeHandleReleaseLaunchBootstrap(new Request(
   `https://mel.test/api/internal/release-launch-bootstrap?release_restore=true&verified_control_version=${control.updated_at}&release_owner_control_version=${control.owner_control_version}`,
   {method:'POST',headers:{'x-mel-launch-bootstrap':env.MEL_LAUNCH_BOOTSTRAP_TOKEN,'content-type':'application/json'},
    body:JSON.stringify({phase:'gen2-42-owner-max'})}),env,{prepare:fn,runAutonomyTick:async()=>({ok:true})});
 };
 return {env,launch,stop,pause,prepare,resume,restore,policy,read:()=>getAutonomyControl(DB)};
}

test('scheduled ticks cannot resume a release while production proofs are unfinished',async t=>{
 const f=await fixture(t);
 await f.pause('release-predeploy-binder','predeploy-release-safety');
 f.env.MEL_DEPLOYED_GIT_SHA=nextSha;
 const held=await f.pause('release-launch-bootstrap','NEW_RELEASE_AWAITING_OWNER_LAUNCH');
 let preparations=0;
 const result=await f.resume(held,async()=>{preparations++;return f.prepare();});
 assert.equal(preparations,0);
 assert.equal(result.paused,true);
 assert.equal((await f.read()).max_autonomy,false);
 const tick=await runAutonomyRuntimeTick(f.env,{prepareLaunch:async()=>{preparations++;return f.prepare();}});
 assert.equal(tick.paused,true);
 assert.equal(tick.advanced,false);
 assert.equal(preparations,0);
});

for(const deployed of [sha,nextSha])test('verified release restores the owner schedule once '+deployed[0],async t=>{
 const f=await fixture(t);
 const before=await f.pause('release-predeploy-binder','predeploy-release-safety');
 assert.equal(before.max_remembered,true);
 assert.equal((await f.resume(before,()=>assert.fail())).paused,true);
 f.env.MEL_DEPLOYED_GIT_SHA=deployed;
 const held=await f.pause('release-launch-bootstrap','NEW_RELEASE_AWAITING_OWNER_LAUNCH');
 assert.equal((await f.restore(held,async()=>({ok:false}))).status,409);
 assert.equal((await f.restore(held)).status,200);
 const live=await f.read();
 const results=await Promise.all(Array.from({length:8},()=>f.resume(live)));
 assert.ok(results.every(c=>c.updated_at===live.updated_at));
 assert.equal(live.paused,false);
 assert.equal(live.max_autonomy,true);
 assert.equal(live.owner_stopped,undefined);
 assert.ok(live.owner_control_version>f.launch.owner_control_version);
 assert.equal(live.max2_continuity.decisionAt,f.launch.owner_control_version);
 assert.equal(live.max2_one_click_intent.workerSha,deployed);
 assert.equal(max2OneClickIntentMatches(live.max2_one_click_intent,live,f.policy),true);
 assert.equal(live.max2_cutover,undefined);
 assert.equal(live.max2_candidate_authorization,undefined);
 assert.equal((await f.resume(live,()=>assert.fail())).updated_at,live.updated_at);
});

test('a click on Stop during readiness wins and every subsequent tick stays stopped',async t=>{
 const f=await fixture(t);
 f.env.MEL_DEPLOYED_GIT_SHA=nextSha;
 const stopped=await f.resume(f.launch,async()=>{await f.stop();return f.prepare();});
 assert.equal(stopped.owner_stopped,true);
 assert.equal(stopped.max2_continuity,undefined);
 for(let i=0;i<4;i++){
  const out=await runAutonomyRuntimeTick(f.env,{prepareLaunch:()=>assert.fail()});
  assert.equal(out.paused,true);
  assert.equal(out.advanced,false);
 }
 assert.equal((await f.read()).owner_stopped,true);
});

test('a live Worker change rechecks the exact version, and a different PC cannot inherit work',async t=>{
 const f=await fixture(t);
 f.env.MEL_DEPLOYED_GIT_SHA=nextSha;
 const live=await f.resume(f.launch);
 assert.equal(live.max2_one_click_intent.workerSha,nextSha);
 f.env.MEL_DEPLOYED_GIT_SHA=sha;
 f.env.MEL_MAX2_ONE_CLICK_LOCAL_MODELS=f.env.MEL_MAX2_ONE_CLICK_LOCAL_MODELS.replace('test-pc','other-pc');
 assert.equal((await f.resume(live,()=>assert.fail())).updated_at,live.updated_at);
});

test('signed delivery survives a verified release until a concurrent owner stop',async t=>{
 const f=await fixture(t);
 f.env.MEL_MAX2_LOCAL_PUBLICATION_ENABLED='OWNER_SIGNED_CANDIDATE';
 const {candidateLaunch}=await import('../src/evolution/max2-candidate-qualification.js');
 assert.equal(candidateLaunch(f.env,f.launch),null);
 const hold=await f.pause('release-launch-bootstrap','NEW_RELEASE_AWAITING_OWNER_LAUNCH');
 const c=await setOwnerMaxAutonomy(f.env.DB,{source:'owner-release-command',reason:'owner-delivery-14',
  expected_updated_at:hold.updated_at,enabled:true,paused:false,launch_approved_sha:sha,launch_gate_digest:digest,max2_one_click_policy:f.policy});
 assert.equal(candidateLaunch(f.env,c)?.deliveryRun,14);
 await f.pause('release-predeploy-binder','predeploy-release-safety');
 f.env.MEL_DEPLOYED_GIT_SHA=nextSha;
 const paused=await f.pause('release-launch-bootstrap','NEW_RELEASE_AWAITING_OWNER_LAUNCH');
 assert.equal(candidateLaunch(f.env,paused),null);
 assert.equal((await f.restore(paused)).status,200);
 const results=await Promise.all(Array.from({length:8},async()=>f.resume(await f.read())));
 const scope=candidateLaunch(f.env,await f.read());
 assert.equal(scope?.workerSha,nextSha);
 assert.equal(scope.deliveryRun,14);
 assert.equal(scope.decisionAt,c.owner_control_version);
 assert.ok(results.every(row=>row.owner_control_version===scope.ownerControlVersion));
 assert.equal(candidateLaunch(f.env,c),null);
 await f.stop();
 assert.equal(candidateLaunch(f.env,await f.read()),null);
 assert.equal((await f.read()).max2_continuity,undefined);
});

test('public release gate preserves a signed delivery decision through the real binder and exact-SHA restore',async t=>{
 const {maybeHandleAutonomyApi}=await import('../src/evolution/autonomy-api.js');
 const {maybeHandleReleaseLaunchBootstrap}=await import('../src/evolution/release-launch-bootstrap.js');
 const f=await fixture(t),db=f.env.DB;
 f.env.MEL_MAX2_LOCAL_PUBLICATION_ENABLED='OWNER_SIGNED_CANDIDATE';
 f.env.MEL_LAUNCH_BOOTSTRAP_TOKEN='a'.repeat(64);
 const hold=await f.pause('release-launch-bootstrap','NEW_RELEASE_AWAITING_OWNER_LAUNCH');
 const owner=await setOwnerMaxAutonomy(db,{source:'owner-release-command',reason:'owner-delivery-29',
  expected_updated_at:hold.updated_at,enabled:true,paused:false,launch_approved_sha:sha,launch_gate_digest:digest,max2_one_click_policy:f.policy});
 const publicControl=async()=>await (await maybeHandleAutonomyApi(
  new Request('https://mel.test/api/gen2/autonomy/control'),f.env)).json();
 assert.equal((await publicControl()).max2_release_reauthorization_required,false);
 const binder=await preparePredeployRelease({DB:db,MEDIA_BUCKET:{head:async()=>null}});
 assert.equal(binder.autonomy.max2_release_reauthorization_required,false);
 assert.equal(binder.autonomy.max2_continuity_preserved,true);
 assert.equal((await publicControl()).max2_release_reauthorization_required,false);
 f.env.MEL_DEPLOYED_GIT_SHA=nextSha;
 const ready=await f.pause('release-launch-bootstrap','NEW_RELEASE_AWAITING_OWNER_LAUNCH');
 assert.equal((await publicControl()).max2_release_reauthorization_required,false);
 let ticks=0;
 const restore=()=>maybeHandleReleaseLaunchBootstrap(new Request(
  `https://mel.test/api/internal/release-launch-bootstrap?release_restore=true&verified_control_version=${ready.updated_at}&release_owner_control_version=${owner.owner_control_version}`,
  {method:'POST',headers:{'x-mel-launch-bootstrap':f.env.MEL_LAUNCH_BOOTSTRAP_TOKEN,'content-type':'application/json'},
   body:JSON.stringify({phase:'gen2-42-owner-max'})}),f.env,
  {prepare:f.prepare,runAutonomyTick:async()=>{ticks++;return {ok:true};}});
 const response=await restore();
 assert.equal(response.status,200,JSON.stringify(await response.clone().json()));
 assert.equal(ticks,1);
 const live=await f.read();
 assert.equal(live.paused,false);
 assert.equal(candidateLaunch(f.env,live)?.deliveryRun,29);
 assert.equal(live.max2_one_click_intent.workerSha,nextSha);
 assert.equal(live.max2_cutover,undefined);
 await f.stop();
 assert.equal((await publicControl()).max2_release_reauthorization_required,true);
});

for(const mode of ['resume','wrong-sha','wrong-owner','missing-digest','owner-stop','changed-policy','no-oidc']){
 test('rollback resumes only the unchanged local owner decision: '+mode,async t=>{
  const {maybeHandleReleaseLaunchBootstrap}=await import('../src/evolution/release-launch-bootstrap.js');
  const f=await fixture(t),db=f.env.DB;
  f.env.MEL_MAX2_LOCAL_PUBLICATION_ENABLED='OWNER_SIGNED_CANDIDATE';
  f.env.MEL_LAUNCH_BOOTSTRAP_TOKEN='a'.repeat(64);
  const hold=await f.pause('release-launch-bootstrap','NEW_RELEASE_AWAITING_OWNER_LAUNCH');
  const owner=await setOwnerMaxAutonomy(db,{source:'owner-release-command',reason:'owner-delivery-29',
   expected_updated_at:hold.updated_at,enabled:true,paused:false,launch_approved_sha:sha,launch_gate_digest:digest,max2_one_click_policy:f.policy});
  const binder=await preparePredeployRelease({DB:db,MEDIA_BUCKET:{head:async()=>null}});
  assert.equal(binder.autonomy.max2_continuity_preserved,true);
  await f.pause('release-rollback-restore','restore-predeploy-autonomy-state');
  if(mode==='changed-policy')f.env.MEL_MAX2_ONE_CLICK_LOCAL_MODELS=f.env.MEL_MAX2_ONE_CLICK_LOCAL_MODELS.replace('test-pc','other-pc');
  let prepares=0;
  const invoke=()=>maybeHandleReleaseLaunchBootstrap(new Request(
   `https://mel.test/api/internal/release-launch-bootstrap?expected_sha=${mode==='wrong-sha'?nextSha:sha}&owner_control_version=${owner.owner_control_version+(mode==='wrong-owner'?1:0)}`,
   {method:'POST',headers:{'x-mel-github-oidc':'fixture','x-mel-launch-bootstrap':f.env.MEL_LAUNCH_BOOTSTRAP_TOKEN,'content-type':'application/json'},
    body:JSON.stringify({phase:'max2-rollback-resume'})}),f.env,
   {authorizeOidc:async()=>({ok:mode!=='no-oidc'}),prepare:async()=>{
    prepares++;
    if(mode==='owner-stop')await f.stop();
    return {ok:true,readiness:{launch_ready:true,candidate_sha:sha,...(mode==='missing-digest'?{}:{gate_digest:digest})}};
   },runAutonomyTick:()=>assert.fail('rollback must not dispatch duplicate work')});
  const response=await invoke();
  if(mode==='resume'){
   assert.equal(response.status,200);
   assert.equal((await response.json()).status,'MAX2_ROLLBACK_RESUMED');
   const live=await f.read();
   assert.equal(live.paused,false);
   assert.equal(live.launch_approved_sha,sha);
   assert.equal(candidateLaunch(f.env,live)?.deliveryRun,29);
   assert.ok(max2OneClickIntentMatches(live.max2_one_click_intent,live,f.policy));
   assert.equal((await (await invoke()).json()).status,'MAX2_ROLLBACK_ALREADY_RESUMED');
   assert.equal(prepares,1);
  }else{
   assert.notEqual(response.status,200);
   assert.equal((await f.read()).paused,true);
   if(['wrong-sha','wrong-owner','changed-policy','no-oidc'].includes(mode))assert.equal(prepares,0);
   if(mode==='owner-stop')assert.equal((await f.read()).owner_stopped,true);
  }
 });
}

test('concurrent rollback resume attempts claim the preserved decision once',async t=>{
 const {maybeHandleReleaseLaunchBootstrap}=await import('../src/evolution/release-launch-bootstrap.js');
 const f=await fixture(t),db=f.env.DB;
 f.env.MEL_MAX2_LOCAL_PUBLICATION_ENABLED='OWNER_SIGNED_CANDIDATE';
 const hold=await f.pause('release-launch-bootstrap','NEW_RELEASE_AWAITING_OWNER_LAUNCH');
 const owner=await setOwnerMaxAutonomy(db,{source:'owner-release-command',reason:'owner-delivery-29',
  expected_updated_at:hold.updated_at,enabled:true,paused:false,launch_approved_sha:sha,launch_gate_digest:digest,max2_one_click_policy:f.policy});
 await preparePredeployRelease({DB:db,MEDIA_BUCKET:{head:async()=>null}});
 await f.pause('release-rollback-restore','restore-predeploy-autonomy-state');
 let count=0,release;
 const ready=new Promise(resolve=>{release=resolve;});
 const prepare=async()=>{if(++count===2)release();await ready;return f.prepare();};
 const invoke=()=>maybeHandleReleaseLaunchBootstrap(new Request(
  `https://mel.test/api/internal/release-launch-bootstrap?expected_sha=${sha}&owner_control_version=${owner.owner_control_version}`,
  {method:'POST',headers:{'x-mel-github-oidc':'fixture','content-type':'application/json'},
   body:JSON.stringify({phase:'max2-rollback-resume'})}),f.env,{authorizeOidc:async()=>({ok:true}),prepare});
 const responses=await Promise.all([invoke(),invoke()]);
 assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
 const live=await f.read();
 assert.equal(candidateLaunch(f.env,live)?.deliveryRun,29);
 assert.ok(max2OneClickIntentMatches(live.max2_one_click_intent,live,f.policy));
});

test('release continuity fails closed for changed model policy and missing exact gate digest',async t=>{
 const {maybeHandleAutonomyApi}=await import('../src/evolution/autonomy-api.js');
 const {maybeHandleReleaseLaunchBootstrap}=await import('../src/evolution/release-launch-bootstrap.js');
 const f=await fixture(t),db=f.env.DB;
 f.env.MEL_MAX2_LOCAL_PUBLICATION_ENABLED='OWNER_SIGNED_CANDIDATE';
 f.env.MEL_LAUNCH_BOOTSTRAP_TOKEN='a'.repeat(64);
 const hold=await f.pause('release-launch-bootstrap','NEW_RELEASE_AWAITING_OWNER_LAUNCH');
 const owner=await setOwnerMaxAutonomy(db,{source:'owner-release-command',reason:'owner-delivery-29',
  expected_updated_at:hold.updated_at,enabled:true,paused:false,launch_approved_sha:sha,launch_gate_digest:digest,max2_one_click_policy:f.policy});
 await preparePredeployRelease({DB:db,MEDIA_BUCKET:{head:async()=>null}});
 f.env.MEL_DEPLOYED_GIT_SHA=nextSha;
 const ready=await f.pause('release-launch-bootstrap','NEW_RELEASE_AWAITING_OWNER_LAUNCH');
 const endpoint=`https://mel.test/api/internal/release-launch-bootstrap?release_restore=true&verified_control_version=${ready.updated_at}&release_owner_control_version=${owner.owner_control_version}`;
 let ticks=0;
 const restore=prepare=>maybeHandleReleaseLaunchBootstrap(new Request(endpoint,{method:'POST',
  headers:{'x-mel-launch-bootstrap':f.env.MEL_LAUNCH_BOOTSTRAP_TOKEN,'content-type':'application/json'},
  body:JSON.stringify({phase:'gen2-42-owner-max'})}),f.env,{prepare,runAutonomyTick:async()=>{ticks++;return {ok:true};}});
 f.env.MEL_MAX2_ONE_CLICK_LOCAL_MODELS=f.env.MEL_MAX2_ONE_CLICK_LOCAL_MODELS.replace('test-pc','other-pc');
 const publicState=await (await maybeHandleAutonomyApi(new Request('https://mel.test/api/gen2/autonomy/control'),f.env)).json();
 assert.equal(publicState.max2_release_reauthorization_required,true);
 const changed=await restore(()=>assert.fail('mismatched policy cannot prepare'));
 assert.equal((await changed.json()).restore_skipped,true);
 f.env.MEL_MAX2_ONE_CLICK_LOCAL_MODELS=f.env.MEL_MAX2_ONE_CLICK_LOCAL_MODELS.replace('other-pc','test-pc');
 const noDigest=await restore(async()=>({ok:true,readiness:{launch_ready:true,candidate_sha:nextSha}}));
 assert.equal(noDigest.status,409);
 assert.equal(ticks,0);
 assert.equal((await f.read()).paused,true);
});

test('predeploy binder keeps the control revision monotonic when the stored clock is ahead',async t=>{
 const f=await fixture(t),db=f.env.DB;
 f.env.MEL_MAX2_LOCAL_PUBLICATION_ENABLED='OWNER_SIGNED_CANDIDATE';
 const hold=await f.pause('release-launch-bootstrap','NEW_RELEASE_AWAITING_OWNER_LAUNCH');
 const owner=await setOwnerMaxAutonomy(db,{source:'owner-release-command',reason:'owner-delivery-29',
  expected_updated_at:hold.updated_at,enabled:true,paused:false,launch_approved_sha:sha,launch_gate_digest:digest,max2_one_click_policy:f.policy});
 const future=Date.now()+60_000;
 await db.prepare("UPDATE dev_bridge_state SET last_seen=?,metadata_json=json_set(metadata_json,'$.updated_at',?) WHERE bridge_id='mel-autonomy-control'")
  .bind(future,future).run();
 await preparePredeployRelease({DB:db,MEDIA_BUCKET:{head:async()=>null}});
 const paused=await f.read();
 assert.ok(paused.updated_at>future);
 assert.equal(paused.owner_control_version,owner.owner_control_version);
 assert.equal(paused.max_remembered,true);
});

for(const mode of ['pending','bound','stop','damaged','revoked','changed-owner','other-review','changed-receipt','other-grant-device','pause-race','other-device']){
 test('actual backup binder and release preserve only a current delivery decision '+mode,async t=>{
  const f=await fixture(t),db=f.env.DB;
  f.env.MEL_MAX2_LOCAL_PUBLICATION_ENABLED='OWNER_SIGNED_CANDIDATE';
  const hold=await f.pause('release-launch-bootstrap','NEW_RELEASE_AWAITING_OWNER_LAUNCH');
  const c=await setOwnerMaxAutonomy(db,{source:'owner-release-command',reason:'owner-delivery-29',
   expected_updated_at:hold.updated_at,enabled:true,paused:false,launch_approved_sha:sha,launch_gate_digest:digest,max2_one_click_policy:f.policy});
  const scope=candidateLaunch(f.env,c);
  assert.equal(scope?.deliveryRun,29);
  if(['bound','damaged','other-review','changed-receipt','other-grant-device'].includes(mode)){
   const review={schema:'mel.max2.one-click-review/v1',jobId:'proof',policy:f.policy,workerSha:sha,
    ownerControlVersion:c.owner_control_version,launchGateDigest:digest,teacherRequestId:'review',candidateSha:sha,
    candidateScope:scope,jobRevision:31,teacherReviewDigest:'3'.repeat(64)};
   const safetyReviewDigest=createHash('sha256').update(JSON.stringify(review)).digest('hex');
   const grant=sealMax2OwnerCutover({...f.policy,workerSha:sha,candidateSha:sha,jobId:review.jobId,
    teacherRequestId:review.teacherRequestId,safetyReviewDigest,localPublication:true},c);
   assert.ok(grant);
   c.max2_cutover=grant;
   c.max2_one_click_review=review;
   if(mode==='changed-receipt')review.jobRevision++;
   if(mode==='other-grant-device')grant.implementationSpec.deviceId='unrelated';
   delete c.max2_one_click_intent;
   if(mode==='damaged')delete c.max2_cutover.teacherRequestId;
   if(mode==='other-review')c.max2_one_click_review.jobId='different';
  }
  if(mode==='revoked')c.max2_release_reauthorization_required=true;
  if(mode==='changed-owner')c.owner_control_version++;
  await db.prepare("UPDATE dev_bridge_state SET metadata_json=? WHERE bridge_id='mel-autonomy-control'").bind(JSON.stringify(c)).run();
  if(mode==='stop')await f.stop();
  const bind=()=>preparePredeployRelease({DB:db,MEDIA_BUCKET:{head:async()=>null}});
  if(mode==='pause-race'){
   const prepare=db.prepare.bind(db);let stop;
   db.prepare=sql=>{
    if(!stop&&sql.includes('INSERT INTO dev_bridge_state')&&sql.includes('ON CONFLICT')){
     db.prepare=prepare;
     stop=f.stop();
     const stmt=prepare(sql),actual=stmt.bind.bind(stmt);
     stmt.bind=(...args)=>{const bound=actual(...args);return {run:async()=>{await stop;return bound.run();}}};
     return stmt;
    }
    return prepare(sql);
   };
   await assert.rejects(bind(),/PREDEPLOY_AUTONOMY_CONTROL_CHANGED/);
   assert.equal((await f.read()).owner_stopped,true);
   return;
  }
  await bind();
  const during=await f.read();
  assert.equal(during.paused,true);
  assert.equal(candidateLaunch(f.env,during),null);
  if(['pending','bound','other-device'].includes(mode)){
   assert.equal(during.max_remembered,true);
   assert.notEqual(during.max2_release_reauthorization_required,true);
   assert.equal(during.max2_cutover,undefined);
   assert.equal(during.max2_one_click_intent,undefined);
   assert.equal(during.max2_one_click_review,undefined);
   await bind();
  }
  f.env.MEL_DEPLOYED_GIT_SHA=nextSha;
  if(mode==='other-device')f.env.MEL_MAX2_ONE_CLICK_LOCAL_MODELS=f.env.MEL_MAX2_ONE_CLICK_LOCAL_MODELS.replace('test-pc','other-pc');
  const paused=await f.pause('release-launch-bootstrap','NEW_RELEASE_AWAITING_OWNER_LAUNCH');
  if(!['pending','bound'].includes(mode)){
   await f.resume(paused,()=>assert.fail('an invalid signal cannot authorize launch'));
   assert.equal((await f.read()).paused,true);return;
  }
  assert.equal((await f.restore(paused,async()=>({ok:true,readiness:{launch_ready:true,candidate_sha:sha,gate_digest:digest}}))).status,409);
  assert.equal((await f.read()).paused,true);
  assert.equal((await f.restore(paused)).status,200);
  await Promise.all(Array.from({length:8},async()=>f.resume(await f.read())));
  const live=await f.read();
  assert.equal(live.paused,false);
  assert.equal(live.launch_approved_sha,nextSha);
  assert.equal(candidateLaunch(f.env,live)?.deliveryRun,29);
  assert.equal(live.max2_continuity.decisionAt,scope.decisionAt);
  assert.ok(live.owner_control_version>scope.ownerControlVersion);
  assert.ok(max2OneClickIntentMatches(live.max2_one_click_intent,live,f.policy));
  assert.equal(live.max2_cutover,undefined);
  await f.stop();await bind();
  assert.equal((await f.read()).owner_stopped,true);
 });
}

test('preliminary release proof cannot start MAX before the final release pause',async t=>{
 const {readFile}=await import('node:fs/promises');
 const script=await readFile(new URL('../scripts/release-autonomy-deep-proof.sh',import.meta.url),'utf8');
 assert.ok(script.includes('x-mel-release-stage: before-proofs'));
 const {maybeHandleReleaseLaunchBootstrap}=await import('../src/evolution/release-launch-bootstrap.js');
 const f=await fixture(t),db=f.env.DB;
 const token='a'.repeat(64);
 f.env.MEL_LAUNCH_BOOTSTRAP_TOKEN=token;
 f.env.MEL_MAX2_LOCAL_PUBLICATION_ENABLED='OWNER_SIGNED_CANDIDATE';
 const hold=await f.pause('release-launch-bootstrap','NEW_RELEASE_AWAITING_OWNER_LAUNCH');
 await setOwnerMaxAutonomy(db,{source:'owner-release-command',reason:'owner-delivery-29',
  expected_updated_at:hold.updated_at,enabled:true,paused:false,launch_approved_sha:sha,launch_gate_digest:digest,max2_one_click_policy:f.policy});
 await preparePredeployRelease({DB:db,MEDIA_BUCKET:{head:async()=>null}});
 const pending=await f.read();
 f.env.MEL_DEPLOYED_GIT_SHA=nextSha;
 const phase=async preliminary=>{
  const result=await maybeHandleReleaseLaunchBootstrap(new Request('https://mel.test/api/internal/release-launch-bootstrap',{
   method:'POST',headers:{'x-mel-launch-bootstrap':token,'content-type':'application/json',
    ...(preliminary?{'x-mel-release-stage':'before-proofs'}:{})},body:JSON.stringify({phase:'pause'})}),f.env);
  assert.equal(result.status,200);
  assert.equal((await result.json()).status,'RELEASE_PAUSED');
 };
 await phase(true);await phase(true);
 const still=await f.read();
 assert.equal(still.updated_at,pending.updated_at);
 assert.equal(still.source,'release-predeploy-binder');
 await f.resume(still,()=>assert.fail('preliminary proof never starts a mission'));
 await phase(false);
 const ready=await f.read();
 assert.equal(ready.source,'release-launch-bootstrap');
 assert.equal((await f.restore(ready)).status,200);
 assert.equal(candidateLaunch(f.env,await f.read())?.deliveryRun,29);
 await f.stop();await phase(true);await phase(false);
 assert.equal((await f.read()).owner_stopped,true);
});
