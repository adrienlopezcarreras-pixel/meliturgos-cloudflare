import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {suites,sharedPaths,pathMatches,selectPlan} from '../scripts/ci/mel-evidence-plan.mjs';
test('roadmap and professor share overlapping paths but isolated changes select only one',()=>{
 assert.deepEqual(selectPlan(['scripts/roadmap-proof-backlog.mjs']),['roadmap-proof-backlog-ci','professor-ui-audit-ci']);
 assert.deepEqual(selectPlan(['src/pages/chat-rich-renderer.js']),['professor-ui-audit-ci']);
 assert.deepEqual(selectPlan(['tests/roadmap-evidence-capability.test.mjs']),['roadmap-proof-backlog-ci']);
});
test('backup and binder retain exact independent selection',()=>{
 assert.deepEqual(selectPlan(['src/backup/r2-byte-backup.js']),['gen2-47-r2-byte-backup-ci']);
 assert.deepEqual(selectPlan(['tests/predeploy-backup-binder.test.mjs']),['predeploy-binder-safety-ci']);
});
test('recursive paths, main branch restrictions and manual eligibility are retained',()=>{
 assert.ok(pathMatches('src/capabilities/**','src/capabilities/nested/x.js'));
 assert.ok(!pathMatches('a.js','aXjs'));
 const other=selectPlan([],{baseRef:'feature'});
 assert.deepEqual(other,['roadmap-proof-backlog-ci','professor-ui-audit-ci']);
 const manual=selectPlan([],{event:'workflow_dispatch'});
 assert.equal(manual.length,3);
 assert.ok(!manual.includes('predeploy-binder-safety-ci'));
});
test('shared, empty and unclassified changes never silently skip eligible gates',()=>{
 for(const changed of [[],['unknown'],sharedPaths])assert.equal(selectPlan(changed).length,4);
});
test('original jobs remain callable with their prior push/manual triggers and exact SHA assertion',()=>{
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
 const router=read('.github/workflows/mel-evidence-contracts-ci.yml');
 const linux=read('.github/workflows/linux-contracts-ci.yml');
 for(const s of suites){
  const legacy=read('.github/workflows/'+s.name+'.yml');
  assert.match(legacy,/^  workflow_call:/m);
  assert.doesNotMatch(legacy,/^  pull_request:/m);
  assert.equal(/^  workflow_dispatch:/m.test(legacy),s.manual);
  assert.ok(router.includes('uses: ./.github/workflows/'+s.name+'.yml'));
  for(const p of s.paths)assert.ok(linux.includes("      - '"+p+"'"),p);
 }
 assert.match(read('.github/workflows/gen2-47-r2-byte-backup-ci.yml'),/^  push:/m);
 assert.match(read('.github/workflows/predeploy-binder-safety-ci.yml'),/Verify exact tested SHA/);
 assert.match(read('.github/workflows/professor-ui-audit-ci.yml'),/npm test/);
 assert.doesNotMatch(router,/^  pull_request:/m);
 assert.match(router,/^  workflow_dispatch:/m);
 assert.match(router,/permissions:\n  contents: read/);
 assert.doesNotMatch(router,/secrets: inherit/);
});

test('automatic evidence route excludes migrated Professor only; independent proofs and manual audit survive',()=>{
 assert.deepEqual(selectPlan(['src/evolution/autonomy-runtime-core.js'],{excludeProfessor:true}),[]);
 assert.deepEqual(selectPlan(['src/backup/r2-byte-backup.js'],{excludeProfessor:true}),['gen2-47-r2-byte-backup-ci']);
 assert.deepEqual(selectPlan(['src/evolution/autonomy-control.js'],{excludeProfessor:true}),['predeploy-binder-safety-ci']);
 assert.equal(selectPlan(sharedPaths,{excludeProfessor:true}).length,3);
 assert.equal(selectPlan([],{event:'workflow_dispatch'}).length,3);
});

test('new UI release and owner-launch paths route to the Professor audit',()=>{
 for(const path of ['src/evolution/autonomy-api.js', 'src/evolution/max3-browser-launch-binding.js', 'src/pages/max-launch-presentation.js', 'scripts/ui-browser-checks.mjs', 'scripts/ui-production-audit.mjs', 'tests/ui-release-coverage.test.mjs', 'tests/max3-browser-launch-binding.test.mjs'])assert.ok(selectPlan([path]).includes('professor-ui-audit-ci'),path);
});
