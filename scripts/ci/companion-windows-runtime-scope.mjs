import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const runtimePaths = new Set([".github/workflows/companion-inference-no-bootstrap-ci.yml",".github/workflows/companion-ollama-cooperative-cancel-ci.yml","assets/MEL-Computer-Companion.ps1","dist/MEL-Computer-Companion.ps1","src/portability/companion-sovereignty-executor.js","tests/gen2/companion-inference-no-bootstrap.test.mjs","tests/gen2/companion-ai-prevalidation-runtime.test.mjs","tests/gen2/companion-prebootstrap-deadline.test.mjs","tests/gen2/companion-ollama-cooperative-cancel.test.mjs","tests/windows/companion-inference-no-bootstrap-smoke.ps1","tests/windows/companion-immediate-host-revision-smoke.ps1","tests/windows/companion-ollama-http-cancel-smoke.ps1","tests/windows/companion-system-exec-liveness-smoke.ps1"]);
const fencePaths = new Set(["windows-companion/ViaLocalExecutionFence.cs","assets/MEL-Computer-Companion.ps1","tests/windows/companion-local-slot-quarantine.ps1","tests/windows/companion-local-execution-fence-smoke.cs"]);
const journalPaths = new Set(["windows-companion/ViaLocalActionJournal.cs","windows-companion/ViaLocalImmediateConsentStore.cs","windows-companion/ViaLocalActionReceiptContract.cs","tests/windows/companion-local-action-journal-smoke.cs","tests/windows/companion-preparation-reader-kernel-smoke.cs",".github/workflows/companion-local-action-journal.yml",".github/workflows/companion-local-action-receipt-codec.yml","tests/windows/companion-local-action-receipt-contract-smoke.cs"]);
const sharedPaths = new Set([".github/workflows/companion-windows-runtime-ci.yml",".github/workflows/companion-local-execution-fence.yml","tests/ci-validation-policy.test.mjs","scripts/ci/companion-windows-runtime-scope.mjs"]);
export function selectWindowsRuntimeScope(changed,{manual=false}={}) {
  if(manual||!Array.isArray(changed)||!changed.length||changed.some(p=>typeof p!=='string'||sharedPaths.has(p)))return {runtime:true,fence:true,journal:true};
  // Unknown mixed changes may affect either family indirectly; do not skip.
  if(changed.some(p=>!runtimePaths.has(p)&&!fencePaths.has(p)&&!journalPaths.has(p)))return {runtime:true,fence:true,journal:true};
  const runtime=changed.some(p=>runtimePaths.has(p));
  const fence=changed.some(p=>fencePaths.has(p));
  const journal=changed.some(p=>journalPaths.has(p));
  return runtime||fence||journal?{runtime,fence,journal}:{runtime:true,fence:true,journal:true};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  let selected={runtime:true,fence:true,journal:true};
  if(process.env.CI_EVENT==='pull_request'){
    try{
      const base=process.env.CI_BASE;
      if(!/^[a-f0-9]{40}$/.test(base||''))throw Error('missing base');
      const changed=execFileSync('git',['diff','--name-only','--no-renames','-z',base,'HEAD','--'],{encoding:'utf8',maxBuffer:32*1024*1024}).split('\0').filter(Boolean);
      selected=selectWindowsRuntimeScope(changed);
    }catch(error){console.warn('Uncertain diff: all suites retained:',error.message);}
  }
  appendFileSync(process.env.GITHUB_OUTPUT,'runtime='+selected.runtime+'\nfence='+selected.fence+'\njournal='+selected.journal+'\n');
  console.log(JSON.stringify(selected));
}
