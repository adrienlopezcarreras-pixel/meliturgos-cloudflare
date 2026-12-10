import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {suites,sharedPaths,pathMatches,selectPlan,findTriadInformationalRegressionOwner,findPriorTriadAndroidQualification} from '../scripts/ci/device-triad-plan.mjs';
test('paths support recursive and single-segment glob without matching punctuation',()=>{
 assert.ok(pathMatches('android-companion/**','android-companion/app/src/Main.kt'));
 assert.ok(pathMatches('tests/windows/companion-*.ps1','tests/windows/companion-engine.ps1'));
 assert.ok(!pathMatches('tests/windows/companion-*.ps1','tests/windows/companion-a/sub.ps1'));
 assert.ok(!pathMatches('a.js','aXjs'));
});
test('partition-only paths select partition without Android or Windows builds',()=>{
 assert.deepEqual(selectPlan(['tools/mini-updater/inspect_partitions.py']),['mini-partition-preflight-ci']);
});
test('native label and readonly tests are selected precisely',()=>{
 assert.deepEqual(selectPlan(['tests/windows-native-triad-phase-label.test.mjs']),['windows-native-triad-phase-contract']);
 assert.deepEqual(selectPlan(['src/devices/triad-activity-readonly.js']),['windows-triad-readonly-contract']);
});
test('main push preserves old push suites; manual and unknown input are conservative',()=>{
 for(const changed of [[],['unknown'],sharedPaths]) {
  assert.equal(selectPlan(changed,{event:'push'}).length,3);
  assert.equal(selectPlan(changed).length,5);
 }
 assert.equal(selectPlan([],{event:'workflow_dispatch'}).length,5);
 assert.equal(selectPlan(['src/devices/computer-companion-api.js'],{event:'push'}).length,3);
});
test('original paths and complete reusable jobs stay wired',()=>{
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
 const router=read('.github/workflows/device-triad-validation-ci.yml');
 const entry=read('.github/workflows/windows-release-build.yml');
 for(const s of suites) {
  const legacy=read('.github/workflows/'+s.name+'.yml');
  assert.match(legacy,/^  workflow_dispatch:/m);
  assert.doesNotMatch(legacy,/^  (pull_request|push):/m);
  if(s.reusable){
   assert.match(legacy,/^  workflow_call:/m);
   assert.ok(router.includes('uses: ./.github/workflows/'+s.name+'.yml'));
  }
  for(const p of [...s.pr,...s.push])assert.ok(entry.includes("      - '"+p+"'"),p);
 }
 assert.doesNotMatch(router,/^  (pull_request|push):/m);
 assert.match(router,/^  workflow_call:/m);
 const master=read('.github/workflows/candidate-fast-forward.yml');
 const scopes=JSON.parse(read('scripts/ci/main-qualification-paths.json'));
 assert.doesNotMatch(entry,/^  push:\n    branches:\n      - main/m);
 assert.match(entry,/^  workflow_call:/m);
 assert.match(master,/^  push:\n    branches: \[main\]/m);
 assert.ok(master.includes('uses: ./.github/workflows/windows-release-build.yml'));
 for(const path of [...sharedPaths,...suites.flatMap(s=>s.push)])assert.ok(scopes.windows.includes(path),path);
 assert.match(router,/node --test tests\/windows-native-triad-phase-label.test.mjs tests\/companion-triad-activity-readonly.test.mjs/);
 assert.match(router,/permissions:\n  contents: read/);
});

test('firmware host stress and architecture audit share a runner without dropping either proof',()=>{
 const w=readFileSync(new URL('../.github/workflows/mini-android-windows-triad-audit.yml',import.meta.url),'utf8');
 const job=w.slice(w.indexOf('  firmware-protocol-stress:'),w.indexOf('  backend-companion-stress:'));
 assert.match(job,/Compile exact MINI protocol\/ADPCM on host/);
 assert.match(job,/Run 10000 frame and 1000 codec block cycles/);
 assert.match(job,/Check MINI \/ Android \/ Windows integration invariants\n        if: always\(\) && !cancelled\(\)/);
 assert.match(job,/node scripts\/mini-triad-audit.mjs --report artifacts\/mini-triad-audit.json/);
 assert.match(job,/name: mini-triad-architecture-audit-/);
 assert.match(job,/if-no-files-found: error/);
 assert.match(job,/retention-days: 30/);
 assert.equal((job.match(/uses: actions\/checkout@/g)||[]).length,1);
 assert.doesNotMatch(w,/^  cross-device-architecture-gate:/m);
 assert.equal((w.match(/runs-on:/g)||[]).length,4);
 assert.match(w,/^  android-build-and-unit-tests:/m);
 assert.match(w,/^  windows-companion-package-stress:/m);
});

test('main Triad keeps every device contract but does not duplicate the informational global regression',()=>{
 const read=name=>readFileSync(new URL('../.github/workflows/'+name+'.yml',import.meta.url),'utf8');
 const triad=read('mini-android-windows-triad-audit');
 const full=read('full-candidate-ci');
 const release=read('deploy-cloudflare-release');
 assert.match(triad,/Repository full regression suite[^\n]*\n        if: github\.event_name != 'push' && steps\.regression\.outputs\.delegated != 'true'\n        continue-on-error: true\n        run: npm test/);
 assert.match(triad,/MINI stale-backup reconciliation read-only safety contract\n        run: node --test/);
 assert.match(triad,/Backend, Companion, Android and MINI contracts\n        run: node --test/);
 assert.match(triad,/Mandatory Companion native engine, bounded pipes, version and heartbeat contracts\n        run: node --test/);
 assert.match(full,/name: Full test suite[\s\S]*?npm test/);
 assert.match(release,/name: Full test suite[\s\S]*?npm test/);
});


test('only exact registered independent full Linux qualification owns the informational Triad repeat',async()=>{
 const repository='adrienlopezcarreras-pixel/meliturgos-cloudflare',base='a'.repeat(40),head='b'.repeat(40),mergeSha='c'.repeat(40);
 const files=execFileSync('git',['ls-files','-z'],{encoding:'utf8',maxBuffer:32*1024*1024}).split('\0').filter(Boolean);
 const run={id:123,run_attempt:2,path:'.github/workflows/linux-contracts-ci.yml',event:'pull_request',status:'in_progress',head_sha:head,repository:{full_name:repository},head_repository:{full_name:repository},pull_requests:[]};
 const registration={name:'Full Linux regression registered ['+[mergeSha,base,head,42].join('.')+']',status:'completed',conclusion:'success'};
 const job={name:'contracts',run_id:123,run_attempt:2,status:'in_progress',steps:[registration]};
 const fetchImpl=async url=>{
  if(url.includes('/actions/workflows/'))return {ok:true,json:async()=>({total_count:1,workflow_runs:[run]})};
  if(url.endsWith('/actions/runs/123/attempts/2/jobs?per_page=100'))return {ok:true,json:async()=>({total_count:1,jobs:[job]})};
  throw Error('unexpected '+url);
 };
 const args={event:'pull_request',repository,headRepo:repository,baseRef:'main',base,head,mergeSha,number:42,changed:['assets/MEL-Computer-Companion.ps1','dist/MEL-Computer-Companion.ps1','windows-companion/MEL-Companion.cs'],files,token:'fixture',fetchImpl};
 const result=await findTriadInformationalRegressionOwner(args);
 assert.equal(result.delegated,true,JSON.stringify(result));assert.equal(result.status,'in_progress');assert.equal(result.conclusion,null);assert.equal(result.merge_sha,mergeSha);
 for(const patch of [{event:'workflow_dispatch'},{event:'push'},{headRepo:'foreign/repo'},{baseRef:'other'},{changed:[]},{changed:['tests/gen2/companion-benchmark-ui.test.mjs']},{token:''},{mergeSha:'d'.repeat(40)},{base:'d'.repeat(40)},{number:43},{fetchImpl:async()=>({ok:false})}]){
  assert.equal((await findTriadInformationalRegressionOwner({...args,...patch})).delegated,false);
 }
 // An empty or stale event PR list is not proof: only the exact registered step is.
 run.pull_requests=[{number:42,head:{sha:head},base:{sha:'d'.repeat(40),ref:'main'}}];
 assert.equal((await findTriadInformationalRegressionOwner(args)).delegated,true);
 for(const [object,key,value] of [[registration,'conclusion','skipped'],[registration,'status','in_progress'],[job,'run_attempt',1],[job,'run_id',999],[job,'status','queued'],[run,'status','cancelled']]){
  const old=object[key];object[key]=value;
  assert.equal((await findTriadInformationalRegressionOwner(args)).delegated,false);
  object[key]=old;
 }
 run.status='completed';run.conclusion='failure';
 assert.equal((await findTriadInformationalRegressionOwner(args)).delegated,false);
 run.conclusion='success';job.status='completed';job.conclusion='success';
 assert.equal((await findTriadInformationalRegressionOwner(args)).delegated,true);
 job.steps.push({...registration});
 assert.equal((await findTriadInformationalRegressionOwner(args)).delegated,false);
});
test('Linux registers exact checkout before its independent full suite and Triad reads actual merge parent',()=>{
 const linux=readFileSync(new URL('../.github/workflows/linux-contracts-ci.yml',import.meta.url),'utf8');
 const triad=readFileSync(new URL('../.github/workflows/mini-android-windows-triad-audit.yml',import.meta.url),'utf8');
 assert.ok(linux.includes('Full Linux regression registered ['));
 assert.ok(linux.includes("if(actualChanged.length&&selectCampaigns(actualChanged).linux&&actual.full&&actual.install&&!actual.ignoreScripts)"));
 assert.ok(linux.indexOf('Full Linux regression registered [')<linux.indexOf('Run selected security, syntax, business tests and at most one full regression'));
 assert.ok(triad.includes('const base=parents[0]'));
 assert.ok(triad.includes('mergeSha:checkout'));
});
test('Triad delegation retains all mandatory checks and manual fallback',()=>{
 const w=readFileSync(new URL('../.github/workflows/mini-android-windows-triad-audit.yml',import.meta.url),'utf8');
 assert.match(w,/id: regression\n        if: github\.event_name == 'pull_request'/);
 assert.match(w,/Isolated candidate branch context for full suite\n        if: github\.event_name == 'pull_request' && steps\.regression\.outputs\.delegated != 'true'/);
 assert.match(w,/Repository full regression suite[^\n]*\n        if: github\.event_name != 'push' && steps\.regression\.outputs\.delegated != 'true'\n        continue-on-error: true\n        run: npm test/);
 for(const name of ['MINI stale-backup reconciliation read-only safety contract','Backend, Companion, Android and MINI contracts','Mandatory Companion native engine, bounded pipes, version and heartbeat contracts'])assert.ok(w.includes('- name: '+name+'\n        run: node --test'),name);
});


test('only identical-tree Android proof on Windows-only main merge avoids another debug build',async()=>{
 const repository='adrienlopezcarreras-pixel/meliturgos-cloudflare',sha='a'.repeat(40),before='b'.repeat(40),head='c'.repeat(40),checked='d'.repeat(40),tree='e'.repeat(40);
 const repo={full_name:repository},ok={status:'completed',conclusion:'success'};
 const main={sha,tree:{sha:tree},parents:[{sha:before}]};
 const pr={number:1,merged_at:'2026-12-09',state:'closed',merge_commit_sha:sha,base:{ref:'main',repo},head:{sha:head,repo}};
 const run={...ok,id:9,run_attempt:1,event:'pull_request',path:'.github/workflows/windows-release-build.yml',head_sha:head,repository:repo,head_repository:repo};
 const job={...ok,name:'triad / triad / android-build-and-unit-tests',run_id:9,steps:['Install Android SDK','Compile APK and run JVM unit tests (no device)','Run actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02'].map(name=>({...ok,name}))};
 const artifact={id:17,name:'mini-triad-android-evidence-'+checked,expired:false,size_in_bytes:100};
 const merge={sha:checked,tree:{sha:tree},parents:[{sha:before},{sha:head}]};
 const page=(k,x)=>({total_count:1,[k]:[x]});
 const fetchImpl=async url=>{
  const p=url.split('/repos/'+repository)[1];
  let value;
  if(p==='/git/commits/'+sha)value=main;
  else if(p.startsWith('/commits/'+sha+'/pulls?'))value=[pr];
  else if(p.startsWith('/actions/workflows/windows-release-build.yml/runs?'))value=page('workflow_runs',run);
  else if(p.startsWith('/actions/runs/9/attempts/1/jobs?'))value=page('jobs',job);
  else if(p.startsWith('/actions/runs/9/artifacts?'))value=page('artifacts',artifact);
  else if(p==='/git/commits/'+checked)value=merge;
  else throw Error('unexpected '+p);
  return {ok:true,json:async()=>value};
 };
 const args={event:'push',ref:'refs/heads/main',repository,sha,before,changed:['assets/MEL-Computer-Companion.ps1','dist/MEL-Computer-Companion.ps1','windows-companion/MEL-Companion.cs'],token:'fixture',fetchImpl};
 const result=await findPriorTriadAndroidQualification(args);
 assert.equal(result.reused,true);assert.equal(result.apk_created,false);assert.equal(result.qualified_sha,checked);
 for(const patch of [{event:'workflow_dispatch'},{event:'pull_request'},{ref:'refs/heads/other'},{changed:[]},{changed:['android-companion/app/build.gradle']},{changed:[...args.changed,'unknown']},{token:''},{fetchImpl:async()=>({ok:false})}]){
  assert.equal((await findPriorTriadAndroidQualification({...args,...patch})).reused,false);
 }
 job.steps[1].conclusion='skipped';assert.equal((await findPriorTriadAndroidQualification(args)).reused,false);job.steps[1].conclusion='success';
 artifact.expired=true;assert.equal((await findPriorTriadAndroidQualification(args)).reused,false);artifact.expired=false;
 merge.tree.sha='f'.repeat(40);assert.equal((await findPriorTriadAndroidQualification(args)).reused,false);
});
test('Android qualification reference never relabels APK or disables other device tests',()=>{
 const w=readFileSync(new URL('../.github/workflows/mini-android-windows-triad-audit.yml',import.meta.url),'utf8');
 const job=w.slice(w.indexOf('  android-build-and-unit-tests:'),w.indexOf('  windows-companion-package-stress:'));
 assert.match(job,/if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/);
 assert.match(job,/name: mini-triad-android-qualification-reference-/);
 assert.match(job,/Compile APK and run JVM unit tests \(no device\)\n        if: steps\.android_proof\.outputs\.reused != 'true'/);
 assert.match(job,/if: always\(\) && steps\.android_proof\.outputs\.reused != 'true'\n        with:\n          name: mini-triad-android-evidence-/);
 assert.match(w,/Run 10000 frame and 1000 codec block cycles/);
});
