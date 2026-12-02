import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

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
 assert.match(backup,/name: Full regression suite[\s\S]*?if: github\.event_name == 'pull_request'\n\s+run: npm test/);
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
 const actual = [...router.matchAll(/^          (tests\/[\w./-]+\.test\.mjs)$/gm)].map(m=>m[1]);
 assert.equal(actual.length,new Set(actual).size,'duplicate tests');
 assert.deepEqual([...actual].sort(),[...expected].sort(),'lost test coverage');
 for (const path of requiredPaths) assert.ok(router.includes("      - '"+path+"'"),path);
 assert.match(router,/^  pull_request:/m);
 assert.match(router,/cancel-in-progress: \$\{\{ github.event_name == 'pull_request' \}\}/);
 assert.doesNotMatch(router,/id-token:\s*write|actions:\s*write|wrangler deploy|secrets\./);
});
