import {pathMatches} from './companion-device-plan.mjs';
export const families = [
  {
    "name": "companion-mcp-readonly",
    "paths": [
      "src/devices/companion-mcp-*.js",
      "src/devices/computer-companion-api.js",
      "src/index.js",
      "tests/companion-mcp-*.test.mjs",
      "tools/mel-companion-mcp.mjs",
      "tests/mel-companion-mcp.test.mjs",
      "tests/computer-companion-api.test.mjs",
      "tests/helpers/sqlite-d1.mjs",
      "tests/fixtures/mel-mcp-*.mjs",
      ".github/workflows/companion-mcp-readonly.yml"
    ]
  },
  {
    "name": "companion-proposal-contract",
    "paths": [
      "src/devices/computer-companion-api.js",
      "tests/companion-proposal-capabilities.test.mjs",
      "tests/computer-companion-api.test.mjs",
      ".github/workflows/companion-proposal-contract.yml"
    ]
  }
];
export const sharedPaths = [".github/workflows/companion-main-contracts-ci.yml","scripts/ci/companion-main-plan.mjs","tests/ci-companion-device-plan.test.mjs"];
export const accessAuditPaths = [
  "src/capabilities/owner-access-audit.js",
  "src/core/orchestrator/gen2-runtime.js",
  "tests/capability-inventory-gate.test.mjs"
];
export const cloudBridgePaths = [
  "src/core/dev-bridge-auth.js",
  "src/capabilities/github-code-capabilities.js",
  "tests/github-code-head-fallback.test.mjs",
  ".github/workflows/gen2-42-apply-ready-bridge.yml",
  ".github/workflows/full-candidate-ci.yml",
  ".github/workflows/mel-candidate-promotion.yml",
  "scripts/mel-autonomous-release-dispatch.mjs",
  "tests/mel-autonomous-release-dispatch.test.mjs",
  "tests/gen2/max-promotion-contract.test.mjs",
  "tests/dev-bridge-auth-gate.test.mjs",
  "tests/gen2/cloud-bridge-fallback-contract.test.mjs",
  "tests/cloud-bridge-output-contract.test.mjs",
  "tests/test-runner-bounded-output.test.mjs",
  "scripts/run-tests.mjs",
  ".github/workflows/cloud-bridge-auth-ci.yml"
];
export const cloudBridgeTests = [
  "tests/dev-bridge-auth-gate.test.mjs",
  "tests/gen2/cloud-bridge-fallback-contract.test.mjs",
  "tests/cloud-bridge-output-contract.test.mjs",
  "tests/test-runner-bounded-output.test.mjs",
  "tests/gen2/max-promotion-contract.test.mjs",
  "tests/mel-autonomous-release-dispatch.test.mjs"
];
export function selectMainPlan(changed,{manual=false}={}){
 if(!Array.isArray(changed)||changed.some(p=>typeof p!=='string'))throw Error('invalid changed paths');
 const all=manual||!changed.length||changed.some(p=>sharedPaths.includes(p));
 const matched=families.filter(f=>all||changed.some(p=>f.paths.some(g=>pathMatches(g,p))));
 const bridgeMatch=!manual&&(all||changed.some(p=>cloudBridgePaths.some(g=>pathMatches(g,p))));
 const accessAudit=!manual&&(all||changed.some(p=>accessAuditPaths.some(g=>pathMatches(g,p))));
 const unknown=!matched.length&&!bridgeMatch&&!accessAudit;
 const active=unknown?families:matched;
 const cloudBridge=!manual&&(bridgeMatch||unknown);
 const mcp=active.some(f=>f.name==='companion-mcp-readonly');
 const proposal=active.some(f=>f.name==='companion-proposal-contract');
 const syntax=new Set();
 const tests=new Set();
 if(mcp){
  for(const p of ['tools/mel-companion-mcp.mjs','src/devices/companion-mcp-readonly.js','src/devices/companion-mcp-d1-status.js','src/devices/companion-mcp-integration.js','src/devices/companion-mcp-oauth.js','src/devices/companion-mcp-metadata.js','src/devices/computer-companion-api.js','src/index.js'])syntax.add(p);
  tests.add('tests/mel-companion-mcp.test.mjs');tests.add('tests/companion-mcp-*.test.mjs');
 }
 if(proposal){
  for(const p of ['src/devices/computer-companion-api.js','tests/companion-proposal-capabilities.test.mjs','tests/computer-companion-api.test.mjs'])syntax.add(p);
  tests.add('tests/computer-companion-api.test.mjs');tests.add('tests/companion-proposal-capabilities.test.mjs');
 }
 if(cloudBridge)for(const p of cloudBridgeTests)tests.add(p);
 if(accessAudit){
  for(const p of ['src/capabilities/owner-access-audit.js','src/core/orchestrator/gen2-runtime.js'])syntax.add(p);
  tests.add('tests/capability-inventory-gate.test.mjs');
 }
 return {mcp,proposal,cloudBridge,accessAudit,install:accessAudit,syntax:[...syntax],tests:[...tests],directPowerShellOnly:mcp&&!proposal};
}
