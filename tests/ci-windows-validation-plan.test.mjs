import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mainQualificationPaths} from '../scripts/ci/main-qualification-router.mjs';
import {packagePaths,uiPaths,sharedPaths,selectPlan,selectUnifiedPlan,windowsPushPaths,triadPrPaths,triadPushPaths} from '../scripts/ci/windows-validation-plan.mjs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('Windows package and UI share a machine only when selected, preserving manual and push behavior',()=>{
 assert.deepEqual(selectPlan(['src/devices/computer-agent-worker.js']),{package:false,ui:true});
 assert.deepEqual(selectPlan(['src/security/permission-broker.js']),{package:true,ui:false});
 assert.deepEqual(selectPlan(['windows-companion/MEL-Companion.cs']),{package:true,ui:true});
 assert.deepEqual(selectPlan(['windows-companion/ViaLocalImmediateConsentStore.cs']),{package:true,ui:true});
 for(const path of ['tests/windows/companion-local-status-ipc-smoke.cs','tests/windows/companion-local-status-ipc-go-probe.go'])
  assert.deepEqual(selectPlan([path]),{package:false,ui:true});
 assert.deepEqual(selectPlan(['windows-companion/MEL-Companion.cs'],{baseRef:'integration'}),{package:true,ui:false});
 for(const path of ['tests/windows/companion-local-status-ipc-smoke.cs','tests/windows/companion-local-status-ipc-go-probe.go']){
  assert.deepEqual(selectPlan([path],{baseRef:'candidate/mel-clean-autonomy'}),{package:false,ui:true});
  assert.deepEqual(selectUnifiedPlan([path],{baseRef:'candidate/mel-clean-autonomy'}),{package:false,ui:true,triad:false,shared_windows:false});
  assert.deepEqual(selectPlan([path,'windows-companion/MEL-Companion.cs'],{baseRef:'integration'}),{package:true,ui:true});
 }

 for(const event of ['push','workflow_dispatch'])assert.deepEqual(selectPlan([],{event}),{package:true,ui:false});
 assert.deepEqual(selectPlan(sharedPaths),{package:true,ui:true});
 for(const p of packagePaths)assert.ok(selectPlan([p]).package,p);
 for(const p of uiPaths)assert.ok(selectPlan([p]).ui,p);
});
test('Every original Windows UI step remains on the shared runner and manual UI is retained',()=>{
 const w=read('.github/workflows/windows-release-build.yml');
 const ui=read('.github/workflows/companion-ui-snapshot-windows-ci.yml');
 const trigger=w.slice(w.indexOf('  pull_request:'),w.indexOf('  push:'));
 for(const p of [...packagePaths,...uiPaths,...sharedPaths])assert.ok(trigger.includes("      - '"+p+"'"),p);
 assert.doesNotMatch(ui,/^  pull_request:/m);
 assert.match(ui,/^  workflow_dispatch:/m);
 const pkg=w.slice(w.indexOf('  package:\n'),w.indexOf('  publish-signed-release:'));
 for(const m of ui.matchAll(/^      - name: (.+)$/gm))assert.ok(pkg.includes('      - name: '+m[1]),m[1]);
 assert.equal((pkg.match(/runs-on: windows-latest/g)||[]).length,1);
 assert.match(pkg,/needs\.contract\.outputs\.package == 'true' \|\| needs\.contract\.outputs\.ui == 'true'/);
 assert.match(pkg,/needs\.contract\.outputs\.package == 'true' && needs\.contract\.outputs\.ui != 'true'/);
 assert.match(pkg,/if: needs\.contract\.outputs\.ui == 'true'/);
 assert.match(pkg,/WINDOWS_RELEASE_EXACT_SHA_MISMATCH/);
 assert.match(w,/if: github\.event_name == 'workflow_dispatch' && inputs\.signed_release == true && github\.ref == 'refs\/heads\/main'/);
 assert.ok(w.includes("cancel-in-progress: "+"$"+"{{ github.event_name == 'pull_request' }}"));
});

test('unified router preserves independent device and Windows events and shares the exact package when possible',()=>{
 const w=read('.github/workflows/windows-release-build.yml');
 const triad=read('.github/workflows/device-triad-validation-ci.yml');
 const legacy=read('.github/workflows/mini-android-windows-triad-audit.yml');
 const trigger=w.slice(w.indexOf('  pull_request:'),w.indexOf('  push:'));
 const push=w.slice(w.indexOf('  push:'),w.indexOf('  workflow_call:')).split('    paths:')[1];
 const patterns=s=>[...s.matchAll(/^      - '([^']+)'$/gm)].map(m=>m[1]);
 assert.deepEqual([...new Set(patterns(trigger))].sort(),[...new Set([...packagePaths,...uiPaths,...sharedPaths,...triadPrPaths])].sort());
 assert.deepEqual(patterns(push).sort(),[...new Set([...windowsPushPaths,...triadPushPaths])].sort());
 assert.deepEqual([...mainQualificationPaths.windows].sort(),patterns(push).sort());
 assert.doesNotMatch(w,/^  push:\n    branches:\n      - main\n/m);
 assert.match(w,/^  workflow_call:/m);
 assert.deepEqual(selectUnifiedPlan(['android-companion/app/src/Main.kt']),{package:false,ui:false,triad:true,shared_windows:false});
 assert.deepEqual(selectUnifiedPlan(['windows-companion/MEL-Companion.cs']),{package:true,ui:true,triad:true,shared_windows:true});
 assert.deepEqual(selectUnifiedPlan(['windows-companion/ViaLocalImmediateConsentStore.cs']),{package:true,ui:true,triad:false,shared_windows:false});
 assert.deepEqual(selectUnifiedPlan(['src/security/permission-broker.js']),{package:true,ui:false,triad:false,shared_windows:false});
 assert.deepEqual(selectUnifiedPlan(['src/devices/computer-agent-worker.js']),{package:false,ui:true,triad:false,shared_windows:false});
 assert.deepEqual(selectUnifiedPlan(['windows-companion/MEL-Companion.cs'],{event:'push'}),{package:true,ui:false,triad:true,shared_windows:true});
 assert.deepEqual(selectUnifiedPlan(['windows-companion/MEL-Companion.cs'],{event:'push',baseRef:'roadmap/gen2-59-windows-release-test'}),{package:true,ui:false,triad:false,shared_windows:false});
 assert.deepEqual(selectUnifiedPlan([],{event:'workflow_dispatch'}),{package:true,ui:false,triad:false,shared_windows:false});
 assert.ok(selectUnifiedPlan([],{event:'push'}).shared_windows);
 assert.doesNotMatch(triad,/^  (pull_request|push):/m);
 assert.match(triad,/^  workflow_call:/m);
 assert.match(triad,/^  workflow_dispatch:/m);
 assert.ok(w.includes('uses: ./.github/workflows/device-triad-validation-ci.yml'));
 assert.ok(legacy.includes('if: ${{ inputs.skip_windows != true }}'));
 assert.ok(w.includes("skip_windows: ${{ needs.contract.outputs.shared_windows == 'true' }}"));
 for(const name of ['Exercise system.exec bounded pipes and Windows Job Object','Qualify Companion supervision, revocation and durable result recovery','Execute real Windows Companion self-test without pairing','Verify installed PowerShell engine ACL is per-user','Exercise real PowerShell MINI firmware stage with valid and tampered images'])assert.ok(w.includes(name),name);
 assert.ok(w.includes('TRIAD_WINDOWS_ARCHIVE_EXE_MISMATCH'));
 assert.ok(w.includes('mini-triad-windows-evidence-'));
 assert.equal((w.match(/- name: Build unsigned package/g)||[]).length,1);
});


test('Windows package PowerShell 7 syntax inventory parses every distinct input once',()=>{
 const workflow=read('.github/workflows/windows-release-build.yml');
 const block=workflow.slice(workflow.indexOf('      - name: Parse PowerShell sources'),workflow.indexOf('      - name: Qualify owner updater preflight'));
 const files=[...block.matchAll(/^            '([^']+)',?$/gm)].map(m=>m[1]);
 assert.ok(files.length>0);
 assert.equal(files.length,new Set(files).size,'duplicate PowerShell syntax inputs');
 for(const path of ["assets/MEL-Computer-Setup.ps1","assets/MEL-Computer-Companion.ps1","windows-companion/Update-MEL-Computer-Companion.ps1","windows-companion/MEL-ADB-WiFi.ps1","windows-companion/Start-MEL-Companion-MCP.ps1","windows-companion/MEL-MINI-USB-Preflight.ps1","windows-companion/MEL-Grand-Nettoyage.ps1","windows-companion/MEL-Nettoyage-GitHub.ps1","windows-companion/MEL-Restaurer-Branches.ps1","windows-companion/MEL-Sauvegarde-Locale-D1.ps1","windows-companion/MEL-PowerShell-Engine.psm1","windows-companion/MEL-PowerShell-Worker.ps1","windows-companion/Test-MEL-PowerShell-Engine.ps1","tests/windows/companion-powershell-engine.ps1","tests/windows/companion-system-exec-runtime.ps1","tests/windows/companion-system-exec-liveness-smoke.ps1","dist/MEL-Waveshare-Flash.ps1","tools/android-companion/MEL-Android-WiFi-Pairing.ps1","scripts/build-windows-release.ps1","scripts/companion-local-ai-benchmark.ps1","scripts/sign-windows-release.ps1","scripts/verify-windows-release.ps1"])assert.ok(files.includes(path),path);
 assert.match(block,/shell: pwsh/);
 assert.match(block,/foreach \(\$file in \$files\)/);
 assert.match(block,/POWERSHELL_PARSE_FAILED/);
 assert.match(workflow,/- name: Engine parses and assets\/dist are identical\n        if:.*\n        shell: powershell/);
});

test('synthetic isolation lab selects and runs the Windows package tests',()=>{
 const names=['common','prepare','qualify','cleanup','tests'];
 const workflow=read('.github/workflows/windows-release-build.yml');
 const parse=workflow.slice(workflow.indexOf('      - name: Parse PowerShell sources'),workflow.indexOf('      - name: Qualify owner updater preflight'));
 for(const name of names){
  const path=`tests/windows/companion-isolation-lab-${name}.ps1`;
  assert.ok(selectPlan([path]).package,path);
  assert.ok(parse.includes("'"+path+"'"),path);
 }
 assert.match(workflow,/- name: Exercise disposable synthetic isolation lab\n        if: needs\.contract\.outputs\.package == 'true'\n        shell: powershell\n        run: \.\\tests\\windows\\companion-isolation-lab-tests\.ps1 -DisposableVmConfirmed/);
});

test('restricted identity primitive and fixtures select native Windows qualification',()=>{
 const names=['tests','physical','fixture'];
 const workflow=read('.github/workflows/windows-release-build.yml');
 const parse=workflow.slice(workflow.indexOf('      - name: Parse PowerShell sources'),workflow.indexOf('      - name: Qualify owner updater preflight'));
 assert.ok(selectPlan(['windows-companion/ViaRestrictedIdentity.cs']).package);
 assert.ok(selectPlan(['windows-companion/ViaIsolatedProcess.cs']).package);
 assert.ok(selectPlan(['windows-companion/ViaLocalRevocationFence.cs']).package);
 for(const name of names){
  const path=`tests/windows/companion-restricted-identity-${name}.ps1`;
  assert.ok(selectPlan([path]).package,path);
  assert.ok(parse.includes("'"+path+"'"),path);
 }
 assert.match(workflow,/- name: Exercise restricted Windows token primitive without creating accounts\n        if: needs\.contract\.outputs\.package == 'true'\n        shell: powershell\n        run: \.\\tests\\windows\\companion-restricted-identity-tests\.ps1 -DiagnoseInitialization/);
 assert.match(read('tests/windows/companion-restricted-identity-tests.ps1'),/\[ViaRestrictedIdentityFixture\]::TestLauncherLifecycle\(\)/);
 assert.match(read('tests/windows/companion-restricted-identity-tests.ps1'),/\[ViaRestrictedIdentityFixture\]::TestLocalRevocationFence\(\)/);
});


test('post-merge qualification reuse is restricted to automatic isolated package work',()=>{
 const w=read('.github/workflows/windows-release-build.yml');
 assert.ok(w.includes("if(event==='push' && plan.package && !plan.triad)"));
 assert.ok(w.includes('if(evidence.reused)plan.package=false'));
 assert.ok(w.includes('No package is created or relabelled for this SHA'));
 assert.ok(w.includes('node --test tests/ci-windows-validation-plan.test.mjs tests/ci-windows-postmerge-validation-reuse.test.mjs'));
});


test('only pure source parsing may be reused; imports and package SHA gates remain mandatory',()=>{
 const w=read('.github/workflows/windows-release-build.yml'), checker=read('scripts/check-syntax.mjs');
 assert.match(w,/name: Repository syntax \[proof /);
 assert.match(w,/if: steps\.route\.outputs\.package == 'true' && steps\.syntax_evidence\.outputs\.reused != 'true'\n        run: npm run check/);
 assert.match(w,/if: steps\.route\.outputs\.package == 'true' && steps\.syntax_evidence\.outputs\.reused == 'true'\n        run: npm run check -- --imports-only/);
 assert.match(checker,/if \(!importsOnly\) \{/);
 assert.match(checker,/offset < files\.length; offset \+= parserJobs/);
 assert.match(checker,/files\.slice\(offset, offset \+ parserJobs\)\.map\(checkFile\)/);
 assert.match(checker,/execFile\(process\.execPath, \['--check', file\]/);
 assert.match(checker,/for \(const file of files\.filter/);
 assert.match(w,/WINDOWS_RELEASE_EXACT_SHA_MISMATCH/);
 assert.match(w,/WINDOWS_RELEASE_ARCHIVE_PROVENANCE_MISMATCH/);
});


test('parser proof is collected before stateful test suites, after lockfile installation',()=>{
 const w=read('.github/workflows/windows-release-build.yml');
 const install=w.indexOf('      - name: Install exact lockfile');
 const proof=w.indexOf('      - name: Verify identical-tree source parser evidence');
 const suite=w.indexOf('      - name: GEN2-59 contract tests');
 assert.ok(install>=0&&install<proof&&proof<suite);
 assert.ok(w.includes("PYTHONDONTWRITEBYTECODE: '1'"));
});

test('parser and routing assertion only PRs never rebuild Windows, but native and unknown inputs retain qualification',()=>{
 const paths=['scripts/check-syntax.mjs','tests/autonomy-quality-gate.test.mjs','tests/ci-windows-validation-plan.test.mjs'];
 assert.deepEqual(selectUnifiedPlan(paths),{package:false,ui:false,triad:false,shared_windows:false});
 assert.deepEqual(selectUnifiedPlan(['tests/ci-windows-postmerge-validation-reuse.test.mjs']),{package:false,ui:false,triad:false,shared_windows:false});
 assert.ok(selectUnifiedPlan([...paths,'windows-companion/MEL-Companion.cs']).package);
 assert.ok(selectUnifiedPlan([...paths,'scripts/ci/windows-validation-plan.mjs']).package);
 assert.ok(selectUnifiedPlan([...paths,'unknown']).package);
 assert.ok(selectUnifiedPlan(paths,{event:'workflow_dispatch'}).package);
});


test('isolated local signing fixture selects Windows package qualification without UI or triad',()=>{
 const fixture='tests/windows/local-store-signing.ps1';
 for(const event of ['pull_request','push'])assert.deepEqual(selectUnifiedPlan([fixture],{event}),{package:true,ui:false,triad:false,shared_windows:false});
 const workflow=read('.github/workflows/windows-release-build.yml');
 const trigger=workflow.slice(workflow.indexOf('  pull_request:'),workflow.indexOf('  workflow_dispatch:'));
 assert.equal(trigger.split("      - '"+fixture+"'").length-1,2);
 assert.ok(workflow.includes('-File "'+fixture+'"'));
});

 test('portable registration changes run the native package tests on integration branches and main',()=>{
 const fixture='scripts/windows/register-companion-catalog-app.ps1';
 for(const baseRef of ['main','companion/catalog-release-candidate-20261211']) {
  const plan=selectUnifiedPlan([fixture,'tests/windows-companion-unattended-access.ps1'],{baseRef});
  assert.equal(plan.package,true);
 }
 assert.equal(selectUnifiedPlan([fixture],{event:'push'}).package,true);
 assert.ok(mainQualificationPaths.windows.includes(fixture));
 const workflow=read('.github/workflows/windows-release-build.yml');
 const block=workflow.slice(workflow.indexOf('      - name: Parse PowerShell sources'),workflow.indexOf('      - name: Qualify owner updater preflight'));
 assert.ok(block.includes("'"+fixture+"'"));
 });
