import {suites as triadSuites,sharedPaths as triadSharedPaths,selectPlan as selectTriad} from './device-triad-plan.mjs';
export const packagePaths = [
  "assets/MEL-Computer-*.ps1",
  "windows-companion/**",
  "tests/windows/companion-*.ps1",
  "tests/windows/local-store-signing.ps1",
  "tests/windows/local-signing-key-isolation.ps1",
  "tests/windows-signing-key-isolation.test.mjs",
  "scripts/ci/windows-signing-approval.mjs",
  "scripts/ci/windows-signing-ledger.mjs",
  "scripts/ci/windows-signing-gate.mjs",
  "tests/windows-signing-approval.test.mjs",
  "tests/windows-signing-ledger.test.mjs",
  "tests/windows-signing-signer-contract.test.mjs",
  "tests/companion-powershell-engine-contract.test.mjs",
  "tests/companion-exec-pipe-drain.test.mjs",
  "tests/companion-engine-version.test.mjs",
  "tests/companion-heartbeat-recovery.test.mjs",
  "tests/companion-heartbeat-loopback.test.mjs",
  "tests/windows-companion-powershell-encoding.test.mjs",
  "tools/mel-companion-mcp.mjs",
  "tests/mel-companion-mcp.test.mjs",
  "tests/fixtures/mel-mcp-*.mjs",
  "dist/MEL-Waveshare-Flash.ps1",
  "dist/MEL-Computer-Companion.ps1",
  "src/devices/computer-companion-api.js",
  "src/security/permission-broker.js",
  "tests/security/permission-broker.test.mjs",
  "tests/computer-companion-api.test.mjs",
  "tests/companion-proposal-capabilities.test.mjs",
  "tests/companion-signed-proposal-windows.test.mjs",
  "tests/companion-startup-entry.test.mjs",
  "scripts/*windows-release*.ps1",
  "scripts/max3-lab-command-auth.ps1",
  "scripts/max3-lab-command-http.ps1",
  "scripts/verify-windows-release-package.py",
  ".github/workflows/prepare-signed-engine-candidate.yml",
  "tests/windows/test_signed_release_package_inventory.py",
  "scripts/companion-local-ai-benchmark.ps1",
  "scripts/windows/register-companion-catalog-app.ps1",
  "scripts/windows/scan-release-defender.ps1",
  "scripts/windows/qualify-defender-review-package.ps1",
  "scripts/companion-historical-evidence-copy.ps1",
  "scripts/companion-historical-preparation-journal.ps1",
  "scripts/companion-historical-quarantine-assessment.mjs",
  "tests/gen2/companion-historical-quarantine-assessment.test.mjs",
  "tests/gen2/windows-release-contract.test.mjs",
  "tests/gen2/windows-adb-wifi-contract.test.mjs",
  "tests/gen2/companion-ble-channel.test.mjs",
  ".github/workflows/windows-release-build.yml",
  "src/roadmap/master-roadmap.js",
  "scripts/mel-owner-companion-release.mjs",
  "src/evolution/companion-owner-release-*.js",
  "src/evolution/companion-owner-release-*.mjs",
  "src/evolution/owner-release-cli-auth.mjs",
  "tests/companion-owner-release-*.test.mjs",
  "tests/owner-release-cli-auth.test.mjs",
  "tests/helpers/sqlite-d1.mjs"
];
export const uiPaths = [
  "tests/windows/companion-local-status-ipc-smoke.cs",
  "tests/windows/companion-local-status-ipc-go-probe.go",
  "assets/MEL-Computer-Companion.ps1",
  "dist/MEL-Computer-Companion.ps1",
  "src/devices/computer-agent*.js",
  "src/devices/computer-use.js",
  "tests/computer-agent.test.mjs",
  "tests/windows/companion-dev-executor-controls.ps1",
  "tests/windows/companion-permission-center-controls.ps1",
  "scripts/mel-dev-bridge.mjs",
  "windows-companion/MEL-Companion.cs",
  "windows-companion/ViaLocalImmediateConsentStore.cs",
  "tests/windows-companion-unattended-access.ps1",
  "tests/windows/companion-engine-watchdog.ps1",
  "tests/windows/companion-system-exec-liveness-smoke.ps1",
  "tests/windows/companion-result-journal-interprocess.ps1",
  "tests/windows/companion-signed-proposal-canonical-json.ps1",
  "tests/windows/companion-signed-terminal-classifier.ps1",
  "tests/companion-signed-proposal-windows.test.mjs",
  ".github/workflows/companion-ui-snapshot-windows-ci.yml"
];
export const sharedPaths = [
  "scripts/ci/windows-validation-plan.mjs",
  "tests/ci-windows-validation-plan.test.mjs",
  "scripts/ci/windows-postmerge-validation-reuse.mjs",
  "tests/ci-windows-postmerge-validation-reuse.test.mjs"
];
export function matches(pattern,path){
 const re=pattern.split(/(\*\*|\*)/).map(x=>x==='**'?'.*':x==='*'?'[^/]*':x.replace(/[|\\{}()[\]^$+?.]/g,'\\$&')).join('');
 return new RegExp('^'+re+'$').test(path);
}
export function selectPlan(paths,{event='pull_request',baseRef='main'}={}){
 if(!Array.isArray(paths)||paths.some(p=>typeof p!=='string'))throw Error('invalid path list');
 if(event!=='pull_request')return {package:true,ui:false};
 const all=!paths.length||paths.some(p=>sharedPaths.includes(p)||p==='.github/workflows/windows-release-build.yml');
 const pkg=all||paths.some(p=>packagePaths.some(g=>matches(g,p)));
 const uiMatch=all||paths.some(p=>uiPaths.some(g=>matches(g,p)));
 if(!pkg&&!uiMatch)return {package:true,ui:baseRef==='main'};
 // An explicitly changed native IPC fixture must not disappear on
 // integration branches. Keep other UI routing and push behavior unchanged.
 const ipcFixtureChanged=paths.some(p=>p==='tests/windows/companion-local-status-ipc-smoke.cs'||
  p==='tests/windows/companion-local-status-ipc-go-probe.go');
 return {package:pkg,ui:(baseRef==='main'||ipcFixtureChanged)&&uiMatch};
}

export const windowsPushPaths = [
  "tests/windows/companion-local-status-ipc-smoke.cs",
  "tests/windows/companion-local-status-ipc-go-probe.go",
  "assets/MEL-Computer-*.ps1",
  "windows-companion/**",
  "tests/windows/companion-*.ps1",
  "tests/windows/local-store-signing.ps1",
  "tests/windows/local-signing-key-isolation.ps1",
  "tests/windows-signing-key-isolation.test.mjs",
  "scripts/ci/windows-signing-approval.mjs",
  "scripts/ci/windows-signing-ledger.mjs",
  "scripts/ci/windows-signing-gate.mjs",
  "tests/windows-signing-approval.test.mjs",
  "tests/windows-signing-ledger.test.mjs",
  "tests/windows-signing-signer-contract.test.mjs",
  "tests/companion-powershell-engine-contract.test.mjs",
  "tests/companion-exec-pipe-drain.test.mjs",
  "tests/companion-engine-version.test.mjs",
  "tests/companion-heartbeat-recovery.test.mjs",
  "tests/companion-heartbeat-loopback.test.mjs",
  "tools/mel-companion-mcp.mjs",
  "tests/mel-companion-mcp.test.mjs",
  "tests/fixtures/mel-mcp-*.mjs",
  "dist/MEL-Waveshare-Flash.ps1",
  "tests/computer-companion-api.test.mjs",
  "dist/MEL-Computer-Companion.ps1",
  "src/devices/computer-companion-api.js",
  "src/security/permission-broker.js",
  "tests/security/permission-broker.test.mjs",
  "tests/companion-proposal-capabilities.test.mjs",
  "tests/companion-signed-proposal-windows.test.mjs",
  "tests/companion-startup-entry.test.mjs",
  "scripts/*windows-release*.ps1",
  "scripts/max3-lab-command-auth.ps1",
  "scripts/max3-lab-command-http.ps1",
  "scripts/verify-windows-release-package.py",
  ".github/workflows/prepare-signed-engine-candidate.yml",
  "tests/windows/test_signed_release_package_inventory.py",
  "scripts/companion-local-ai-benchmark.ps1",
  "scripts/windows/register-companion-catalog-app.ps1",
  "scripts/windows/scan-release-defender.ps1",
  "scripts/companion-historical-evidence-copy.ps1",
  "scripts/companion-historical-preparation-journal.ps1",
  "scripts/companion-historical-quarantine-assessment.mjs",
  "tests/gen2/companion-historical-quarantine-assessment.test.mjs",
  "tests/gen2/windows-release-contract.test.mjs",
  ".github/workflows/windows-release-build.yml",
  "src/roadmap/master-roadmap.js",
  "scripts/mel-owner-companion-release.mjs",
  "src/evolution/companion-owner-release-*.js",
  "src/evolution/companion-owner-release-*.mjs",
  "src/evolution/owner-release-cli-auth.mjs",
  "tests/companion-owner-release-*.test.mjs",
  "tests/owner-release-cli-auth.test.mjs",
  "tests/helpers/sqlite-d1.mjs"
];
export const triadPrPaths = [...new Set([...triadSharedPaths,...triadSuites.flatMap(s=>s.pr)])];
export const triadPushPaths = [...new Set([...triadSharedPaths,...triadSuites.flatMap(s=>s.push)])];
// A parser-only / assertion-only PR still runs the Ubuntu routing contracts,
// but cannot change a native package or UI. Mixed/unknown changes stay conservative.
const routingOnlyPaths = new Set(['scripts/check-syntax.mjs','tests/autonomy-quality-gate.test.mjs','tests/ci-windows-validation-plan.test.mjs','tests/ci-windows-postmerge-validation-reuse.test.mjs']);
export function selectUnifiedPlan(paths,{event='pull_request',baseRef='main'}={}){
 if(!Array.isArray(paths)||paths.some(p=>typeof p!=='string'))throw Error('invalid path list');
 if(event==='workflow_dispatch')return {package:true,ui:false,triad:false,shared_windows:false};
 if(!['push','pull_request'].includes(event))throw Error('unsupported event');
 const pr=event==='pull_request';
 if(pr&&paths.length&&paths.every(p=>routingOnlyPaths.has(p)))return {package:false,ui:false,triad:false,shared_windows:false};
 const triadAllowed=pr||baseRef==='main';
 const windowsPatterns=pr?[...packagePaths,...uiPaths,...sharedPaths]:windowsPushPaths;
 const triadPatterns=pr?triadPrPaths:triadPushPaths;
 const winMatch=paths.some(p=>windowsPatterns.some(g=>matches(g,p)));
 const triadMatch=paths.some(p=>p!=='windows-companion/ViaLocalImmediateConsentStore.cs'&&triadPatterns.some(g=>matches(g,p)));
 const unknown=!paths.length||(!winMatch&&!triadMatch);
 const windows=winMatch||unknown?selectPlan(paths,{event,baseRef}):{package:false,ui:false};
 const triad=triadAllowed&&(triadMatch||unknown);
 const shared_windows=triad&&windows.package&&selectTriad(paths,{event}).includes('mini-android-windows-triad-audit');
 return {...windows,triad,shared_windows};
}
