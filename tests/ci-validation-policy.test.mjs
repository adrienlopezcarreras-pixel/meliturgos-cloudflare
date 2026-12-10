import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {families} from '../scripts/ci/linux-contracts-plan.mjs';

const read = name => readFileSync(new URL('../.github/workflows/'+name+'.yml',import.meta.url),'utf8');
const names = [
  "hardware-lab-ci",
  "gen2-37-web-research-ci",
  "companion-ollama-gpu-proof-ci",
  "mini-partition-preflight-ci",
  "mel-device-02-power-control-ci",
  "companion-ui-snapshot-windows-ci",
  "companion-owner-compute-status-ci",
  "companion-ollama-result-proof-ci",
  "companion-ollama-cooperative-cancel-ci",
  "mel-work-free-validation"
];
test('read-only validation cancels superseded work only within the same pull request',()=>{
 for (const name of names) {
  const text=read(name);
  assert.ok(text.includes("group: "+name+"-${{ github.event_name == 'pull_request' && github.event.pull_request.number || github.run_id }}"),name);
  assert.ok(text.includes("cancel-in-progress: ${{ github.event_name == 'pull_request' }}"),name);
  assert.doesNotMatch(text,/id-token:\s*write|actions:\s*write|wrangler deploy|secrets\./,name);
 }
});
test('hardware validation stays targeted by default, full regression remains explicitly available',()=>{
 const text=read('hardware-lab-ci');
 assert.match(text,/Hardware lab tests[\s\S]*?tests\/computer-companion-api\.test\.mjs/);
 assert.match(text,/Runtime dependency security gate\n\s+run: node scripts\/runtime-security-gate\.mjs/);
 assert.match(text,/name: Full test suite\n(?:\s*#[^\n]*\n)*\s+if: github\.event_name == 'workflow_dispatch'\n\s+run: npm test/);
});
test('canonical release and sensitive validation still require full regression',()=>{
 const release=read('deploy-cloudflare-release');
 assert.match(release,/name: Full test suite[\s\S]*?npm test/);
 assert.match(release,/group: mel-production-release-pipeline\n\s+cancel-in-progress: false/);
 const autonomy=read('gen2-17-multi-cycle-ci');
 assert.match(autonomy,/gen2-17-full-suite:[\s\S]*?if:.*github\.event_name == 'pull_request'/);
 assert.match(autonomy,/run: npm test/);
 const backup=read('mel-res-05-encrypted-backup-ci');
 const entry=read('linux-contracts-ci');
 const backupFamily=families.find(f=>f.name==='mel-res-05-encrypted-backup-ci');
 assert.ok(backupFamily?.full && backupFamily?.security && backupFamily?.check && backupFamily?.install);
 assert.doesNotMatch(backup,/^  pull_request:/m);
 assert.match(entry,/^  pull_request:/m);
 for(const path of backupFamily.paths)assert.ok(entry.includes("      - '"+path+"'"),path);
 for(const path of backupFamily.tests)assert.ok(backup.includes(path),path);
 assert.ok(entry.includes("if(plan.full)") && entry.includes("run('npm',['test'])"));
 assert.ok(entry.includes("if(plan.security)") && entry.includes("scripts/runtime-security-gate.mjs"));
 assert.match(backup,/^  schedule:/m);
 assert.match(backup,/^  workflow_dispatch:/m);
 assert.match(backup,/isolated-snapshot-restore:[\s\S]*?group: mel-isolated-snapshot-restore\n\s+cancel-in-progress: false/);
});

test('Companion compute validation is consolidated without losing original coverage', () => {
 const legacy = [
  "companion-ollama-gpu-proof-ci",
  "companion-ollama-result-proof-ci",
  "companion-owner-compute-status-ci",
  "companion-ollama-consent-gate-ci",
  "companion-native-resource-telemetry-ci",
  "companion-prebootstrap-deadline-ci",
  "companion-late-ollama-result-ci",
  "companion-compute-claim-ci"
];
 const requiredPaths = [
  ".github/workflows/companion-compute-claim-ci.yml",
  ".github/workflows/companion-compute-contracts-ci.yml",
  ".github/workflows/companion-late-ollama-result-ci.yml",
  ".github/workflows/companion-native-resource-telemetry-ci.yml",
  ".github/workflows/companion-ollama-consent-gate-ci.yml",
  ".github/workflows/companion-ollama-gpu-proof-ci.yml",
  ".github/workflows/companion-ollama-result-proof-ci.yml",
  ".github/workflows/companion-owner-compute-status-ci.yml",
  ".github/workflows/companion-prebootstrap-deadline-ci.yml",
  "assets/MEL-Computer-Companion.ps1",
  "dist/MEL-Computer-Companion.ps1",
  "src/devices/companion-compute-admission.js",
  "src/devices/computer-companion-api.js",
  "src/portability/companion-local-ai-adapter.js",
  "src/portability/companion-sovereignty-executor.js",
  "tests/ci-validation-policy.test.mjs",
  "tests/gen2/companion-ai-prevalidation-runtime.test.mjs",
  "tests/gen2/companion-compute-admission.test.mjs",
  "tests/gen2/companion-compute-claim-safety.test.mjs",
  "tests/gen2/companion-late-ollama-result.test.mjs",
  "tests/gen2/companion-native-resource-telemetry.test.mjs",
  "tests/gen2/companion-ollama-consent-gate.test.mjs",
  "tests/gen2/companion-ollama-cooperative-cancel.test.mjs",
  "tests/gen2/companion-ollama-gpu-proof.test.mjs",
  "tests/gen2/companion-ollama-result-proof.test.mjs",
  "tests/gen2/companion-ollama-result-route.integration.test.mjs",
  "tests/gen2/companion-owner-compute-status.test.mjs",
  "tests/gen2/companion-prebootstrap-deadline.test.mjs",
  "windows-companion/MEL-Companion.cs"
];
 const expected = new Set();
 for (const name of legacy) {
  const text = read(name);
  assert.match(text, /^on:\n  workflow_dispatch:/m, name);
  assert.doesNotMatch(text, /^  pull_request:/m, name);
  const command = text.match(/^      - run: node --test (.+)$/m);
  assert.ok(command,name);
  for (const file of command[1].split(/\s+/)) expected.add(file);
 }
 const router = read('companion-compute-contracts-ci');
 const entry = read('linux-contracts-ci');
 const actual = [...router.matchAll(/^          (tests\/[\w./-]+\.test\.mjs)$/gm)].map(m=>m[1]);
 assert.equal(actual.length,new Set(actual).size,'duplicate tests');
 assert.deepEqual([...actual].sort(),[...expected].sort(),'lost test coverage');
 for (const path of requiredPaths) assert.ok(entry.includes("      - '"+path+"'"),path);
 assert.doesNotMatch(router,/^  pull_request:/m);
 assert.match(entry,/^  pull_request:/m);
 assert.match(router,/cancel-in-progress: \$\{\{ github.event_name == 'pull_request' \}\}/);
 assert.doesNotMatch(router,/id-token:\s*write|actions:\s*write|wrangler deploy|secrets\./);
});

test('Windows runtime validation retains actual PowerShell and Windows Node coverage', () => {
 const bootstrap = read('companion-inference-no-bootstrap-ci');
 const cooperative = read('companion-ollama-cooperative-cancel-ci');
 const runtime = read('companion-windows-runtime-ci');
 const compute = read('companion-compute-contracts-ci');
 const entry = read('linux-contracts-ci');
 for (const old of [bootstrap,cooperative]) {
  assert.match(old,/^on:\n  workflow_dispatch:/m);
  assert.doesNotMatch(old,/^  pull_request:/m);
 }
 const originalBootstrap = bootstrap.slice(bootstrap.indexOf('      - name: Verify no-bootstrap model selection')).trimEnd();
 const normalized = runtime.replace(/^        if: steps\.scope\.outputs\.runtime == 'true'\n/gm,'').replace(/^      - if: steps\.scope\.outputs\.runtime == 'true'\n        run:/gm,'      - run:');
 const originalCooperative = cooperative.slice(cooperative.indexOf('      - name: Parse Windows Companion')).trimEnd();
 assert.ok(originalBootstrap.startsWith('      - name:'));
 assert.ok(originalCooperative.startsWith('      - name:'));
 assert.ok(normalized.includes(originalBootstrap),'Windows bootstrap steps lost');
 const cooperativeParse = originalCooperative.slice(0, originalCooperative.indexOf('      - name: Check real cooperative HTTP')).trimEnd();
 const cooperativeRest = originalCooperative.slice(originalCooperative.indexOf('      - name: Check real cooperative HTTP'));
 assert.ok(normalized.includes(cooperativeParse),'Windows AST/native parse lost');
 assert.ok(normalized.includes(cooperativeRest),'Windows cooperative cancellation steps lost');
 assert.ok(normalized.indexOf(cooperativeParse)<normalized.indexOf(originalBootstrap),'AST must precede execution');
 assert.doesNotMatch(runtime, /- name: Validate PowerShell AST without executing agent/);
 const paths = [
  ".github/workflows/companion-inference-no-bootstrap-ci.yml",
  ".github/workflows/companion-ollama-cooperative-cancel-ci.yml",
  ".github/workflows/companion-windows-runtime-ci.yml",
  "assets/MEL-Computer-Companion.ps1",
  "dist/MEL-Computer-Companion.ps1",
  "src/portability/companion-sovereignty-executor.js",
  "tests/gen2/companion-inference-no-bootstrap.test.mjs",
  "tests/gen2/companion-ollama-cooperative-cancel.test.mjs",
  "tests/windows/companion-inference-no-bootstrap-smoke.ps1",
  "tests/windows/companion-ollama-http-cancel-smoke.ps1",
  "tests/windows/companion-system-exec-liveness-smoke.ps1"
];
 for (const path of paths) assert.ok(runtime.includes("      - '"+path+"'"),path);
 const originalLinux = cooperative.match(/^      - run: node --test (.+)$/m)[1].split(/\s+/);
 for (const file of originalLinux) assert.ok(compute.includes('          '+file+'\n'),file);
 for (const path of [
  "assets/MEL-Computer-Companion.ps1",
  "dist/MEL-Computer-Companion.ps1",
  "src/portability/companion-sovereignty-executor.js",
  "tests/gen2/companion-ollama-cooperative-cancel.test.mjs",
  "tests/windows/companion-ollama-http-cancel-smoke.ps1",
  "tests/windows/companion-system-exec-liveness-smoke.ps1",
  ".github/workflows/companion-ollama-cooperative-cancel-ci.yml"
]) assert.ok(entry.includes("      - '"+path+"'"),path);
 assert.match(runtime,/runs-on: windows-latest/);
 assert.match(runtime,/cancel-in-progress: \$\{\{ github.event_name == 'pull_request' \}\}/);
});


test('native fence and runtime share one automatic Windows runner with independent manual fallback', async()=>{
 const {selectWindowsRuntimeScope}=await import('../scripts/ci/companion-windows-runtime-scope.mjs');
 const runtime=read('companion-windows-runtime-ci'), fence=read('companion-local-execution-fence');
 const paths=[".github/workflows/companion-inference-no-bootstrap-ci.yml",".github/workflows/companion-ollama-cooperative-cancel-ci.yml",".github/workflows/companion-windows-runtime-ci.yml","assets/MEL-Computer-Companion.ps1","dist/MEL-Computer-Companion.ps1","src/portability/companion-sovereignty-executor.js","tests/gen2/companion-inference-no-bootstrap.test.mjs","tests/gen2/companion-ollama-cooperative-cancel.test.mjs","tests/windows/companion-inference-no-bootstrap-smoke.ps1","tests/windows/companion-ollama-http-cancel-smoke.ps1","tests/windows/companion-system-exec-liveness-smoke.ps1","windows-companion/ViaLocalExecutionFence.cs","tests/windows/companion-local-slot-quarantine.ps1","tests/windows/companion-local-execution-fence-smoke.cs",".github/workflows/companion-local-execution-fence.yml","tests/ci-validation-policy.test.mjs","scripts/ci/companion-windows-runtime-scope.mjs"];
 for(const path of paths)assert.ok(runtime.includes("      - '"+path+"'"),path);
 assert.doesNotMatch(fence,/^  pull_request:/m);assert.match(fence,/^  workflow_dispatch:/m);
 const normalized=runtime.replace(/^        if: steps\.scope\.outputs\.fence == 'true'\n/gm,'');
 assert.ok(normalized.includes(fence.slice(fence.indexOf('      - name: Compile isolated native fence')).trimEnd()));
 assert.deepEqual(selectWindowsRuntimeScope(['assets/MEL-Computer-Companion.ps1']),{runtime:true,fence:true,journal:false});
 assert.deepEqual(selectWindowsRuntimeScope(['tests/windows/companion-local-execution-fence-smoke.cs']),{runtime:false,fence:true,journal:false});
 assert.deepEqual(selectWindowsRuntimeScope(['tests/windows/companion-inference-no-bootstrap-smoke.ps1']),{runtime:true,fence:false,journal:false});
 for(const path of [".github/workflows/companion-windows-runtime-ci.yml",".github/workflows/companion-local-execution-fence.yml","tests/ci-validation-policy.test.mjs","scripts/ci/companion-windows-runtime-scope.mjs"])assert.deepEqual(selectWindowsRuntimeScope([path]),{runtime:true,fence:true,journal:true});
 assert.deepEqual(selectWindowsRuntimeScope([]),{runtime:true,fence:true,journal:true});
 assert.deepEqual(selectWindowsRuntimeScope(['unknown']),{runtime:true,fence:true,journal:true});
 assert.deepEqual(selectWindowsRuntimeScope(['tests/windows/companion-local-execution-fence-smoke.cs'],{manual:true}),{runtime:true,fence:true,journal:true});
});


test('all Windows runtime and fence steps honor their selected scope', async()=>{
 const {selectWindowsRuntimeScope}=await import('../scripts/ci/companion-windows-runtime-scope.mjs');
 const workflow=read('companion-windows-runtime-ci');
 const steps=workflow.split(/^      - /m).slice(1);
 for(const name of ["Parse Windows Companion and compile its native interop","Verify no-bootstrap model selection at runtime using mocked Ollama","Check real cooperative HTTP transport against local fake server","Long system command retains truthful heartbeat and executor view"]) {
  const step=steps.find(s=>s.startsWith('name: '+name+'\n'));
  assert.ok(step,name);assert.ok(step.includes("        if: steps.scope.outputs.runtime == 'true'"),name);
 }
 const node=steps.find(s=>s.includes('run: node --test tests/gen2/companion-inference-no-bootstrap.test.mjs'));
 assert.ok(node);assert.ok(node.startsWith("if: steps.scope.outputs.runtime == 'true'\n"));
 for(const name of ['Compile isolated native fence and run contract','Exercise actual engine quarantine veto']) {
  const step=steps.find(s=>s.startsWith('name: '+name+'\n'));
  assert.ok(step,name);assert.ok(step.includes("        if: steps.scope.outputs.fence == 'true'"),name);
 }
 for(const path of ["tests/gen2/companion-ai-prevalidation-runtime.test.mjs","tests/gen2/companion-prebootstrap-deadline.test.mjs"]) {
  assert.ok(workflow.includes("      - '"+path+"'"),path);
  assert.deepEqual(selectWindowsRuntimeScope([path]),{runtime:true,fence:false,journal:false});
 }
 assert.deepEqual(selectWindowsRuntimeScope(['tests/windows/companion-local-execution-fence-smoke.cs','unknown']),{runtime:true,fence:true,journal:true});
 assert.deepEqual(selectWindowsRuntimeScope(['tests/windows/companion-inference-no-bootstrap-smoke.ps1','unknown']),{runtime:true,fence:true,journal:true});
});

test('journal and codec use the existing automatic Windows runner with exact manual fallback', async()=>{
 const {selectWindowsRuntimeScope}=await import('../scripts/ci/companion-windows-runtime-scope.mjs');
 const runtime=read('companion-windows-runtime-ci'), journal=read('companion-local-action-journal');
 const paths=["windows-companion/ViaLocalActionJournal.cs","windows-companion/ViaLocalActionReceiptContract.cs","tests/windows/companion-local-action-journal-smoke.cs",".github/workflows/companion-local-action-journal.yml",".github/workflows/companion-local-action-receipt-codec.yml","tests/windows/companion-local-action-receipt-contract-smoke.cs"];
 assert.doesNotMatch(journal,/^  pull_request:/m);
 assert.match(journal,/^  workflow_dispatch:/m);
 for(const path of paths){
  assert.ok(runtime.includes("      - '"+path+"'"),path);
  assert.deepEqual(selectWindowsRuntimeScope([path]),{runtime:false,fence:false,journal:true});
 }
 assert.deepEqual(selectWindowsRuntimeScope([paths[0],'assets/MEL-Computer-Companion.ps1']),{runtime:true,fence:true,journal:true});
 assert.deepEqual(selectWindowsRuntimeScope([paths[0],'unknown']),{runtime:true,fence:true,journal:true});
 assert.deepEqual(selectWindowsRuntimeScope([paths[0]],{manual:true}),{runtime:true,fence:true,journal:true});
 const original=journal.slice(journal.indexOf('      - name: Compile strict native codec')).trimEnd();
 const normalized=runtime.replace(/^        if: steps\.scope\.outputs\.journal == 'true'\n/gm,'');
 assert.ok(normalized.includes(original),'exact original native test steps must survive');
 for(const name of ['Compile strict native codec and qualify synthetic protocol cases','Compile isolated durable journal and qualify Windows fixtures']){
  assert.ok(runtime.includes('      - name: '+name+"\n        if: steps.scope.outputs.journal == 'true'"),name);
 }
});
