import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { max3ObservedLaunchControl, max3ObservedLaunchControlMatches } from '../src/evolution/max3-browser-launch-binding.js';
import { maxLaunchPresentation } from '../src/pages/max-launch-presentation.js';

const control={paused:true,max_autonomy:false,owner_control_version:7,updated_at:1200};
const runtime={engine:'MAX3_ONLY',runtime_enabled:true,disabled_reason:null};
const source=readFileSync(new URL('../src/pages/full-interface-v2.js',import.meta.url),'utf8');

test('observed owner control binding rejects stale versions, revisions and malformed state',()=>{
  const body=max3ObservedLaunchControl(control);
  assert.deepEqual(body,{observed_owner_control_version:7,observed_control_revision:1200});
  assert.equal(max3ObservedLaunchControlMatches(body,control),true);
  for(const changed of [{...control,owner_control_version:8},{...control,updated_at:1201},null]){
    assert.equal(max3ObservedLaunchControlMatches(body,changed),false);
  }
  for(const bad of [{...control,owner_control_version:'7'},{...control,updated_at:null},{...control,owner_control_version:0}]){
    assert.equal(max3ObservedLaunchControl(bad),null);
  }
  assert.equal(max3ObservedLaunchControlMatches({},control),false);
});

test('real browser handler binds launch, refuses incomplete snapshot and leaves STOP unbound',async()=>{
  const a=source.indexOf('async function requestMaxLaunch('),b=source.indexOf('const topMax=',a);
  assert.ok(a>=0&&b>a);
  let snapshot={runtime_configuration:runtime,control};
  const calls=[],feedback={};
  const request=runInNewContext(source.slice(a,b)+'\nrequestMaxLaunch',{
    pendingMaxLaunch:false,pendingAutonomyActions:new Set(),syncMaxLaunchControls:()=>{},
    reloadAutonomyAfterAction:async()=>snapshot,maxLaunchPresentation,max3ObservedLaunchControl,
    isReleaseAutonomyPause:()=>false,autonomyAction:async(...args)=>{calls.push(args);return {ok:true}},
  });
  await request({},feedback);
  assert.equal(calls.length,1);
  assert.equal(calls[0][1],'/api/gen2/autonomy/max');
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0][2])),{enabled:true,expected_engine:'MAX3_ONLY',observed_owner_control_version:7,observed_control_revision:1200});
  snapshot={runtime_configuration:runtime,control:{...control,updated_at:null}};
  await request({},feedback);
  assert.equal(calls.length,1);
  assert.match(feedback.textContent,/État propriétaire non confirmé/);
  snapshot=null;
  await request({},feedback);
  assert.equal(calls.length,1);
  snapshot={runtime_configuration:runtime,control:{paused:false,max_autonomy:true}};
  await request({textContent:'Arrêter MAX'},feedback);
  assert.deepEqual(JSON.parse(JSON.stringify(calls[1][2])),{enabled:false,expected_engine:'MAX3_ONLY'});
});

test('server guard precedes launch preparation and the existing compare-and-set',()=>{
  const api=readFileSync(new URL('../src/evolution/autonomy-api.js',import.meta.url),'utf8');
  const route=api.slice(api.indexOf('if (isMax) {'));
  const check=route.indexOf("if(enabled&&body?.expected_engine==='MAX3_ONLY'&&!max3ObservedLaunchControlMatches(body,current))");
  assert.ok(check>route.indexOf('const current = await getAutonomyControl'));
  assert.ok(check<route.indexOf('prepared = await prepareLaunch'));
  assert.match(route,/MAX3_LAUNCH_CONTROL_CHANGED/);
  assert.match(route,/enabled \? \{ expected_updated_at: current.updated_at \}/);
});

test('a completed release allows the explicit MAX3 click without a preliminary resume or external connector check',async()=>{
  const text=readFileSync(new URL('../src/evolution/autonomy-control.js',import.meta.url),'utf8');
  const classifier=text.match(/export (function isReleaseAutonomyPause\(control\) \{[\s\S]*?\n\})/);
  assert.ok(classifier);
  const isReleaseAutonomyPause=runInNewContext('('+classifier[1]+')');
  const finished={...control,source:'release-launch-bootstrap',reason:'NEW_RELEASE_AWAITING_OWNER_LAUNCH'};
  assert.equal(isReleaseAutonomyPause(finished),true);
  const a=source.indexOf('async function requestMaxLaunch('),b=source.indexOf('const topMax=',a);
  assert.ok(a>=0&&b>a);
  let snapshot={runtime_configuration:runtime,control:finished};
  const calls=[];
  const request=runInNewContext(source.slice(a,b)+'\nrequestMaxLaunch',{
    pendingMaxLaunch:false,pendingAutonomyActions:new Set(),syncMaxLaunchControls:()=>{},
    reloadAutonomyAfterAction:async()=>snapshot,maxLaunchPresentation,max3ObservedLaunchControl,
    isReleaseAutonomyPause,autonomyAction:async(...args)=>{calls.push(args);return {ok:true}},
  });
  await request({},{});
  assert.equal(calls.length,1);
  assert.equal(calls[0][1],'/api/gen2/autonomy/max');
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0][2])),{
    enabled:true,expected_engine:'MAX3_ONLY',observed_owner_control_version:7,observed_control_revision:1200,
  });
  for(const delta of [
    {source:'release-predeploy-binder',reason:'predeploy-release-safety'},
    {reason:'predeploy-release-safety'},{repair:{}},{repair_invalid:true},{owner_stopped:true},
    {max_autonomy:true},{updated_at:null},
  ]){
    snapshot={runtime_configuration:runtime,control:{...finished,...delta}};
    await request({},{});
    assert.equal(calls.length,1,JSON.stringify(delta));
  }
  for(const change of [{runtime_enabled:false},{disabled_reason:'DISABLED'},{engine:'MAX2_ONLY'}]){
    assert.equal(maxLaunchPresentation({...runtime,...change},finished,true).disabled,true);
  }
  assert.equal(maxLaunchPresentation(runtime,{...finished,source:'unverified'},true).disabled,true);
});
