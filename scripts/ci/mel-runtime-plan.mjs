// Consolidated read-only validation. No deploy or external credentials.
export const suites = [
  {
    "name": "gen2-37-web-research-ci",
    "paths": [
      "src/devices/web-capability.js",
      "src/search/web-source-quality.js",
      "src/services/internet-service.js",
      "src/services/web-tool.js",
      "src/capabilities/web-research-capability.js",
      "src/api/research-api.js",
      "src/core/security.js",
      "tests/release-production-smoke-routes.test.mjs",
      ".github/workflows/deploy-cloudflare-release.yml",
      "tests/phase5-web-research.test.mjs",
      "tests/web-research-capability.test.mjs",
      "tests/native-chat-web-research.test.mjs",
      "tests/gen2/web-source-quality.test.mjs",
      ".github/workflows/gen2-37-web-research-ci.yml"
    ],
    "tests": [
      "tests/phase5-web-research.test.mjs",
      "tests/web-research-capability.test.mjs",
      "tests/native-chat-web-research.test.mjs",
      "tests/gen2/web-source-quality.test.mjs",
      "tests/release-production-smoke-routes.test.mjs"
    ],
    "syntax": [],
    "proof": false,
    "check": true,
    "full": false
  },
  {
    "name": "durable-state-runtime-ci",
    "paths": [
      "src/capabilities/planning-capabilities.js",
      "src/capabilities/event-bus-capabilities.js",
      "src/capabilities/default-bus.js",
      "src/capabilities/d1-console-capabilities.js",
      "src/security/runtime-permissions.js",
      "src/router.js",
      "src/roadmap/master-roadmap.js",
      "tests/gen2/durable-state-capabilities.test.mjs",
      "tests/gen2/timeline-d1.test.mjs",
      "tests/gen2/projects-decisions-d1.test.mjs",
      "tests/gen2/event-bus-d1.test.mjs",
      "tests/d1-console-capabilities.test.mjs",
      "tests/release-production-smoke-routes.test.mjs",
      ".github/workflows/deploy-cloudflare-release.yml",
      ".github/workflows/durable-state-runtime-ci.yml"
    ],
    "tests": [
      "tests/gen2/durable-state-capabilities.test.mjs",
      "tests/gen2/timeline-d1.test.mjs",
      "tests/gen2/projects-decisions-d1.test.mjs",
      "tests/gen2/event-bus-d1.test.mjs",
      "tests/d1-console-capabilities.test.mjs",
      "tests/release-production-smoke-routes.test.mjs"
    ],
    "syntax": [
      "src/capabilities/planning-capabilities.js",
      "src/capabilities/event-bus-capabilities.js",
      "src/capabilities/default-bus.js",
      "src/capabilities/d1-console-capabilities.js",
      "src/router.js"
    ],
    "proof": false,
    "check": false,
    "full": false
  },
  {
    "name": "mel-evol-05-runtime-ci",
    "paths": [
      "src/evolution/skill-registry.js",
      "src/evolution/d1-skill-registry-store.js",
      "src/evolution/skill-registry-evidence-bridge.js",
      "src/capabilities/skill-registry-capabilities.js",
      "src/capabilities/default-bus.js",
      "src/router.js",
      "src/roadmap/master-roadmap.js",
      "tests/gen2/skill-registry.test.mjs",
      "tests/gen2/skill-registry-d1.test.mjs",
      "tests/gen2/skill-registry-evidence-bridge.test.mjs",
      "tests/gen2/skill-registry-runtime.test.mjs",
      "tests/release-production-smoke-routes.test.mjs",
      ".github/workflows/deploy-cloudflare-release.yml",
      ".github/workflows/mel-evol-05-runtime-ci.yml"
    ],
    "tests": [
      "tests/gen2/skill-registry.test.mjs",
      "tests/gen2/skill-registry-d1.test.mjs",
      "tests/gen2/skill-registry-evidence-bridge.test.mjs",
      "tests/gen2/skill-registry-runtime.test.mjs",
      "tests/release-production-smoke-routes.test.mjs"
    ],
    "syntax": [
      "src/evolution/skill-registry.js",
      "src/evolution/d1-skill-registry-store.js",
      "src/evolution/skill-registry-evidence-bridge.js",
      "src/capabilities/skill-registry-capabilities.js",
      "src/capabilities/default-bus.js",
      "src/router.js"
    ],
    "proof": false,
    "check": false,
    "full": false
  },
  {
    "name": "mel-conn-01-public-chat-ci",
    "paths": [
      "src/api/public-wordpress-chat.js",
      "src/connectors/wordpress.js",
      "src/router.js",
      "src/security/http-auth-policy.js",
      "tests/gen2/public-chat-auth-surface.test.mjs",
      "tests/gen2/wordpress-public-chat.test.mjs",
      "tests/wordpress-public-connector.test.mjs",
      ".github/workflows/mel-conn-01-public-chat-ci.yml"
    ],
    "tests": [
      "tests/gen2/wordpress-public-chat.test.mjs",
      "tests/wordpress-public-connector.test.mjs",
      "tests/gen2/public-chat-auth-surface.test.mjs"
    ],
    "syntax": [
      "src/api/public-wordpress-chat.js",
      "src/router.js"
    ],
    "proof": false,
    "check": false,
    "full": true
  },
  {
    "name": "release-observability-smoke-ci",
    "paths": [
      "src/core/security.js",
      "src/router.js",
      ".github/workflows/deploy-cloudflare-release.yml",
      "release-tools/predeploy-backup-refresh/runner.mjs",
      "release-tools/predeploy-backup-refresh/worker.js",
      "tests/predeploy-backup-refresh-multipart.test.mjs",
      "release-tools/predeploy-backup-refresh/d1-export.mjs",
      "tests/predeploy-d1-backup-large-table.test.mjs",
      "tests/release-predeploy-backup-reuse.test.mjs",
      "tests/release-predeploy-r2-retry.test.mjs",
      "tests/operator-auth.test.mjs",
      "tests/release-production-smoke-routes.test.mjs",
      "tests/autonomous-release-exact-main.test.mjs",
      "tests/mel-autonomous-release-dispatch.test.mjs",
      "scripts/mel-autonomous-release-dispatch.mjs",
      ".github/workflows/mel-autonomous-production-release.yml",
      ".github/workflows/release-observability-smoke-ci.yml",
      ".github/workflows/release-downstream-proof-decoupled.yml",
      "tests/gen2/release-downstream-proof-decoupled.test.mjs",
      "tests/release-downstream-summary-gate.test.mjs",
      "tests/verify-downstream-proof-attestation.test.mjs",
      "tests/verify-github-downstream-run.test.mjs",
      "scripts/verify-github-downstream-run.mjs",
      "scripts/verify-downstream-proof-attestation.mjs",
      "scripts/check-release-proof-shell.mjs",
      "scripts/release-autonomy-deep-proof.sh",
      "tests/max-release-handoff-diagnostics.test.mjs",
      "src/evaluation/capability-watch-runtime.js",
      "tests/gen2/capability-watch-production-proof.test.mjs",
      "tests/shardvault-release-request-budget.test.mjs",
      "scripts/check-release-council-proof.mjs",
      "tests/release-council-proof.test.mjs",
      "scripts/prove-media-02-release.mjs",
      "tests/release-media-bootstrap-propagation.test.mjs",
      ".github/workflows/mel-sov-ai-auto-close.yml",
      "tests/gen2/sov-ai-auto-close.test.mjs"
    ],
    "tests": [
      "tests/operator-auth.test.mjs",
      "tests/release-predeploy-r2-retry.test.mjs",
      "tests/predeploy-backup-refresh-multipart.test.mjs",
      "tests/predeploy-d1-backup-large-table.test.mjs",
      "tests/release-predeploy-backup-reuse.test.mjs",
      "tests/release-production-smoke-routes.test.mjs",
      "tests/max-release-handoff-diagnostics.test.mjs",
      "tests/gen2/capability-watch-production-proof.test.mjs",
      "tests/release-council-proof.test.mjs",
      "tests/shardvault-release-request-budget.test.mjs",
      "tests/release-media-bootstrap-propagation.test.mjs",
      "tests/autonomous-release-exact-main.test.mjs",
      "tests/mel-autonomous-release-dispatch.test.mjs",
      "tests/gen2/runtime-observability.test.mjs",
      "tests/gen2/release-downstream-proof-decoupled.test.mjs",
      "tests/release-downstream-summary-gate.test.mjs",
      "tests/verify-downstream-proof-attestation.test.mjs",
      "tests/verify-github-downstream-run.test.mjs",
      "tests/gen2/sov-ai-auto-close.test.mjs",
      "tests/system-readiness.test.mjs"
    ],
    "syntax": [
      "src/core/security.js",
      "src/router.js",
      "release-tools/predeploy-backup-refresh/runner.mjs",
      "release-tools/predeploy-backup-refresh/d1-export.mjs",
      "scripts/check-release-council-proof.mjs"
    ],
    "proof": true,
    "check": false,
    "full": false
  }
];
export const sharedPaths = [
  ".github/workflows/mel-runtime-contracts-ci.yml",
  "scripts/ci/mel-runtime-plan.mjs",
  "tests/ci-mel-runtime-plan.test.mjs",
  "package.json",
  "package-lock.json",
  "scripts/runtime-security-gate.mjs",
  "scripts/check-syntax.mjs",
  "scripts/run-tests.mjs"
];
export function selectPlan(changed,{manual=false}={}) {
 if(!Array.isArray(changed)||changed.some(p=>typeof p!=='string')) throw new TypeError('invalid paths');
 const all=manual||!changed.length||changed.some(p=>sharedPaths.includes(p));
 const matched=suites.filter(s=>all||changed.some(p=>[...s.paths,...s.tests,...s.syntax].includes(p)));
 const active=matched.length?matched:suites;
 return {
  suites:active.map(s=>s.name),
  tests:[...new Set(active.flatMap(s=>s.tests))].sort(),
  syntax:[...new Set(active.flatMap(s=>s.syntax))].sort(),
  proof:active.some(s=>s.proof),
  check:manual||active.some(s=>s.check||s.full),
  full:manual||active.some(s=>s.full)
 };
}
