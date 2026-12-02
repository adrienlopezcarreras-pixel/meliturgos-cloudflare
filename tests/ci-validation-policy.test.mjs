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
