import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {canContinue,continueAfterRelease} from '../src/max3/release-continuity.js';
import {cloudReady,cloudStep} from '../src/max3/cloud.js';
import {REPAIR_RELEASE_GATES} from '../src/evolution/verified-repair-release.js';
import {getAutonomyControl,setAutonomyControl,autonomyControlCasValues} from '../src/evolution/autonomy-control.js';
import {readMaintenanceFence} from '../src/maintenance/maintenance-gate.js';
import {maxLaunchPresentation} from '../src/pages/max-launch-presentation.js';
import {promotionReady,verifyDispatch,reconcileWake} from '../scripts/max3-release-policy.mjs';
import {releaseBranch} from '../src/max3/cloud-runner.js';

const sha='a'.repeat(40),old='b'.repeat(40),repo='adrienlopezcarreras-pixel/meliturgos-cloudflare';
const repository={full_name:repo};
const run={id:123,head_sha:sha,path:'.github/workflows/deploy-cloudflare-release.yml',head_branch:'main',
  status:'completed',conclusion:'success',event:'workflow_dispatch',run_attempt:2,repository,head_repository:repository};
const jobs=REPAIR_RELEASE_GATES.map(name=>({name,status:'completed',started_at:'2020-01-01T00:00:00Z',
  completed_at:'2090-01-01T00:00:00Z',conclusion:name==='full-autonomy-certification'?'skipped':'success'}));
const env={MEL_AUTONOMY_ENGINE:'MAX3_ONLY',MAX3_ASSIGNMENT_ENABLED:'false',MAX3_CLOUD_ENABLED:'true'};
const proof={ok:true,launch_ready:true,candidate_sha:sha,gate_digest:'c'.repeat(64)};
function github(info=run,list=jobs){
  return async (url,opt)=>{
    assert.equal(opt.redirect,'manual');
    assert.equal(opt.headers.authorization,'Bearer fixture');
    const base='https://api.github.com/repos/'+repo+'/actions/runs/123';
    if(url===base)return Response.json(info);
    assert.equal(url,base+'/attempts/2/jobs?per_page=100');
    return Response.json({total_count:list.length,jobs:list});
  };
}
async function fixture(t){
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  sql.exec("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT,applied_at INTEGER); INSERT INTO schema_migrations VALUES(999,'fixture',1); CREATE TABLE dev_bridge_state(bridge_id TEXT PRIMARY KEY,last_seen INTEGER,status TEXT,metadata_json TEXT); CREATE TABLE dev_jobs(status TEXT)");
  function query(q,args=[]){return {bind:(...v)=>query(q,v),first:()=>sql.prepare(q).get(...args),run:()=>sql.prepare(q).run(...args)}}
  const db={prepare:query};
  const initial=await setAutonomyControl(db,{paused:false,max_autonomy:true,source:'owner-ui-launch-gate',
    reason:'owner-max-autonomy',launch_approved_sha:old,launch_gate_digest:proof.gate_digest});
  await setAutonomyControl(db,{paused:true,max_autonomy:false,source:'release-predeploy-binder',reason:'predeploy-release-safety'});
  await setAutonomyControl(db,{paused:true,max_autonomy:false,source:'release-launch-bootstrap',reason:'NEW_RELEASE_AWAITING_OWNER_LAUNCH'});
  return {env:{...env,DB:db},control:await getAutonomyControl(db),sha,version:initial.owner_control_version,
    runId:123,token:'fixture',fetchImpl:github(),readFence:readMaintenanceFence,readiness:async()=>proof,
    save:setAutonomyControl,read:getAutonomyControl};
}
test('real control keeps owner choice across both release writes and admits just one mission',async t=>{
  const f=await fixture(t);
  const view=maxLaunchPresentation({engine:'MAX3_ONLY'},f.control,true);
  assert.equal(view.label,'Arrêter MAX');assert.equal(view.disabled,false);
  const result=await continueAfterRelease(f);
  assert.ok(cloudReady(env,result.control,sha),result.reason);
  assert.equal(result.control.owner_control_version,f.version);
  assert.equal((await continueAfterRelease(f)).reason,'CONTROL_CHANGED');
  const cas=autonomyControlCasValues(result.control,{exact:true});
  const claim=run_id=>cloudStep(f.env.DB,{sha,run_id},{action:'claim',version:f.version},cas,['MEL-LIFE-01']);
  assert.equal((await claim(5)).status,'CLAIMED');
  assert.equal((await claim(6)).status,'IDLE');
});
test('operator STOP before or during validation always wins',async t=>{
  const f=await fixture(t);
  for(const other of [{owner_stopped:true},{max_remembered:false},{repair:{}},{repair_invalid:true},
    {max2_cutover:{}},{max2_release_reauthorization_required:true},{source:'owner-ui'},{reason:'OWNER_STOP'},
    {owner_control_version:f.version+1},{source:'release-rollback-restore'}])
    assert.equal(canContinue(env,{...f.control,...other},f.version),false);
  const stop=async()=>{await f.save(f.env.DB,{paused:true,max_autonomy:false,source:'owner-ui',reason:'owner-stop'});return proof};
  assert.equal((await continueAfterRelease({...f,readiness:stop})).reason,'CONTROL_CHANGED');
  const stopped=await f.read(f.env.DB);
  assert.equal(stopped.owner_stopped,true);
  assert.equal(stopped.max_remembered,false);
  assert.equal((await continueAfterRelease({...f,control:stopped})).reason,'CONTROL_NOT_READY');
});
test('temporary failures never rewrite the owner decision and next wake retries',async t=>{
  const f=await fixture(t);
  for(const change of [{fetchImpl:github({...run,head_sha:old})},{fetchImpl:github({...run,status:'in_progress'})},
    {fetchImpl:github(run,jobs.slice(1))},{fetchImpl:github(run,jobs.map(j=>({...j,conclusion:'skipped'})))},
    {fetchImpl:async()=>{throw Error('offline')}},{readiness:async()=>({...proof,candidate_sha:old})},
    {readFence:async()=>({paused:true})},{version:0},{runId:0},{readiness:async()=>({...proof,launch_ready:false})}]){
    assert.ok((await continueAfterRelease({...f,...change})).reason);
    assert.deepEqual(await f.read(f.env.DB),f.control);
  }
  assert.ok((await continueAfterRelease(f)).control);
});

const active={ok:true,cloud_ready:true,paused:false,max_autonomy:true,owner_stopped:false,max_remembered:true,
  repairing:false,repair_state_invalid:false,launch_approved_sha:old,deployed_sha:old};
const ci={...run,head_branch:'candidate/mel-clean-autonomy',path:'.github/workflows/full-candidate-ci.yml'};
const api=async path=>path.startsWith('/branches/')?{protected:true,commit:{sha}}:
  path.includes('full-candidate-ci.yml')?{workflow_runs:[ci]}:{total_count:1,jobs:[{name:'full-suite',status:'completed',conclusion:'success'}]};
test('automatic promotion requires protected main, candidate and a full green suite, no token to public control',async()=>{
  const workflow={GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:repo,GITHUB_REF:'refs/heads/main',GITHUB_SHA:sha,
    EXPECTED_SHA:sha,GH_TOKEN:'fixture',GITHUB_EVENT_NAME:'workflow_dispatch',RELEASE_BRANCH:'release/mel-hardware-v0.1.0',
    APPROVAL:'AUTONOMOUS_POLICY',AUTONOMOUS_DISPATCH:'true'};
  const fetchImpl=async(url,opt)=>{
    if(url.startsWith('https://api.github.com/'))return Response.json(await api(url.split(repo)[1]));
    assert.equal(opt.headers,undefined);
    return Response.json(active);
  };
  await verifyDispatch(workflow,fetchImpl);
  await assert.rejects(verifyDispatch({...workflow,GITHUB_SHA:old},fetchImpl));
  for(const edit of [{paused:true},{owner_stopped:true},{repairing:true},{cloud_ready:false},{deployed_sha:sha}])
    assert.equal(await promotionReady(api,sha,async()=>Response.json({...active,...edit})),false);
  for(const part of ['candidate/','full-candidate-ci','/jobs?'])
    assert.equal(await promotionReady(path=>path.includes(part)?{}:api(path),sha,fetchImpl),false);
});
test('catch-up follows the serving SHA while main advances, no duplicate wake or force',async()=>{
  const pending={...active,paused:true,max_autonomy:false,cloud_ready:false,source:'release-launch-bootstrap',
    reason:'NEW_RELEASE_AWAITING_OWNER_LAUNCH',updated_at:Date.now(),release_run_id:123,deployed_sha:sha};
  const fetchImpl=(url,opt)=>url.startsWith('https://api.github.com/')?github()(url,opt):Response.json(pending);
  let pointer=old,requests=0;
  async function router(path,opts){
    if(path==='/git/ref/heads/'+releaseBranch)return {object:{sha:pointer}};
    if(path==='/git/refs/heads/'+releaseBranch){
      assert.deepEqual(opts.payload,{sha,force:false}); pointer=sha;return;
    }
    if(path.includes('/runs?'))return {workflow_runs:requests?[{status:'queued'}]:[]};
    if(path==='/branches/main')return {commit:{sha:'d'.repeat(40)}};
    assert.equal(path,'/actions/workflows/max3-cloud.yml/dispatches');
    assert.equal(opts.payload.ref,releaseBranch);
    requests++;
  }
  await reconcileWake(router,'fixture',fetchImpl);await reconcileWake(router,'fixture',fetchImpl);
  assert.equal(requests,1);
});

test('hourly reconciler dispatches exactly the tested protected version, without a second owner start',async()=>{
  const {requestAutonomousRelease,RELEASE_BRANCH}=await import('../scripts/mel-autonomous-release-dispatch.mjs');
  const sent=[];
  let pointer=old;
  const fetchImpl=async(url,opt)=>{
    if(url.includes('workers.dev/')){assert.equal(opt.headers,undefined);return Response.json(active)}
    const path=url.split(repo)[1];
    if(path==='/branches/'+RELEASE_BRANCH)return Response.json({protected:true,commit:{sha:pointer}});
    if(path==='/git/refs/heads/'+RELEASE_BRANCH){
      assert.deepEqual(JSON.parse(opt.body),{sha,force:false});pointer=sha;return Response.json({});
    }
    if(path.startsWith('/actions/workflows/deploy-cloudflare-release.yml/runs'))return Response.json({workflow_runs:[]});
    if(path.endsWith('/dispatches')){sent.push(JSON.parse(opt.body));return new Response(null,{status:204})}
    return Response.json(await api(path));
  };
  const result=await requestAutonomousRelease({max3Policy:true,fetchImpl,token:'fixture'});
  assert.equal(result.accepted,true);
  assert.deepEqual(sent,[{ref:'main',inputs:{release_branch:RELEASE_BRANCH,expected_sha:sha,
    approval:'AUTONOMOUS_POLICY',autonomous_release:'true',owner_max_autorelease:'false'}}]);
});

test('during predeploy STOP stays clickable and the new Worker reports automatic verification',async t=>{
  const f=await fixture(t);
  const control={...f.control,source:'release-predeploy-binder',reason:'predeploy-release-safety'};
  assert.equal(maxLaunchPresentation({engine:'MAX3_ONLY'},control,true).label,'Arrêter MAX');
  const {maybeHandleReleaseLaunchBootstrap}=await import('../src/evolution/release-launch-bootstrap.js');
  const readPause=async()=>{
    const token='c'.repeat(64);
    const req=new Request('https://mel.test/api/internal/release-launch-bootstrap',{
      method:'POST',headers:{'x-mel-launch-bootstrap':token,'content-type':'application/json'},
      body:JSON.stringify({phase:'pause'})});
    const result=await maybeHandleReleaseLaunchBootstrap(req,{...f.env,MEL_DEPLOYED_GIT_SHA:sha,MEL_LAUNCH_BOOTSTRAP_TOKEN:token});
    assert.equal(result.status,200);return result.json();
  };
  globalThis.MEL_MAX3_OWNER_GENERATION=f.version;
  globalThis.MEL_MAX3_RELEASE_RUN_ID=123;
  t.after(()=>{delete globalThis.MEL_MAX3_OWNER_GENERATION;delete globalThis.MEL_MAX3_RELEASE_RUN_ID});
  const waiting=await readPause();
  assert.equal(waiting.owner_launch_required,false);
  assert.equal(waiting.automatic_resume_pending,true);
  assert.equal(waiting.autonomy_started,false);
  await f.save(f.env.DB,{source:'owner-ui',reason:'owner-stop',paused:true,max_autonomy:false});
  assert.equal((await readPause()).owner_launch_required,true);
});
