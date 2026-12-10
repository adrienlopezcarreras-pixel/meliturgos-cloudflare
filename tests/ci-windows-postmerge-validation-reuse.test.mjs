import test from 'node:test';
import assert from 'node:assert/strict';
import {findPriorWindowsValidation,validationOnlyPaths,syntaxProofKey,hasSuccessfulQualificationJob,findPriorServerFenceQualification,serverFenceOnlyPaths,serverFenceRequiredJobs,findPriorSignedStageQualification,signedStageOnlyPaths,signedStageRequiredJobs} from '../scripts/ci/windows-postmerge-validation-reuse.mjs';
const repository='adrienlopezcarreras-pixel/meliturgos-cloudflare',sha='a'.repeat(40),before='b'.repeat(40),head='c'.repeat(40),qualified='d'.repeat(40),tree='e'.repeat(40);
const repo={full_name:repository};
const ok={status:'completed',conclusion:'success'};
function fixture(){
 const commit={sha,tree:{sha:tree},parents:[{sha:before}]};
 const pr={number:1,merged_at:'2026-12-09',state:'closed',merge_commit_sha:sha,base:{ref:'main',repo},head:{sha:head,repo}};
 const run={...ok,id:9,run_attempt:1,event:'pull_request',path:'.github/workflows/windows-release-build.yml',head_sha:head,repository:repo,head_repository:repo};
 const job={...ok,name:'package',run_id:9,steps:['Prove exact checkout','Parse PowerShell sources','Build unsigned package','Verify release package','Prove archive metadata matches the packaged SHA','Upload Windows release artifacts','Reject invalid local-store signing inputs without private key access','Verify local-store signing with disposable CI certificate'].map(name=>({...ok,name}))};
 const contract={...ok,name:'contract',run_id:9,steps:[{...ok,name:'Repository syntax [proof '+'f'.repeat(64)+']'}]};
 const artifact={name:'MEL-Windows-pull_request-1.2.3-'+qualified,expired:false,size_in_bytes:100};
 const merge={sha:qualified,tree:{sha:tree},parents:[{sha:before},{sha:head}]};
 const page=(k,x)=>({total_count:1,[k]:[x]});
 const fetchImpl=async url=>{
  let value;
  const path=url.split('/repos/'+repository)[1];
  if(path==='/git/commits/'+sha)value=commit;
  else if(path.startsWith('/commits/'+sha+'/pulls?'))value=[pr];
  else if(path.startsWith('/actions/workflows/windows-release-build.yml/runs?'))value=page('workflow_runs',run);
  else if(path.startsWith('/actions/runs/9/attempts/1/jobs?'))value={total_count:2,jobs:[job,contract]};
  else if(path.startsWith('/actions/runs/9/artifacts?'))value=page('artifacts',artifact);
  else if(path==='/git/commits/'+qualified)value=merge;
  else throw Error('unexpected '+path);
  return {ok:true,json:async()=>value};
 };
 return {args:{event:'push',branch:'main',changed:[...validationOnlyPaths],sha,before,repository,token:'fixture',fetchImpl},commit,pr,run,job,contract,artifact,merge};
}
test('exact merged PR tree may skip CI-only unsigned package rebuild without asserting a new artifact',async()=>{
 const f=fixture();
 const r=await findPriorWindowsValidation(f.args);
 assert.equal(r.reused,true);assert.equal(r.qualified_sha,qualified);assert.equal(r.main_sha,sha);assert.equal(r.package_created,false);
});
test('manual, product, mixed and ambiguous changes always build',async()=>{
 for(const patch of [{event:'workflow_dispatch'},{event:'pull_request'},{branch:'other'},{changed:[]},{changed:['assets/MEL-Computer-Companion.ps1']},{changed:[...validationOnlyPaths,'src/index.js']},{token:''}]){
  const f=fixture();assert.equal((await findPriorWindowsValidation({...f.args,...patch})).reused,false);
 }
});
test('missing, skipped, changed-tree, different-base or foreign evidence always builds',async()=>{
 for(const change of [f=>f.merge.tree.sha='f'.repeat(40),f=>f.merge.parents[0].sha='f'.repeat(40),f=>f.pr.merge_commit_sha=head,f=>f.run.head_repository={full_name:'foreign/repo'},f=>f.job.steps[2].conclusion='skipped',f=>f.artifact.expired=true,f=>f.args.fetchImpl=async()=>({ok:false})]){
  const f=fixture();change(f);assert.equal((await findPriorWindowsValidation(f.args)).reused,false);
 }
});


test('only an exact runtime-tagged PR source parser proof can be reused on product merges',async()=>{
 const f=fixture(), args={...f.args,changed:['assets/MEL-Computer-Companion.ps1'],syntaxKey:'f'.repeat(64)};
 const evidence=await findPriorWindowsValidation(args);
 assert.equal(evidence.reused,true);
 assert.equal(evidence.reason,'IDENTICAL_TREE_PR_SOURCE_PARSE_ONLY');
 assert.equal('package_created' in evidence,false);
 assert.equal((await findPriorWindowsValidation({...args,syntaxKey:'a'.repeat(64)})).reused,false);
 assert.equal((await findPriorWindowsValidation({...args,syntaxKey:'unverified'})).reused,false);
 f.contract.steps[0].conclusion='skipped';
 assert.equal((await findPriorWindowsValidation(args)).reused,false);
});
test('parser runtime proof is conservative on dirty checkouts, other runtimes and mismatches',()=>{
 const runtime={version:'v22.23.5',platform:'linux',arch:'x64',env:{}};
 const opts={expectedSha:qualified,runtime,readBinary:()=>Buffer.from('node'),git:args=>args[0]==='rev-parse'?qualified+'\n':'!! node_modules/\0'};
 const key=syntaxProofKey(opts);
 assert.match(key,/^[a-f0-9]{64}$/);
 assert.notEqual(syntaxProofKey({...opts,runtime:{...runtime,version:'v22.23.6'}}),key);
 assert.notEqual(syntaxProofKey({...opts,readBinary:()=>Buffer.from('different binary')}),key);
 for(const status of [' M src/index.js\0','?? scripts/untracked.mjs\0','!! scripts/ignored.js\0']){
  assert.equal(syntaxProofKey({...opts,git:args=>args[0]==='rev-parse'?qualified:status}),'');
 }
 assert.equal(syntaxProofKey({...opts,expectedSha:sha}),'');
 assert.equal(syntaxProofKey({...opts,runtime:{...runtime,platform:'win32'}}),'');
});


test('shared evidence rejects duplicate job names, duplicate required steps and incomplete run identity',()=>{
 const f=fixture();
 assert.equal(hasSuccessfulQualificationJob([f.job],f.run,'package',['Prove exact checkout']),true);
 assert.equal(hasSuccessfulQualificationJob([f.job,f.job],f.run,'package',['Prove exact checkout']),false);
 const duplicate={...f.job,steps:[...f.job.steps,f.job.steps[0]]};
 assert.equal(hasSuccessfulQualificationJob([duplicate],f.run,'package',['Prove exact checkout']),false);
 assert.equal(hasSuccessfulQualificationJob([{...f.job,run_id:10}],f.run,'package',['Prove exact checkout']),false);
 assert.equal(hasSuccessfulQualificationJob([{...f.job,status:'in_progress'}],f.run,'package',['Prove exact checkout']),false);
});
test('canonical verifier fails closed on incomplete API pages or ambiguous merged PRs',async()=>{
 for(const patch of [
  (url,value)=>url.includes('/actions/workflows/')?{...value,total_count:2}:value,
  (url,value)=>url.includes('/jobs?')?{...value,total_count:3}:value,
  (url,value)=>url.includes('/artifacts?')?{...value,total_count:2}:value,
  (url,value)=>url.includes('/pulls?')?[...value,...value]:value
 ]){
  const f=fixture(),original=f.args.fetchImpl;
  f.args.fetchImpl=async url=>{const r=await original(url);return {ok:true,json:async()=>patch(url,await r.json())};};
  assert.equal((await findPriorWindowsValidation(f.args)).reused,false);
 }
});

function serverFixture(){
 const f=fixture(),original=f.args.fetchImpl;
 const jobs=serverFenceRequiredJobs.map(([name,steps])=>({...ok,name,run_id:9,steps:steps.map(name=>({...ok,name}))}));
 const artifacts=[f.artifact,...['mini-triad-windows-evidence-','mini-triad-android-evidence-','mini-triad-architecture-audit-'].map(prefix=>({name:prefix+qualified,expired:false,size_in_bytes:100}))];
 f.args.changed=[...serverFenceOnlyPaths];
 f.args.fetchImpl=async url=>{
  if(url.includes('/jobs?'))return {ok:true,json:async()=>({total_count:jobs.length,jobs})};
  if(url.includes('/artifacts?'))return {ok:true,json:async()=>({total_count:artifacts.length,artifacts})};
  return original(url);
 };
 return {...f,jobs,artifacts};
}
test('isolated server fence exact-tree main merge reuses every successful device qualification without a new package',async()=>{
 const f=serverFixture();
 const evidence=await findPriorServerFenceQualification(f.args);
 assert.equal(evidence.reused,true);
 assert.equal(evidence.qualified_sha,qualified);
 assert.equal(evidence.package_created,false);
 assert.equal(evidence.apk_created,false);
});
test('native, mixed, unknown, manual and incomplete server-fence proof never skip qualification',async()=>{
 for(const patch of [{event:'workflow_dispatch'},{event:'pull_request'},{branch:'other'},{changed:[]},{changed:['tests/computer-companion-api.test.mjs']},{changed:[...serverFenceOnlyPaths,'windows-companion/MEL-Companion.cs']},{changed:[...serverFenceOnlyPaths,'src/unknown.js']},{changed:[...serverFenceOnlyPaths,'.github/workflows/windows-release-build.yml']}]) {
  const f=serverFixture();assert.equal((await findPriorServerFenceQualification({...f.args,...patch})).reused,false);
 }
 for(const change of [f=>f.merge.tree.sha='f'.repeat(40),f=>f.jobs.pop(),f=>f.jobs[1].steps[0].conclusion='skipped',f=>f.jobs[5].conclusion='failure',f=>f.artifacts[1].expired=true,f=>f.artifacts[2].name='wrong-sha',f=>f.artifacts.pop()]){
  const f=serverFixture();change(f);assert.equal((await findPriorServerFenceQualification(f.args)).reused,false);
 }
});
test('workflow only bypasses redundant native and triad jobs together after exact-tree proof',async()=>{
 const {readFileSync}=await import('node:fs');
 const w=readFileSync(new URL('../.github/workflows/windows-release-build.yml',import.meta.url),'utf8');
 assert.ok(w.includes("if(event==='push' && plan.package && plan.triad && plan.shared_windows)"));
 assert.ok(w.includes('if(evidence.reused)Object.assign(plan,{package:false,ui:false,triad:false,shared_windows:false})'));
 assert.ok(w.includes('findPriorServerFenceQualification'));
});


test('isolated local signing fixture reuses only complete exact-tree signing qualification',async()=>{
 const fixturePath='tests/windows/local-store-signing.ps1', requiredSigning=["Reject invalid local-store signing inputs without private key access","Verify local-store signing with disposable CI certificate"];
 const f=fixture();f.args.changed=[fixturePath];
 f.job.steps=f.job.steps.filter(step=>!requiredSigning.includes(step.name));
 assert.ok(validationOnlyPaths.includes(fixturePath));
 assert.equal((await findPriorWindowsValidation(f.args)).reused,false,'missing signing steps');
 f.job.steps.push(...requiredSigning.map(name=>({...ok,name})));
 assert.equal((await findPriorWindowsValidation(f.args)).reused,true);
 for(const name of requiredSigning){
  const step=f.job.steps.find(s=>s.name===name);step.conclusion='skipped';
  assert.equal((await findPriorWindowsValidation(f.args)).reused,false,name);
  step.conclusion='success';
 }
 assert.equal((await findPriorWindowsValidation({...f.args,changed:[fixturePath,'scripts/sign-windows-release.ps1']})).reused,false);
 assert.equal((await findPriorWindowsValidation({...f.args,changed:[fixturePath,'src/index.js']})).reused,false);
 f.merge.tree.sha='f'.repeat(40);
 assert.equal((await findPriorWindowsValidation(f.args)).reused,false,'different tree');
});


function signedStageFixture(){
 const f=fixture(),original=f.args.fetchImpl;
 const jobs=signedStageRequiredJobs.map(([name,steps])=>({...ok,name,run_id:9,steps:steps.map(name=>({...ok,name}))}));
 const artifacts=[f.artifact,...['mini-triad-windows-evidence-','mini-triad-android-evidence-','mini-triad-architecture-audit-'].map(prefix=>({name:prefix+qualified,expired:false,size_in_bytes:100}))];
 f.args.changed=[...signedStageOnlyPaths];
 f.args.fetchImpl=async url=>{
  if(url.includes('/jobs?'))return {ok:true,json:async()=>({total_count:jobs.length,jobs})};
  if(url.includes('/artifacts?'))return {ok:true,json:async()=>({total_count:artifacts.length,artifacts})};
  return original(url);
 };
 return {...f,jobs,artifacts};
}
test('already signed stage can reuse only complete exact-tree device qualification, never release approval',async()=>{
 const f=signedStageFixture(),e=await findPriorSignedStageQualification(f.args);
 assert.equal(e.reused,true);assert.equal(e.qualified_sha,qualified);assert.equal(e.main_sha,sha);
 assert.equal(e.package_created,false);assert.equal(e.apk_created,false);assert.equal(e.release_approved,false);
 for(const patch of [{event:'workflow_dispatch'},{event:'pull_request'},{branch:'other'},{changed:[]},{changed:['scripts/stage-approved-companion-engine.py']},{changed:[...signedStageOnlyPaths,'assets/MEL-Computer-Companion.ps1']},{changed:[...signedStageOnlyPaths,'windows-companion/MEL-Companion.cs']},{changed:[...signedStageOnlyPaths,'scripts/build-windows-release.ps1']}]){
  assert.equal((await findPriorSignedStageQualification({...f.args,...patch})).reused,false);
 }
 for(const change of [f=>f.merge.tree.sha='f'.repeat(40),f=>f.merge.parents[0].sha='f'.repeat(40),f=>f.jobs.pop(),f=>f.jobs[1].steps.find(s=>s.name.includes('54 cases')).conclusion='skipped',f=>f.artifacts[1].expired=true,f=>f.artifacts.pop()]){
  const x=signedStageFixture();change(x);assert.equal((await findPriorSignedStageQualification(x.args)).reused,false);
 }
});
