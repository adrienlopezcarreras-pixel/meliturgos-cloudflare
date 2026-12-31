import {mainQualificationPaths,routeMainQualification} from '../scripts/ci/main-qualification-router.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {isReleaseRehearsal,families,sharedPaths,computeTests,benchmarkTests,deviceSyntax,pathMatches,selectPlan,evolutionPaths,selectCampaigns,evidencePaths,selectEvidenceCampaigns,isolatedFixturePaths,bridgeExactPaths,ownerReviewExactPaths,max2InventoryExactPaths,labWorkerInventoryExactPaths,labMissionDraftExactPaths,mainSpecializedPaths,mainSpecializedOrchestration,mainAdditionalQualificationPaths,selectMainSpecialized,selectMainQualification,mainPrOnlyQualificationPaths} from '../scripts/ci/linux-contracts-plan.mjs';
import {authenticatedProofPaths,authenticatedProofOrchestration} from '../scripts/ci/main-authenticated-proof-plan.mjs';
const files=['tests/companion-mcp-readonly.test.mjs','tests/companion-mcp-d1-status.test.mjs','tests/work-example.test.mjs','tests/maintenance/example.test.mjs','tests/contingency-example.test.mjs','tests/gen2/sovereign-regeneration-example.test.mjs','tests/shardvault-ci-single-owner.test.mjs','tests/shardvault-reconstruction-stress.test.mjs'];
const labInventory=['tests/gen2/max2-policy.test.mjs','tests/gen2/max2-snapshot.test.mjs','tests/gen2/max2-reservation-lab.test.mjs','tests/gen2/max2-reservation-d1-lab.test.mjs','tests/gen2/max2-cloud-tick-lab.test.mjs'];
const select=(changed,opts={})=>selectPlan(changed,{files:[...files,...labInventory],...opts});
test('Platform Connectors shares automatic main PR validation without losing its security or full regression',()=>{
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8').replace(/\r\n/g,'\n').replace(/\r\n/g,'\n');
 const legacy=read('.github/workflows/gen2-36-platform-connectors-ci.yml');
 const entry=read('.github/workflows/linux-contracts-ci.yml');
 const f=families.find(x=>x.name==='gen2-36-platform-connectors-ci');
 assert.ok(f);
 assert.deepEqual(f.branches,['main']);
 assert.equal(f.paths.length,15);
 assert.deepEqual(f.tests,legacy.match(/^        run: node --test (.+)$/m)[1].split(' '));
 assert.doesNotMatch(legacy,/^  pull_request:/m);
 assert.match(legacy,/^  workflow_dispatch:/m);
 assert.ok(legacy.includes("'candidate/gen2-36-*'"));
 for(const path of f.paths){
  assert.ok(entry.includes("      - '"+path+"'"),path);
  const p=select([path]);
  assert.ok(p.families.includes(f.name),path);
  assert.ok(p.install&&p.full&&p.check&&p.security);
  for(const file of f.tests)assert.ok(p.tests.includes(file),file);
 }
 const p=select(['wrangler.jsonc','src/evolution/max2-policy.js']);
 assert.ok(p.full&&p.security&&p.max2Lab);
 assert.equal(p.tests.length,new Set(p.tests).size);
 assert.ok(!select(['wrangler.jsonc'],{baseRef:'integration'}).families.includes(f.name));
 assert.equal((entry.match(/run\('npm',\['test'\]\)/g)||[]).length,1);
});
test('ShardVault PR qualification shares Linux but preserves all legacy proof commands and daily/manual drills',()=>{
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8').replace(/\r\n/g,'\n').replace(/\r\n/g,'\n');
 const legacy=read('.github/workflows/shardvault-ci.yml');
 const entry=read('.github/workflows/linux-contracts-ci.yml');
 const f=families.find(x=>x.name==='shardvault-ci');
 assert.ok(f);
 assert.equal(f.paths.length,21);
 assert.deepEqual(f.tests,legacy.match(/^        run: node --test (.+)$/m)[1].split(' '));
 assert.deepEqual(f.syntax,[...legacy.matchAll(/^          node --check (\S+)$/gm)].map(x=>x[1]));
 assert.doesNotMatch(legacy,/^  pull_request:/m);
 assert.match(legacy,/^  workflow_dispatch:/m);
 assert.match(legacy,/^  schedule:/m);
 assert.match(legacy,/^  push:/m);
 assert.match(legacy,/^  shardvault-targeted:/m);
 assert.match(legacy,/^  shardvault-full-suite:/m);
 for(const path of f.paths){
  assert.ok(entry.includes("      - '"+path+"'"),path);
  const concrete=path.endsWith('/**')?path.slice(0,-2)+'example.js':path.replace('*','example');
  const p=select([concrete]);
  assert.ok(p.families.includes(f.name),path);
  assert.ok(p.install&&p.security);
  for(const file of f.tests.filter(x=>!x.includes('*')))assert.ok(p.tests.includes(file),file);
  for(const file of files.filter(x=>pathMatches(f.tests[0],x)))assert.ok(p.tests.includes(file),file);
  for(const file of f.syntax)assert.ok(p.syntax.includes(file),file);
 }
 const p=select(['tests/shardvault-ci-single-owner.test.mjs']);
 assert.equal(p.full,false);
 assert.equal(p.tests.length,new Set(p.tests).size);
 assert.throws(()=>select(['tests/shardvault-ci-single-owner.test.mjs'],{files:[]}),/missing test glob/);
});
test('Preview ShardVault transport and sanitized stress share one automatic Linux qualification',()=>{
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8').replace(/\r\n/g,'\n').replace(/\r\n/g,'\n');
 const entry=read('.github/workflows/linux-contracts-ci.yml');
 const family=families.find(x=>x.name==='preview-shardvault-stress-evidence-ci');
 assert.ok(family);
 const legacy=['preview-shardvault-transport-ci','preview-shardvault-stress-evidence-ci'].map(name=>read('.github/workflows/'+name+'.yml'));
 for(const w of legacy){
  assert.doesNotMatch(w,/^  pull_request:/m);
  assert.match(w,/^  workflow_dispatch:/m);
 }
 const originalTests=[...new Set(legacy.flatMap(w=>w.match(/^        run: node --test (.+)$/m)[1].split(' ')))].sort();
 assert.deepEqual([...family.tests].sort(),originalTests);
 for(const path of family.paths){
  assert.ok(entry.includes("      - '"+path+"'"),path);
  for(const baseRef of ['main','integration']){
   const p=select([path],{baseRef});
   assert.ok(p.families.includes(family.name),path);
   assert.ok(selectCampaigns([path]).linux,path);
   for(const file of originalTests)assert.equal(p.tests.filter(t=>t===file).length,1,file);
  }
  if(path!=='.github/workflows/deploy-candidate-preview.yml'){
   const p=select([path]);
   assert.equal(p.install,false);
   assert.equal(p.full,false);
  }
 }
});
test('OAuth PRs call original Node 24 proof once while manual and main recovery remain available',()=>{
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8').replace(/\r\n/g,'\n').replace(/\r\n/g,'\n');
 const legacy=read('.github/workflows/companion-auth-bootstrap-ci.yml');
 const entry=read('.github/workflows/linux-contracts-ci.yml');
 const f=families.find(x=>x.name==='companion-auth-bootstrap-ci');
 assert.ok(f);
 assert.equal(f.paths.length,30);
 assert.doesNotMatch(legacy,/^  pull_request:/m);
 assert.match(legacy,/^  workflow_call:/m);
 assert.match(legacy,/^  workflow_dispatch:/m);
 assert.match(legacy,/node-version: '24'/);
 assert.match(legacy,/wrangler deploy --dry-run/);
 assert.ok(entry.includes('uses: ./.github/workflows/companion-auth-bootstrap-ci.yml'));
 assert.ok(entry.includes("needs.contracts.outputs.oauth == 'true'"));
 for(const path of f.paths){
  assert.ok(entry.includes("      - '"+path+"'"),path);
  const concrete=path.endsWith('/**')?path.slice(0,-2)+'example.js':path;
  assert.equal(select([concrete]).oauth,true,path);
 }
 assert.equal(select(['tests/gen2/companion-benchmark-ui.test.mjs']).oauth,false);
 assert.equal(select([],{manual:true}).oauth,false);
});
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
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8').replace(/\r\n/g,'\n').replace(/\r\n/g,'\n');
 const entry=read('.github/workflows/linux-contracts-ci.yml');
 for(const f of families) {
  const legacy=read('.github/workflows/'+f.name+'.yml');
  if(f.name==='companion-resource-stage-readonly'){
   // New read-only lane is intentionally PR-testable and still manually observable.
   assert.match(legacy,/^  pull_request:/m);
   assert.match(legacy,/^  workflow_dispatch:/m);
   assert.match(legacy,/capabilitybus-canonical-observation:/);
   assert.match(legacy,/check-capability-resource-stage\.mjs --observe-canonical/);
  }else{
   assert.doesNotMatch(legacy,/^  pull_request:/m);
   assert.match(legacy,/^  workflow_dispatch:/m);
  }
  const pathWorkflow=f.name==='companion-resource-stage-readonly'?legacy:entry;
  for(const p of f.paths)assert.ok(pathWorkflow.includes("      - '"+p+"'"),p);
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
  const legacy=readFileSync(new URL('../.github/workflows/'+name+'.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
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
  const legacy=readFileSync(new URL('../.github/workflows/'+name+'.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
  const original=legacy.match(/^        ?run: node --test (.+)$/m)?.[1]||legacy.match(/^      - run: node --test (.+)$/m)[1];assert.deepEqual(f.tests,original.split(/\s+/));
 }
 const isolated=select(['tests/native-chat-augmentio.test.mjs']);assert.equal(isolated.install,true);assert.equal(isolated.ignoreScripts,true);
 const combined=select(['src/api/native-companion-fallback.js','src/devices/computer-companion-api.js']);assert.equal(combined.ignoreScripts,false);
 const work=select(['src/revenue/example.js']);assert.equal(work.install,true);assert.equal(work.security,true);assert.ok(work.tests.includes('tests/work-example.test.mjs'));
 assert.ok(!select(['src/revenue/example.js'],{baseRef:'other'}).families.includes('mel-work-free-validation'));
 const result=select(['tests/gen2/companion-ollama-result-route.integration.test.mjs']);assert.equal(result.tests.filter(t=>t==='tests/gen2/companion-late-ollama-result.test.mjs').length,1);
});

test('resilience and integrity keep mandatory full gate and deduplicate syntax and tests',()=>{
 for(const name of ["mel-res-03-provider-escape-ci","gen2-55-data-integrity-ci","mel-self-audit-supervisor-ci"]){
  const f=families.find(x=>x.name===name);assert.ok(f);
  for(const path of f.paths){const p=select([path]);assert.ok(p.families.includes(name),path);for(const t of f.tests)assert.ok(p.tests.includes(t),t);for(const s of f.syntax)assert.ok(p.syntax.includes(s),s);if(f.full)assert.equal(p.full,true);}
  const legacy=readFileSync(new URL('../.github/workflows/'+name+'.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
  for(const t of f.tests)assert.ok(legacy.includes(t),t);
  if(f.full)assert.match(legacy,/run: npm test/);
 }
 const p=select(['src/capabilities/default-bus.js']);assert.ok(p.full&&p.install&&p.security&&p.check);
 assert.equal(p.tests.length,new Set(p.tests).size);assert.equal(p.syntax.length,new Set(p.syntax).size);
 assert.ok(!select(['tests/gen2/self-audit-supervisor.test.mjs'],{baseRef:'other'}).families.includes('mel-self-audit-supervisor-ci'));
});

test('multi-cycle and contingency preserve legacy tests, isolated mock environment and non-PR triggers',()=>{
 const gen=families.find(x=>x.name==='gen2-17-multi-cycle-ci');
 const p=select(['src/evolution/example.js']);assert.ok(p.full&&p.install&&p.security&&p.check);
 for(const t of gen.zeroCostTests)assert.ok(p.zeroCostTests.includes(t),t);
 for(const t of gen.syntax)assert.ok(p.syntax.includes(t),t);
 assert.equal(p.zeroCostTests.length,new Set(p.zeroCostTests).size);
 const contingency=families.find(x=>x.name==='contingency-external-monitor');
 const q=select(['src/continuity/example.js']);assert.ok(q.install);assert.ok(q.tests.includes('tests/contingency-example.test.mjs'));
 for(const t of contingency.tests.filter(t=>!t.includes('*')))assert.ok(q.tests.includes(t),t);
 const read=name=>readFileSync(new URL('../.github/workflows/'+name+'.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 assert.match(read(gen.name),/push:\n    branches:\n      - 'work\/gen2-17-multi-cycle-proof'/);
 assert.match(read(contingency.name),/schedule:\n    - cron: '\*\/15 \* \* \* \*'/);
 assert.match(read(contingency.name),/source-rescue:/);
 assert.match(read('linux-contracts-ci'),/env:\{\.\.\.process\.env,MEL_TEST_VERIFIED_ZERO_COST_PROVIDERS:'1'\}/);
 for(const f of [gen,contingency])for(const t of [...f.tests,...(f.zeroCostTests||[])])assert.ok(read(f.name).includes(t),t);
});

test('context, observability and audit share full regression without removing security gates',()=>{
 for(const name of ["mel-context-02-long-context-ci","gen2-44-observability-ci","gen2-45-audit-ci"]){
  const f=families.find(x=>x.name===name);assert.ok(f);
  for(const path of f.paths){const p=select([path]);assert.ok(p.families.includes(name),path);for(const t of f.tests)assert.ok(p.tests.includes(t),t);for(const s of f.syntax)assert.ok(p.syntax.includes(s),s);assert.ok(p.full&&p.install&&p.check);if(f.security)assert.ok(p.security);if(f.npmAudit)assert.ok(p.npmAudit);}
  const legacy=readFileSync(new URL('../.github/workflows/'+name+'.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
  for(const t of [...f.tests,...f.syntax])assert.ok(legacy.includes(t),t);
  assert.match(legacy,/run: npm test/);assert.match(legacy,/^  push:/m);
 }
 const p=select(['src/roadmap/master-roadmap.js']);assert.ok(p.full&&p.npmAudit&&p.security);assert.equal(p.tests.length,new Set(p.tests).size);
 assert.match(readFileSync(new URL('../.github/workflows/linux-contracts-ci.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n'),/if\(plan\.npmAudit\)run\('npm',\['audit','--omit=dev','--audit-level=high'\]\)/);
});

test('cloud bridge main PR checks share the Linux installation and retain post-merge and manual validation',()=>{
 const f=families.find(x=>x.name==='cloud-bridge-auth-ci');assert.ok(f);
 const legacy=readFileSync(new URL('../.github/workflows/cloud-bridge-auth-ci.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 const entry=readFileSync(new URL('../.github/workflows/linux-contracts-ci.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n').replace(/\\r\\n/g,'\\n');
 const original=legacy.match(/^        run: node --test (.+)$/m)[1].split(/\s+/);
 assert.deepEqual(f.tests,original);
 assert.doesNotMatch(legacy,/^  push:/m);
 const mainEntry=readFileSync(new URL('../.github/workflows/companion-main-contracts-ci.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 assert.doesNotMatch(mainEntry,/^  push:/m);
 assert.match(mainEntry,/^  workflow_call:/m);
 for(const path of f.paths){
  // All six Bridge regression tests qualify on PR and in full candidate CI.
  if(original.includes(path))assert.ok(!mainQualificationPaths.companion.includes(path),path);
  else assert.ok(mainQualificationPaths.companion.includes(path),path);
 }
 assert.match(legacy,/^  workflow_dispatch:/m);
 assert.doesNotMatch(legacy,/^  pull_request:/m);
 for(const path of f.paths){
  assert.ok(entry.includes("      - '"+path+"'"),path);
  const p=select([path]);assert.ok(p.families.includes(f.name),path);
  assert.ok(p.install&&p.check);
  for(const t of original)assert.ok(p.tests.includes(t),t);
 }
 const p=select(['tests/mel-autonomous-release-dispatch.test.mjs','src/evolution/example.js']);
 assert.ok(p.full&&p.install);
 assert.equal(p.tests.length,new Set(p.tests).size);
 assert.ok(!select(['tests/cloud-bridge-output-contract.test.mjs'],{baseRef:'other'}).families.includes(f.name));
});

test('MEL autonomy preserves exact per-suite selection and shares the complete regression',()=>{
 const f=families.find(x=>x.name==='mel-autonomy-contracts-ci');assert.ok(f);
 const legacy=readFileSync(new URL('../.github/workflows/mel-autonomy-contracts-ci.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 const entry=readFileSync(new URL('../.github/workflows/linux-contracts-ci.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 assert.doesNotMatch(legacy,/^  pull_request:/m);
 assert.match(legacy,/^  workflow_dispatch:/m);
 for(const path of f.paths){assert.ok(entry.includes("      - '"+path+"'"),path);const p=select([path]);assert.ok(p.families.includes(f.name),path);assert.ok(p.install);}
 const targeted=select(['tests/fixtures/mentor/cases/example.json']);
 assert.ok(targeted.tests.includes('tests/mentor-engine.test.mjs'));assert.equal(targeted.full,false);
 const combined=select(['src/dev/d1-dev-job-repository.js','src/work/work-dag.js']);
 assert.ok(combined.full&&combined.security&&combined.check&&combined.install);
 assert.ok(combined.tests.includes('tests/gen2/evolution-ledger.test.mjs'));
 assert.ok(combined.tests.includes('tests/work-dag-resume.test.mjs'));
 assert.ok(combined.routingTests.includes('tests/ci-mel-autonomy-plan.test.mjs'));
 assert.equal(combined.tests.length,new Set(combined.tests).size);
});

test('backup and relay offline PR tests share the Linux runner without exposing production credentials',()=>{
 const read=name=>readFileSync(new URL('../.github/workflows/'+name+'.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 const entry=read('linux-contracts-ci');
 const backup=families.find(f=>f.name==='mel-res-05-encrypted-backup-ci');
 const relay=families.find(f=>f.name==='cloudflare-api-relay');
 assert.ok(backup.full&&backup.security&&backup.check&&backup.install);
 for(const f of [backup,relay])for(const path of f.paths){
  assert.ok(entry.includes("      - '"+path+"'"),path);
  const p=select([path]);assert.ok(p.families.includes(f.name),path);
  for(const t of f.tests)assert.ok(p.tests.includes(t),t);
 }
 assert.deepEqual(relay.tests,['tests/gen2/cloudflare-api-relay.test.mjs','tests/gen2/companion-ble-channel.test.mjs','tests/gen2/companion-command-metadata-readonly.test.mjs']);
 assert.equal(backup.tests.length,8);
 assert.match(read(backup.name),/schedule:\n    - cron: '23 3 \* \* \*'/);
 assert.match(read(backup.name),/isolated-snapshot-restore:/);
 assert.match(read(relay.name),/id-token: write/);
 assert.match(read(relay.name),/schedule:\n    - cron: '\*\/5 \* \* \* \*'/);
 assert.match(read(relay.name),/workflow_run:/);
 assert.doesNotMatch(entry,/secrets\.|id-token:\s*write/);
 assert.ok(select(['tests/gen2/cloudflare-api-relay.test.mjs'],{baseRef:'integration/mini-android-companion-adb-20261013'}).families.includes(relay.name));
 assert.ok(!select(['tests/gen2/cloudflare-api-relay.test.mjs'],{baseRef:'other'}).families.includes(relay.name));
 const p=select(['src/dev/d1-dev-job-repository.js','src/devices/computer-companion-api.js']);
 assert.ok(p.full&&p.install&&p.security);assert.equal(p.tests.length,new Set(p.tests).size);
});

test('routing defects fail before installing dependencies or starting the full suite',()=>{
 const entry=readFileSync(new URL('../.github/workflows/linux-contracts-ci.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 const install=entry.indexOf('Install exact lockfile once if needed');
 const route=entry.indexOf('if(plan.routingTests.length)');
 assert.ok(route>0&&route<install);
 assert.equal((entry.match(/if\(plan\.routingTests\.length\)/g)||[]).length,1);
 assert.ok(entry.indexOf('node --test tests/ci-linux-contracts-plan.test.mjs tests/gen2-17-ci-concurrency.test.mjs')<install);
 assert.ok(entry.indexOf("run('npm',['test'])")>install);
});
test('Evolution uses one machine without dropping the exact-head, syntax, security or regression gates',()=>{
 const legacy=readFileSync(new URL('../.github/workflows/evolution-inbox-ci.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 assert.equal((legacy.match(/runs-on:/g)||[]).length,1);
 assert.equal((legacy.match(/uses: actions\/checkout@/g)||[]).length,1);
 assert.equal((legacy.match(/run: npm ci/g)||[]).length,1);
 assert.equal((legacy.match(/run: npm test/g)||[]).length,1);
 assert.match(legacy,/ref: \$\{\{ github.event.pull_request.head.sha \|\| github.sha \}\}/);
 assert.equal((legacy.match(/test "\$\(git rev-parse HEAD\)"/g)||[]).length,2);
 assert.match(legacy,/git checkout -B candidate\/evolution-pr-ci HEAD/);
 assert.match(legacy,/run: npm run check/);
 assert.match(legacy,/run: node scripts\/runtime-security-gate.mjs/);
 assert.equal((legacy.match(/node --check /g)||[]).length,13);
 assert.equal(legacy.match(/run: node --test (.+)/)[1].split(' ').length,10);
});

test('Professor audits use one merged Linux installation and regression with original browser artifact',()=>{
 const f=families.find(x=>x.name==='professor-ui-audit-ci');assert.ok(f);
 const original=readFileSync(new URL('../.github/workflows/professor-ui-audit-ci.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 const entry=readFileSync(new URL('../.github/workflows/linux-contracts-ci.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 const expected=[...new Set([...original.matchAll(/^\s*(?:run: node --test |node --test )((?:tests\/[^\s]+\s*)+)/gm)].flatMap(m=>m[1].trim().split(/\s+/)))];
 assert.deepEqual(f.tests,expected);
 const p=select(['src/evolution/autonomy-runtime-core.js']);assert.ok(p.professorBrowser&&p.install&&p.full&&p.check);
 for(const t of expected)assert.ok(p.tests.includes(t),t);
 assert.ok(entry.includes('scripts/verify-interface-browser.mjs'));
 assert.ok(entry.includes('MEL_TEST_BROWSER_PATH:'));
 assert.ok(entry.includes('name: mel-interface-browser-proof'));
 assert.equal((entry.match(/run\('npm',\['test'\]\)/g)||[]).length,1);
});

test('UI coverage and MAX3 launch binding are explicit targeted tests and trigger paths',()=>{
 const workflow=readFileSync(new URL('../.github/workflows/linux-contracts-ci.yml',import.meta.url),'utf8');
 const expected=['tests/ui-release-coverage.test.mjs','tests/max3-browser-launch-binding.test.mjs'];
 for(const path of ['src/evolution/autonomy-api.js', 'src/evolution/max3-browser-launch-binding.js', 'src/pages/max-launch-presentation.js', 'scripts/ui-browser-checks.mjs', 'scripts/ui-production-audit.mjs', 'tests/ui-release-coverage.test.mjs', 'tests/max3-browser-launch-binding.test.mjs']){
  const p=select([path]);
  assert.ok(p.families.includes('professor-ui-audit-ci'),path);
  for(const name of expected)assert.ok(p.tests.includes(name),path+' -> '+name);
  assert.equal((workflow.split('      - '+JSON.stringify(path).replace(/"/g,"'")).length-1),1,path);
 }
});

test('Evolution and Linux share one automatic campaign but retain separate exact commits',()=>{
 const read=name=>readFileSync(new URL('../.github/workflows/'+name+'.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 const legacy=read('evolution-inbox-ci'),entry=read('linux-contracts-ci');
 assert.doesNotMatch(legacy,/^  pull_request:/m);
 assert.match(legacy,/^  workflow_dispatch:/m);
 const triggered=[...entry.matchAll(/^      - '([^']+)'$/gm)].map(m=>m[1]);
 assert.deepEqual([...new Set(triggered)].sort(),[...new Set([...sharedPaths,...isolatedFixturePaths,...bridgeExactPaths,...ownerReviewExactPaths,...max2InventoryExactPaths,...labWorkerInventoryExactPaths,...labMissionDraftExactPaths,...families.flatMap(f=>f.paths),...evolutionPaths,...evidencePaths])].sort());
 assert.equal(triggered.length,new Set(triggered).size);
 assert.equal(evolutionPaths.length,17);
 assert.deepEqual(selectCampaigns(['src/roadmap/evolution-inbox.js']),{linux:false,evolution:true});
 assert.deepEqual(selectCampaigns(['src/evolution/autonomy-runtime-core.js']),{linux:true,evolution:true});
 assert.deepEqual(selectCampaigns(['tests/gen2/companion-benchmark-ui.test.mjs']),{linux:true,evolution:false});
 assert.deepEqual(selectCampaigns([], {manual:true}),{linux:true,evolution:false});
 assert.deepEqual(selectCampaigns(['unexpected']),{linux:true,evolution:true});
 for(const path of evolutionPaths)assert.ok(selectCampaigns([path]).evolution,path);
 const phase=entry.slice(entry.indexOf('      - name: Qualify Evolution inbox on exact source SHA'));
 assert.match(phase,/git worktree add --detach/);
  assert.match(phase,/CI_HEAD: \$\{\{ github.event.pull_request.head.sha \|\| github.sha \}\}/);
 assert.equal((phase.match(/test "\$\(git rev-parse HEAD\)" = "\$CI_HEAD"/g)||[]).length,2);
 for(const line of legacy.split('\n').map(l=>l.trim()).filter(l=>l.startsWith('node --check ')||l.startsWith('run: node --test ')||['run: npm ci','run: npm run check','run: npm test','run: node scripts/runtime-security-gate.mjs','git checkout -B candidate/evolution-pr-ci HEAD'].includes(l)))assert.ok(phase.includes(line.replace(/^run: /,'')),line);
 // A single Linux campaign plus the conditional, exact-SHA Windows Bridge proof.
 assert.deepEqual([...entry.matchAll(/^    runs-on: (.+)$/gm)].map(m=>m[1]),['ubuntu-24.04','windows-2022']);
 const windows=entry.slice(entry.indexOf('  exact-bridge-windows:'),entry.indexOf('  # Keep the original Node 24 OAuth'));
 assert.match(windows,/needs: contracts/);
 assert.match(windows,/if: needs\.contracts\.outputs\.bridge_windows == 'true'/);
 assert.match(windows,/ref: \$\{\{ github.event.pull_request.head.sha \}\}/);
 assert.match(windows,/BRIDGE_WINDOWS_SHA_MISMATCH/);
 assert.match(windows,/node --test tests\/exact-candidate-snapshot\.test\.mjs/);
 assert.match(windows,/node --test --test-name-pattern 'LocalDevBridge stages the exact approved commit' tests\/integration\/dev-bridge\.test\.mjs/);
 assert.doesNotMatch(windows,/npm ci|npm test|publish|deploy/i);
 assert.ok(entry.includes("bridge_windows='+(!manual&&changed.some(p=>bridgeExactPaths.includes(p)))"));
 assert.ok(phase.includes("!cancelled() && steps.plan.outputs.evolution == 'true'"));
 assert.ok(entry.includes("if: steps.plan.outputs.linux == 'true'"));
});

test('MEL WORK Broker and device-binding changes retain the focused integration suite',()=>{
 const required=["tests/mel-work-api.test.mjs","tests/mel-work-contract.test.mjs","tests/mel-work-d1.integration.test.mjs","tests/security/permission-broker.test.mjs","tests/permission-device-binding.integration.test.mjs"];
 for(const path of ["src/work/mel-work-api.js","src/security/permission-broker.js","src/security/permission-device-binding.js","tests/permission-device-binding.integration.test.mjs","tests/helpers/sqlite-d1.mjs","tests/security/permission-broker.test.mjs","src/core/security.js","src/dev/d1-dev-job-repository.js","src/index.js"]) {
  const p=select([path]);
  assert.ok(p.families.includes('mel-work-free-validation'),path);
  for(const name of required) assert.ok(p.tests.includes(name),name);
  assert.equal(p.tests.length,new Set(p.tests).size);
 }
});

test('GEN2-42 PR contracts use shared Linux without transferring production credentials or diagnostics',()=>{
 const read=name=>readFileSync(new URL('../.github/workflows/'+name+'.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 const legacy=read('gen2-42-live-proof'),entry=read('linux-contracts-ci');
 const f=families.find(x=>x.name==='gen2-42-live-proof');
 assert.ok(f);
 const original=legacy.match(/^        run: node --test (.+)$/m)[1].split(' ');
 assert.deepEqual(f.tests,[...original,'tests/ci-preview-full-candidate-proof.test.mjs']);
 assert.equal(f.paths.length,17);
 assert.equal(f.tests.length,9);
 assert.ok(f.paths.includes('scripts/ci/preview-full-candidate-proof.mjs'));
 assert.ok(f.paths.includes('tests/ci-preview-full-candidate-proof.test.mjs'));
 assert.doesNotMatch(legacy,/^  pull_request:/m);
 assert.match(legacy,/^  workflow_dispatch:/m);
 assert.match(legacy,/^  push:\n    branches:\n      - candidate\/mel-clean-autonomy/m);
 for(const path of f.paths){
  assert.ok(entry.includes("      - '"+path+"'"),path);
  const plan=select([path]);
  assert.ok(plan.families.includes(f.name),path);
  assert.ok(plan.install);
  for(const name of f.tests)assert.ok(plan.tests.includes(name),name);
  assert.ok(!select([path],{baseRef:'other'}).families.includes(f.name),path);
 }
 for(const step of legacy.slice(legacy.indexOf('jobs:')).split(/^      - /m).slice(5))assert.ok(step.includes("github.event_name != 'pull_request'"),step.split('\n')[0]);
 assert.doesNotMatch(entry,/secrets\.|id-token:\s*write|wrangler d1 execute/);
 const combined=select(['src/evolution/release-launch-bootstrap.js','src/dev/d1-bridge-repository.js']);
 assert.equal(combined.tests.length,new Set(combined.tests).size);
});

test('Evidence and Linux share one PR planner while preserving exact proof jobs and manual dispatch',()=>{
 const read=name=>readFileSync(new URL('../.github/workflows/'+name+'.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 const entry=read('linux-contracts-ci'),legacy=read('mel-evidence-contracts-ci');
 assert.doesNotMatch(legacy,/^  pull_request:/m);
 assert.match(legacy,/^  workflow_dispatch:/m);
 for(const path of evidencePaths)assert.ok(entry.includes("      - '"+path+"'"),path);
 assert.deepEqual(selectCampaigns(['tests/predeploy-backup-binder.test.mjs']),{linux:false,evolution:false});
 assert.deepEqual(selectEvidenceCampaigns(['tests/predeploy-backup-binder.test.mjs']),['predeploy-binder-safety-ci']);
 assert.deepEqual(selectEvidenceCampaigns(['src/backup/r2-byte-backup.js']),['gen2-47-r2-byte-backup-ci']);
 assert.deepEqual(selectEvidenceCampaigns(['tests/roadmap-evidence-capability.test.mjs']),['roadmap-proof-backlog-ci']);
 assert.deepEqual(selectEvidenceCampaigns(['src/backup/r2-byte-backup.js'],{baseRef:'other'}),[]);
 assert.deepEqual(selectEvidenceCampaigns([],{manual:true}),[]);
 assert.equal(selectEvidenceCampaigns([]).length,3);
 assert.deepEqual(selectEvidenceCampaigns(['src/evolution/autonomy-runtime-core.js']),[]);
 for(const [id,name] of [['roadmap','roadmap-proof-backlog-ci'],['binder','predeploy-binder-safety-ci'],['r2','gen2-47-r2-byte-backup-ci']]){
  assert.ok(entry.includes('uses: ./.github/workflows/'+name+'.yml'));
  assert.ok(entry.includes("!cancelled() && needs.contracts.outputs.evidence_"+id+" == 'true'"));
  assert.ok(legacy.includes('uses: ./.github/workflows/'+name+'.yml'));
 }
 assert.match(read('predeploy-binder-safety-ci'),/Verify exact tested SHA/);
 assert.match(read('gen2-47-r2-byte-backup-ci'),/run: npm test/);
 assert.match(read('roadmap-proof-backlog-ci'),/name: roadmap-complete-evidence-ledger/);
});

test('GitHub relay PR checks cannot queue behind the live production watcher',()=>{
 const read=name=>readFileSync(new URL('../.github/workflows/'+name+'.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 const legacy=read('github-action-relay'),entry=read('linux-contracts-ci');
 const f=families.find(x=>x.name==='github-action-relay');assert.ok(f);
 assert.equal(f.paths.length,15);
 assert.deepEqual(f.tests,['tests/gen2/github-actions-oidc.test.mjs','tests/gen2/github-action-relay.test.mjs','tests/gen2/github-action-relay-watch.test.mjs','tests/gen2/github-action-relay-reconciliation.test.mjs','tests/gen2/platform-control-capabilities.test.mjs']);
 for(const path of f.paths){
  assert.ok(entry.includes("      - '"+path+"'"),path);
  const plan=select([path]);assert.ok(plan.families.includes(f.name),path);
  assert.ok(plan.install&&plan.check);for(const file of f.tests)assert.ok(plan.tests.includes(file),file);
 }
 assert.doesNotMatch(legacy,/^  pull_request:/m);
 assert.match(legacy,/^  workflow_dispatch:/m);
 assert.match(legacy,/cron: '\*\/5 \* \* \* \*'/);
 assert.match(legacy,/group: github-action-relay\n  cancel-in-progress: false/);
 assert.match(legacy,/MEL_RELAY_WATCH_SECONDS:/);
 assert.match(legacy,/id-token: write/);
 assert.match(legacy,/node scripts\/github-action-relay-runner\.mjs/);
 assert.doesNotMatch(entry,/id-token:\s*write|actions:\s*write/);
 assert.ok(!select([f.paths[0]],{baseRef:'other'}).families.includes(f.name));
});

test('runtime tick PR tests share Linux without touching autonomous execution',()=>{
 const read=name=>readFileSync(new URL('../.github/workflows/'+name+'.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 const entry=read('linux-contracts-ci');
 const tick=read('gen2-42-runtime-tick');
 for(const [name,count] of [['gen2-42-runtime-tick',3]]){
  const f=families.find(x=>x.name===name),legacy=read(name);assert.ok(f);
  assert.equal(f.paths.length,count);
  assert.deepEqual(f.tests,legacy.match(/^        run: node --test (.+)$/m)[1].split(' '));
  for(const path of f.paths){
   assert.ok(entry.includes("      - '"+path+"'"),path);
   const concrete=path.endsWith('/**')?path.slice(0,-2)+'example.js':path;
   const plan=select([concrete]);assert.ok(plan.families.includes(name),path);
   for(const file of f.tests)assert.ok(plan.tests.includes(file),file);
   if(name==='gen2-42-runtime-tick')assert.ok(plan.install&&plan.check);
  }
  assert.doesNotMatch(legacy,/^  pull_request:/m);
  assert.match(legacy,/^  workflow_dispatch:/m);
 }
 assert.match(tick,/cron: '17 \* \* \* \*'/);
 assert.match(tick,/^  push:\n    branches:\n      - ops\/gen2-42-runtime-tick/m);
 assert.match(tick,/  tick:\n    if: github.event_name != 'pull_request'\n    needs: contract/);
 assert.match(tick,/group: mel-launch-bootstrap-token/);
 assert.match(tick,/id-token: write/);
 assert.match(tick,/run: node scripts\/mel-release-reconcile-needed\.mjs/);
 assert.doesNotMatch(entry,/id-token:\s*write|actions:\s*write/);
 assert.ok(!select(['src/dev/runtime-api.js'],{baseRef:'other'}).families.includes('gen2-42-runtime-tick'));
 assert.ok(!select(['src/teachers/example.js'],{baseRef:'other'}).families.includes('mel-council-03-teacher-handoff-ci'));
});

test('candidate synchronization edits have a focused read-only PR gate',()=>{
 const f=families.find(x=>x.name==='candidate-fast-forward');assert.ok(f);
 const entry=readFileSync(new URL('../.github/workflows/linux-contracts-ci.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 for(const path of f.paths){
  assert.ok(entry.includes("      - '"+path+"'"),path);
  assert.deepEqual(selectCampaigns([path]),{linux:true,evolution:false});
  const plan=select([path]);
  assert.deepEqual(plan.families,[f.name],path);
  assert.deepEqual(plan.tests,[...f.tests].sort(),path);
  assert.equal(plan.install,false);assert.equal(plan.full,false);
  assert.deepEqual(plan.syntax,f.syntax);
 }
 const legacy=readFileSync(new URL('../.github/workflows/candidate-fast-forward.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 assert.match(legacy,/^  push:\n    branches: \[main\]/m);
 assert.match(legacy,/^  workflow_dispatch:/m);
 assert.doesNotMatch(legacy,/^  pull_request:/m);
});


test('MAX2 lab files route all tracked lab tests directly without replacing legacy gates',()=>{
 const lab=['tests/gen2/max2-policy.test.mjs','tests/gen2/max2-reservation-d1-lab.test.mjs','tests/gen2/max2-cloud-tick-lab.test.mjs'];
 for(const changed of [['src/evolution/max2-reservation-d1-lab.js'],[lab[0]]]){
  const p=select(changed,{files:[...files,...lab]});
  assert.ok(p.families.includes('mel-autonomy-contracts-ci'));
  for(const t of lab)assert.equal(p.tests.filter(x=>x===t).length,1,t);
  assert.ok(p.tests.includes('tests/max-passive-queue-single-flight.test.mjs'));
  assert.equal(selectCampaigns(changed).linux,true);
 }
 assert.throws(()=>select(['src/evolution/max2-policy.js'],{files}),/missing MAX2 laboratory tests/);
 const unrelated=select(['tests/gen2/companion-benchmark-ui.test.mjs'],{files:[...files,...lab]});
 assert.ok(lab.every(t=>!unrelated.tests.includes(t)));
});

test('standalone Cloud Bridge integration fixtures have one focused Linux qualification',()=>{
 for(const file of isolatedFixturePaths){
  const p=select([file]);
  assert.deepEqual(selectCampaigns([file]),{linux:true,evolution:false});
  assert.deepEqual(p.tests,[file]);
  assert.equal(p.full,false);
  assert.equal(p.install,false);
  const mixed=select([file,'src/devices/computer-companion-api.js']);
  assert.ok(mixed.tests.includes(file)&&mixed.tests.includes('tests/computer-companion-api.test.mjs'));
 }
});

test('manual Linux workflow dispatch computes the exact branch diff before selecting MAX2 labs',()=>{
 const workflow=readFileSync(new URL('../.github/workflows/linux-contracts-ci.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 assert.ok(workflow.includes("CI_BASE_REF: ${{ github.event.pull_request.base.ref || 'main' }}"));
 assert.ok(workflow.includes("CI_HEAD: ${{ github.event.pull_request.head.sha || github.sha }}"));
 assert.ok(workflow.includes("const head=process.env.CI_HEAD||process.env.GITHUB_SHA;"));
 assert.ok(workflow.includes("const mergeBase=execFileSync('git',['merge-base','origin/'+baseRef,head]"));
 assert.ok(workflow.includes("changed=execFileSync('git',['diff','--name-only','--no-renames','-z',mergeBase+'...'+head]"));
 assert.ok(workflow.split('\n').some(line=>line.includes('max2_lab=')&&line.includes('plan.max2Lab===true')));
});

test('manual dispatch passes its exact workflow SHA to all exact-source qualification steps',()=>{
 const workflow=readFileSync(new URL('../.github/workflows/linux-contracts-ci.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 const fallback='CI_HEAD: ${{ github.event.pull_request.head.sha || github.sha }}';
 assert.equal(workflow.split(fallback).length-1,4,
  'plan, MAX2, Evolution and Windows qualification must all use the PR-head/workflow-SHA fallback');
});

test('MAX2 lab has one automatic Linux entry and keeps all exact-head read-only proofs',()=>{
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8').replace(/\r\n/g,'\n').replace(/\r\n/g,'\n');
 const legacy=read('.github/workflows/max2-receipt-lab-contracts.yml');
 const entry=read('.github/workflows/linux-contracts-ci.yml');
 const script=read('scripts/ci/run-max2-receipt-lab.sh');
 const f=families.find(x=>x.name==='max2-receipt-lab-contracts');
 assert.ok(f);
 assert.equal(new Set(f.paths).size,f.paths.length,'MAX2 lab paths must be unique');
 for(const required of ['src/learning/max2-coder-feedback.js','src/teachers/github-completion-reconciler.js','tests/max2-adaptive-model-selector.test.mjs','tests/gen2/max2-*.test.mjs'])assert.ok(f.paths.includes(required),required);
 assert.ok(f.paths.includes('tests/autonomy-api.test.mjs'),'the exact MAX2 API regression must remain in the automatic Linux lab inventory');
 assert.doesNotMatch(legacy,/^  pull_request:/m);
 assert.match(legacy,/^  workflow_dispatch:/m);
 for(const path of f.paths){
  assert.ok(entry.includes("      - '"+path+"'"),path);
  assert.equal(selectCampaigns([path]).linux,true,path);
  assert.equal(select([path]).max2Lab,true,path);
 }
 assert.equal(select(['tests/gen2/companion-benchmark-ui.test.mjs']).max2Lab,false);
 assert.equal(select([],{manual:true}).max2Lab,false);
 assert.equal(select(['src/evolution/max2-canonical-mission.js'],{manual:true}).max2Lab,true);
 assert.ok(entry.includes('git worktree add --detach "$LAB" "$CI_HEAD"'));
 assert.ok(entry.includes('bash "$GITHUB_WORKSPACE/scripts/ci/run-max2-receipt-lab.sh" "$CI_HEAD"'));
 assert.ok(legacy.includes('bash scripts/ci/run-max2-receipt-lab.sh "$GITHUB_SHA"'));
 assert.ok(script.includes('npm ci --ignore-scripts --no-audit --no-fund'));
 const coreCommand=script.split(/\r?\n/).map(line=>line.trimStart()).find(line=>line.startsWith('env -u MEL_TEST_VERIFIED_ZERO_COST_PROVIDERS node --test '));
  assert.ok(coreCommand,'dedicated receipt lab must run its explicit MAX2 core suite');
  const coreTests=coreCommand.slice('env -u MEL_TEST_VERIFIED_ZERO_COST_PROVIDERS node --test '.length).trim().split(/\s+/);
  assert.equal(coreTests.length,25,'all 25 exact MAX2 lab regression files must be run');
  assert.ok(coreTests.includes('tests/gen2/max2-local-teacher-review.test.mjs'));
  assert.ok(coreTests.includes('tests/gen2/periodic-atomic-dispatch-d1.test.mjs'));
 assert.ok(script.includes('env MEL_TEST_VERIFIED_ZERO_COST_PROVIDERS=1 node --test tests/autonomy-api.test.mjs tests/autonomy-implementation-planner.test.mjs tests/runtime-teacher-bridge.test.mjs tests/public-teacher-work.test.mjs'));
 assert.ok(script.includes('wrangler deploy --dry-run --config wrangler.jsonc'));
 assert.ok(script.includes("CLOUDFLARE_API_TOKEN='' CLOUDFLARE_API_KEY='' CLOUDFLARE_ACCOUNT_ID=''"));
 assert.ok(script.includes('MAX2_WORKER_DRY_RUN_OK source_sha=$SHA deployed=false live_proof=false'));
});

test('Media PRs share the same Linux installation and regression while preserving all browser and media contracts',()=>{
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8').replace(/\r\n/g,'\n').replace(/\r\n/g,'\n');
 const legacy=read('.github/workflows/mel-media-02-ci.yml');
 const entry=read('.github/workflows/linux-contracts-ci.yml');
 const f=families.find(x=>x.name==='mel-media-02-ci');
 assert.ok(f);
 assert.equal(f.paths.length,19);
 assert.equal(f.tests.length,14);
 assert.equal(f.syntax.length,5);
 assert.doesNotMatch(legacy,/^  pull_request:/m);
 assert.match(legacy,/^  workflow_dispatch:/m);
 assert.match(legacy,/^  push:/m);
 for(const path of f.paths){
  assert.ok(entry.includes("      - '"+path+"'"),path);
  const concrete=path.endsWith('/**')?path.slice(0,-2)+'example.js':path.replace('*','media');
  const p=select([concrete]);
  assert.ok(p.families.includes(f.name),path);
  assert.ok(p.install&&p.full&&p.check&&p.mediaBrowser);
  for(const file of f.tests)assert.ok(p.tests.includes(file),file);
  for(const file of f.syntax)assert.ok(p.syntax.includes(file),file);
 }
 const p=select(['wrangler.jsonc','src/evolution/max2-policy.js']);
 assert.ok(p.full&&p.mediaBrowser&&p.max2Lab);
 assert.equal(p.tests.length,new Set(p.tests).size);
 assert.ok(!select(['tests/gen2/companion-benchmark-ui.test.mjs']).mediaBrowser);
 for(const file of [...f.tests,...f.syntax])assert.ok(legacy.includes(file),file);
 assert.ok(entry.includes("['scripts/verify-chat-media-browser.mjs']"));
 assert.equal((entry.match(/run\('npm',\['test'\]\)/g)||[]).length,1);
 assert.ok(legacy.includes("public_provider_probe"));
});

test('Media workflow-definition-only changes qualify before merge, without repeating the full Media push suite',()=>{
 const legacy=readFileSync(new URL('../.github/workflows/mel-media-02-ci.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n').replace(/\\r\\n/g,'\\n');
 const entry=readFileSync(new URL('../.github/workflows/linux-contracts-ci.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 const path='.github/workflows/mel-media-02-ci.yml';
 const family=families.find(f=>f.name==='mel-media-02-ci');
 assert.ok(family.paths.includes(path));
 assert.ok(entry.includes("      - '"+path+"'"));
 assert.ok(select([path]).mediaBrowser);
 const push=legacy.slice(legacy.indexOf('  push:\n'),legacy.indexOf('\npermissions:'));
 const pathSection=push.slice(push.indexOf('    paths:\n'));
 assert.ok(pathSection.startsWith('    paths:\n'));
 const patterns=[...pathSection.matchAll(/^      - '([^']+)'$/gm)].map(m=>m[1]);
 assert.deepEqual(patterns,family.paths.filter(p=>p!==path));
 assert.doesNotMatch(push,/branches:\n      - main\n/);
 assert.deepEqual(mainSpecializedPaths['mel-media-02-ci'],patterns);
 assert.equal(mainSpecializedPaths['shardvault-ci'].length,18);
 assert.equal(mainSpecializedPaths['mel-media-02-ci'].length,18);
 assert.ok(!Object.values(mainSpecializedPaths).flat().some(p=>p.startsWith('audit/')||p.startsWith('fix/')));
 assert.match(legacy,/^  workflow_dispatch:/m);
 assert.match(legacy,/run: npm test/);
});

test('exact local Bridge changes always qualify snapshot, integration and real cloud fixture together',()=>{
 for(const file of bridgeExactPaths){
  const p=select([file]);
  assert.deepEqual(selectCampaigns([file]),{linux:true,evolution:false});
  assert.deepEqual(p.families,['exact-bridge-contracts']);
  assert.deepEqual(p.tests,['tests/cloud-bridge-execution.test.mjs','tests/exact-candidate-snapshot.test.mjs','tests/integration/dev-bridge.test.mjs']);
  assert.ok(p.install&&p.security);assert.equal(p.full,false);
 }
 const combined=select([bridgeExactPaths[0],'src/devices/computer-companion-api.js']);
 assert.ok(combined.tests.includes('tests/integration/dev-bridge.test.mjs'));
 assert.ok(combined.tests.includes('tests/computer-companion-api.test.mjs'));
 assert.ok(combined.install&&combined.security);
});

test('hung child guard is automatic on canonical Linux and remains manually callable',()=>{
 const legacy=readFileSync(new URL('../.github/workflows/run-tests-hung-child-guard-ci.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 const entry=readFileSync(new URL('../.github/workflows/linux-contracts-ci.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 assert.doesNotMatch(legacy,/^  pull_request:/m);
 assert.match(legacy,/^  workflow_dispatch:/m);
 for(const file of ['scripts/run-tests.mjs','tests/run-tests-hung-child-guard.test.mjs','.github/workflows/run-tests-hung-child-guard-ci.yml']){
  const p=select([file]);
  assert.ok(selectCampaigns([file]).linux,file);
  assert.ok(p.tests.includes('tests/run-tests-hung-child-guard.test.mjs'),file);
  assert.ok(p.install&&p.check,file);
  assert.ok(entry.includes("      - '"+file+"'"),file);
 }
});

test('owner-only historical review is automatically qualified using synthetic fixtures without network or full suite',()=>{
 const workflow=readFileSync(new URL('../.github/workflows/linux-contracts-ci.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 for(const path of ownerReviewExactPaths){
  assert.ok(workflow.includes("      - '"+path+"'"));
  assert.deepEqual(selectCampaigns([path]),{linux:true,evolution:false});
  for(const baseRef of ['main','integration']){
   const p=select([path],{baseRef});
   assert.deepEqual(p.families,['exact-companion-owner-review']);
   assert.deepEqual(p.tests,[ownerReviewExactPaths[1]]);
   assert.deepEqual(p.syntax,[ownerReviewExactPaths[0]]);
   assert.equal(p.install,false);assert.equal(p.full,false);
  }
  const combined=select([path,'src/devices/computer-companion-api.js']);
  assert.ok(combined.tests.includes(ownerReviewExactPaths[1]));
  assert.ok(combined.tests.includes('tests/computer-companion-api.test.mjs'));
  assert.ok(combined.syntax.includes(ownerReviewExactPaths[0]));
 }
});

test('MAX2 receipt lab always executes the autonomy API contract changed by MAX2 cutover',()=>{
 const family=families.find(x=>x.name==='max2-receipt-lab-contracts');
 const entry=readFileSync(new URL('../scripts/ci/run-max2-receipt-lab.sh',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 const workflow=readFileSync(new URL('../.github/workflows/linux-contracts-ci.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 assert.ok(family.paths.includes('tests/autonomy-api.test.mjs'));
 assert.ok(workflow.includes("      - 'tests/autonomy-api.test.mjs'"));
 assert.match(entry,/node --test tests\/autonomy-api\.test\.mjs tests\/autonomy-implementation-planner\.test\.mjs/);
 assert.ok(select(['src/evolution/autonomy-api.js']).max2Lab);
 assert.ok(select(['tests/autonomy-api.test.mjs']).max2Lab);
});

test('retired MAX2 mandate UI is absent from Linux routing while generic UI and backend retirement gates remain',()=>{
 const plan=readFileSync(new URL('../scripts/ci/linux-contracts-plan.mjs',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 const entry=readFileSync(new URL('../.github/workflows/linux-contracts-ci.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 const workflows=readdirSync(new URL('../.github/workflows/',import.meta.url))
  .filter(name=>/\.ya?ml$/.test(name))
  .map(name=>readFileSync(new URL('../.github/workflows/'+name,import.meta.url),'utf8')).join('\n');
 const retiredUiPaths=['src/pages/max2-owner-mandate-ui.js','tests/max2-owner-mandate-ui.test.mjs',
  'tests/autonomy-ui-control.test.mjs','tests/full-interface-max2-feedback.test.mjs','tests/max-button-launch-timeout.test.mjs'];
 assert.doesNotMatch(plan,/max2MandateExactPaths|exact-max2-owner-mandate|src\/pages\/max2-owner-mandate-ui\.js|tests\/max2-owner-mandate-ui\.test\.mjs/);
 for(const path of retiredUiPaths)assert.equal(workflows.includes(path),false,path);
 assert.ok(entry.includes("      - 'src/pages/full-interface-v2.js'"));
 const uiPlan=select(['src/pages/full-interface-v2.js']);
 assert.equal(uiPlan.full,true);
 assert.equal(uiPlan.max2Lab,false);
 assert.deepEqual(selectCampaigns(['src/pages/full-interface-v2.js']),{linux:true,evolution:false});
 const receiptLab=families.find(f=>f.name==='max2-receipt-lab-contracts');
 assert.ok(receiptLab?.paths.includes('tests/autonomy-api.test.mjs'));
 assert.ok(entry.includes("      - 'tests/autonomy-api.test.mjs'"));
});


test('historical recovery PR contracts share Linux runner with original Node 24 commands and preserve manual live proofs',()=>{
 const family=families.find(x=>x.name==='historical-release-recovery-proof');assert.ok(family);
 const entry=readFileSync(new URL('../.github/workflows/linux-contracts-ci.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 const legacy=readFileSync(new URL('../.github/workflows/historical-release-recovery-proof.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 assert.deepEqual(family.paths,[".github/workflows/historical-release-recovery-proof.yml","scripts/read-historical-release-recovery.mjs","tests/historical-release-recovery-proof.test.mjs","scripts/companion-historical-fence-release-policy.mjs","tests/companion-historical-fence-release-policy.test.mjs","scripts/read-production-provenance.mjs","tests/production-sha-provenance.test.mjs"]);
 for(const path of family.paths){assert.ok(selectCampaigns([path]).linux);assert.ok(select([path]).families.includes(family.name),path);assert.ok(entry.includes("      - '"+path+"'"),path);}
 assert.equal(select(['scripts/read-historical-release-recovery.mjs']).install,false);
 assert.equal(select(['scripts/read-historical-release-recovery.mjs']).full,false);
 assert.ok(!select(['tests/gen2/companion-benchmark-ui.test.mjs']).families.includes(family.name));
 assert.ok(select(['scripts/read-historical-release-recovery.mjs','src/devices/computer-companion-api.js']).tests.includes('tests/computer-companion-api.test.mjs'));
 assert.doesNotMatch(legacy,/^  pull_request:/m);assert.match(legacy,/^  workflow_dispatch:/m);
 const phase=entry.slice(entry.indexOf('      - name: Set up Node 24 for historical recovery contracts'),entry.indexOf('  # Reuse original exact-SHA evidence jobs'));
 assert.ok(phase.includes("node-version: '24'"));assert.ok(phase.includes("steps.plan.outputs.historical_node24 == 'true'"));
 for(const command of legacy.match(/^          node --(?:check|test) .+$/gm))assert.ok(phase.includes(command),command);
 assert.ok(phase.includes('test "$(git rev-parse HEAD)" = "$GITHUB_SHA"'));
 assert.ok(legacy.includes('needs: contracts'));assert.ok(legacy.includes('COMPANION_CLOUDFLARE_READONLY_TOKEN'));
 assert.doesNotMatch(phase,/secrets\.|id-token:/);
});

test('MAX2 local inventory routes exact changes to one Node contract and mixed changes retain other gates',()=>{
 const workflow=readFileSync(new URL('../.github/workflows/linux-contracts-ci.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 for(const path of max2InventoryExactPaths){
  assert.ok(workflow.includes("      - '"+path+"'"),path);
  assert.deepEqual(selectCampaigns([path]),{linux:true,evolution:false});
  const p=select([path]);
  assert.deepEqual(p.families,['exact-max2-local-inventory']);
  assert.deepEqual(p.tests,[max2InventoryExactPaths[1]]);
  assert.deepEqual(p.syntax,[max2InventoryExactPaths[0]]);
  assert.equal(p.full,false);
  const mixed=select([path,'src/evolution/max2-policy.js']);
  assert.ok(mixed.tests.includes(max2InventoryExactPaths[1]));
  assert.ok(mixed.syntax.includes(max2InventoryExactPaths[0]));
  assert.ok(mixed.max2Lab);
 }
});


test('one main specialized entry owns the four original exact path sets and keeps all legacy checks',()=>{
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8').replace(/\r\n/g,'\n').replace(/\r\n/g,'\n');
 const entry=read('.github/workflows/linux-main-specialized-ci.yml');
 const triggered=mainQualificationPaths.linux;
 assert.deepEqual(triggered,[...new Set([...Object.values(mainSpecializedPaths).flat(),...mainSpecializedOrchestration,...mainAdditionalQualificationPaths,...Object.values(authenticatedProofPaths).flat(),...authenticatedProofOrchestration])].filter(path=>!mainPrOnlyQualificationPaths.includes(path)).sort());
 assert.equal(triggered.length,new Set(triggered).size);
 for(const [name,paths] of Object.entries(mainSpecializedPaths)){
  const legacy=read('.github/workflows/'+name+'.yml');
  assert.doesNotMatch(legacy,/^  push:\n    branches: \[main\]/m);
  assert.doesNotMatch(legacy,/^  push:\n    branches:\n      - main\n/m);
  assert.match(legacy,/^  workflow_dispatch:/m);
  for(const path of paths){
   const concrete=path.endsWith('/**')?path.slice(0,-2)+'example.js':path.replace('*','example');
   assert.ok(selectMainSpecialized([concrete],{files}).families.includes(name),path);
  }
 }
 const p=selectMainSpecialized(['wrangler.jsonc','src/evolution/max2-one-click-policy.js'],{files});
 assert.equal(p.families.length,4);assert.ok(p.install&&p.security&&p.check&&p.full&&p.mediaBrowser&&p.oauth);
 assert.equal(p.tests.length,new Set(p.tests).size);
 for(const n of p.families.filter(n=>n!=='companion-auth-bootstrap-ci')){
  const f=families.find(x=>x.name===n);
  for(const t of f.tests.filter(x=>!x.includes('*')))assert.ok(p.tests.includes(t),t);
  for(const s of f.syntax)assert.ok(p.syntax.includes(s),s);
 }
 const auth=selectMainSpecialized(['src/companion-auth/index.js'],{files});
 assert.deepEqual(auth.families,['companion-auth-bootstrap-ci']);assert.ok(auth.oauth&&!auth.install&&!auth.full);
 const shard=selectMainSpecialized(['src/continuity/shardvault-runtime.js'],{files});
 assert.deepEqual(shard.families,['shardvault-ci']);assert.ok(shard.security&&!shard.full&&!shard.oauth);
 assert.equal(selectMainSpecialized([],{files}).families.length,4);
 assert.throws(()=>selectMainSpecialized(['src/continuity/shardvault-runtime.js'],{files:[]}),/missing test glob/);
 assert.equal((entry.match(/run: npm ci/g)||[]).length,1);
 assert.equal((entry.match(/run\('npm',\['test'\],/g)||[]).length,1);
 assert.match(entry,/uses: \.\/\.github\/workflows\/companion-auth-bootstrap-ci\.yml/);
 assert.match(entry,/checkout SHA mismatch/);
 assert.match(entry,/permissions:\n  contents: read/);
 assert.doesNotMatch(entry,/secrets: inherit/);
});


test('combined main qualification routes all six families with one push and avoids unrelated gates',()=>{
 const mixed=selectMainQualification(['wrangler.jsonc'],{files});
 assert.equal(mixed.families.length,4);assert.ok(mixed.resource&&mixed.provider&&mixed.oauth&&mixed.full);
 const resource=selectMainQualification(['tests/production-sha-provenance.test.mjs'],{files});
 assert.deepEqual(resource.families,[]);assert.ok(resource.resource&&!resource.provider&&!resource.install&&!resource.oauth);
 const provider=selectMainQualification(['src/capabilities/platform-read-capabilities.js'],{files});
 assert.deepEqual(provider.families,[]);assert.ok(provider.provider&&!provider.resource&&!provider.install);
 const access=selectMainQualification(['src/capabilities/owner-access-audit.js'],{files});
 assert.deepEqual(access.families,['gen2-44-observability-ci']);
 assert.ok(access.tests.includes('tests/capability-inventory-gate.test.mjs'));
 assert.ok(access.syntax.includes('src/capabilities/owner-access-audit.js'));
 assert.ok(access.install&&access.check&&access.full&&access.npmAudit);
 assert.ok(!access.resource&&!access.provider&&!access.oauth);
 const shard=selectMainQualification(['src/continuity/shardvault-runtime.js'],{files});
 assert.deepEqual(shard.families,['shardvault-ci']);assert.ok(shard.security&&!shard.resource&&!shard.provider);
 for(const paths of [[],['unknown']]){
  const p=selectMainQualification(paths,{files});assert.equal(p.families.length,4);assert.ok(p.resource&&p.provider);
 }
 const uncertain=selectMainQualification(['src/capabilities/platform-read-capabilities.js'],{files,unknown:true});
 assert.equal(uncertain.families.length,4);assert.ok(uncertain.resource&&uncertain.provider);
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8').replace(/\r\n/g,'\n').replace(/\r\n/g,'\n');
 const entry=read('.github/workflows/linux-main-specialized-ci.yml');
 const auth=read('.github/workflows/main-authenticated-proofs.yml');
 assert.doesNotMatch(entry,/^  push:/m);
 assert.match(entry,/^  workflow_call:/m);
 assert.doesNotMatch(auth,/^  push:/m);
 assert.match(auth,/^  workflow_call:/m);
 assert.match(entry,/uses: \.\/\.github\/workflows\/main-authenticated-proofs\.yml/);
 assert.equal((entry.match(/id: plan/g)||[]).length,1);
 assert.doesNotMatch(auth,/runs-on:|secrets: inherit/);
});


test('isolated OAuth bootstrap regression qualifies on PR and candidate without a main push launch',()=>{
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8').replace(/\r\n/g,'\n').replace(/\r\n/g,'\n');
 const entry=read('.github/workflows/linux-main-specialized-ci.yml');
 const pr=read('.github/workflows/linux-contracts-ci.yml');
 const oauth=read('.github/workflows/companion-auth-bootstrap-ci.yml');
 const patterns=mainQualificationPaths.linux;
 assert.deepEqual(mainPrOnlyQualificationPaths,['tests/companion-auth-bootstrap.test.mjs']);
 for(const path of mainPrOnlyQualificationPaths){
  assert.ok(!patterns.some(p=>pathMatches(p,path)));
  assert.ok(pr.includes("      - '"+path+"'"));
  assert.ok(select([path]).oauth);
  assert.ok(oauth.includes(path));
 }
 for(const path of ['src/companion-auth/index.js','wrangler.jsonc','wrangler.companion-auth.jsonc','package-lock.json','scripts/check-companion-auth-deploy.mjs'])assert.ok(patterns.some(p=>pathMatches(p,path)),path);
 assert.match(read('.github/workflows/full-candidate-ci.yml'),/npm test/);
});

test('autonomous learning changes select the MAX2 receipt lab',()=>{
 for(const path of ['src/learning/max2-coder-feedback.js','src/teachers/github-completion-reconciler.js','tests/max2-adaptive-model-selector.test.mjs','tests/gen2/max2-coder-feedback-history.test.mjs']){
  const plan=select([path]);
  assert.ok(plan.families.includes('max2-receipt-lab-contracts'),path);
  assert.equal(plan.max2Lab,true,path);
 }
});


test('offline MAX3 worker inventory triggers its exact installed Linux test, including mixed changes',()=>{
 for(const path of labWorkerInventoryExactPaths){
  assert.equal(selectCampaigns([path]).linux,true);
  const p=select([path]);
  assert.deepEqual(p.tests,[labWorkerInventoryExactPaths[1]]);
  assert.deepEqual(p.syntax,[labWorkerInventoryExactPaths[0]]);
  assert.equal(p.install,true);assert.equal(p.ignoreScripts,true);assert.equal(p.full,false);
  const mixed=select([path,'src/core/config.js']);
  assert.ok(mixed.tests.includes(labWorkerInventoryExactPaths[1]));
  assert.ok(mixed.syntax.includes(labWorkerInventoryExactPaths[0]));
 }
});


test('offline MAX3 mission draft has its own Linux contract, also retained in mixed changes',()=>{
 for(const path of labMissionDraftExactPaths){
  assert.equal(selectCampaigns([path]).linux,true);
  const p=select([path]);
  assert.deepEqual(p.tests,[labMissionDraftExactPaths[1]]);
  assert.deepEqual(p.syntax,[labMissionDraftExactPaths[0],labMissionDraftExactPaths[2]]);
  assert.equal(p.install,true);assert.equal(p.ignoreScripts,true);assert.equal(p.full,false);
  const mixed=select([path,'src/core/config.js']);
  assert.ok(mixed.tests.includes(labMissionDraftExactPaths[1]));
  assert.ok(mixed.syntax.includes(labMissionDraftExactPaths[0]));assert.ok(mixed.syntax.includes(labMissionDraftExactPaths[2]));
 }
});

test('release rehearsals add the four specialized jobs without allowing promotion',()=>{
 const workflow=readFileSync('.github/workflows/linux-contracts-ci.yml','utf8');
 const full=readFileSync('.github/workflows/full-candidate-ci.yml','utf8');
 assert.ok(full.includes("      - 'qualification/mel-lora-sov-stop-*'"));
 assert.ok(full.slice(full.indexOf('  request-promotion:')).includes("if: github.ref == 'refs/heads/candidate/mel-clean-autonomy' &&"));
 assert.ok(workflow.includes('const rehearsal=isReleaseRehearsal(process.env);'));
 const env={CI_EVENT:'pull_request',CI_BASE_REF:'main',CI_HEAD_REPO:'owner/repo',GITHUB_REPOSITORY:'owner/repo',CI_HEAD_REF:'qualification/mel-lora-sov-stop-ec230611'};
 assert.equal(isReleaseRehearsal(env),true);
 for(const change of [{CI_EVENT:'workflow_dispatch'},{CI_BASE_REF:'other'},{CI_HEAD_REPO:'fork/repo'},{CI_HEAD_REPO:''},{CI_HEAD_REF:'main'},{CI_HEAD_REF:env.CI_HEAD_REF+'/other'}]){
  assert.equal(isReleaseRehearsal({...env,...change}),false);
 }
 for(const output of ['bridge_windows','oauth','evidence_roadmap','evidence_r2']){
  assert.ok(workflow.includes(output+": ${{ steps.plan.outputs."+output+" == 'true' || steps.plan.outputs.release_rehearsal == 'true' }}"));
 }
});
