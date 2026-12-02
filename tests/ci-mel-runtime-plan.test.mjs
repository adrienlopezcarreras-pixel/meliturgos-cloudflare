import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {suites,sharedPaths,selectPlan} from '../scripts/ci/mel-runtime-plan.mjs';

test('web-only change selects only web tests without full regression',()=>{
 const p=selectPlan(['src/search/web-source-quality.js']);
 assert.deepEqual(p.suites,['gen2-37-web-research-ci']);
 assert.equal(p.full,false);
 assert.equal(p.check,true);
});
test('shared release changes select all applicable proof suites, deduplicate smoke tests',()=>{
 const p=selectPlan(['.github/workflows/deploy-cloudflare-release.yml']);
 assert.equal(p.suites.length,4);
 assert.equal(p.tests.filter(t=>t==='tests/release-production-smoke-routes.test.mjs').length,1);
 assert.equal(p.proof,true);
 assert.equal(p.full,false);
});
test('public chat retains required complete regression and auth tests',()=>{
 const p=selectPlan(['src/security/http-auth-policy.js']);
 assert.equal(p.full,true);
 assert.equal(p.check,true);
 assert.ok(p.tests.includes('tests/gen2/public-chat-auth-surface.test.mjs'));
});
test('manual, shared dependencies and unclassified input never produce empty success',()=>{
 for(const p of [selectPlan([]),selectPlan(['package-lock.json']),selectPlan(['unknown']),selectPlan([],{manual:true})]){
  assert.equal(p.suites.length,5);assert.equal(p.full,true);
 }
});
test('legacy coverage and non-PR triggers are retained',()=>{
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
 const router=read('.github/workflows/mel-runtime-contracts-ci.yml');
 const entry=read('.github/workflows/linux-contracts-ci.yml');
 for(const s of suites){
  const legacy=read('.github/workflows/'+s.name+'.yml');
  assert.doesNotMatch(legacy,/^  pull_request:/m);
  assert.match(legacy,/^  workflow_dispatch:/m);
  if(!s.full)assert.match(legacy,/^  push:/m);
  for(const p of [...s.paths,...s.tests,...s.syntax])assert.ok(entry.includes("      - '"+p+"'"),p);
  const old=[...new Set([...legacy.matchAll(/node --test(?:\s+tests\/[\w./-]+\.test\.mjs)+/g)].flatMap(x=>[...x[0].matchAll(/tests\/[\w./-]+\.test\.mjs/g)].map(y=>y[0])))];
  assert.deepEqual(old,s.tests);
  const syntax=[...new Set([...legacy.matchAll(/node --check ([\w./-]+\.mjs|[\w./-]+\.js)/g)].map(x=>x[1]))];
  assert.deepEqual(syntax,s.syntax);
  if(s.proof)assert.match(legacy,/node scripts\/check-release-proof-shell.mjs/);
  if(s.full)assert.match(legacy,/run: npm test/);
 }
 for(const p of sharedPaths)assert.ok(entry.includes("      - '"+p+"'"),p);
 assert.match(router,/scripts\/runtime-security-gate.mjs/);
 assert.match(router,/if\(plan\.full\)/);
 assert.match(router,/permissions:\n  contents: read/);
});
