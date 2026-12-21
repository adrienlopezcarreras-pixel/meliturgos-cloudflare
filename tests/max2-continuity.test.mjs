import test from 'node:test';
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
 return {env,launch,stop,pause,prepare,resume,policy,read:()=>getAutonomyControl(DB)};
}

for(const deployed of [sha,nextSha])test('owner schedule resumes once after verified release '+deployed[0],async t=>{
 const f=await fixture(t);
 const before=await f.pause('release-predeploy-binder','predeploy-release-safety');
 assert.equal(before.max_remembered,true);
 assert.equal((await f.resume(before,()=>assert.fail())).paused,true);
 f.env.MEL_DEPLOYED_GIT_SHA=deployed;
 const held=await f.pause('release-launch-bootstrap','NEW_RELEASE_AWAITING_OWNER_LAUNCH');
 assert.equal((await f.resume(held,async()=>({ok:false}))).paused,true);
 const results=await Promise.all(Array.from({length:8},()=>f.resume(held)));
 const live=await f.read();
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
 const hold=await f.pause('release-launch-bootstrap','NEW_RELEASE_AWAITING_OWNER_LAUNCH');
 const stopped=await f.resume(hold,async()=>{await f.stop();return f.prepare();});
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
 const results=await Promise.all(Array.from({length:8},()=>f.resume(paused)));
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
