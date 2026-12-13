import {mainQualificationPaths,routeMainQualification} from '../scripts/ci/main-qualification-router.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {awaitStableMain,QUIET_MS,MAX_WAIT_MS,POLL_MS,FINISH_GRACE_MS,MAX_RELATION_CHECKS,hasAdvancedQualification,noopSnapshot,readReleaseIgnorePatterns,planMainReleaseRequest,inspectMainReleaseRequest} from '../scripts/ci/candidate-sync-coalescence.mjs';
const a='a'.repeat(40),b='b'.repeat(40),c='c'.repeat(40),d='d'.repeat(40);
async function simulate(readRefs,opts={}){
 let time=0;const sleeps=[];
 const result=await awaitStableMain({readRefs:()=>readRefs(time),now:()=>time,sleep:async ms=>{assert.ok(ms>0);sleeps.push(ms);time+=ms;},...opts});
 return {...result,sleeps};
}
test('already synchronized refs consume no debounce runner time',async()=>{
 const p=await simulate(()=>({main:a,candidate:a}));
 assert.equal(p.reason,'already-synchronized');assert.equal(p.elapsed,0);assert.deepEqual(p.sleeps,[]);
 assert.equal(noopSnapshot(p),'noop_main='+a+'\nnoop_candidate='+a+'\n');
});
test('single merge waits only the configured quiet window',async()=>{
 const p=await simulate(()=>({main:b,candidate:a}));
 assert.equal(p.reason,'quiet');assert.equal(p.main,b);assert.equal(p.elapsed,QUIET_MS);
});
test('successive merges reset the quiet window but qualify only the latest main',async()=>{
 const p=await simulate(t=>({main:t<60_000?b:t<120_000?c:d,candidate:a}));
 assert.equal(p.reason,'bounded');assert.equal(p.main,d);assert.equal(p.elapsed,MAX_WAIT_MS);
});
test('a sustained merge storm cannot starve the synchronizer',async()=>{
 const p=await simulate(t=>({main:Math.floor(t/POLL_MS)%2?b:c,candidate:a}));
 assert.equal(p.reason,'bounded');assert.equal(p.elapsed,MAX_WAIT_MS);
});
test('concurrent sync exits early, missing refs fail closed',async()=>{
 const p=await simulate(t=>({main:b,candidate:t<45_000?a:b}));
 assert.equal(p.reason,'already-synchronized');assert.equal(p.elapsed,45_000);
 await assert.rejects(simulate(()=>({main:b,candidate:'missing'})),/refs unavailable/);
 await assert.rejects(simulate(()=>({main:b,candidate:a}),{quietMs:10,maxWaitMs:1,pollMs:1}),/bounds/);
});
test('only automatic main synchronization waits and every real candidate change still receives exact full CI',()=>{
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
 const sync=read('.github/workflows/candidate-fast-forward.yml');
 const full=read('.github/workflows/full-candidate-ci.yml');
 assert.match(sync,/name: Coalesce successive main pushes\n        if: github\.event_name == 'push'\n        run: node scripts\/ci\/candidate-sync-coalescence\.mjs/);
 assert.ok(sync.indexOf('run: node scripts/ci/candidate-sync-coalescence.mjs')<sync.indexOf('git fetch --quiet origin main'));
 assert.match(sync,/cancel-in-progress: false/);
 assert.match(sync,/git push origin origin\/main:refs\/heads\/candidate\/mel-clean-autonomy/);
 assert.match(full,/push:\n    branches:\n      - candidate\/mel-clean-autonomy/);
 assert.match(full,/npm test 2>&1/);
 assert.match(full,/name: founder-mission-test-evidence/);
 assert.match(full,/name: Runtime dependency security gate/);
});

test('only an advanced active run on the exact candidate SHA receives bounded finish grace',async()=>{
 const row={head_branch:'candidate/mel-clean-autonomy',head_sha:a,status:'in_progress',run_started_at:new Date(-120_000).toISOString()};
 assert.equal(hasAdvancedQualification([row],a,180_000),true);
 assert.equal(hasAdvancedQualification([{...row,status:'queued'}],a,180_000),false);
 assert.equal(hasAdvancedQualification([{...row,head_sha:b}],a,180_000),false);
 assert.equal(hasAdvancedQualification([{...row,run_started_at:new Date(100_000).toISOString()}],a,180_000),false);
 assert.equal(hasAdvancedQualification([{...row,run_started_at:'invalid'}],a,180_000),false);
 let polls=0;
 const completed=await simulate(()=>({main:b,candidate:a}),{readActiveRuns:async()=>++polls<=2?[row]:[]});
 assert.equal(completed.reason,'qualification-finished');
 assert.equal(completed.elapsed,QUIET_MS+2*POLL_MS);
 const stuck=await simulate(()=>({main:b,candidate:a}),{readActiveRuns:async()=>[row]});
 assert.equal(stuck.reason,'qualification-grace-ended');
 assert.equal(stuck.elapsed,QUIET_MS+FINISH_GRACE_MS);
 const storm=await simulate(time=>({main:Math.floor(time/POLL_MS)%2?b:c,candidate:a}),{readActiveRuns:async()=>[row]});
 assert.equal(storm.elapsed,MAX_WAIT_MS+FINISH_GRACE_MS);
 const unavailable=await simulate(()=>({main:b,candidate:a}),{readActiveRuns:async()=>{throw Error('API unavailable');}});
 assert.equal(unavailable.elapsed,QUIET_MS);
 const moved=await simulate(time=>({main:b,candidate:time<=QUIET_MS?a:c}),{readActiveRuns:async()=>[row]});
 assert.equal(moved.elapsed,QUIET_MS+POLL_MS);
 const synchronized=await simulate(time=>({main:b,candidate:time<=QUIET_MS?a:b}),{readActiveRuns:async()=>[row]});
 assert.equal(synchronized.reason,'already-synchronized');
 assert.equal(synchronized.elapsed,QUIET_MS+POLL_MS);
});


test('verified no-op ancestry avoids quiet wait without affecting actual fast-forwards',async()=>{
 for(const relation of ['contains-main','diverged']){
  const p=await simulate(()=>({main:b,candidate:a}),{readRelation:async()=>relation});
  assert.equal(p.reason,'proven-noop-'+relation);
  assert.equal(p.elapsed,0);assert.equal(p.main,b);assert.equal(p.candidate,a);assert.deepEqual(p.sleeps,[]);
 }
 const ff=await simulate(()=>({main:b,candidate:a}),{readRelation:async()=>'fast-forward'});
 assert.equal(ff.elapsed,QUIET_MS);
 const unavailable=await simulate(()=>({main:b,candidate:a}),{readRelation:async()=>{throw Error('fetch unavailable')}});
 assert.equal(unavailable.elapsed,QUIET_MS);
 let reads=0,relations=0;
 const changed=await simulate(()=>({main:++reads===1?b:c,candidate:a}),{readRelation:async()=>++relations===1?'diverged':'fast-forward'});
 assert.equal(changed.reason,'quiet');assert.equal(changed.main,c);assert.equal(changed.elapsed,QUIET_MS);
});
test('writer rechecks no-op shortcut snapshot before existing ancestry and proof gates',()=>{
 const w=readFileSync(new URL('../.github/workflows/candidate-fast-forward.yml',import.meta.url),'utf8');
 assert.match(w,/NOOP_MAIN: .*steps\.coalesce\.outputs\.noop_main/);
 assert.match(w,/NOOP_CANDIDATE: .*steps\.coalesce\.outputs\.noop_candidate/);
 assert.ok(w.indexOf('CANDIDATE_NOOP_PROOF_SUPERSEDED')<w.indexOf('git merge-base --is-ancestor'));
 assert.match(w,/CANDIDATE_NOOP_PROOF_SUPERSEDED; restoring coalescence"\n            CANDIDATE_FORCE_DEBOUNCE=1 node scripts\/ci\/candidate-sync-coalescence\.mjs/);
 assert.match(w,/git push origin origin\/main:refs\/heads\/candidate\/mel-clean-autonomy/);
});


test('initial ancestry proof still runs when the first remote read consumes time',async()=>{
 let time=0;
 const result=await awaitStableMain({readRefs:async()=>{time+=300;return {main:b,candidate:a};},now:()=>time,sleep:async ms=>{time+=ms;},readRelation:async()=>{time+=100;return 'diverged';}});
 assert.equal(result.reason,'proven-noop-diverged');assert.equal(result.elapsed,700);
});


test('candidate movement during coalescence can prove a no-op immediately',async()=>{
 let checks=0;
 const result=await simulate(time=>({main:b,candidate:time<45_000?a:c}),{
  readRelation:async refs=>{checks++;return refs.candidate===a?'fast-forward':'diverged';}
 });
 assert.equal(result.reason,'proven-noop-diverged');
 assert.equal(result.main,b);assert.equal(result.candidate,c);
 assert.equal(result.elapsed,45_000);assert.equal(checks,2);
});
test('candidate movement rechecks ancestry with a fixed fetch budget',async()=>{
 let checks=0;
 const result=await simulate(time=>({main:b,candidate:Math.floor(time/POLL_MS)%2?a:c}),{
  readRelation:async()=>{checks++;return 'fast-forward';}
 });
 assert.equal(result.reason,'quiet');assert.equal(result.elapsed,QUIET_MS);
 assert.equal(checks,MAX_RELATION_CHECKS);
 let mainChecks=0;
 const storm=await simulate(time=>({main:Math.floor(time/POLL_MS)%2?b:c,candidate:a}),{
  readRelation:async()=>{mainChecks++;return 'fast-forward';}
 });
 assert.equal(storm.reason,'bounded');assert.equal(storm.elapsed,MAX_WAIT_MS);assert.equal(mainChecks,1);
});

test('equal-ref shortcut carries both refs to the existing writer revalidation',async()=>{
 const p=await simulate(time=>({main:b,candidate:time<45_000?a:b}));
 assert.equal(noopSnapshot(p),'noop_main='+b+'\nnoop_candidate='+b+'\n');
 const changed=await simulate(()=>({main:c,candidate:b}));
 assert.equal(changed.elapsed,QUIET_MS);assert.equal(noopSnapshot(changed),'');
});
test('only valid early exit snapshots generate writer proof outputs',()=>{
 for(const reason of ['proven-noop-contains-main','proven-noop-diverged']){
  assert.equal(noopSnapshot({reason,main:b,candidate:a}),'noop_main='+b+'\nnoop_candidate='+a+'\n');
 }
 for(const p of [{reason:'already-synchronized',main:a,candidate:b},{reason:'already-synchronized',main:a},{reason:'quiet',main:a,candidate:b},{reason:'proven-noop-other',main:a,candidate:b},{reason:'proven-noop-diverged',main:a,candidate:a}]){
  assert.equal(noopSnapshot(p),'');
 }
 const source=readFileSync(new URL('../scripts/ci/candidate-sync-coalescence.mjs',import.meta.url),'utf8');
 assert.match(source,/const snapshot=noopSnapshot\(result\);/);
 assert.match(source,/if\(process\.env\.GITHUB_OUTPUT&&snapshot\)appendFileSync\(process\.env\.GITHUB_OUTPUT,snapshot\)/);
});


test('main release routing preserves real changes and suppresses only verified CI-only diffs',()=>{
 const yaml=readFileSync(new URL('../.github/workflows/mel-autonomous-production-release.yml',import.meta.url),'utf8');
 const policy=readFileSync(new URL('../scripts/ci/main-release-path-policy.json',import.meta.url),'utf8');
 const patterns=readReleaseIgnorePatterns(policy);assert.ok(patterns.includes('.github/workflows/candidate-fast-forward.yml'));
 const make=files=>({status:'ahead',base_commit:{sha:a},merge_base_commit:{sha:a},files});
 const row=(filename,status='modified',extra={})=>({filename,status,...extra});
 const args={main:b,release:a,runs:[],patterns,now:7200000};
 const plan=files=>planMainReleaseRequest({...args,comparison:make(files)});
 assert.equal(plan([row('scripts/ci/example.mjs'),row('.github/workflows/candidate-fast-forward.yml')]).reason,'CI_ONLY_DIFF');
 assert.equal(plan([row('tests/ci-example.test.mjs'),row('src/index.js')]).request,true);
 assert.equal(plan([row('tests/ci-moved.test.mjs','renamed',{previous_filename:'src/index.js'})]).request,true);
 assert.equal(plan([row('tests/ci-moved.test.mjs','renamed')]).reason,'UNVERIFIED_RENAME_SOURCE');
 assert.equal(plan(Array.from({length:300},(_,i)=>row('scripts/ci/'+i+'.mjs'))).request,true);
 assert.equal(planMainReleaseRequest({...args,comparison:{...make([row('scripts/ci/a.mjs')]),merge_base_commit:{sha:c}}}).request,true);
 assert.equal(readReleaseIgnorePatterns(policy.replace('"ignore"','"unknown"')),null);
 assert.equal(readReleaseIgnorePatterns(policy.replace('"scripts/ci/**"','"!scripts/ci/**"')),null);
});
test('router batches active, recent and exact already-attempted releases without authorizing mutations',()=>{
 const args={main:b,release:a,now:7200000};
 const old=new Date(0).toISOString(),recent=new Date(7199000).toISOString();
 assert.equal(planMainReleaseRequest({...args,runs:[{status:'in_progress'}]}).reason,'ACTIVE_PRODUCTION_RELEASE');
 assert.equal(planMainReleaseRequest({...args,runs:[{status:'completed',created_at:recent}]}).reason,'RELEASE_BATCH_WINDOW');
 assert.equal(planMainReleaseRequest({...args,runs:[{status:'completed',created_at:old,head_sha:b,conclusion:'failure'}]}).reason,'EXACT_MAIN_ALREADY_ATTEMPTED');
 assert.equal(planMainReleaseRequest({...args,runs:[{status:'completed',created_at:'invalid'}]}).request,true);
 assert.equal(planMainReleaseRequest({...args,main:a,runs:[]}).reason,'POINTER_WITHOUT_EXACT_ATTEMPT');
});
test('router API uses only reads, binds policy to exact main, and never suppresses unknown evidence',async()=>{
 const repository='adrienlopezcarreras-pixel/meliturgos-cloudflare';
 const yaml=readFileSync(new URL('../.github/workflows/mel-autonomous-production-release.yml',import.meta.url),'utf8');
 const policy=readFileSync(new URL('../scripts/ci/main-release-path-policy.json',import.meta.url),'utf8');
 let calls=[],moved=false,mainReads=0;
 const fetchImpl=async(url,options)=>{
  assert.ok(!options.method||options.method==='GET');calls.push(url);
  let value;
  if(url.endsWith('/branches/main'))value={commit:{sha:moved&&++mainReads>1?c:b}};
  else if(url.endsWith('/branches/release/mel-hardware-v0.1.0'))value={commit:{sha:a}};
  else if(url.includes('/actions/workflows/'))value={workflow_runs:[]};
  else if(url.includes('/contents/')){assert.ok(url.endsWith('?ref='+b));value={encoding:'base64',content:Buffer.from(policy).toString('base64')};}
  else if(url.includes('/compare/'))value={status:'ahead',base_commit:{sha:a},merge_base_commit:{sha:a},files:[{filename:'scripts/ci/example.mjs',status:'modified'}]};
  else throw Error('unexpected URL');
  return {ok:true,json:async()=>value};
 };
 assert.equal((await inspectMainReleaseRequest({repository,token:'fixture',fetchImpl,now:7200000})).reason,'CI_ONLY_DIFF');
 assert.equal(calls.length,6);
 moved=true;mainReads=0;
 assert.equal((await inspectMainReleaseRequest({repository,token:'fixture',fetchImpl})).reason,'MAIN_MOVED_DURING_OBSERVATION');
 assert.equal((await inspectMainReleaseRequest({repository,token:'fixture',fetchImpl:async()=>({ok:false})})).request,true);
 assert.equal((await inspectMainReleaseRequest({repository:'foreign/repo',token:'fixture',fetchImpl})).request,true);
 const workflow=readFileSync(new URL('../.github/workflows/candidate-fast-forward.yml',import.meta.url),'utf8');
 assert.match(workflow,/run: node scripts\/ci\/candidate-sync-coalescence\.mjs --route-release-request/);
 assert.doesNotMatch(yaml,/^  push:/m);
 assert.match(yaml,/^  workflow_call:/m);
});

test('consolidated main proof families are CI-only, without hiding product or publication changes',()=>{
 const patterns=readReleaseIgnorePatterns(readFileSync(new URL('../scripts/ci/main-release-path-policy.json',import.meta.url),'utf8'));
 const paths=[".github/workflows/linux-main-specialized-ci.yml",".github/workflows/main-authenticated-proofs.yml",".github/workflows/companion-resource-stage-readonly.yml",".github/workflows/gen2-36-authenticated-provider-smokes.yml","tests/companion-auth-bootstrap.test.mjs","tests/gen2/platform-auth-smoke-workflow.test.mjs","tests/release-weekly-heavy-proofs.test.mjs"];
 const plan=files=>planMainReleaseRequest({main:b,release:a,runs:[],patterns,now:7200000,comparison:{status:'ahead',base_commit:{sha:a},merge_base_commit:{sha:a},files}});
 const rows=paths.map(filename=>({filename,status:'modified'}));
 assert.equal(plan(rows).reason,'CI_ONLY_DIFF');
 for(const filename of ['src/devices/computer-companion-api.js','assets/MEL-Computer-Companion.ps1','dist/MEL-Computer-Companion.ps1','.github/workflows/deploy-cloudflare-release.yml','.github/workflows/publish-external-companion-786d42cf.yml']){
  assert.equal(plan([...rows,{filename,status:'modified'}]).reason,'PRODUCT_OR_RELEASE_INPUT_CHANGED');
 }
 assert.equal(plan([{filename:paths[0],status:'renamed',previous_filename:'src/index.js'}]).request,true);
});


test('one canonical main push routes all former qualification scopes without cancelling exact SHA gates',()=>{
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
 const master=read('.github/workflows/candidate-fast-forward.yml');
 assert.match(master,/^  push:\n    branches: \[main\]/m);
 assert.doesNotMatch(master,/^concurrency:/m);
 assert.match(master,/  fast-forward:\n    concurrency:\n      group: candidate-fast-forward\n      cancel-in-progress: false/);
 for(const [lane,file] of Object.entries({windows:'windows-release-build',linux:'linux-main-specialized-ci',companion:'companion-main-contracts-ci'})){
  const workflow=read('.github/workflows/'+file+'.yml');
  assert.match(workflow,/^  workflow_call:/m);
  assert.doesNotMatch(workflow,/^  push:\n    branches: \[main\]/m);
  assert.doesNotMatch(workflow,/^  push:\n    branches:\n      - main\n/m);
  assert.ok(master.includes('uses: ./.github/workflows/'+file+'.yml'));
  assert.ok(master.includes("needs.qualification-route.outputs."+lane+" != 'false'"));
  for(const path of mainQualificationPaths[lane]){
   const concrete=path.replace(/\*\*/g,'example/file').replace(/\*/g,'example');
   assert.equal(routeMainQualification([concrete])[lane],true,path);
  }
 }
 assert.deepEqual(routeMainQualification(['tests/companion-auth-bootstrap.test.mjs']),{windows:false,linux:false,companion:false});
 assert.deepEqual(routeMainQualification(['tests/mel-autonomous-release-dispatch.test.mjs']),{windows:false,linux:false,companion:false});
 assert.deepEqual(routeMainQualification(['wrangler.jsonc']),{windows:false,linux:true,companion:false});
 assert.equal(routeMainQualification(['windows-companion/MEL-Companion.cs']).windows,true);
 assert.equal(routeMainQualification(['src/devices/computer-companion-api.js']).companion,true);
 for(const path of ['scripts/ci/main-qualification-router.mjs','scripts/ci/main-qualification-paths.json'])assert.deepEqual(routeMainQualification([path]),{windows:true,linux:true,companion:true});
 assert.deepEqual(routeMainQualification([]),{windows:true,linux:true,companion:true});
 assert.deepEqual(routeMainQualification(['unrelated'],{unknown:true}),{windows:true,linux:true,companion:true});
 const router=read('scripts/ci/main-qualification-router.mjs');
 assert.match(router,/EXACT_MAIN_CHECKOUT_MISMATCH/);
 assert.doesNotMatch(router,/fetch\(|Authorization:|git push/);
 assert.doesNotMatch(master,/secrets: inherit/);
});


test('read-only main routing uses the authoritative OAuth-only receipt classifier',async()=>{
 const repository='adrienlopezcarreras-pixel/meliturgos-cloudflare';
 const now=7200000;
 const policy=readFileSync(new URL('../scripts/ci/main-release-path-policy.json',import.meta.url),'utf8');
 for(const mode of ['oauth-recent','older-oauth-recent','oauth-exact-old','main-recent','main-exact-old','incomplete','active']){
  const oauth=mode.includes('oauth');
  const current={id:501,event:'workflow_dispatch',head_sha:mode.startsWith('older-')?c:b,
   status:mode==='active'?'in_progress':'completed',conclusion:'failure',
   created_at:new Date(mode.endsWith('-old')?0:now-1000).toISOString()};
  const rows=[current,{id:499,event:'push',head_sha:a,status:'completed',conclusion:'success',created_at:new Date(0).toISOString()}];
  const calls=[];
  const fetchImpl=async(url,options)=>{
   assert.ok(!options.method||options.method==='GET');calls.push(url);
   let value;
   if(url.endsWith('/branches/main'))value={commit:{sha:b}};
   else if(url.endsWith('/branches/release/mel-hardware-v0.1.0'))value={commit:{sha:a}};
   else if(url.includes('/actions/workflows/'))value={workflow_runs:rows};
   else if(url.endsWith('/actions/runs/501/jobs?per_page=100'))value={
    total_count:mode==='incomplete'?3:2,jobs:[
     {name:'deploy',status:'completed',conclusion:oauth||mode==='incomplete'?'skipped':'failure'},
     {name:'Prepare or publish owner-approved OAuth Worker refresh',status:'completed',conclusion:oauth||mode==='incomplete'?'failure':'skipped'}
    ]};
   else if(url.includes('/contents/'))value={encoding:'base64',content:Buffer.from(policy).toString('base64')};
   else if(url.includes('/compare/'))value={status:'ahead',base_commit:{sha:a},merge_base_commit:{sha:a},files:[{filename:'src/index.js',status:'modified'}]};
   else throw Error('unexpected URL '+url);
   return {ok:true,json:async()=>value};
  };
  const out=await inspectMainReleaseRequest({repository,token:'fixture',fetchImpl,now});
  assert.equal(out.request,oauth,mode);
  assert.equal(out.reason,oauth?'PRODUCT_OR_RELEASE_INPUT_CHANGED':mode==='active'?'ACTIVE_PRODUCTION_RELEASE':mode==='main-exact-old'?'EXACT_MAIN_ALREADY_ATTEMPTED':'RELEASE_BATCH_WINDOW',mode);
  assert.equal(calls.some(url=>url.includes('/actions/runs/501/jobs')),mode!=='active',mode);
 }
});
