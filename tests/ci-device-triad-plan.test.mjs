import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {suites,sharedPaths,pathMatches,selectPlan} from '../scripts/ci/device-triad-plan.mjs';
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
 for(const s of suites) {
  const legacy=read('.github/workflows/'+s.name+'.yml');
  assert.match(legacy,/^  workflow_dispatch:/m);
  assert.doesNotMatch(legacy,/^  (pull_request|push):/m);
  if(s.reusable){
   assert.match(legacy,/^  workflow_call:/m);
   assert.ok(router.includes('uses: ./.github/workflows/'+s.name+'.yml'));
  }
  for(const p of [...s.pr,...s.push])assert.ok(router.includes("      - '"+p+"'"),p);
 }
 assert.match(router,/^  push:\n    branches: \[main\]/m);
 assert.match(router,/node --test tests\/windows-native-triad-phase-label.test.mjs tests\/companion-triad-activity-readonly.test.mjs/);
 assert.match(router,/permissions:\n  contents: read/);
});
