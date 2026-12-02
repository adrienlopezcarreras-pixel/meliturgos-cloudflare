import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {suites,sharedPaths,pathMatches,selectPlan} from '../scripts/ci/mel-autonomy-plan.mjs';
test('recursive and single segment path globs retain original coverage',()=>{
 assert.ok(pathMatches('src/evolution/**','src/evolution/sub/file.js'));
 assert.ok(pathMatches('tests/max-*.test.mjs','tests/max-test.test.mjs'));
 assert.ok(!pathMatches('tests/max-*.test.mjs','tests/max-sub/a.test.mjs'));
 assert.ok(!pathMatches('a.js','aXjs'));
});
test('isolated mentor fixture does not trigger a complete regression',()=>{
 const p=selectPlan(['tests/fixtures/mentor/cases/example.json']);
 assert.deepEqual(p.suites,['mentor-gpt6-fallback-ci']);
 assert.equal(p.full,false);
});
test('evolution and durable work retain full regression, with deduplicated tests',()=>{
 const p=selectPlan(['src/dev/d1-dev-job-repository.js','src/work/work-dag.js']);
 assert.ok(p.suites.includes('evolution-ledger-ci'));
 assert.ok(p.suites.includes('mel-core-durable-work-ci'));
 assert.equal(p.full,true);
 assert.equal(p.security,true);
 assert.equal(p.check,true);
 assert.equal(p.tests.length,new Set(p.tests).size);
});
test('manual, shared or unknown paths fail conservatively',()=>{
 for(const changed of [[],['unknown'],['package-lock.json']]){
  assert.equal(selectPlan(changed).suites.length,4);
  assert.equal(selectPlan(changed).full,true);
 }
 assert.equal(selectPlan([],{manual:true}).full,true);
});
test('all old paths, test files, syntax and full gates survive consolidation',()=>{
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
 const router=read('.github/workflows/mel-autonomy-contracts-ci.yml');
 const entry=read('.github/workflows/linux-contracts-ci.yml');
 assert.doesNotMatch(router,/^  pull_request:/m);
 for(const s of suites){
  const legacy=read('.github/workflows/'+s.name+'.yml');
  assert.doesNotMatch(legacy,/^  pull_request:/m);
  assert.match(legacy,/^  workflow_dispatch:/m);
  if(s.name==='max-cloud-readiness-ci')assert.match(legacy,/^  push:/m);
  for(const p of [...s.paths,...s.tests,...s.syntax])assert.ok(entry.includes("      - '"+p+"'"),p);
  const old=[...new Set([...legacy.matchAll(/node --test(?:\s+tests\/[\w./-]+\.test\.mjs)+/g)].flatMap(x=>[...x[0].matchAll(/tests\/[\w./-]+\.test\.mjs/g)].map(y=>y[0])))];
  assert.deepEqual(old,s.tests);
  const syntax=[...new Set([...legacy.matchAll(/node --check ([\w./-]+\.mjs|[\w./-]+\.js)/g)].map(x=>x[1]))];
  assert.deepEqual(syntax,s.syntax);
  assert.equal(s.full,/^\s*(?:-\s*)?run: npm test\s*$/m.test(legacy),s.name+' full gate');
 }
 for(const p of sharedPaths)assert.ok(entry.includes("      - '"+p+"'"),p);
 assert.match(router,/if\(plan\.full\)/);
 assert.match(router,/permissions:\n  contents: read/);
 assert.match(router,/Independent live gates remain mandatory/);
});

test('isolated evolution ledger must retain its mandatory complete regression',()=>{
 const p=selectPlan(['tests/gen2/evolution-ledger.test.mjs']);
 assert.deepEqual(p.suites,['evolution-ledger-ci']);
 assert.equal(p.full,true);
 assert.equal(p.check,true);
 assert.equal(p.security,true);
});
