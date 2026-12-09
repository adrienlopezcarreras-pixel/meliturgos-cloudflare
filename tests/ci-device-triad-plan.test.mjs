import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {suites,sharedPaths,pathMatches,selectPlan,findTriadInformationalRegressionOwner} from '../scripts/ci/device-triad-plan.mjs';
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
 assert.match(entry,/^  push:\n    branches:\n      - main/m);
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


test('only registered independent full Linux qualification can own the informational Triad repeat',async()=>{
 const repository='adrienlopezcarreras-pixel/meliturgos-cloudflare',base='a'.repeat(40),head='b'.repeat(40);
 const files=execFileSync('git',['ls-files','-z'],{encoding:'utf8',maxBuffer:32*1024*1024}).split('\0').filter(Boolean);
 const run={id:123,path:'.github/workflows/linux-contracts-ci.yml',event:'pull_request',status:'in_progress',head_sha:head,repository:{full_name:repository},head_repository:{full_name:repository},pull_requests:[{number:42,head:{sha:head},base:{sha:base,ref:'main'}}]};
 const args={event:'pull_request',repository,headRepo:repository,baseRef:'main',base,head,number:42,changed:['assets/MEL-Computer-Companion.ps1','dist/MEL-Computer-Companion.ps1','windows-companion/MEL-Companion.cs'],files,token:'fixture',fetchImpl:async()=>({ok:true,json:async()=>({total_count:1,workflow_runs:[run]})})};
 const result=await findTriadInformationalRegressionOwner(args);
 assert.equal(result.delegated,true,JSON.stringify(result));assert.equal(result.status,'in_progress');assert.equal(result.conclusion,null);
 for(const patch of [{event:'workflow_dispatch'},{event:'push'},{headRepo:'foreign/repo'},{baseRef:'other'},{changed:[]},{changed:['tests/gen2/companion-benchmark-ui.test.mjs']},{token:''},{fetchImpl:async()=>({ok:false})}]){
  assert.equal((await findTriadInformationalRegressionOwner({...args,...patch})).delegated,false);
 }
 run.status='completed';run.conclusion='failure';
 assert.equal((await findTriadInformationalRegressionOwner(args)).delegated,false);
 run.conclusion='success';
 assert.equal((await findTriadInformationalRegressionOwner(args)).delegated,true);
 run.pull_requests[0].base.sha='c'.repeat(40);
 assert.equal((await findTriadInformationalRegressionOwner(args)).delegated,false);
});
test('Triad delegation retains all mandatory checks and manual fallback',()=>{
 const w=readFileSync(new URL('../.github/workflows/mini-android-windows-triad-audit.yml',import.meta.url),'utf8');
 assert.match(w,/id: regression\n        if: github\.event_name == 'pull_request'/);
 assert.match(w,/Isolated candidate branch context for full suite\n        if: github\.event_name == 'pull_request' && steps\.regression\.outputs\.delegated != 'true'/);
 assert.match(w,/Repository full regression suite[^\n]*\n        if: github\.event_name != 'push' && steps\.regression\.outputs\.delegated != 'true'\n        continue-on-error: true\n        run: npm test/);
 for(const name of ['MINI stale-backup reconciliation read-only safety contract','Backend, Companion, Android and MINI contracts','Mandatory Companion native engine, bounded pipes, version and heartbeat contracts'])assert.ok(w.includes('- name: '+name+'\n        run: node --test'),name);
});
