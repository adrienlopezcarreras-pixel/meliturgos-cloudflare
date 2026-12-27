import {suites as evidenceSuites,sharedPaths as evidenceSharedPaths,selectPlan as selectEvidence} from './mel-evidence-plan.mjs';
import {selectPlan as selectDevice} from './companion-device-plan.mjs';
import {selectPlan as selectRuntime} from './mel-runtime-plan.mjs';
// Shared Linux validation: no deployment, no credentials. Keep original family contracts.
import {selectPlan as selectAutonomy} from './mel-autonomy-plan.mjs';
import {selectAuthenticatedProofs} from './main-authenticated-proof-plan.mjs';
export const families = [
  {
    "name": "companion-auth-bootstrap-ci",
    "paths": [
      "src/companion-auth/**",
      "src/devices/companion-mcp-oauth.js",
      "src/devices/companion-mcp-integration.js",
      "wrangler.companion-auth.jsonc",
      "wrangler.jsonc",
      "package-lock.json",
      "package.json",
      "scripts/check-companion-auth-deploy.mjs",
      "scripts/check-companion-powershell-discovery.mjs",
      "scripts/check-companion-resource-stage.mjs",
      "scripts/verify-production-companion-mcp.mjs",
      "tests/release-weekly-heavy-proofs.test.mjs",
      "scripts/ci/companion-oauth-scope.mjs",
      "tests/companion-mcp-oauth.test.mjs",
      "scripts/prepare-companion-auth-release.mjs",
      "scripts/read-production-provenance.mjs",
      "tests/companion-auth-bootstrap.test.mjs",
      "tests/companion-auth-consent-page.test.mjs",
    "tests/companion-auth-remember-consent.test.mjs",
      "tests/companion-auth-consent-scopes.test.mjs",
      "tests/companion-auth-github-owner.test.mjs",
      "tests/companion-auth-github-json.test.mjs",
      "tests/companion-auth-github-client-id.test.mjs",
      "tests/companion-auth-github-pkce.test.mjs",
      "tests/companion-auth-github-exchange.test.mjs",
      "tests/companion-auth-github-authorize.test.mjs",
      "tests/companion-auth-github-ready.test.mjs",
      "tests/companion-mcp-cloudflare-oauth.test.mjs",
      "tests/companion-ci-concurrency.test.mjs",
      ".github/workflows/companion-auth-bootstrap-ci.yml"
    ],
    "tests": []
  },
  {
    "name": "companion-resource-stage-readonly",
    "paths": [
      ".github/workflows/companion-resource-stage-readonly.yml",
      "scripts/check-capability-resource-stage.mjs",
      "scripts/check-companion-capability-discovery.mjs",
      "tests/capability-resource-stage.test.mjs",
      "tests/companion-auth-capability-stage.test.mjs"
    ],
    "tests": [
      "tests/capability-resource-stage.test.mjs",
      "tests/companion-auth-capability-stage.test.mjs",
      "tests/release-weekly-heavy-proofs.test.mjs"
    ],
    "syntax": [
      "scripts/check-capability-resource-stage.mjs",
      "scripts/check-companion-capability-discovery.mjs"
    ],
    "install": true,
    "security": true,
    "check": false,
    "full": false
  },
  {
    "name": "mel-media-02-ci",
    "paths": [
      "src/media/**",
      "src/capabilities/creative-media-capabilities.js",
      "src/capabilities/default-bus.js",
      "browser-companion/runtime/**",
      "wrangler.jsonc",
      "src/roadmap/master-roadmap.js",
      "tests/*media*.test.mjs",
      "tests/procedural-audio-capabilities.test.mjs",
      "tests/chat-audio-video-execution.test.mjs",
      "scripts/verify-chat-media-browser.mjs",
      "scripts/verify-public-media-provider.mjs",
      "tests/fixtures/media/**",
      "src/api/*media*.js",
      "src/search/image-search.js",
      "tests/image-subject-resolution.test.mjs",
      "src/pages/chat-rich-renderer.js",
      "src/visual-final-entry.js",
      ".github/workflows/workers-ai-zero-cost-proof-refresh.yml",
      ".github/workflows/mel-media-02-ci.yml"
    ],
    "tests": [
      "tests/mel-media-02-full-matrix.test.mjs",
      "tests/workers-ai-media-capabilities.test.mjs",
      "tests/browser-run-video-capabilities.test.mjs",
      "tests/browser-run-media-surface-contract.test.mjs",
      "tests/procedural-audio-capabilities.test.mjs",
      "tests/media-capability-truth-matrix.test.mjs",
      "tests/creative-media-capabilities.test.mjs",
      "tests/release-launch-bootstrap.test.mjs",
      "tests/chat-audio-video-execution.test.mjs",
      "tests/image-subject-resolution.test.mjs",
      "tests/chat-media-chain.test.mjs",
      "tests/chat-media-request-object.test.mjs",
      "tests/chat-media-understanding.test.mjs",
      "tests/site-hardening-cleanup.test.mjs"
    ],
    "syntax": [
      "src/media/workers-ai-media-capabilities.js",
      "src/media/procedural-audio-capabilities.js",
      "src/media/browser-run-zero-cost-proof.js",
      "src/media/media-roadmap-proof.js",
      "browser-companion/runtime/worker.js"
    ],
    "install": true,
    "check": true,
    "full": true,
    "mediaBrowser": true
  },
  {
    "name": "max2-receipt-lab-contracts",
    "paths": [
      ".github/workflows/max2-receipt-lab-contracts.yml",
      "src/evolution/max2-*.js",
      "tests/helpers/sqlite-d1.mjs",
      "tests/helpers/max2-zero-cost-fixture.mjs",
      "src/evolution/autonomy-implementation-planner.js",
      "src/evolution/autonomy-bridge-preparer.js",
      "src/evolution/autonomy-runtime*.js",
      "src/evolution/autonomy-api.js",
      "src/evolution/autonomy-control.js",
      "src/dev/d1-dev-job-repository.js",
      "src/dev/runtime-api.js",
      "src/evolution/cloud-bridge-dispatch.js",
      "tests/autonomy-implementation-planner.test.mjs",
      "tests/autonomy-api.test.mjs",
      "src/teachers/runtime-teacher-bridge.js",
      "src/teachers/public-teacher-api.js",
      "tests/runtime-teacher-bridge.test.mjs",
      "tests/public-teacher-work.test.mjs",
      "src/portability/companion-sovereignty-executor.js",
      "scripts/read-max2-worker-budget-cap.mjs",
      "tests/gen2/max2-*.test.mjs",
      "src/learning/max2-coder-feedback.js",
      "src/teachers/github-completion-reconciler.js",
      "tests/max2-adaptive-model-selector.test.mjs",
      "src/work/work-dag.js",
      "src/augmentio/neuron-budget.js",
      "src/portability/periodic-companion-receipt-store.js",
      "src/devices/companion-compute-admission.js",
      "assets/MEL-Computer-Companion.ps1",
      "dist/MEL-Computer-Companion.ps1",
      "src/augmentio/neuron-meter-entry.js",
      "src/augmentio/neuron-cutover.js",
      "src/learning-entry.js",
      "tests/work-dag-resume.test.mjs",
      "scripts/ci/run-max2-receipt-lab.sh"
    ],
    "tests": []
  },
  {
    "name": "companion-compute-contracts-ci",
    "paths": [
      ".github/workflows/companion-compute-claim-ci.yml",
      ".github/workflows/companion-compute-contracts-ci.yml",
      ".github/workflows/companion-late-ollama-result-ci.yml",
      ".github/workflows/companion-native-resource-telemetry-ci.yml",
      ".github/workflows/companion-ollama-consent-gate-ci.yml",
      ".github/workflows/companion-ollama-cooperative-cancel-ci.yml",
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
      "tests/windows/companion-ollama-http-cancel-smoke.ps1",
      "tests/windows/companion-system-exec-liveness-smoke.ps1",
      "windows-companion/MEL-Companion.cs"
    ]
  },
  {
    "name": "companion-device-contracts-ci",
    "paths": [
      ".github/workflows/companion-device-contracts-ci.yml",
      ".github/workflows/companion-mcp-readonly.yml",
      ".github/workflows/companion-proposal-contract.yml",
      ".github/workflows/hardware-lab-ci.yml",
      ".github/workflows/mel-device-01-files-apps-ci.yml",
      ".github/workflows/mel-device-02-power-control-ci.yml",
      ".github/workflows/publish-waveshare-firmware.yml",
      "assets/MEL-Computer-Companion.ps1",
      "assets/MEL-Computer-Setup.ps1",
      "dist/MEL-*.ps1",
      "dist/MEL-Computer-Companion.ps1",
      "dist/MEL-Computer-Setup.ps1",
      "package-lock.json",
      "package.json",
      "scripts/check-syntax.mjs",
      "scripts/ci/companion-device-plan.mjs",
      "scripts/run-tests.mjs",
      "scripts/runtime-security-gate.mjs",
      "src/api/native-chat.js",
      "src/api/voice-transcribe.js",
      "src/capabilities/computer-runtime-capabilities.js",
      "src/devices/companion-mcp-*.js",
      "src/devices/computer-*.js",
      "src/devices/computer-companion-api.js",
      "src/devices/computer-use.js",
      "src/devices/waveshare-terminal-api.js",
      "src/index.js",
      "src/pages/full-interface-v2.js",
      "tests/*computer*.test.mjs",
      "tests/*terminal*.test.mjs",
      "tests/ci-companion-device-plan.test.mjs",
      "tests/companion-mcp-*.test.mjs",
      "tests/companion-proposal-capabilities.test.mjs",
      "tests/computer-companion-api.test.mjs",
      "tests/fixtures/mel-mcp-*.mjs",
      "tests/gen2/computer-use.test.mjs",
      "tests/gen2/mel-device-01-files-apps.test.mjs",
      "tests/helpers/sqlite-d1.mjs",
      "tests/mel-companion-mcp.test.mjs",
      "tests/mel-device-02-power-control.test.mjs",
      "tests/voice-internal-device.test.mjs",
      "tools/mel-companion-mcp.mjs",
      "tools/mini-updater/verify-previous-release.mjs"
    ]
  },
  {
    "name": "mel-runtime-contracts-ci",
    "paths": [
      ".github/workflows/deploy-cloudflare-release.yml",
      ".github/workflows/durable-state-runtime-ci.yml",
      ".github/workflows/gen2-37-web-research-ci.yml",
      ".github/workflows/mel-autonomous-production-release.yml",
      ".github/workflows/mel-conn-01-public-chat-ci.yml",
      ".github/workflows/mel-evol-05-runtime-ci.yml",
      ".github/workflows/mel-runtime-contracts-ci.yml",
      ".github/workflows/mel-sov-ai-auto-close.yml",
      ".github/workflows/release-downstream-proof-decoupled.yml",
      ".github/workflows/release-observability-smoke-ci.yml",
      "package-lock.json",
      "package.json",
      "release-tools/predeploy-backup-refresh/d1-export.mjs",
      "release-tools/predeploy-backup-refresh/runner.mjs",
      "release-tools/predeploy-backup-refresh/worker.js",
      "scripts/companion-historical-fence-release-policy.mjs",
      "tests/companion-historical-fence-release-policy.test.mjs",
      "scripts/check-release-council-proof.mjs",
      "scripts/check-release-proof-shell.mjs",
      "scripts/check-syntax.mjs",
      "scripts/ci/mel-runtime-plan.mjs",
      "scripts/mel-autonomous-release-dispatch.mjs",
      "scripts/prove-media-02-release.mjs",
      "scripts/release-autonomy-deep-proof.sh",
      "scripts/release-candidate-test-reuse.mjs",
      "src/evolution/verified-repair-release.js",
      "tests/release-candidate-test-reuse.test.mjs",
      "tests/release-weekly-heavy-proofs.test.mjs",
      "tests/verified-release-owner-start.test.mjs",
      "tests/verified-repair-workers-transport.test.mjs",
      "scripts/run-tests.mjs",
      "scripts/runtime-security-gate.mjs",
      "scripts/verify-downstream-proof-attestation.mjs",
      "scripts/verify-github-downstream-run.mjs",
      "src/api/public-wordpress-chat.js",
      "src/api/research-api.js",
      "src/capabilities/d1-console-capabilities.js",
      "src/capabilities/default-bus.js",
      "src/capabilities/event-bus-capabilities.js",
      "src/capabilities/planning-capabilities.js",
      "src/capabilities/skill-registry-capabilities.js",
      "src/capabilities/web-research-capability.js",
      "src/connectors/wordpress.js",
      "src/core/security.js",
      "src/devices/web-capability.js",
      "src/evaluation/capability-watch-runtime.js",
      "src/evolution/d1-skill-registry-store.js",
      "src/evolution/skill-registry-evidence-bridge.js",
      "src/evolution/skill-registry.js",
      "src/roadmap/master-roadmap.js",
      "src/router.js",
      "src/search/web-source-quality.js",
      "src/security/http-auth-policy.js",
      "src/security/runtime-permissions.js",
      "src/services/internet-service.js",
      "src/services/web-tool.js",
      "tests/autonomous-release-exact-main.test.mjs",
      "tests/ci-mel-runtime-plan.test.mjs",
      "tests/d1-console-capabilities.test.mjs",
      "tests/gen2/capability-watch-production-proof.test.mjs",
      "tests/gen2/durable-state-capabilities.test.mjs",
      "tests/gen2/event-bus-d1.test.mjs",
      "tests/gen2/projects-decisions-d1.test.mjs",
      "tests/gen2/public-chat-auth-surface.test.mjs",
      "tests/gen2/release-downstream-proof-decoupled.test.mjs",
      "tests/gen2/runtime-observability.test.mjs",
      "tests/gen2/skill-registry-d1.test.mjs",
      "tests/gen2/skill-registry-evidence-bridge.test.mjs",
      "tests/gen2/skill-registry-runtime.test.mjs",
      "tests/gen2/skill-registry.test.mjs",
      "tests/gen2/sov-ai-auto-close.test.mjs",
      "tests/gen2/timeline-d1.test.mjs",
      "tests/gen2/web-source-quality.test.mjs",
      "tests/gen2/wordpress-public-chat.test.mjs",
      "tests/max-release-handoff-diagnostics.test.mjs",
      "tests/mel-autonomous-release-dispatch.test.mjs",
      "tests/native-chat-web-research.test.mjs",
      "tests/operator-auth.test.mjs",
      "tests/phase5-web-research.test.mjs",
      "tests/predeploy-backup-refresh-multipart.test.mjs",
      "tests/predeploy-d1-backup-large-table.test.mjs",
      "tests/release-council-proof.test.mjs",
      "tests/release-candidate-test-reuse.test.mjs",
      "tests/release-weekly-heavy-proofs.test.mjs",
      "tests/verified-release-owner-start.test.mjs",
      "tests/verified-repair-workers-transport.test.mjs",
      "tests/gen2/release-downstream-proof-decoupled.test.mjs",
      "tests/release-downstream-summary-gate.test.mjs",
      "tests/release-media-bootstrap-propagation.test.mjs",
      "tests/release-predeploy-backup-reuse.test.mjs",
      "tests/release-predeploy-r2-retry.test.mjs",
      "tests/release-production-smoke-routes.test.mjs",
      "tests/shardvault-release-request-budget.test.mjs",
      "tests/system-readiness.test.mjs",
      "tests/verify-downstream-proof-attestation.test.mjs",
      "tests/verify-github-downstream-run.test.mjs",
      "tests/web-research-capability.test.mjs",
      "tests/wordpress-public-connector.test.mjs"
    ]
  },
  {
    "name": "companion-benchmark-ui-ci",
    "paths": [
      "windows-companion/MEL-Companion.cs",
      "tests/gen2/companion-benchmark-ui.test.mjs",
      ".github/workflows/companion-benchmark-ui-ci.yml"
    ]
  }
,
{
  "name": "companion-independent-gpu-consent-ci",
  "paths": [
    "windows-companion/MEL-Companion.cs",
    "assets/MEL-Computer-Companion.ps1",
    "dist/MEL-Computer-Companion.ps1",
    "src/devices/computer-companion-api.js",
    "tests/companion-legacy-screenshot-consent.test.mjs",
    "tests/gen2/companion-native-compute-optin.test.mjs",
    "tests/gen2/companion-independent-gpu-consent.test.mjs",
    ".github/workflows/companion-independent-gpu-consent-ci.yml"
  ],
  "tests": [
    "tests/gen2/companion-independent-gpu-consent.test.mjs",
    "tests/gen2/companion-native-compute-optin.test.mjs",
    "tests/companion-legacy-screenshot-consent.test.mjs"
  ]
},
{
  "name": "companion-native-compute-optin-ci",
  "paths": [
    "windows-companion/MEL-Companion.cs",
    "assets/MEL-Computer-Companion.ps1",
    "tests/gen2/companion-native-compute-optin.test.mjs",
    ".github/workflows/companion-native-compute-optin-ci.yml"
  ],
  "tests": [
    "tests/gen2/companion-native-compute-optin.test.mjs"
  ]
},
{
  "name": "companion-local-ai-latency-ci",
  "paths": [
    "src/portability/companion-local-ai-adapter.js",
    "tests/gen2/companion-local-ai-latency.test.mjs",
    ".github/workflows/companion-local-ai-latency-ci.yml"
  ],
  "tests": [
    "tests/gen2/companion-local-ai-latency.test.mjs",
    "tests/gen2/companion-ollama-gpu-proof.test.mjs",
    "tests/native-chat-companion-fallback.test.mjs"
  ]
}
,
{
  "name": "companion-ollama-result-route-ci",
  "paths": [
    "tests/gen2/companion-ollama-result-route.integration.test.mjs",
    ".github/workflows/companion-ollama-result-route-ci.yml"
  ],
  "tests": [
    "tests/gen2/companion-ollama-result-route.integration.test.mjs",
    "tests/gen2/companion-late-ollama-result.test.mjs"
  ]
},
{
  "name": "native-chat-companion-fallback-ci",
  "paths": [
    "src/api/native-chat.js",
    "src/api/native-companion-fallback.js",
    "tests/native-chat-companion-fallback.test.mjs",
    "tests/native-chat-augmentio.test.mjs",
    "tests/native-chat-lean-core.test.mjs",
    ".github/workflows/native-chat-companion-fallback-ci.yml"
  ],
  "tests": [
    "tests/native-chat-companion-fallback.test.mjs",
    "tests/native-chat-inference-settings.test.mjs",
    "tests/native-chat-augmentio.test.mjs",
    "tests/native-chat-lean-core.test.mjs"
  ],
  "ignoreScriptsInstall": true
},
{
  "name": "mel-work-free-validation",
  "paths": [
    "src/api/revenue-worker-api.js",
    "src/revenue/**",
    "src/crypto/**",
    "tests/work-*.test.mjs",
    "tests/mel-work-*.test.mjs",
    "tests/taskmarket-*.test.mjs",
    "tests/evm-sign.test.mjs",
    "src/devices/computer-companion-api.js",
    "src/devices/computer-command-status.js",
    "src/devices/taskmarket-readonly-companion.js",
    "src/pages/revenue-interface.js",
    "src/work/mel-work-kickoff.js",
    "tests/mel-work-kickoff.test.mjs",
    "src/pages/full-interface-v2.js",
    "src/router.js",
    "tests/revenue-interface.test.mjs",
    "tests/revenue-watch.test.mjs",
    "tests/revenue/github-bounty-discovery.test.mjs",
    "tests/taskmarket-readonly-companion.test.mjs",
    "package.json",
    "package-lock.json",
    "wrangler.jsonc",
    ".github/workflows/mel-work-free-validation.yml",
    ".github/workflows/deploy-cloudflare-release.yml",
    "docs/REVENUE-RAW-JOB-WORKER.md",
    "scripts/revenue/taskmarket-scan.mjs",
    "src/revenue/taskmarket-task-policy.js",
    "src/revenue/taskmarket-worker-cycle.js",
    "tests/revenue/taskmarket-scan.test.mjs",
    "tests/revenue/taskmarket-task-policy.test.mjs",
    "tests/revenue/taskmarket-worker-cycle.test.mjs",
    "tests/release-ai-planning-retry.test.mjs",
    "src/work/mel-work-api.js",
    "src/security/permission-broker.js",
    "src/security/permission-device-binding.js",
    "tests/permission-device-binding.integration.test.mjs",
    "tests/helpers/sqlite-d1.mjs",
    "tests/security/permission-broker.test.mjs",
    "src/core/security.js",
    "src/dev/d1-dev-job-repository.js",
    "src/index.js"
  ],
  "tests": [
    "tests/revenue-watch.test.mjs",
    "tests/revenue/github-bounty-discovery.test.mjs",
    "tests/gen2/workers-ai-zero-cost-proof.test.mjs",
    "tests/mel-work-kickoff.test.mjs",
    "tests/mel-work-api.test.mjs",
    "tests/mel-work-contract.test.mjs",
    "tests/mel-work-d1.integration.test.mjs",
    "tests/security/permission-broker.test.mjs",
    "tests/permission-device-binding.integration.test.mjs",
    "tests/revenue-interface.test.mjs",
    "tests/taskmarket-readonly-companion.test.mjs",
    "tests/release-ai-planning-retry.test.mjs",
    "tests/gen2/companion-late-ollama-result.test.mjs",
    "tests/revenue/taskmarket-scan.test.mjs",
    "tests/revenue/taskmarket-task-policy.test.mjs",
    "tests/revenue/taskmarket-worker-cycle.test.mjs",
    "tests/mel-work-stream.test.mjs",
    "tests/work-*.test.mjs",
    "tests/taskmarket-autosubmit.test.mjs",
    "tests/taskmarket-cloud.test.mjs",
    "tests/evm-sign.test.mjs"
  ],
  "branches": [
    "main"
  ],
  "install": true,
  "check": true,
  "security": true
}
,
{
  "name": "mel-res-03-provider-escape-ci",
  "paths": [
    "src/portability/provider-escape-capsule.js",
    "src/capabilities/default-bus.js",
    "tests/gen2/provider-escape-capsule.test.mjs",
    ".github/workflows/mel-res-03-provider-escape-ci.yml"
  ],
  "tests": [
    "tests/gen2/provider-escape-capsule.test.mjs"
  ],
  "syntax": [
    "src/portability/provider-escape-capsule.js",
    "src/capabilities/default-bus.js"
  ],
  "install": true,
  "check": true,
  "full": true,
  "security": true
},
{
  "name": "gen2-55-data-integrity-ci",
  "paths": [
    "src/diagnostics/data-integrity.js",
    "src/diagnostics/final-maturity-audit.js",
    "src/capabilities/default-bus.js",
    "src/persistence/migrations.js",
    "src/persistence/gen2-schema.js",
    "src/roadmap/master-roadmap.js",
    "tests/data-integrity.test.mjs",
    "tests/final-maturity-audit.test.mjs",
    ".github/workflows/gen2-55-data-integrity-ci.yml"
  ],
  "tests": [
    "tests/data-integrity.test.mjs",
    "tests/final-maturity-audit.test.mjs",
    "tests/gen2/contracts.test.mjs"
  ],
  "syntax": [
    "src/diagnostics/data-integrity.js",
    "src/diagnostics/final-maturity-audit.js",
    "src/capabilities/default-bus.js"
  ],
  "install": true,
  "check": true,
  "full": true,
  "security": true
},
{
  "name": "mel-self-audit-supervisor-ci",
  "paths": [
    "src/capabilities/owner-access-audit.js",
    "src/core/orchestrator/gen2-runtime.js",
    "tests/capability-inventory-gate.test.mjs",
    "src/diagnostics/self-audit-supervisor.js",
    "src/diagnostics/error-ledger.js",
    "src/diagnostics/domain-audit.js",
    "tests/domain-audit.test.mjs",
    "src/diagnostics/outcome-loop.js",
    "tests/outcome-loop.test.mjs",
    "tests/error-ledger.test.mjs",
    "src/capabilities/self-audit-capability.js",
    "src/capabilities/default-bus.js",
    "src/index.js",
    "src/roadmap/master-roadmap.js",
    "wrangler.jsonc",
    "tests/gen2/self-audit-supervisor.test.mjs",
    ".github/workflows/mel-self-audit-supervisor-ci.yml"
  ],
  "tests": [
    "tests/capability-inventory-gate.test.mjs",
    "tests/domain-audit.test.mjs",
    "tests/outcome-loop.test.mjs",
    "tests/error-ledger.test.mjs",
    "tests/gen2/self-audit-supervisor.test.mjs",
    "tests/gen2/persistent-capability-stress.test.mjs",
    "tests/lora-training-heartbeat.test.mjs",
    "tests/gen2/sovereignty-candidate-validator.test.mjs",
    "tests/resilience-survival.test.mjs"
  ],
  "syntax": [
    "src/capabilities/owner-access-audit.js",
    "src/core/orchestrator/gen2-runtime.js"
  ],
  "install": true,
  "check": true,
  "branches": [
    "main"
  ]
}
,
{
  "name": "gen2-17-multi-cycle-ci",
  "paths": [
    "tests/autonomy-runtime.test.mjs",
    "tests/autonomy-runtime-lease.test.mjs",
    "src/dev/d1-dev-job-repository.js",
    "tests/autonomy-objective-admission.test.mjs",
    "tests/max-passive-queue-single-flight.test.mjs",
    "tests/dev-bridge-teacher-gate.test.mjs",
    "tests/pc-max-batch.test.mjs",
    "tests/waiting-teacher-runtime-fix.test.mjs",
    "tests/passive-state-recovery.test.mjs",
    "tests/autonomy-activity-detail.test.mjs",
    "src/api/native-companion-fallback.js",
    "scripts/ui-production-audit.mjs",
    "tests/native-chat-companion-fallback.test.mjs",
    "tests/full-interface-computer.test.mjs",
    ".github/workflows/gen2-42-runtime-tick.yml",
    "tests/gen2/runtime-tick-lease-retry-contract.test.mjs",
    "scripts/rebase-prepared-packages.mjs",
    "tests/rebase-prepared-packages.test.mjs",
    "src/evolution/**",
    "tests/council-batch-review.test.mjs",
    "src/maintenance/**",
    "release-tools/predeploy-backup-refresh/system-restore-proof.mjs",
    "release-tools/predeploy-backup-refresh/isolated-restore-runner.mjs",
    "tests/maintenance/**",
    "tests/mel-work-schedule.test.mjs",
    "tests/gen2/companion-grand-cleanup.test.mjs",
    "windows-companion/MEL-Grand-Nettoyage.ps1",
    "windows-companion/MEL-Nettoyage-GitHub.ps1",
    "windows-companion/MEL-Restaurer-Branches.ps1",
    "src/security/github-actions-oidc.js",
    "src/evaluation/capability-watch-runtime.js",
    "tests/gen2/github-actions-oidc.test.mjs",
    "tests/gen2/capability-watch-production-proof.test.mjs",
    "tests/release-launch-bootstrap.test.mjs",
    "src/roadmap/master-roadmap.js",
    ".github/workflows/gen2-17-multi-cycle-ci.yml"
  ],
  "tests": [
    "tests/rebase-prepared-packages.test.mjs",
    "tests/prepared-mission-packages.test.mjs",
    "tests/gen2/runtime-tick-lease-retry-contract.test.mjs",
    "tests/gen2/event-driven-autonomy-chain-contract.test.mjs",
    "tests/native-chat-companion-fallback.test.mjs",
    "tests/full-interface-computer.test.mjs",
    "tests/ui-production-audit.test.mjs",
    "tests/maintenance/*.test.mjs",
    "tests/gen2/companion-grand-cleanup.test.mjs",
    "tests/mel-work-schedule.test.mjs",
    "tests/evolution-chat-intent.test.mjs",
    "tests/chat-intent-development.test.mjs",
    "tests/autonomy-chat-intent.test.mjs",
    "tests/capability-chat-routing.test.mjs",
    "tests/self-state-introspection.test.mjs",
    "tests/chat-gap-development-routing.test.mjs",
    "tests/evolution-chat-gap-e2e.test.mjs",
    "tests/capability-inventory-gate.test.mjs",
    "tests/gen2/skill-registry.test.mjs",
    "tests/gen2/skill-registry-runtime.test.mjs",
    "tests/max-roadmap-dependency-priority.test.mjs"
  ],
  "zeroCostTests": [
    "tests/autonomy-runtime.test.mjs",
    "tests/autonomy-runtime-lease.test.mjs",
    "tests/autonomy-objective-admission.test.mjs",
    "tests/max-passive-queue-single-flight.test.mjs",
    "tests/dev-bridge-teacher-gate.test.mjs",
    "tests/pc-max-batch.test.mjs",
    "tests/waiting-teacher-runtime-fix.test.mjs",
    "tests/passive-state-recovery.test.mjs",
    "tests/autonomy-activity-detail.test.mjs",
    "tests/autonomy-completion-gates.test.mjs",
    "tests/autonomy-supervisor.test.mjs",
    "tests/autonomy-implementation-planner.test.mjs",
    "tests/owner-chat-roadmap-id.test.mjs",
    "tests/gen2/self-audit-supervisor.test.mjs",
    "tests/evolution-proof-runner.test.mjs",
    "tests/release-launch-bootstrap.test.mjs",
    "tests/gen2/github-actions-oidc.test.mjs",
    "tests/gen2/capability-watch-production-proof.test.mjs"
  ],
  "syntax": [
    "src/evolution/chat-intent.js",
    "src/evolution/semantic-intent.js",
    "src/evolution/autonomy-runtime.js",
    "src/dev/d1-dev-job-repository.js",
    "src/evolution/passive-state-recovery.js",
    "src/evolution/autonomy-supervisor.js",
    "src/evolution/evolution-proof-runner.js",
    "src/evolution/release-launch-bootstrap.js",
    "src/security/github-actions-oidc.js",
    "src/evaluation/capability-watch-runtime.js"
  ],
  "full": true,
  "check": true,
  "security": true,
  "install": true
},
{
  "name": "contingency-external-monitor",
  "paths": [
    "src/continuity/**",
    "src/evolution/autonomy-runtime.js",
    "src/index.js",
    "src/security/http-auth-policy.js",
    "tests/contingency-*.test.mjs",
    "tests/life-contingency.test.mjs",
    "tests/countermeasure-actions.test.mjs",
    "tests/passive-state-recovery.test.mjs",
    "tests/gen2/sovereign-regeneration-*.test.mjs",
    "tests/replacement-catalog.test.mjs",
    "tests/replacement-attestation.test.mjs",
    "tests/public-contingency-heartbeat.test.mjs",
    "tests/shardvault-reconstruction-stress.test.mjs",
    "tests/maintenance/r2-snapshot-discovery.test.mjs",
    "release-tools/predeploy-backup-refresh/**",
    "src/backup/**",
    "tests/predeploy-d1-restore-proof.test.mjs",
    "tests/maintenance/system-restore-proof.test.mjs",
    "src/continuity/external-health-monitor.js",
    "scripts/run-external-contingency-monitor.mjs",
    "scripts/contingency-source-rescue.mjs",
    "tests/external-health-monitor.test.mjs",
    ".github/workflows/contingency-external-monitor.yml"
  ],
  "tests": [
    "tests/contingency-*.test.mjs",
    "tests/life-contingency.test.mjs",
    "tests/countermeasure-actions.test.mjs",
    "tests/replacement-catalog.test.mjs",
    "tests/replacement-attestation.test.mjs",
    "tests/public-contingency-heartbeat.test.mjs",
    "tests/external-health-monitor.test.mjs",
    "tests/shardvault-reconstruction-stress.test.mjs",
    "tests/passive-state-recovery.test.mjs",
    "tests/predeploy-d1-restore-proof.test.mjs",
    "tests/maintenance/system-restore-proof.test.mjs",
    "tests/maintenance/r2-snapshot-discovery.test.mjs",
    "tests/gen2/sovereign-regeneration-*.test.mjs"
  ],
  "install": true
}
,
{
  "name": "mel-context-02-long-context-ci",
  "paths": [
    "src/core/orchestrator/context-builder.js",
    "src/roadmap/master-roadmap.js",
    "tests/context-builder-budget.test.mjs",
    "tests/context-priority.test.mjs",
    "tests/tool-context-grounding.test.mjs",
    ".github/workflows/mel-context-02-long-context-ci.yml"
  ],
  "tests": [
    "tests/context-builder-budget.test.mjs",
    "tests/context-priority.test.mjs",
    "tests/tool-context-grounding.test.mjs",
    "tests/conversation-latest-window.test.mjs"
  ],
  "syntax": [
    "src/core/orchestrator/context-builder.js"
  ],
  "install": true,
  "check": true,
  "full": true,
  "security": true
},
{
  "name": "gen2-44-observability-ci",
  "paths": [
    "src/capabilities/capability-bus.js",
    "src/capabilities/owner-access-audit.js",
    "src/core/orchestrator/gen2-runtime.js",
    "src/diagnostics/health-dashboard.js",
    "src/diagnostics/runtime-observability.js",
    "src/diagnostics/system-readiness.js",
    "src/roadmap/master-roadmap.js",
    "tests/capability-inventory-gate.test.mjs",
    "tests/gen2/runtime-observability.test.mjs",
    "tests/system-readiness.test.mjs",
    ".github/workflows/gen2-44-observability-ci.yml"
  ],
  "tests": [
    "tests/gen2/runtime-observability.test.mjs",
    "tests/gen2/health-dashboard.test.mjs",
    "tests/system-readiness.test.mjs",
    "tests/capability-inventory-gate.test.mjs",
    "tests/capability-permissions-enforcement.test.mjs",
    "tests/runtime-diagnostics-capabilities.test.mjs"
  ],
  "syntax": [
    "src/capabilities/capability-bus.js",
    "src/capabilities/owner-access-audit.js",
    "src/core/orchestrator/gen2-runtime.js",
    "src/diagnostics/health-dashboard.js",
    "src/diagnostics/runtime-observability.js",
    "src/diagnostics/system-readiness.js"
  ],
  "install": true,
  "check": true,
  "full": true,
  "npmAudit": true
},
{
  "name": "gen2-45-audit-ci",
  "paths": [
    "src/capabilities/capability-bus.js",
    "src/audit/**",
    "src/core/orchestrator/gen2-runtime.js",
    "src/roadmap/master-roadmap.js",
    "tests/gen2/audit-sensitive-correlation.test.mjs",
    "tests/gen2/contracts.test.mjs",
    ".github/workflows/gen2-45-audit-ci.yml"
  ],
  "tests": [
    "tests/gen2/audit-sensitive-correlation.test.mjs",
    "tests/capability-permissions-enforcement.test.mjs",
    "tests/approval-gates.test.mjs",
    "tests/gen2/runtime-observability.test.mjs"
  ],
  "syntax": [
    "src/capabilities/capability-bus.js",
    "src/audit/audit-service.js",
    "src/core/orchestrator/gen2-runtime.js"
  ],
  "install": true,
  "check": true,
  "full": true,
  "security": true
}
,
{
  "name": "run-tests-hung-child-guard-ci",
  "paths": [
    "scripts/run-tests.mjs",
    "tests/run-tests-hung-child-guard.test.mjs",
    ".github/workflows/run-tests-hung-child-guard-ci.yml"
  ],
  "tests": ["tests/run-tests-hung-child-guard.test.mjs"],
  "branches": ["main"],
  "install": true,
  "check": true
}
,
{
  "name": "cloud-bridge-auth-ci",
  "paths": [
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
  ],
  "tests": [
    "tests/dev-bridge-auth-gate.test.mjs",
    "tests/gen2/cloud-bridge-fallback-contract.test.mjs",
    "tests/cloud-bridge-output-contract.test.mjs",
    "tests/test-runner-bounded-output.test.mjs",
    "tests/gen2/max-promotion-contract.test.mjs",
    "tests/mel-autonomous-release-dispatch.test.mjs"
  ],
  "branches": [
    "main"
  ],
  "install": true,
  "check": true
}
,
{
  "name": "mel-autonomy-contracts-ci",
  "paths": [
    "tests/gen2/max2-*.test.mjs",
    ".github/workflows/evolution-ledger-ci.yml",
    ".github/workflows/max-cloud-readiness-ci.yml",
    ".github/workflows/mel-autonomy-contracts-ci.yml",
    ".github/workflows/mel-core-durable-work-ci.yml",
    ".github/workflows/mentor-gpt6-fallback-ci.yml",
    "package*.json",
    "package-lock.json",
    "package.json",
    "scripts/check-syntax.mjs",
    "scripts/ci/mel-autonomy-plan.mjs",
    "scripts/run-tests.mjs",
    "scripts/runtime-security-gate.mjs",
    "src/api/native-chat.js",
    "src/capabilities/evolution-ledger-capabilities.js",
    "src/capabilities/open-loop-capabilities.js",
    "src/capabilities/work-capabilities.js",
    "src/conversations/open-loop-service.js",
    "src/core/orchestrator/gen2-runtime.js",
    "src/dev/d1-dev-job-repository.js",
    "src/dev/runtime-api.js",
    "src/evolution/**",
    "src/evolution/autonomy-activity.js",
    "src/evolution/autonomy-bridge-preparer.js",
    "src/evolution/autonomy-runtime-core.js",
    "src/evolution/autonomy-supervisor.js",
    "src/evolution/cloud-bridge-dispatch.js",
    "src/evolution/evolution-ledger.js",
    "src/evolution/provider-exhaustion-rotation.js",
    "src/index.js",
    "src/learning/mentor-code-contract.js",
    "src/learning/mentor-companion-provider.js",
    "src/learning/mentor-engine.js",
    "src/pages/full-interface-v2.js",
    "src/portability/atomic-dispatch.mjs",
    "src/portability/companion-sovereignty-executor.js",
    "src/portability/periodic-companion-receipt-store.js",
    "src/teachers/github-completion-reconciler.js",
    "src/work/d1-work-dag-store.js",
    "src/work/d1-work-run-lease.js",
    "src/work/mel-general-kickoff.js",
    "src/work/work-dag.js",
    "tests/autonomy-bridge-preparer.test.mjs",
    "tests/autonomy-repair-required-contract.test.mjs",
    "tests/autonomy-runtime-epoch.test.mjs",
    "tests/autonomy-runtime.test.mjs",
    "tests/autonomy-supervisor-revision-priority.test.mjs",
    "tests/autonomy-verification-wait.test.mjs",
    "tests/bridge-attempt-killed.test.mjs",
    "tests/ci-mel-autonomy-plan.test.mjs",
    "tests/cloud-first-autonomy.test.mjs",
    "tests/conversations/open-loop-capabilities.test.mjs",
    "tests/conversations/open-loop-service.test.mjs",
    "tests/conversations/work-open-loop-integration.test.mjs",
    "tests/d1-work-dag-leased-checkpoints.test.mjs",
    "tests/d1-work-run-lease.test.mjs",
    "tests/fixtures/mentor/**",
    "tests/gen2/evolution-ledger.test.mjs",
    "tests/gen2/periodic-atomic-dispatch*.test.mjs",
    "tests/gen2/periodic-atomic-dispatch-d1.test.mjs",
    "tests/gen2/periodic-atomic-dispatch.test.mjs",
    "tests/gen2/prepared-mel-audit-02-contract.test.mjs",
    "tests/integration/dev-runtime-api.test.mjs",
    "tests/max-*.test.mjs",
    "tests/max-mentor-cas-conflict.test.mjs",
    "tests/max-mode-self-knowledge.test.mjs",
    "tests/max-passive-queue-single-flight.test.mjs",
    "tests/max-passive-roadmap-collapse-ui.test.mjs",
    "tests/max-provider-exhaustion-rotation.test.mjs",
    "tests/max-queued-atomic-first-pass.test.mjs",
    "tests/max-quick-win-priority.test.mjs",
    "tests/max-release-handoff-diagnostics.test.mjs",
    "tests/mel-general-durable-work.test.mjs",
    "tests/mel-work-kickoff.test.mjs",
    "tests/mentor-attempt-history.test.mjs",
    "tests/mentor-candidate-safety.test.mjs",
    "tests/mentor-companion-provider.test.mjs",
    "tests/mentor-engine.test.mjs",
    "tests/work-augmentio-goal-context.test.mjs",
    "tests/work-dag-resume.test.mjs"
  ]
}
,
{
  "name": "mel-res-05-encrypted-backup-ci",
  "paths": [
    "src/backup/**",
    ".github/workflows/deploy-cloudflare-release.yml",
    ".github/workflows/mel-production-backup-recovery.yml",
    "tests/production-backup-recovery-workflow.test.mjs",
    "src/dev/d1-dev-job-repository.js",
    "tests/maintenance/**",
    "release-tools/predeploy-backup-refresh/**",
    "tests/maintenance/system-restore-proof.test.mjs",
    "tests/maintenance/r2-snapshot-discovery.test.mjs",
    "src/resilience/**",
    "tests/encrypted-backup-storage.test.mjs",
    "tests/backup-system-runtime.test.mjs",
    "tests/backup-verified-snapshot.test.mjs",
    "tests/restore-service.test.mjs",
    ".github/workflows/mel-res-05-encrypted-backup-ci.yml"
  ],
  "tests": [
    "tests/production-backup-recovery-workflow.test.mjs",
    "tests/encrypted-backup-storage.test.mjs",
    "tests/backup-system-runtime.test.mjs",
    "tests/backup-verified-snapshot.test.mjs",
    "tests/restore-service.test.mjs",
    "tests/gen2/recovery-drill.test.mjs",
    "tests/maintenance/system-restore-proof.test.mjs",
    "tests/maintenance/r2-snapshot-discovery.test.mjs"
  ],
  "install": true,
  "full": true,
  "check": true,
  "security": true
},
{
  "name": "cloudflare-api-relay",
  "paths": [
    "scripts/cloudflare-api-relay-runner.mjs",
    "scripts/companion-command-metadata-readonly.mjs",
    "tests/gen2/companion-command-metadata-readonly.test.mjs",
    "src/devices/companion-ble-diagnostics.js",
    "src/devices/computer-companion-api.js",
    "tests/gen2/companion-ble-channel.test.mjs",
    "src/api/cloudflare-api-relay.js",
    "src/security/http-auth-policy.js",
    "tests/gen2/cloudflare-api-relay.test.mjs",
    ".github/workflows/cloudflare-api-relay.yml"
  ],
  "tests": [
    "tests/gen2/cloudflare-api-relay.test.mjs",
    "tests/gen2/companion-ble-channel.test.mjs",
    "tests/gen2/companion-command-metadata-readonly.test.mjs"
  ],
  "install": true,
  "branches": [
    "main",
    "integration/mini-android-companion-adb-20261013"
  ],
  "syntax": [
    "scripts/cloudflare-api-relay-runner.mjs",
    "scripts/companion-command-metadata-readonly.mjs"
  ]
}
,
{
  "name": "professor-ui-audit-ci",
  "paths": [
    "src/pages/full-interface-v2.js",
    "src/pages/revenue-interface.js",
    "scripts/verify-interface-browser.mjs",
    "tests/roadmap-proof-backlog.test.mjs",
    "scripts/roadmap-proof-backlog.mjs",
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
    ".github/workflows/professor-ui-audit-ci.yml",
    ".github/workflows/mel-evidence-contracts-ci.yml",
    "scripts/ci/mel-evidence-plan.mjs",
    "tests/ci-mel-evidence-plan.test.mjs"
  ],
  "tests": [
    "tests/chat-stream.test.mjs",
    "tests/professor-file-upload-runtime.test.mjs",
    "tests/ui-control-contract-exhaustive.test.mjs",
    "tests/ui-performance-ergonomics.test.mjs",
    "tests/professor-floating-objective.test.mjs",
    "tests/gen2/chat-objective.test.mjs",
    "tests/capability-protected-health.test.mjs",
    "tests/gen2/platform-read-capabilities.test.mjs",
    "tests/response-grounding.test.mjs",
    "tests/chat-readonly-explanation.test.mjs",
    "tests/autonomy-activity-detail.test.mjs",
    "tests/autonomy-claimed-bridge.test.mjs",
    "tests/autonomy-runtime-epoch.test.mjs",
    "tests/dev-job-cancelled-not-revived.test.mjs",
    "tests/full-candidate-ci-lookup.test.mjs",
    "tests/autonomy-runtime.test.mjs",
    "tests/autonomy-verification-wait.test.mjs",
    "tests/autonomy-completion-gates.test.mjs",
    "tests/autonomy-completion-mentor-learning.test.mjs",
    "tests/ui-audit-controls.test.mjs",
    "tests/chat-roadmap-audit.test.mjs",
    "tests/roadmap-consolidation.test.mjs",
    "tests/roadmap-truth.test.mjs",
    "tests/verify-interface-browser-startup.test.mjs"
  ],
  "install": true,
  "check": true,
  "full": true,
  "professorBrowser": true
},
{
  "name": "gen2-42-live-proof",
  "paths": [
    "scripts/mel-dev-bridge.mjs",
    "tests/companion-dev-executor-controls.test.mjs",
    "src/dev/d1-bridge-repository.js",
    "src/evolution/release-launch-bootstrap.js",
    "tests/release-launch-bootstrap.test.mjs",
    "tests/d1-bridge-status-freshness.test.mjs",
    "src/evaluation/capability-watch-runtime.js",
    "src/evaluation/ecosystem-discovery-planner.js",
    "tests/gen2/capability-watch-production-proof.test.mjs",
    "tests/gen2/capability-watch.test.mjs",
    "tests/gen2/ecosystem-watch.test.mjs",
    "tests/gen2/preview-watch-http-sanitizer.test.mjs",
    "scripts/sanitize-preview-watch-http.mjs",
    "scripts/ci/preview-full-candidate-proof.mjs",
    "tests/ci-preview-full-candidate-proof.test.mjs",
    ".github/workflows/deploy-candidate-preview.yml",
    ".github/workflows/gen2-42-live-proof.yml"
  ],
  "branches": [
    "main"
  ],
  "tests": [
    "tests/companion-dev-executor-controls.test.mjs",
    "tests/release-launch-bootstrap.test.mjs",
    "tests/d1-bridge-status-freshness.test.mjs",
    "tests/gen2/capability-watch-production-proof.test.mjs",
    "tests/gen2/capability-watch.test.mjs",
    "tests/gen2/ecosystem-watch.test.mjs",
    "tests/gen2/preview-watch-http-sanitizer.test.mjs",
    "tests/gen2/autonomy-runtime-observation-safety.test.mjs",
    "tests/ci-preview-full-candidate-proof.test.mjs"
  ],
  "install": true
},
{
  "name": "preview-shardvault-stress-evidence-ci",
  "paths": [
    ".github/workflows/deploy-candidate-preview.yml",
    ".github/workflows/preview-shardvault-transport-ci.yml",
    ".github/workflows/preview-shardvault-stress-evidence-ci.yml",
    "tests/preview-shardvault-transport-retry.test.mjs",
    "tests/preview-shardvault-stress-sanitized-diagnostics.test.mjs"
  ],
  "tests": [
    "tests/preview-shardvault-stress-sanitized-diagnostics.test.mjs",
    "tests/preview-shardvault-transport-retry.test.mjs"
  ]
},
{
  "name": "github-action-relay",
  "paths": [
    ".github/workflows/github-action-relay.yml",
    "scripts/github-action-relay-runner.mjs",
    "src/platform/github-action-relay.js",
    "src/api/github-action-relay-api.js",
    "src/capabilities/platform-control-capabilities.js",
    "src/capabilities/platform-read-capabilities.js",
    "src/router.js",
    "tests/gen2/github-action-relay-watch.test.mjs",
    "scripts/github-action-relay-stale-queue.mjs",
    "scripts/github-action-relay-reconciliation.mjs",
    "tests/gen2/github-action-relay-reconciliation.test.mjs",
    "tests/gen2/github-action-relay-stale-queue.test.mjs",
    "tests/gen2/github-action-relay.test.mjs",
    "src/security/github-actions-oidc.js",
    "tests/gen2/github-actions-oidc.test.mjs"
  ],
  "branches": [
    "main"
  ],
  "tests": [
    "tests/gen2/github-actions-oidc.test.mjs",
    "tests/gen2/github-action-relay.test.mjs",
    "tests/gen2/github-action-relay-watch.test.mjs",
    "tests/gen2/github-action-relay-reconciliation.test.mjs",
    "tests/gen2/platform-control-capabilities.test.mjs"
  ],
  "install": true,
  "check": true
},
{
  "name": "gen2-42-runtime-tick",
  "paths": [
    "src/dev/runtime-api.js",
    "tests/integration/dev-runtime-api.test.mjs",
    ".github/workflows/gen2-42-runtime-tick.yml"
  ],
  "branches": [
    "main"
  ],
  "tests": [
    "tests/gen2/github-actions-oidc.test.mjs",
    "tests/integration/dev-runtime-api.test.mjs",
    "tests/release-launch-bootstrap.test.mjs",
    "tests/gen2/runtime-tick-lease-retry-contract.test.mjs"
  ],
  "install": true,
  "check": true
},
{
  "name": "mel-council-03-teacher-handoff-ci",
  "paths": [
    "src/teachers/**",
    "tests/gen2/runtime-teacher-handoff.test.mjs",
    "tests/gen2/teacher-handoff-packet.test.mjs",
    ".github/workflows/mel-council-03-teacher-handoff-ci.yml"
  ],
  "tests": [
    "tests/gen2/teacher-handoff-packet.test.mjs",
    "tests/gen2/runtime-teacher-handoff.test.mjs"
  ]
},
{
  "name": "gen2-36-platform-connectors-ci",
  "paths": [
    "src/capabilities/platform-read-capabilities.js",
    "src/capabilities/platform-control-capabilities.js",
    "src/capabilities/default-bus.js",
    "src/connectors/github.js",
    "src/connectors/cloudflare.js",
    "src/connectors/vercel.js",
    "src/roadmap/master-roadmap.js",
    "wrangler.jsonc",
    ".github/workflows/gen2-36-provider-write-smoke.yml",
    ".github/workflows/gen2-36-authenticated-provider-smokes.yml",
    "tests/gen2/platform-read-capabilities.test.mjs",
    "tests/gen2/platform-control-capabilities.test.mjs",
    "tests/gen2/platform-auth-smoke-workflow.test.mjs",
    "tests/approval-gates.test.mjs",
    ".github/workflows/gen2-36-platform-connectors-ci.yml"
  ],
  "branches": [
    "main"
  ],
  "tests": [
    "tests/gen2/platform-read-capabilities.test.mjs",
    "tests/gen2/platform-control-capabilities.test.mjs",
    "tests/gen2/platform-auth-smoke-workflow.test.mjs",
    "tests/connectors-security.test.mjs",
    "tests/approval-gates.test.mjs"
  ],
  "install": true,
  "check": true,
  "security": true,
  "full": true
},
{
  "name": "shardvault-ci",
  "paths": [
    "src/continuity/shardvault-runtime.js",
    "tests/gen2/sovereign-regeneration-bundle.test.mjs",
    "src/portability/system-bundle.js",
    "src/continuity/sovereign-regeneration-bundle.js",
    "src/continuity/shardvault-memory-export.js",
    "src/continuity/autonomous-repositories.js",
    "shardvault/**",
    "tests/shardvault-*.test.mjs",
    ".github/workflows/deploy-cloudflare-release.yml",
    ".github/workflows/shardvault-ci.yml",
    ".github/workflows/shardvault-github-code-mirror.yml",
    "src/platform/github-action-relay.js",
    "wrangler.jsonc",
    "src/continuity/shardvault-code-target-policy.js",
    "src/evolution/launch-readiness.js",
    "scripts/fulfill-preview-code-mirror.mjs",
    "scripts/release-autonomy-deep-proof.sh",
    ".github/workflows/deploy-candidate-preview.yml",
    "tests/release-shardvault-prep.test.mjs",
    "package.json",
    "package-lock.json"
  ],
  "tests": [
    "tests/shardvault-*.test.mjs",
    "tests/release-shardvault-prep.test.mjs",
    "tests/gen2/sovereign-regeneration-bundle.test.mjs"
  ],
  "syntax": [
    "src/continuity/shardvault-runtime.js",
    "src/continuity/shardvault-memory-export.js",
    "src/continuity/sovereign-regeneration-bundle.js"
  ],
  "install": true,
  "security": true
},
{
  "name": "candidate-fast-forward",
  "paths": [
    ".github/workflows/candidate-fast-forward.yml",
    "scripts/ci/main-qualification-router.mjs",
    "scripts/ci/main-qualification-paths.json",
    ".github/workflows/linux-main-specialized-ci.yml",
    ".github/workflows/main-authenticated-proofs.yml",
    "scripts/ci/main-authenticated-proof-plan.mjs",
    "scripts/ci/candidate-sync-coalescence.mjs",
    "scripts/ci/main-release-path-policy.json",
    "tests/ci-candidate-sync-coalescence.test.mjs",
    "scripts/ci/publish-atomic-pr-batch.mjs",
    "tests/ci-publish-atomic-pr-batch.test.mjs",
    "scripts/ci/audit-workflow-fanout.mjs",
    "tests/ci-audit-workflow-fanout.test.mjs"
  ],
  "tests": [
    "tests/ci-candidate-sync-coalescence.test.mjs",
    "tests/ci-publish-atomic-pr-batch.test.mjs",
    "tests/ci-audit-workflow-fanout.test.mjs",
    "tests/gen2/max-promotion-contract.test.mjs"
  ],
  "syntax": [
    "scripts/ci/audit-workflow-fanout.mjs",
    "scripts/ci/candidate-sync-coalescence.mjs",
    "scripts/ci/main-qualification-router.mjs",
    "scripts/ci/publish-atomic-pr-batch.mjs"
  ]
}
,{
  "name": "historical-release-recovery-proof",
  "paths": [
    ".github/workflows/historical-release-recovery-proof.yml",
    "scripts/read-historical-release-recovery.mjs",
    "tests/historical-release-recovery-proof.test.mjs",
    "scripts/companion-historical-fence-release-policy.mjs",
    "tests/companion-historical-fence-release-policy.test.mjs",
    "scripts/read-production-provenance.mjs",
    "tests/production-sha-provenance.test.mjs"
  ],
  "tests": []
}
];
export const sharedPaths = [
  ".github/workflows/linux-contracts-ci.yml",
  "scripts/ci/linux-contracts-plan.mjs",
  "tests/ci-linux-contracts-plan.test.mjs",
  "tests/ci-validation-policy.test.mjs",
  "tests/ci-companion-device-plan.test.mjs",
  "tests/ci-mel-runtime-plan.test.mjs"
];
export const computeTests = [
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
  "tests/gen2/companion-prebootstrap-deadline.test.mjs"
];
export const benchmarkTests = [
  "tests/gen2/companion-benchmark-ui.test.mjs"
];
export const deviceSyntax = [
  "tools/mel-companion-mcp.mjs",
  "src/devices/companion-mcp-readonly.js",
  "src/devices/companion-mcp-d1-status.js",
  "src/devices/companion-mcp-integration.js",
  "src/devices/companion-mcp-oauth.js",
  "src/devices/companion-mcp-metadata.js",
  "src/devices/computer-companion-api.js",
  "src/index.js",
  "tests/companion-proposal-capabilities.test.mjs",
  "tests/computer-companion-api.test.mjs"
];
export function pathMatches(pattern,path) {
 const re=pattern.split(/(\*\*|\*)/).map(x=>x==='**'?'.*':x==='*'?'[^/]*':x.replace(/[|\\{}()[\]^$+?.]/g,'\\$&')).join('');
 return new RegExp('^'+re+'$').test(path);
}
export const isolatedFixturePaths = ['tests/cloud-bridge-execution.test.mjs'];
// Owner-review qualification uses only synthetic fetch responses and Node built-ins.
export const max2MandateExactPaths=['src/pages/max2-owner-mandate-ui.js','tests/max2-owner-mandate-ui.test.mjs'];
export const labMissionDraftExactPaths=['scripts/max3-lab-mission-draft.mjs','tests/max3-lab-mission-draft.test.mjs','scripts/max3-lab-mission-provision.mjs'];
export const labWorkerInventoryExactPaths=['scripts/max3-lab-worker-inventory.mjs','tests/max3-lab-worker-inventory.test.mjs'];
export const max2InventoryExactPaths=['scripts/read-max2-ollama-inventory.mjs','tests/max2-ollama-inventory.test.mjs'];
export const ownerReviewExactPaths = ['scripts/companion-historical-owner-review.mjs','tests/companion-historical-owner-review.test.mjs'];
export const bridgeExactPaths = ["src/dev/dev-bridge.js","src/dev/exact-candidate-snapshot.js","tests/exact-candidate-snapshot.test.mjs","tests/integration/dev-bridge.test.mjs"];
const bridgeExactTests = ['tests/exact-candidate-snapshot.test.mjs','tests/integration/dev-bridge.test.mjs','tests/cloud-bridge-execution.test.mjs'];
const bridgeExactSyntax = ['src/dev/dev-bridge.js','src/dev/exact-candidate-snapshot.js'];
export function selectPlan(changed,{manual=false,files=[],baseRef='main'}={}) {
 if(!Array.isArray(changed)||changed.some(p=>typeof p!=='string'))throw new TypeError('invalid paths');
 if(!manual&&changed.length&&changed.every(p=>isolatedFixturePaths.includes(p)))return {families:['isolated-regression-fixtures'],tests:[...new Set(changed)].sort(),zeroCostTests:[],syntax:[],routingTests:[],install:false,ignoreScripts:false,security:false,check:false,proof:false,full:false,npmAudit:false,professorBrowser:false,mediaBrowser:false,max2Lab:false,oauth:false};
 const labDraftExact=changed.some(p=>labMissionDraftExactPaths.includes(p));
 if(!manual&&labDraftExact&&changed.every(p=>labMissionDraftExactPaths.includes(p)))return {families:['exact-max3-lab-mission-draft'],tests:[labMissionDraftExactPaths[1]],zeroCostTests:[],syntax:[labMissionDraftExactPaths[0],labMissionDraftExactPaths[2]],routingTests:[],install:true,ignoreScripts:true,security:false,check:false,proof:false,full:false,npmAudit:false,professorBrowser:false,mediaBrowser:false,max2Lab:false,oauth:false};
 const labInventoryExact=changed.some(p=>labWorkerInventoryExactPaths.includes(p));
 if(!manual&&labInventoryExact&&changed.every(p=>labWorkerInventoryExactPaths.includes(p)))return {families:['exact-max3-lab-worker-inventory'],tests:[labWorkerInventoryExactPaths[1]],zeroCostTests:[],syntax:[labWorkerInventoryExactPaths[0]],routingTests:[],install:true,ignoreScripts:true,security:false,check:false,proof:false,full:false,npmAudit:false,professorBrowser:false,mediaBrowser:false,max2Lab:false,oauth:false};
 const inventoryExact=changed.some(p=>max2InventoryExactPaths.includes(p));
 if(!manual&&inventoryExact&&changed.every(p=>max2InventoryExactPaths.includes(p)))return {families:['exact-max2-local-inventory'],tests:[max2InventoryExactPaths[1]],zeroCostTests:[],syntax:[max2InventoryExactPaths[0]],routingTests:[],install:false,ignoreScripts:false,security:false,check:false,proof:false,full:false,npmAudit:false,professorBrowser:false,mediaBrowser:false,max2Lab:false,oauth:false};
 const mandateExact=changed.some(p=>max2MandateExactPaths.includes(p));
 if(!manual&&mandateExact&&changed.every(p=>max2MandateExactPaths.includes(p)))return {families:['exact-max2-owner-mandate'],tests:[max2MandateExactPaths[1]],zeroCostTests:[],syntax:[max2MandateExactPaths[0]],routingTests:[],install:true,ignoreScripts:false,security:true,check:false,proof:false,full:false,npmAudit:false,professorBrowser:false,mediaBrowser:false,max2Lab:false,oauth:false};
 const ownerReviewExact=changed.some(p=>ownerReviewExactPaths.includes(p));
 if(!manual&&ownerReviewExact&&changed.every(p=>ownerReviewExactPaths.includes(p)))return {families:['exact-companion-owner-review'],tests:[ownerReviewExactPaths[1]],zeroCostTests:[],syntax:[ownerReviewExactPaths[0]],routingTests:[],install:false,ignoreScripts:false,security:false,check:false,proof:false,full:false,npmAudit:false,professorBrowser:false,mediaBrowser:false,max2Lab:false,oauth:false};
 const bridgeExact=changed.some(p=>bridgeExactPaths.includes(p));
 if(!manual&&bridgeExact&&changed.every(p=>bridgeExactPaths.includes(p)||isolatedFixturePaths.includes(p)))return {families:['exact-bridge-contracts'],tests:[...bridgeExactTests].sort(),zeroCostTests:[],syntax:[...bridgeExactSyntax],routingTests:[],install:true,ignoreScripts:false,security:true,check:false,proof:false,full:false,npmAudit:false,professorBrowser:false,mediaBrowser:false,max2Lab:false,oauth:false};
 const all=manual||!changed.length||changed.some(p=>sharedPaths.includes(p));
 const eligible=families.filter(f=>manual||!f.branches||f.branches.includes(baseRef));
 const matched=eligible.filter(f=>all||changed.some(p=>f.paths.some(g=>pathMatches(g,p))));
 const active=matched.length?matched:eligible;
 const force=all||!matched.length;
 const tests=new Set(),zeroCostTests=new Set(),syntax=new Set(),routingTests=new Set();
 let install=false,ignoreScriptsInstall=false,security=false,check=false,proof=false,full=false,npmAudit=false,professorBrowser=false,mediaBrowser=false;
 for(const f of active) {
  if(f.name==='companion-compute-contracts-ci') {
   for(const t of computeTests)tests.add(t);
   routingTests.add('tests/ci-validation-policy.test.mjs');
  } else if(f.name==='companion-benchmark-ui-ci') {
   for(const t of benchmarkTests)tests.add(t);
  } else if(f.name==='companion-device-contracts-ci') {
   const p=selectDevice(changed,{manual:force,files});
   for(const t of p.tests)tests.add(t);
   for(const t of deviceSyntax)syntax.add(t);
   routingTests.add('tests/ci-companion-device-plan.test.mjs');
   install=security=check=true;
   full ||= p.full;
  } else if(f.name==='mel-runtime-contracts-ci') {
   const p=selectRuntime(changed,{manual:force});
   for(const t of p.tests)tests.add(t);
   for(const t of p.syntax)syntax.add(t);
   routingTests.add('tests/ci-mel-runtime-plan.test.mjs');
   install=security=true;
   check ||= p.check; proof ||= p.proof; full ||= p.full;
  } else if(f.name==='mel-autonomy-contracts-ci') {
   const p=selectAutonomy(changed,{manual:force});
   for(const t of p.tests)tests.add(t);
   for(const t of p.syntax)syntax.add(t);
   routingTests.add('tests/ci-mel-autonomy-plan.test.mjs');
   install=true;security ||= p.security;check ||= p.check;full ||= p.full;
  } else if(Array.isArray(f.tests)) {
   for(const t of f.tests){
    if(t.includes('*')){
     const matches=files.filter(path=>pathMatches(t,path));
     if(!matches.length)throw Error('missing test glob '+t);
     for(const path of matches)tests.add(path);
    } else tests.add(t);
   }
   for(const t of f.zeroCostTests||[])zeroCostTests.add(t);
   for(const t of f.syntax||[])syntax.add(t);
   full ||= !!f.full; npmAudit ||= !!f.npmAudit;
   professorBrowser ||= !!f.professorBrowser;
   mediaBrowser ||= !!f.mediaBrowser;
   if(f.professorBrowser)routingTests.add('tests/ci-mel-evidence-plan.test.mjs');
   install ||= !!f.install;ignoreScriptsInstall ||= !!f.ignoreScriptsInstall;
   check ||= !!f.check;security ||= !!f.security;
  } else throw Error('unhandled family '+f.name);
 }
 // MAX2 laboratory contracts must run directly, not just as a side effect
 // of a later full regression. Use the exact checkout inventory.
 const max2Changed=changed.some(p=>/^src\/evolution\/max2-.*\.js$|^tests\/gen2\/max2-.*\.test\.mjs$/.test(p)||max2MandateExactPaths.includes(p)||max2InventoryExactPaths.includes(p));
 if(max2Changed||all) {
  const max2Tests=files.filter(p=>/^tests\/gen2\/max2-[^/]+\.test\.mjs$/.test(p));
  if(max2Changed&&!max2Tests.length)throw Error('missing MAX2 laboratory tests');
  for(const t of max2Tests)tests.add(t);
 }
 if(bridgeExact){for(const file of bridgeExactTests)tests.add(file);for(const file of bridgeExactSyntax)syntax.add(file);install=security=true;}
 if(ownerReviewExact||(all&&ownerReviewExactPaths.every(p=>files.includes(p)))){syntax.add(ownerReviewExactPaths[0]);tests.add(ownerReviewExactPaths[1]);}
 if(labDraftExact||(all&&labMissionDraftExactPaths.every(p=>files.includes(p)))){syntax.add(labMissionDraftExactPaths[0]);syntax.add(labMissionDraftExactPaths[2]);tests.add(labMissionDraftExactPaths[1]);install=true;}
 if(labInventoryExact||(all&&labWorkerInventoryExactPaths.every(p=>files.includes(p)))){syntax.add(labWorkerInventoryExactPaths[0]);tests.add(labWorkerInventoryExactPaths[1]);install=true;}
 if(inventoryExact||(all&&max2InventoryExactPaths.every(p=>files.includes(p)))){syntax.add(max2InventoryExactPaths[0]);tests.add(max2InventoryExactPaths[1]);}
 if(mandateExact||(all&&max2MandateExactPaths.every(p=>files.includes(p)))){syntax.add(max2MandateExactPaths[0]);tests.add(max2MandateExactPaths[1]);install=security=true;}
 const historicalReleasePaths=['scripts/companion-historical-fence-release-policy.mjs','tests/companion-historical-fence-release-policy.test.mjs'];
 if(changed.some(p=>historicalReleasePaths.includes(p))||(all&&historicalReleasePaths.every(p=>files.includes(p)))){
  syntax.add(historicalReleasePaths[0]);tests.add(historicalReleasePaths[1]);
 }
 for(const file of changed)if(isolatedFixturePaths.includes(file))tests.add(file);
 if(changed.some(path=>['src/capabilities/owner-access-audit.js','src/core/orchestrator/gen2-runtime.js','tests/capability-inventory-gate.test.mjs'].includes(path))){
  tests.add('tests/capability-inventory-gate.test.mjs');
  syntax.add('src/capabilities/owner-access-audit.js');
  syntax.add('src/core/orchestrator/gen2-runtime.js');
 }
 // Routing assertions are executed separately before business tests.
 for(const t of routingTests)tests.delete(t);
 return {oauth:!manual&&active.some(f=>f.name==='companion-auth-bootstrap-ci'),max2Lab:manual?max2Changed:active.some(f=>f.name==='max2-receipt-lab-contracts'),families:active.map(f=>f.name),tests:[...tests].sort(),zeroCostTests:[...zeroCostTests].sort(),syntax:[...syntax].sort(),routingTests:[...routingTests].sort(),install:install||ignoreScriptsInstall,ignoreScripts:ignoreScriptsInstall&&!install,security,check,proof,full,npmAudit,professorBrowser,mediaBrowser};
}

export const evolutionPaths = [
  "src/roadmap/evolution-*.js",
  "src/evolution/autonomy-supervisor.js",
  "src/evolution/autonomy-runtime-core.js",
  "src/capabilities/evolution-capabilities.js",
  "src/roadmap/evolution-gap-capture.js",
  "src/capabilities/default-bus.js",
  "src/persistence/migrations.js",
  "migrations/0018_evolution_development.sql",
  "migrations/0019_evolution_owner_id_nocase.sql",
  "src/core/config.js",
  "src/diagnostics/data-integrity.js",
  "tests/roadmap/evolution-*.test.mjs",
  "src/pages/roadmap-live-refresh-enhancer.js",
  "tests/roadmap-live-refresh.test.mjs",
  "src/security/runtime-permissions.js",
  "tests/gen2/runtime-permissions.test.mjs",
  ".github/workflows/evolution-inbox-ci.yml"
];
export const evidencePaths = [...new Set([...evidenceSharedPaths,...evidenceSuites.filter(s=>s.name!=='professor-ui-audit-ci').flatMap(s=>s.paths)])];
export function selectEvidenceCampaigns(changed,{manual=false,baseRef='main'}={}) {
 if(!Array.isArray(changed)||changed.some(p=>typeof p!=='string'))throw new TypeError('invalid paths');
 if(manual)return [];
 return selectEvidence(changed,{event:'pull_request',baseRef,excludeProfessor:true});
}
export function selectCampaigns(changed,{manual=false}={}) {
 if(!Array.isArray(changed)||changed.some(p=>typeof p!=='string'))throw new TypeError('invalid paths');
 if(manual)return {linux:true,evolution:false};
 const linux=changed.some(p=>labMissionDraftExactPaths.includes(p)||labWorkerInventoryExactPaths.includes(p)||max2InventoryExactPaths.includes(p)||max2MandateExactPaths.includes(p)||bridgeExactPaths.includes(p)||ownerReviewExactPaths.includes(p)||isolatedFixturePaths.includes(p)||sharedPaths.includes(p)||families.some(f=>f.paths.some(g=>pathMatches(g,p))));
 const evolution=changed.some(p=>evolutionPaths.some(g=>pathMatches(g,p)));
 // Unexpected or empty change sets fail closed rather than silently dropping a gate.
 const evidence=changed.some(p=>evidencePaths.some(g=>pathMatches(g,p)));
 return linux||evolution||evidence?{linux,evolution}:{linux:true,evolution:true};
}


// Exact main-push policy migrated from the four independent legacy workflows.
export const mainSpecializedPaths = {
  "mel-self-audit-supervisor-ci": [
    "src/diagnostics/self-audit-supervisor.js",
    "src/diagnostics/domain-audit.js",
    "tests/domain-audit.test.mjs",
    "src/diagnostics/error-ledger.js",
    "src/diagnostics/outcome-loop.js",
    "tests/error-ledger.test.mjs",
    "tests/outcome-loop.test.mjs",
    "src/capabilities/self-audit-capability.js",
    "src/capabilities/default-bus.js",
    "src/index.js",
    "src/roadmap/master-roadmap.js",
    "wrangler.jsonc",
    "tests/gen2/self-audit-supervisor.test.mjs",
    ".github/workflows/mel-self-audit-supervisor-ci.yml"
  ],
  "mel-media-02-ci": [
    "src/media/**",
    "src/capabilities/creative-media-capabilities.js",
    "src/capabilities/default-bus.js",
    "browser-companion/runtime/**",
    "wrangler.jsonc",
    "src/roadmap/master-roadmap.js",
    "tests/*media*.test.mjs",
    "tests/procedural-audio-capabilities.test.mjs",
    "tests/chat-audio-video-execution.test.mjs",
    "scripts/verify-chat-media-browser.mjs",
    "scripts/verify-public-media-provider.mjs",
    "tests/fixtures/media/**",
    "src/api/*media*.js",
    "src/search/image-search.js",
    "tests/image-subject-resolution.test.mjs",
    "src/pages/chat-rich-renderer.js",
    "src/visual-final-entry.js",
    ".github/workflows/workers-ai-zero-cost-proof-refresh.yml"
  ],
  "shardvault-ci": [
    "src/continuity/shardvault-runtime.js",
    "src/continuity/shardvault-memory-export.js",
    "src/continuity/sovereign-regeneration-bundle.js",
    "src/portability/system-bundle.js",
    "tests/gen2/sovereign-regeneration-bundle.test.mjs",
    "src/continuity/autonomous-repositories.js",
    "shardvault/**",
    "tests/shardvault-*.test.mjs",
    ".github/workflows/shardvault-github-code-mirror.yml",
    "src/platform/github-action-relay.js",
    "wrangler.jsonc",
    "src/continuity/shardvault-code-target-policy.js",
    "src/evolution/launch-readiness.js",
    "scripts/fulfill-preview-code-mirror.mjs",
    ".github/workflows/deploy-candidate-preview.yml",
    "tests/release-shardvault-prep.test.mjs",
    "package.json",
    "package-lock.json"
  ],
  "companion-auth-bootstrap-ci": [
    "src/companion-auth/**",
    "src/devices/companion-mcp-oauth.js",
    "src/devices/companion-mcp-integration.js",
    "wrangler.companion-auth.jsonc",
    "wrangler.jsonc",
    "scripts/check-companion-auth-deploy.mjs",
    "scripts/check-companion-powershell-discovery.mjs",
    "scripts/check-companion-resource-stage.mjs",
    "scripts/verify-production-companion-mcp.mjs",
    "scripts/ci/companion-oauth-scope.mjs",
    "tests/companion-mcp-oauth.test.mjs",
    "scripts/prepare-companion-auth-release.mjs",
    "scripts/read-production-provenance.mjs",
    "package.json",
    "package-lock.json",
    "tests/companion-auth-bootstrap.test.mjs",
    "tests/companion-auth-consent-page.test.mjs",
    "tests/companion-auth-remember-consent.test.mjs",
    "tests/companion-auth-consent-scopes.test.mjs",
    "tests/companion-auth-github-owner.test.mjs",
    "tests/companion-auth-github-json.test.mjs",
    "tests/companion-auth-github-client-id.test.mjs",
    "tests/companion-auth-github-pkce.test.mjs",
    "tests/companion-auth-github-exchange.test.mjs",
    "tests/companion-auth-github-authorize.test.mjs",
    "tests/companion-auth-github-ready.test.mjs",
    "tests/companion-mcp-cloudflare-oauth.test.mjs",
    ".github/workflows/companion-auth-bootstrap-ci.yml"
  ]
};
// This exact regression is qualified in the Node 24 PR caller and full candidate CI.
// Keep the full PR OAuth scope, but do not start an independent main workflow for this fixture.
export const mainPrOnlyQualificationPaths = ["tests/companion-auth-bootstrap.test.mjs"];
export const mainAdditionalQualificationPaths = [
  "src/capabilities/owner-access-audit.js",
  "src/core/orchestrator/gen2-runtime.js",
  "tests/capability-inventory-gate.test.mjs"
];
export const mainSpecializedOrchestration = [".github/workflows/linux-main-specialized-ci.yml","scripts/ci/linux-contracts-plan.mjs"];

export function selectMainSpecialized(changed,{files=[],unknown=false,allowNoMatch=false}={}){
 if(!Array.isArray(changed)||changed.some(p=>typeof p!=='string')||!Array.isArray(files))throw Error('invalid main specialized inputs');
 const all=unknown||!changed.length||changed.some(p=>mainSpecializedOrchestration.includes(p));
 const active=Object.keys(mainSpecializedPaths).filter(n=>all||changed.some(p=>mainSpecializedPaths[n].some(g=>pathMatches(g,p))));
 const selected=active.length||allowNoMatch?active:Object.keys(mainSpecializedPaths);
 const tests=new Set(),syntax=new Set();
 let install=false,check=false,security=false,full=false,mediaBrowser=false;
 for(const n of selected){
  if(n==='companion-auth-bootstrap-ci')continue;
  const f=families.find(x=>x.name===n);
  if(!f)throw Error('missing specialized family '+n);
  for(const t of f.tests){
   if(t.includes('*')){
    const matches=files.filter(p=>pathMatches(t,p));
    if(!matches.length)throw Error('missing test glob '+t);
    for(const p of matches)tests.add(p);
   }else tests.add(t);
  }
  for(const p of f.syntax||[])syntax.add(p);
  install ||= !!f.install; check ||= !!f.check; security ||= !!f.security;
  full ||= !!f.full; mediaBrowser ||= !!f.mediaBrowser;
 }
 return {families:selected,tests:[...tests].sort(),syntax:[...syntax].sort(),install,check,security,full,mediaBrowser,oauth:selected.includes('companion-auth-bootstrap-ci')};
}


// Both former entrypoints are now routed from the same exact push diff.
// Preserve fail-closed behavior on unknown changes without running an
// unrelated credential-bearing lane on a known specialized-only change.
export function selectMainQualification(changed,{files=[],unknown=false}={}){
 const specialized=selectMainSpecialized(changed,{files,unknown,allowNoMatch:true});
 const authenticated=selectAuthenticatedProofs(changed,{unknown,allowNoMatch:true});
 const accessAuditChanged=!unknown&&Array.isArray(changed)&&changed.some(path=>mainAdditionalQualificationPaths.includes(path));
 if(accessAuditChanged){
  const family=families.find(row=>row.name==='gen2-44-observability-ci');
  if(!family)throw Error('missing additional main qualification family gen2-44-observability-ci');
  const tests=new Set([...specialized.tests,...family.tests,'tests/capability-inventory-gate.test.mjs']);
  const syntax=new Set([...specialized.syntax,...family.syntax,'src/capabilities/owner-access-audit.js','src/core/orchestrator/gen2-runtime.js']);
  return {
   ...specialized,
   families:[...specialized.families,'gen2-44-observability-ci'],
   tests:[...tests].sort(),
   syntax:[...syntax].sort(),
   install:true,
   check:true,
   full:true,
   npmAudit:true,
   ...authenticated,
  };
 }
 if(specialized.families.length||authenticated.resource||authenticated.provider)return {...specialized,...authenticated};
 return {...selectMainSpecialized(changed,{files,unknown:true}),...selectAuthenticatedProofs(changed,{unknown:true})};
}
