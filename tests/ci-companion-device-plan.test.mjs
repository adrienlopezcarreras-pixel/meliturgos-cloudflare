import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {suites,sharedPaths,pathMatches,selectPlan} from '../scripts/ci/companion-device-plan.mjs';

const fixtures=['tests/companion-mcp-readonly.test.mjs','tests/companion-mcp-d1-status.test.mjs'];
const select=(changed,opts={})=>selectPlan(changed,{files:fixtures,...opts});
test('single star does not cross a path segment and punctuation is literal',()=>{
 assert.ok(pathMatches('src/devices/computer-*.js','src/devices/computer-agent.js'));
 assert.ok(!pathMatches('src/devices/computer-*.js','src/devices/computer-x/sub.js'));
 assert.ok(!pathMatches('tests/a.test.mjs','tests/axteStXmjs'));
});
test('power-only changes do not trigger unrelated MCP, hardware or full regression',()=>{
 const p=select(['tests/mel-device-02-power-control.test.mjs']);
 assert.deepEqual(p.suites,['mel-device-02-power-control-ci']);
 assert.equal(p.full,false);
 assert.ok(p.tests.includes('tests/mel-device-02-power-control.test.mjs'));
});
test('shared API change retains all original contracts and the full gate, without duplicate test arguments',()=>{
 const p=select(['src/devices/computer-companion-api.js']);
 assert.equal(p.suites.length,5);
 assert.equal(p.full,true);
 assert.equal(p.tests.length,new Set(p.tests).size);
 for(const s of suites)for(const t of s.tests)if(!t.includes('*'))assert.ok(p.tests.includes(t),t);
 for(const t of fixtures)assert.ok(p.tests.includes(t));
});
test('manual, orchestration, unexpected changes fail conservatively; missing wildcard fails closed',()=>{
 for(const p of [select([]),select(['package-lock.json']),select(['unclassified']),select([], {manual:true})]){
  assert.equal(p.suites.length,5);assert.equal(p.full,true);
 }
 assert.throws(()=>selectPlan(['tools/mel-companion-mcp.mjs'],{files:[]}),/no tracked matches/);
});
test('original tests, event paths and non-PR triggers remain intact',()=>{
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
 const router=read('.github/workflows/companion-device-contracts-ci.yml');
 const entry=read('.github/workflows/linux-contracts-ci.yml');
 for(const s of suites){
  const legacy=read('.github/workflows/'+s.name+'.yml');
  assert.doesNotMatch(legacy,/^  pull_request:/m);
  assert.match(legacy,/^  workflow_dispatch:/m);
  if(['mel-device-01-files-apps-ci','companion-proposal-contract','companion-mcp-readonly'].includes(s.name))assert.match(legacy,/^  push:/m);
  for(const p of s.paths)assert.ok(entry.includes("      - '"+p+"'"),p);
  const old=[...new Set([...legacy.matchAll(/node --test ([^\n]+)/g)].flatMap(m=>[...m[1].matchAll(/tests\/[\w.*\/-]+\.test\.mjs/g)].map(x=>x[0])))];
  assert.deepEqual(old,s.tests);
  if(s.full)assert.match(legacy,/run: npm test/);
 }
 for(const p of sharedPaths)assert.ok(entry.includes("      - '"+p+"'"),p);
 assert.match(router,/if\(plan\.full\)/);
 assert.match(router,/node scripts\/runtime-security-gate\.mjs/);
 assert.match(router,/permissions:\n  contents: read/);
});

test('new owner-consented MCP fixtures trigger full API file including direct PowerShell execution',()=>{
 const p=select(['tests/fixtures/mel-mcp-powershell-mock.mjs']);
 assert.deepEqual(p.suites,['companion-mcp-readonly']);
 assert.ok(p.tests.includes('tests/computer-companion-api.test.mjs'));
 assert.ok(p.tests.includes('tests/mel-companion-mcp.test.mjs'));
});
