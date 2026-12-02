import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {families,sharedPaths,computeTests,benchmarkTests,deviceSyntax,pathMatches,selectPlan} from '../scripts/ci/linux-contracts-plan.mjs';
const files=['tests/companion-mcp-readonly.test.mjs','tests/companion-mcp-d1-status.test.mjs'];
const select=(changed,opts={})=>selectPlan(changed,{files,...opts});
test('benchmark-only and compute-only changes avoid npm installation and unrelated gates',()=>{
 const b=select(['tests/gen2/companion-benchmark-ui.test.mjs']);
 assert.deepEqual(b.families,['companion-benchmark-ui-ci']);
 assert.deepEqual(b.tests,benchmarkTests);assert.equal(b.install,false);assert.equal(b.full,false);
 const c=select(['tests/gen2/companion-ollama-gpu-proof.test.mjs']);
 assert.deepEqual(c.families,['companion-compute-contracts-ci']);
 assert.equal(c.install,false);assert.equal(c.full,false);
 assert.deepEqual(c.tests,[...computeTests].sort());
});
test('MCP plus public auth retains both complete gates as one full regression',()=>{
 const p=select(['src/devices/computer-companion-api.js','src/security/http-auth-policy.js']);
 assert.ok(p.families.includes('companion-device-contracts-ci'));
 assert.ok(p.families.includes('mel-runtime-contracts-ci'));
 assert.equal(p.full,true);assert.equal(p.check,true);assert.equal(p.install,true);assert.equal(p.security,true);
 assert.equal(p.tests.length,new Set(p.tests).size);
 assert.ok(p.tests.includes('tests/gen2/public-chat-auth-surface.test.mjs'));
 assert.ok(p.tests.includes('tests/computer-companion-api.test.mjs'));
 for(const f of deviceSyntax)assert.ok(p.syntax.includes(f),f);
});
test('shared, empty and unknown changes run all families; no duplicate test arguments',()=>{
 for(const changed of [[],['unknown'],sharedPaths]) {
  const p=select(changed);
  assert.equal(p.families.length,families.length);assert.equal(p.full,true);
  assert.equal(p.tests.length,new Set(p.tests).size);
  assert.ok(p.routingTests.every(t=>!p.tests.includes(t)));
 }
});
test('all legacy automatic paths now belong to one entry and manual jobs survive',()=>{
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
 const entry=read('.github/workflows/linux-contracts-ci.yml');
 for(const f of families) {
  const legacy=read('.github/workflows/'+f.name+'.yml');
  assert.doesNotMatch(legacy,/^  pull_request:/m);
  assert.match(legacy,/^  workflow_dispatch:/m);
  for(const p of f.paths)assert.ok(entry.includes("      - '"+p+"'"),p);
 }
 for(const p of sharedPaths)assert.ok(entry.includes("      - '"+p+"'"),p);
 assert.equal((entry.match(/run: npm ci/g)||[]).length,1);
 assert.equal((entry.match(/run\('npm',\['test'\]\)/g)||[]).length,1);
 assert.match(entry,/permissions:\n  contents: read/);
 assert.doesNotMatch(entry,/secrets\.|id-token:\s*write|actions:\s*write/);
});

test('consent, opt-in and latency preserve each legacy suite and deduplicate overlap',()=>{
 for(const name of ["companion-independent-gpu-consent-ci","companion-native-compute-optin-ci","companion-local-ai-latency-ci"]){
  const f=families.find(x=>x.name===name);assert.ok(f);
  for(const path of f.paths){const p=select([path]);assert.ok(p.families.includes(name),path);for(const t of f.tests)assert.ok(p.tests.includes(t),t);}
  const legacy=readFileSync(new URL('../.github/workflows/'+name+'.yml',import.meta.url),'utf8');
  const original=legacy.match(/^      - run: node --test (.+)$/m)[1].split(' ');assert.deepEqual(f.tests,original);
 }
 const p=select(['windows-companion/MEL-Companion.cs','src/portability/companion-local-ai-adapter.js']);
 assert.equal(p.tests.length,new Set(p.tests).size);
 assert.equal(p.tests.filter(t=>t==='tests/gen2/companion-native-compute-optin.test.mjs').length,1);
 assert.equal(p.tests.filter(t=>t==='tests/gen2/companion-ollama-gpu-proof.test.mjs').length,1);
});
