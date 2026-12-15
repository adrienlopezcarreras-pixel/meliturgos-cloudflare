import {mainQualificationPaths,routeMainQualification} from '../scripts/ci/main-qualification-router.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {families as mainFamilies,sharedPaths as mainSharedPaths,selectMainPlan,cloudBridgePaths,cloudBridgeTests} from '../scripts/ci/companion-main-plan.mjs';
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
  if(s.name==='mel-device-01-files-apps-ci')assert.match(legacy,/^  push:/m);
  if(mainFamilies.some(f=>f.name===s.name))assert.doesNotMatch(legacy,/^  push:/m);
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

test('main MCP and proposal push contracts share one runner with exact routing and no duplicated full API test',()=>{
 const read=name=>readFileSync(new URL('../.github/workflows/'+name+'.yml',import.meta.url),'utf8');
 const entry=read('companion-main-contracts-ci');
 for(const f of mainFamilies){
  const legacy=read(f.name);assert.doesNotMatch(legacy,/^  push:/m);assert.match(legacy,/^  workflow_dispatch:/m);
  for(const path of f.paths){
   if(path==='tests/companion-mcp-*.test.mjs')assert.ok(!mainQualificationPaths.companion.includes(path),path);
   else assert.ok(mainQualificationPaths.companion.includes(path),path);
   const p=selectMainPlan([path]);assert.ok(f.name==='companion-mcp-readonly'?p.mcp:p.proposal,path);
  }
 }
 for(const path of mainSharedPaths)assert.ok(mainQualificationPaths.companion.includes(path),path);
 const a=selectMainPlan(['tools/mel-companion-mcp.mjs']);assert.ok(a.mcp&&!a.proposal&&a.directPowerShellOnly);
 const b=selectMainPlan(['tests/companion-proposal-capabilities.test.mjs']);assert.ok(!b.mcp&&b.proposal&&!b.directPowerShellOnly);
 const c=selectMainPlan(['src/devices/computer-companion-api.js']);assert.ok(c.mcp&&c.proposal&&!c.directPowerShellOnly);assert.equal(c.tests.filter(t=>t==='tests/computer-companion-api.test.mjs').length,1);
 for(const p of [selectMainPlan([]),selectMainPlan(['unknown']),selectMainPlan([],{manual:true})])assert.ok(p.mcp&&p.proposal);
 assert.equal((entry.match(/runs-on:/g)||[]).length,1);assert.match(entry,/permissions:\n  contents: read/);assert.match(entry,/checkout SHA mismatch/);
});

test('Gen2 owner access audit installs locked dependencies and selects live access contracts',()=>{
 const paths=['src/capabilities/owner-access-audit.js','src/core/orchestrator/gen2-runtime.js','tests/capability-inventory-gate.test.mjs'];
 for(const path of paths){
  const plan=selectMainPlan([path]);
  assert.equal(plan.accessAudit,true,path);
  assert.equal(plan.install,true,path);
  assert.equal(plan.cloudBridge,false,path);
  assert.equal(plan.mcp,false,path);
  assert.equal(plan.proposal,false,path);
  assert.ok(plan.tests.includes('tests/capability-inventory-gate.test.mjs'),path);
  assert.ok(plan.syntax.includes('src/capabilities/owner-access-audit.js'));
  assert.ok(plan.syntax.includes('src/core/orchestrator/gen2-runtime.js'));
  assert.ok(mainQualificationPaths.companion.includes(path),path);
 }
 const entry=readFileSync(new URL('../.github/workflows/companion-main-contracts-ci.yml',import.meta.url),'utf8');
 assert.match(entry,/if\(plan\.install\|\|plan\.mcp\|\|plan\.proposal\|\|plan\.cloudBridge\)run\('npm',\['ci'\]\);/);
 assert.match(entry,/if\(plan\.cloudBridge\)run\('npm',\['run','check','--',\.\.\.plan\.syntax\]\)/);
});

test('cloud bridge and Companion share one exact-main runner without losing manual gates',()=>{
 const read=name=>readFileSync(new URL('../.github/workflows/'+name+'.yml',import.meta.url),'utf8');
 const entry=read('companion-main-contracts-ci'),legacy=read('cloud-bridge-auth-ci');
 assert.doesNotMatch(legacy,/^  push:/m);
 assert.match(legacy,/^  workflow_dispatch:/m);
 assert.deepEqual(cloudBridgeTests,legacy.match(/^        run: node --test (.+)$/m)[1].split(/\s+/));
 for(const path of cloudBridgePaths){
  if(cloudBridgeTests.includes(path))assert.ok(!mainQualificationPaths.companion.includes(path),path);
  else assert.ok(mainQualificationPaths.companion.includes(path),path);
  assert.ok(selectMainPlan([path]).cloudBridge,path);
 }
 const isolated=selectMainPlan(['tests/cloud-bridge-output-contract.test.mjs']);
 assert.ok(isolated.cloudBridge&&!isolated.mcp&&!isolated.proposal);
 assert.deepEqual(isolated.tests,cloudBridgeTests);
 const combined=selectMainPlan(['src/devices/computer-companion-api.js','scripts/mel-autonomous-release-dispatch.mjs']);
 assert.ok(combined.mcp&&combined.proposal&&combined.cloudBridge);
 assert.equal(combined.tests.length,new Set(combined.tests).size);
 for(const p of cloudBridgeTests)assert.ok(combined.tests.includes(p),p);
 assert.equal(selectMainPlan(['tools/mel-companion-mcp.mjs']).cloudBridge,false);
 assert.equal(selectMainPlan([],{manual:true}).cloudBridge,false);
 assert.equal(selectMainPlan([]).cloudBridge,true);
 assert.equal(selectMainPlan(['unknown']).cloudBridge,true);
 assert.match(entry,/if\(plan\.install\|\|plan\.mcp\|\|plan\.proposal\|\|plan\.cloudBridge\)run\('npm',\['ci'\]\);/);
 assert.match(entry,/if\(plan\.cloudBridge\)run\('npm',\['run','check','--',\.\.\.plan\.syntax\]\)/);
 assert.match(entry,/else for\(const p of plan\.syntax\)run\(process\.execPath,\['--check',p\]\);/);
 assert.ok(combined.syntax.includes('tools/mel-companion-mcp.mjs'),'extra path outside standard inventory must survive');
 assert.ok(combined.syntax.includes('src/devices/computer-companion-api.js'),'normal inventory path must survive');
 assert.equal((entry.match(/runs-on:/g)||[]).length,1);
});

test('MCP test-only merges avoid the redundant main runner but preserve PR, full candidate and mixed product checks',()=>{
 const read=name=>readFileSync(new URL('../.github/workflows/'+name+'.yml',import.meta.url),'utf8');
 const entry=read('companion-main-contracts-ci'),linux=read('linux-contracts-ci');
 const candidate=read('full-candidate-ci');
 const patterns=mainQualificationPaths.companion;
 const triggered=paths=>paths.some(path=>patterns.some(pattern=>pathMatches(pattern,path)));
 const file='tests/companion-mcp-real-queue.test.mjs';
 assert.equal(triggered([file]),false);
 assert.equal(triggered([file,'src/devices/companion-mcp-control.js']),true);
 assert.equal(triggered(['src/devices/computer-companion-api.js']),true);
 assert.equal(triggered(['tests/computer-companion-api.test.mjs']),true);
 const releaseTest='tests/mel-autonomous-release-dispatch.test.mjs';
 assert.equal(triggered([releaseTest]),false);
 assert.equal(triggered([releaseTest,'.github/workflows/mel-autonomous-production-release.yml']),false);
 assert.equal(triggered([releaseTest,'scripts/mel-autonomous-release-dispatch.mjs']),true);
 assert.equal(triggered([releaseTest,'src/core/dev-bridge-auth.js']),true);
 assert.ok(linux.includes("      - '"+releaseTest+"'"));
 assert.ok(selectMainPlan([releaseTest]).tests.includes(releaseTest));
 assert.ok(linux.includes("      - 'tests/companion-mcp-*.test.mjs'"));
 const pr=selectPlan([file],{files:[...fixtures,file]});
 assert.ok(pr.suites.includes('companion-mcp-readonly'));
 assert.ok(pr.tests.includes(file));
 assert.ok(pr.tests.includes('tests/computer-companion-api.test.mjs'));
 assert.ok(selectMainPlan([file]).mcp);
 assert.ok(selectMainPlan([],{manual:true}).mcp);
 assert.match(candidate,/npm test 2>&1/);
 const runner=readFileSync(new URL('../scripts/run-tests.mjs',import.meta.url),'utf8');
 assert.ok(runner.includes('entry.name.endsWith(".test.mjs")'));
});


test('isolated Bridge regression tests avoid redundant main runner while mixed runtime changes retain it',()=>{
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
 const entry=read('.github/workflows/companion-main-contracts-ci.yml');
 const linux=read('.github/workflows/linux-contracts-ci.yml');
 const candidate=read('.github/workflows/full-candidate-ci.yml');
 const patterns=mainQualificationPaths.companion;
 const triggered=paths=>paths.some(path=>patterns.some(pattern=>pathMatches(pattern,path)));
 const product=['src/core/dev-bridge-auth.js','src/capabilities/github-code-capabilities.js','.github/workflows/gen2-42-apply-ready-bridge.yml','.github/workflows/full-candidate-ci.yml','.github/workflows/mel-candidate-promotion.yml','scripts/mel-autonomous-release-dispatch.mjs','scripts/run-tests.mjs','.github/workflows/cloud-bridge-auth-ci.yml'];
 assert.equal(triggered(cloudBridgeTests),false);
 for(const testFile of cloudBridgeTests){
  assert.equal(triggered([testFile]),false,testFile);
  assert.ok(linux.includes("      - '"+testFile+"'"),testFile);
  assert.ok(selectMainPlan([testFile]).tests.includes(testFile),testFile);
  for(const path of product)assert.equal(triggered([testFile,path]),true,path);
 }
 assert.match(candidate,/npm test 2>&1/);
 assert.match(entry,/checkout SHA mismatch/);
 assert.match(entry,/^  workflow_dispatch:/m);
});


test('main Companion MCP and proposal lanes install locked runtime dependencies before executing Gen2-backed contracts',()=>{
 const workflow=readFileSync(new URL('../.github/workflows/companion-main-contracts-ci.yml',import.meta.url),'utf8');
 const install=workflow.indexOf("if(plan.install||plan.mcp||plan.proposal||plan.cloudBridge)run('npm',['ci']);");
 const runTests=workflow.indexOf("run(process.execPath,['--test',...tests]);");
 assert.ok(install>=0,'MCP/proposal/access-audit/cloud-bridge lanes must install the lockfile');
 assert.ok(runTests>install,'npm ci must run before Node loads Gen2 integration tests');
 const mcp=selectMainPlan(['src/devices/companion-mcp-integration.js']);
 assert.ok(mcp.mcp&&!mcp.proposal&&!mcp.cloudBridge);
 const proposal=selectMainPlan(['tests/companion-proposal-capabilities.test.mjs']);
 assert.ok(proposal.proposal&&!proposal.cloudBridge);
 const bridge=selectMainPlan(['src/core/dev-bridge-auth.js']);
 assert.ok(bridge.cloudBridge);
 const accessAudit=selectMainPlan(['src/capabilities/owner-access-audit.js']);
 assert.ok(accessAudit.install,'preserve the existing access-audit dependency installation contract');
});
