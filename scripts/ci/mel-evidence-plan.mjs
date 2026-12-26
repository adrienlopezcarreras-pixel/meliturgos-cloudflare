// Read-only evidence routing; actual legacy jobs are reused verbatim.
export const suites = [
  {
    "name": "roadmap-proof-backlog-ci",
    "paths": [
      "scripts/roadmap-proof-backlog.mjs",
      "scripts/roadmap-complete-evidence-ledger.mjs",
      "tests/roadmap-complete-evidence-ledger.test.mjs",
      "tests/roadmap-d1-evidence-integration.test.mjs",
      "tests/roadmap-evidence-capability.test.mjs",
      "tests/roadmap-production-readonly-proof.test.mjs",
      "scripts/prove-production-roadmap-176-readonly.mjs",
      "src/core/security.js",
      "src/capabilities/default-bus.js",
      "tests/roadmap-proof-backlog.test.mjs",
      "src/roadmap/roadmap-truth.js",
      "tests/gen2-02-runtime-proof.test.mjs",
      "tests/gen2-61-runtime-proof.test.mjs",
      "tests/gen2-51-runtime-proof.test.mjs",
      "tests/gen2-52-runtime-proof.test.mjs",
      "tests/gen2-11-runtime-proof.test.mjs",
      "tests/gen2-10-live-memory-proof.test.mjs",
      "tests/gen2-50-mcp-runtime-proof.test.mjs",
      "tests/mel-sec-01-runtime-proof.test.mjs",
      "tests/mel-eval-01-runtime-proof.test.mjs",
      "tests/gen2-43-runtime-proof.test.mjs",
      "tests/gen2-03-runtime-proof.test.mjs",
      "tests/gen2-04-runtime-proof.test.mjs",
      "tests/mel-context-02-runtime-proof.test.mjs",
      "tests/mel-context-04-runtime-proof.test.mjs",
      "tests/mel-mem-02-runtime-proof.test.mjs",
      "tests/mel-council-04-runtime-proof.test.mjs",
      "tests/gen2-32-runtime-proof.test.mjs",
      "tests/mel-council-03-runtime-proof.test.mjs",
      "tests/roadmap-recertification-gen2-05.test.mjs",
      "tests/roadmap-recertification-mel-mem-06.test.mjs",
      "tests/roadmap-runtime-recertification.test.mjs",
      "tests/memory/unified-operational-retrieval.test.mjs",
      "src/memory/unified-memory-proof.js",
      "src/memory/memory-service.js",
      "src/search/rag-service.js",
      "src/roadmap/runtime-recertification.js",
      "src/pages/service-worker.js",
      "tests/gen2-26-pwa-offline.test.mjs",
      "src/roadmap/master-roadmap.js",
      ".github/workflows/roadmap-proof-backlog-ci.yml"
    ],
    "manual": true,
    "mainOnly": false
  },
  {
    "name": "professor-ui-audit-ci",
    "paths": [
      "src/pages/full-interface-v2.js",
      "src/pages/revenue-interface.js",
      "scripts/verify-interface-browser.mjs",
      "tests/roadmap-proof-backlog.test.mjs",
      "scripts/roadmap-proof-backlog.mjs",
      "src/evolution/autonomy-api.js",
      "src/evolution/max3-browser-launch-binding.js",
      "src/pages/max-launch-presentation.js",
      "scripts/ui-browser-checks.mjs",
      "scripts/ui-production-audit.mjs",
      "tests/ui-release-coverage.test.mjs",
      "tests/max3-browser-launch-binding.test.mjs",
      "tests/ui-audit-controls.test.mjs",
      "src/evolution/autonomy-activity.js",
      "src/evolution/autonomy-runtime-core.js",
      "src/teachers/github-completion-reconciler.js",
      "tests/full-candidate-ci-lookup.test.mjs",
      "tests/autonomy-activity-detail.test.mjs",
      "src/pages/mvp-interface-v3.js",
      "src/pages/mvp-runtime.js",
      "src/pages/chat-rich-renderer.js",
      "src/pages/full-mode-control-enhancer.js",
      "src/api/response-quality.js",
      "src/api/chat-stream.js",
      "src/api/native-chat.js",
      "tests/chat-stream.test.mjs",
      "tests/chat-readonly-explanation.test.mjs",
      "src/api/response-grounding.js",
      "src/identity/mel-operating-manual.js",
      "src/capabilities/**",
      "src/router.js",
      "src/roadmap/master-roadmap.js",
      "tests/ui-control-contract-exhaustive.test.mjs",
      "tests/ui-performance-ergonomics.test.mjs",
      "tests/chat-rich-renderer.test.mjs",
      "tests/professor-file-upload-runtime.test.mjs",
      "tests/response-quality.test.mjs",
      "tests/response-grounding.test.mjs",
      "tests/mel-operating-manual.test.mjs",
      "tests/capability-protected-health.test.mjs",
      "tests/gen2/platform-read-capabilities.test.mjs",
      ".github/workflows/professor-ui-audit-ci.yml"
    ],
    "manual": true,
    "mainOnly": false
  },
  {
    "name": "predeploy-binder-safety-ci",
    "paths": [
      "tests/predeploy-backup-sidecar-unique-name.test.mjs",
      "tests/predeploy-backup-binder.test.mjs",
      ".github/workflows/predeploy-binder-safety-ci.yml",
      ".github/workflows/deploy-cloudflare-release.yml",
      "release-tools/predeploy-backup-binder/worker.js",
      "src/evolution/autonomy-control.js",
      "src/evolution/release-launch-bootstrap.js",
      "src/evolution/autonomy-api.js",
      "tests/release-max-recovery.test.mjs"
    ],
    "manual": false,
    "mainOnly": true
  },
  {
    "name": "gen2-47-r2-byte-backup-ci",
    "paths": [
      "src/backup/system-backup-runtime.js",
      "src/backup/r2-byte-backup.js",
      "tests/backup-system-runtime.test.mjs",
      "tests/r2-byte-backup.test.mjs",
      "tests/maintenance/r2-streaming-backup.test.mjs",
      ".github/workflows/gen2-47-r2-byte-backup-ci.yml"
    ],
    "manual": true,
    "mainOnly": true
  }
];
export const sharedPaths = [
  ".github/workflows/mel-evidence-contracts-ci.yml",
  "scripts/ci/mel-evidence-plan.mjs",
  "tests/ci-mel-evidence-plan.test.mjs"
];
export function pathMatches(pattern,path) {
 const re=pattern.split(/(\*\*|\*)/).map(x=>x==='**'?'.*':x==='*'?'[^/]*':x.replace(/[|\\{}()[\]^$+?.]/g,'\\$&')).join('');
 return new RegExp('^'+re+'$').test(path);
}
export function selectPlan(changed,{event='pull_request',baseRef='main',excludeProfessor=false}={}) {
 if(!Array.isArray(changed)||changed.some(p=>typeof p!=='string'))throw new TypeError('invalid paths');
 if(!['pull_request','workflow_dispatch'].includes(event))throw new Error('unsupported event');
 const eligible=suites.filter(s=>(event==='workflow_dispatch'?s.manual:!s.mainOnly||baseRef==='main')&&(!excludeProfessor||s.name!=='professor-ui-audit-ci'));
 const all=event==='workflow_dispatch'||!changed.length||changed.some(p=>sharedPaths.includes(p));
 const matched=eligible.filter(s=>all||changed.some(p=>s.paths.some(g=>pathMatches(g,p))));
 return (matched.length||excludeProfessor?matched:eligible).map(s=>s.name);
}
