import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from './helpers/sqlite-d1.mjs';
import {createGen2Runtime} from '../src/core/orchestrator/gen2-runtime.js';
import {checkCoreReaders,readCoreReaderCheck} from '../src/diagnostics/core-reader-check.js';
import {computeRoadmapTruth} from '../src/roadmap/roadmap-truth.js';
import {key} from '../src/diagnostics/core-reader-sample.js';

const sha='a'.repeat(40),other='b'.repeat(40),repo='adrienlopezcarreras-pixel/meliturgos-cloudflare';
const tool='github.actions.runs.read',branch='candidate/mel-clean-autonomy';
const phases=[{items:['MEL-SEC-03','MEL-REL-02'].map(id=>({id}))}];
const green={status:'completed',conclusion:'success'};
function evidence(){
 const ref={id:42,full_name:repo};
 const run=(id,name,head_branch)=>({...green,id,name,path:'.github/workflows/'+name+'.yml',event:'workflow_dispatch',
  head_branch,head_sha:sha,repository:ref,head_repository:ref,run_attempt:1,updated_at:'2026-02-01T10:02:00Z'});
 const ci=run(81,'full-candidate-ci',branch),deploy=run(82,'deploy-cloudflare-release','main');
 const job=(name,id,steps)=>({...green,name,run_id:id,run_attempt:1,head_sha:sha,steps:steps.map(name=>({...green,name}))});
 const suite=job('full-suite',81,['Install exact lockfile','Syntax','Full test suite','Generate SHA-bound mission test evidence',
  'Upload mission test evidence','Runtime dependency security gate','Upload runtime supply-chain attestation']);
 const release=job('deploy',82,['Deploy exact approved SHA to production','Verify owner auth binding and exact deployment immediately']);
 suite.completed_at='2026-02-01T10:00:00Z';ci.updated_at='2026-02-01T10:00:10Z';
 release.steps[0].started_at='2026-02-01T10:01:00Z';
 const artifacts=['founder-mission-test-evidence','runtime-supply-chain-attestation'].map((name,i)=>({
  name,id:100+i,expired:false,size_in_bytes:400,digest:'sha256:'+String(i+1).repeat(64),
  workflow_run:{id:81,head_branch:branch,head_sha:sha,repository_id:42,head_repository_id:42}}));
 return {ci,deploy,suite,release,artifacts};
}
async function fixture(t){
 const DB=sqliteD1({maintenanceFence:true});t.after(()=>DB.close());
 await DB.prepare(`CREATE TABLE audit_logs(id INTEGER PRIMARY KEY, timestamp INTEGER, action TEXT, path TEXT, details_json TEXT,
   client_ip TEXT, user_agent TEXT, request_method TEXT, response_status INTEGER, error_message TEXT, duration_ms INTEGER, created_at INTEGER)`).run();
 const now=Date.now()-1;
 const control={paused:false,max_autonomy:true,source:'owner-release-command',launch_approved_sha:sha,
  owner_control_version:now,launch_gate_digest:'f'.repeat(64),updated_at:now};
 const write=(values={})=>DB.prepare("INSERT OR REPLACE INTO dev_bridge_state VALUES(?,?,?,?)")
  .bind('mel-autonomy-control',now,'MAX_AUTONOMY',JSON.stringify({...control,...values})).run();
 await write();
 const f={calls:[],...evidence(),DB,write};
 const read=async(url,options={})=>{
  const u=new URL(String(url));
  assert.equal(options.method||'GET','GET');
  if(u.hostname==='raw.githubusercontent.com')return new Response('export async function classifySemanticOwnerIntent(){}');
  assert.equal(u.hostname,'api.github.com');
  const path=u.pathname.slice(('/repos/'+repo).length);
  if(!path)return Response.json({id:42,full_name:repo,default_branch:'main'});
  if(path.includes('/git/ref/'))return Response.json({object:{sha}});
  if(path.includes('/git/trees/'))return Response.json({truncated:false,tree:[{type:'blob',path:'src/evolution/semantic-intent.js',size:500}]});
  if(path.includes('/contents/'))return Response.json({sha:'blob',content:btoa('export async function classifySemanticOwnerIntent(){}'),encoding:'base64'});
  if(path==='/actions/runs')return Response.json({workflow_runs:[f.ci]});
  f.calls.push(path);
  if(f.before)await f.before();
  if(f.redirect)return Response.redirect('https://invalid.example/private',302);
  for(const entry of [f.ci,f.deploy])if(path==='/actions/workflows/'+entry.name+'.yml/runs'){
   assert.equal(u.searchParams.get('head_sha'),sha);
   assert.equal(u.searchParams.get('branch'),entry===f.ci?branch:'main');
   const rows=entry===f.ci&&f.duplicate?[f.duplicate,entry]:[entry];
   return Response.json({total_count:f.total??rows.length,workflow_runs:rows.slice(0,Number(u.searchParams.get('per_page')))});
  }
  if(path==='/actions/runs/81/artifacts')return Response.json({total_count:2,artifacts:f.artifacts});
  if(path==='/actions/runs/81/jobs')return Response.json({total_count:1,jobs:[f.suite]});
  if(path==='/actions/runs/82/jobs')return Response.json({total_count:1,jobs:[f.release]});
  throw Error('private upstream content');
 };
 const env={DB,MEL_GITHUB_REPOSITORY:repo,MEL_DEPLOYED_GIT_SHA:sha,MEL_AUTONOMY_ENGINE:'MAX2_ONLY',
  MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true',MEL_GITHUB_FETCH:read,MEL_PLATFORM_FETCH:read,
  AI:{run(){throw Error('NO_AI')}}};
 const runtime=()=>createGen2Runtime({env}).bus;
 return Object.assign(f,{runtime,tick:()=>checkCoreReaders(env,runtime),read:()=>readCoreReaderCheck(DB,Date.now(),sha),
  count:async(deployedSha=sha)=> (await computeRoadmapTruth(DB,phases,{deployedSha})).counts.VERIFIED_LIVE});
}

test('a successful history lookup alone proves neither security nor pre-deploy CI',async t=>{
 const f=await fixture(t);
 const recent=await f.runtime().execute(tool,{limit:1},{owner:'fixture',permissions:[]});
 assert.equal(recent.runs[0].id,81);
 assert.equal(await f.count(),0);
});

const ageSample=(f,ms)=>f.DB.prepare('UPDATE dev_bridge_state SET last_seen=? WHERE bridge_id=?')
 .bind(Date.now()-ms,key).run();
test('a running release is checked again after two minutes and needs both exact receipts',async t=>{
 const f=await fixture(t);
 Object.assign(f.deploy,{status:'in_progress',conclusion:null});
 assert.equal(await f.tick(),'MATCHED');
 assert.equal(await f.count(),0);
 assert.match((await f.read()).text,/deux minutes/);
 const reads=f.calls.length;
 await ageSample(f,100000);
 assert.equal(await f.tick(),'SKIPPED');
 assert.equal(f.calls.length,reads);
 Object.assign(f.deploy,green);
 await ageSample(f,120001);
 assert.deepEqual((await Promise.all([f.tick(),f.tick()])).sort(),['MATCHED','SKIPPED']);
 assert.equal(f.calls.length,reads+5);
 assert.equal(await f.count(),2);
 assert.equal(await f.count(other),0);
 assert.match((await f.read()).text,/CI #81.*#82/);
 await ageSample(f,130000);
 assert.equal(await f.tick(),'SKIPPED');
});

test('an unfinished release has one early read only and cannot override STOP or a failed release',async t=>{
 for(const scenario of ['pending','failed','stop','wrong-sha','artifact']){
  const f=await fixture(t);
  if(scenario==='artifact')f.artifacts[0].expired=true;
  else if(scenario==='failed')f.deploy.conclusion='failure';
  else Object.assign(f.deploy,{status:'in_progress',conclusion:null});
  if(scenario==='wrong-sha')f.deploy.head_sha=other;
  assert.equal(await f.tick(),'MATCHED');
  if(scenario==='stop')await f.write({owner_stopped:true});
  await ageSample(f,130000);
  if(scenario==='pending'){
    assert.equal(await f.tick(),'MATCHED');
    await ageSample(f,130000);
  }
  const reads=f.calls.length;
  assert.equal(await f.tick(),'SKIPPED',scenario);
  assert.equal(f.calls.length,reads);
  assert.equal(await f.count(),0);
 }
});
test('one live check links both receipts to the active build, deployment chronology and bus event',async t=>{
 const f=await fixture(t);
 const results=await Promise.all(Array.from({length:24},f.tick));
 assert.equal(results.filter(x=>x==='MATCHED').length,1);
 assert.equal(f.calls.length,5);
 assert.equal(await f.count(),2);
 assert.equal(await f.count(other),0);
 assert.match((await f.read()).text,/CI #81.*déploiement #82/);
 await f.DB.prepare("UPDATE audit_logs SET details_json=json_set(details_json,'$.event_id','wrong') WHERE json_extract(details_json,'$.capability')=?").bind(tool).run();
 assert.equal(await f.count(),0);
});
test('failed steps, stale revisions, ambiguous evidence and late CI leave the proof open',async t=>{
 for(const change of [
  f=>f.ci.head_sha=other, f=>f.deploy.head_sha=other, f=>f.ci.head_branch='main', f=>f.ci.repository.full_name='different/repo',
  f=>f.ci.status='in_progress', f=>f.ci.conclusion='failure', f=>f.deploy.conclusion='cancelled', f=>f.suite.run_attempt=2,
  f=>f.suite.steps[2].conclusion='failure', f=>f.suite.steps[5].conclusion='skipped', f=>f.suite.steps.push(f.suite.steps[3]),
  f=>f.release.steps[0].started_at=f.suite.completed_at, f=>f.artifacts[0].expired=true, f=>f.artifacts[0].workflow_run.id=82,
  f=>f.suite.completed_at='1', f=>f.ci.updated_at='1', f=>f.artifacts[1].digest='', f=>f.artifacts[1].name=f.artifacts[0].name, f=>f.artifacts.pop(), f=>f.redirect=true
 ]){
  const f=await fixture(t);change(f);
  assert.equal(await f.tick(),'MATCHED');
  assert.ok(f.calls.length>0);
  assert.equal(await f.count(),0,String(change));
  if(f.release.steps[0].started_at===f.suite.completed_at)assert.match((await f.read()).text,/avant la mise en production/);
  if(f.artifacts[0].expired)assert.match((await f.read()).text,/périmée/);
  assert.doesNotMatch((await f.read()).text,/CI #81|private|invalid.example/);
 }
});
test('a stop during observation discards the receipt even when the network read succeeds',async t=>{
 const f=await fixture(t);f.before=()=>f.write({paused:true,owner_stopped:true});
 assert.equal(await f.tick(),'DISCARDED');
 assert.equal(await f.count(),0);assert.equal(await f.read(),null);
});
test('a later failure hides the receipt and a generic success cannot recover it',async t=>{
 const f=await fixture(t);
 assert.equal(await f.tick(),'MATCHED');
 assert.equal(await f.count(),2);
 const at=Date.now();
 for(const status of ['FAILED','SUCCEEDED']){
  await f.DB.prepare('INSERT INTO audit_logs(action,created_at,details_json) VALUES(?,?,?)')
   .bind('capability_bus',at,JSON.stringify({event_id:crypto.randomUUID(),capability:tool,status})).run();
  assert.equal(await f.count(),0);
 }
});
test('a missing audit record cannot be reconstructed from a list of successful jobs',async t=>{
 const f=await fixture(t);
 await f.DB.prepare("CREATE TRIGGER skip_ci BEFORE INSERT ON audit_logs WHEN json_extract(NEW.details_json,'$.capability')='github.actions.runs.read' BEGIN SELECT RAISE(IGNORE); END").run();
 assert.equal(await f.tick(),'MATCHED');
 assert.equal(await f.count(),0);
 assert.match((await f.read()).text,/reçu de contrôle de la CI manque/);
});

test('a later dispatch cancelled before the original suite passed cannot hide its success',async t=>{
 const f=await fixture(t);
 f.duplicate={...f.ci,id:83,conclusion:'cancelled',updated_at:'2026-02-01T09:59:58Z'};
 assert.equal(await f.tick(),'MATCHED');
 assert.equal(await f.count(),2);
 assert.match((await f.read()).text,/CI #81/);
});
test('a later failure, unfinished attempt, conflicting timestamps or incomplete list cannot certify the release',async t=>{
 for(const change of [
  f=>f.duplicate.updated_at='2026-02-01T10:00:20Z',
  f=>f.duplicate.updated_at=f.ci.updated_at,
  f=>f.duplicate.conclusion='failure',
  f=>f.duplicate.status='queued',
  f=>f.duplicate.head_sha=other,
  f=>f.duplicate.updated_at=null,
  f=>f.duplicate.id=f.ci.id,
  f=>f.total=7,
 ]){
  const f=await fixture(t);
  f.duplicate={...f.ci,id:83,conclusion:'cancelled',updated_at:'2026-02-01T09:59:58Z'};
  change(f);assert.equal(await f.tick(),'MATCHED');
  assert.equal(await f.count(),0,String(change));
 }
});
