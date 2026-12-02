import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {families,sharedPaths,computeTests,benchmarkTests,deviceSyntax,pathMatches,selectPlan} from '../scripts/ci/linux-contracts-plan.mjs';
const files=['tests/companion-mcp-readonly.test.mjs','tests/companion-mcp-d1-status.test.mjs','tests/work-example.test.mjs'];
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
 assert.equal((entry.match(/npm "\$\{args\[@\]\}"/g)||[]).length,1);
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

test('additional three families preserve exact legacy tests, install mode and main scope',()=>{
 for(const name of ["companion-ollama-result-route-ci","native-chat-companion-fallback-ci","mel-work-free-validation"]){
  const f=families.find(x=>x.name===name);assert.ok(f);
  for(const path of f.paths){const p=select([path]);assert.ok(p.families.includes(name),path);for(const t of f.tests){if(!t.includes('*'))assert.ok(p.tests.includes(t),t);}}
  const legacy=readFileSync(new URL('../.github/workflows/'+name+'.yml',import.meta.url),'utf8');
  const original=legacy.match(/^        ?run: node --test (.+)$/m)?.[1]||legacy.match(/^      - run: node --test (.+)$/m)[1];assert.deepEqual(f.tests,original.split(/\s+/));
 }
 const isolated=select(['src/api/native-companion-fallback.js']);assert.equal(isolated.install,true);assert.equal(isolated.ignoreScripts,true);
 const combined=select(['src/api/native-companion-fallback.js','src/devices/computer-companion-api.js']);assert.equal(combined.ignoreScripts,false);
 const work=select(['src/revenue/example.js']);assert.equal(work.install,true);assert.equal(work.security,true);assert.ok(work.tests.includes('tests/work-example.test.mjs'));
 assert.ok(!select(['src/revenue/example.js'],{baseRef:'other'}).families.includes('mel-work-free-validation'));
 const result=select(['tests/gen2/companion-ollama-result-route.integration.test.mjs']);assert.equal(result.tests.filter(t=>t==='tests/gen2/companion-late-ollama-result.test.mjs').length,1);
});

test('resilience and integrity keep mandatory full gate and deduplicate syntax and tests',()=>{
 for(const name of ["mel-res-03-provider-escape-ci","gen2-55-data-integrity-ci","mel-self-audit-supervisor-ci"]){
  const f=families.find(x=>x.name===name);assert.ok(f);
  for(const path of f.paths){const p=select([path]);assert.ok(p.families.includes(name),path);for(const t of f.tests)assert.ok(p.tests.includes(t),t);for(const s of f.syntax)assert.ok(p.syntax.includes(s),s);if(f.full)assert.equal(p.full,true);}
  const legacy=readFileSync(new URL('../.github/workflows/'+name+'.yml',import.meta.url),'utf8');
  for(const t of f.tests)assert.ok(legacy.includes(t),t);
  if(f.full)assert.match(legacy,/run: npm test/);
 }
 const p=select(['src/capabilities/default-bus.js']);assert.ok(p.full&&p.install&&p.security&&p.check);
 assert.equal(p.tests.length,new Set(p.tests).size);assert.equal(p.syntax.length,new Set(p.syntax).size);
 assert.ok(!select(['tests/gen2/self-audit-supervisor.test.mjs'],{baseRef:'other'}).families.includes('mel-self-audit-supervisor-ci'));
});
