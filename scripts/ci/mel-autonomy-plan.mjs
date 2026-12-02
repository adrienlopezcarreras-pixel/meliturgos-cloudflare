// Consolidated, read-only qualification; no live mission or production operation.
export const suites = [
  {
    "name": "mentor-gpt6-fallback-ci",
    "paths": [
      "src/learning/mentor-engine.js",
      "src/learning/mentor-code-contract.js",
      "src/evolution/autonomy-bridge-preparer.js",
      "src/teachers/github-completion-reconciler.js",
      "src/dev/d1-dev-job-repository.js",
      "tests/mentor-candidate-safety.test.mjs",
      "tests/autonomy-bridge-preparer.test.mjs",
      "tests/fixtures/mentor/**",
      "package*.json",
      "src/learning/mentor-companion-provider.js",
      "tests/mentor-engine.test.mjs",
      "tests/mentor-companion-provider.test.mjs",
      "src/dev/runtime-api.js",
      "src/evolution/cloud-bridge-dispatch.js",
      "tests/max-mode-self-knowledge.test.mjs",
      "tests/cloud-first-autonomy.test.mjs",
      "tests/integration/dev-runtime-api.test.mjs",
      ".github/workflows/mentor-gpt6-fallback-ci.yml"
    ],
    "tests": [
      "tests/mentor-engine.test.mjs",
      "tests/mentor-companion-provider.test.mjs",
      "tests/mentor-candidate-safety.test.mjs",
      "tests/autonomy-bridge-preparer.test.mjs",
      "tests/max-mode-self-knowledge.test.mjs",
      "tests/cloud-first-autonomy.test.mjs",
      "tests/integration/dev-runtime-api.test.mjs"
    ],
    "syntax": [
      "src/learning/mentor-engine.js",
      "src/learning/mentor-companion-provider.js",
      "tests/mentor-engine.test.mjs",
      "tests/mentor-companion-provider.test.mjs",
      "src/dev/runtime-api.js",
      "src/evolution/cloud-bridge-dispatch.js",
      "tests/max-mode-self-knowledge.test.mjs"
    ],
    "full": false,
    "check": false,
    "security": false
  },
  {
    "name": "evolution-ledger-ci",
    "paths": [
      "src/evolution/evolution-ledger.js",
      "src/capabilities/evolution-ledger-capabilities.js",
      "src/core/orchestrator/gen2-runtime.js",
      "src/dev/d1-dev-job-repository.js",
      "tests/gen2/evolution-ledger.test.mjs",
      ".github/workflows/evolution-ledger-ci.yml"
    ],
    "tests": [
      "tests/gen2/evolution-ledger.test.mjs"
    ],
    "syntax": [
      "src/evolution/evolution-ledger.js",
      "src/capabilities/evolution-ledger-capabilities.js",
      "src/core/orchestrator/gen2-runtime.js",
      "src/dev/d1-dev-job-repository.js"
    ],
    "full": true,
    "check": true,
    "security": true
  },
  {
    "name": "mel-core-durable-work-ci",
    "paths": [
      "src/api/native-chat.js",
      "src/work/mel-general-kickoff.js",
      "src/work/work-dag.js",
      "tests/work-dag-resume.test.mjs",
      "src/work/d1-work-run-lease.js",
      "src/capabilities/work-capabilities.js",
      "tests/work-augmentio-goal-context.test.mjs",
      "src/capabilities/open-loop-capabilities.js",
      "src/conversations/open-loop-service.js",
      "tests/conversations/open-loop-capabilities.test.mjs",
      "tests/conversations/open-loop-service.test.mjs",
      "tests/conversations/work-open-loop-integration.test.mjs",
      "src/index.js",
      "src/portability/periodic-companion-receipt-store.js",
      "src/portability/atomic-dispatch.mjs",
      "src/portability/companion-sovereignty-executor.js",
      "tests/gen2/periodic-atomic-dispatch*.test.mjs",
      "src/pages/full-interface-v2.js",
      "tests/mel-general-durable-work.test.mjs",
      "tests/d1-work-run-lease.test.mjs",
      "src/work/d1-work-dag-store.js",
      "tests/d1-work-dag-leased-checkpoints.test.mjs",
      ".github/workflows/mel-core-durable-work-ci.yml"
    ],
    "tests": [
      "tests/gen2/periodic-atomic-dispatch-d1.test.mjs",
      "tests/gen2/periodic-atomic-dispatch.test.mjs",
      "tests/conversations/open-loop-capabilities.test.mjs",
      "tests/conversations/open-loop-service.test.mjs",
      "tests/conversations/work-open-loop-integration.test.mjs",
      "tests/work-augmentio-goal-context.test.mjs",
      "tests/mel-general-durable-work.test.mjs",
      "tests/d1-work-dag-leased-checkpoints.test.mjs",
      "tests/d1-work-run-lease.test.mjs",
      "tests/mel-work-kickoff.test.mjs",
      "tests/work-dag-resume.test.mjs"
    ],
    "syntax": [],
    "full": true,
    "check": true,
    "security": false
  },
  {
    "name": "max-cloud-readiness-ci",
    "paths": [
      "src/evolution/**",
      "src/dev/d1-dev-job-repository.js",
      "src/learning/mentor-engine.js",
      "tests/max-*.test.mjs",
      "tests/autonomy-supervisor-revision-priority.test.mjs",
      "tests/mentor-engine.test.mjs",
      ".github/workflows/max-cloud-readiness-ci.yml"
    ],
    "tests": [
      "tests/max-queued-atomic-first-pass.test.mjs",
      "tests/max-passive-queue-single-flight.test.mjs",
      "tests/max-quick-win-priority.test.mjs",
      "tests/max-passive-roadmap-collapse-ui.test.mjs",
      "tests/max-release-handoff-diagnostics.test.mjs",
      "tests/max-provider-exhaustion-rotation.test.mjs",
      "tests/mentor-engine.test.mjs",
      "tests/autonomy-supervisor-revision-priority.test.mjs",
      "tests/max-mentor-cas-conflict.test.mjs",
      "tests/mentor-attempt-history.test.mjs",
      "tests/bridge-attempt-killed.test.mjs",
      "tests/autonomy-repair-required-contract.test.mjs",
      "tests/autonomy-runtime.test.mjs",
      "tests/autonomy-runtime-epoch.test.mjs",
      "tests/autonomy-verification-wait.test.mjs",
      "tests/gen2/prepared-mel-audit-02-contract.test.mjs"
    ],
    "syntax": [
      "src/evolution/autonomy-runtime-core.js",
      "src/evolution/autonomy-supervisor.js",
      "src/evolution/autonomy-activity.js",
      "src/evolution/provider-exhaustion-rotation.js",
      "src/dev/d1-dev-job-repository.js"
    ],
    "full": false,
    "check": false,
    "security": false
  }
];
export const sharedPaths = [
  ".github/workflows/mel-autonomy-contracts-ci.yml",
  "scripts/ci/mel-autonomy-plan.mjs",
  "tests/ci-mel-autonomy-plan.test.mjs",
  "package.json",
  "package-lock.json",
  "scripts/runtime-security-gate.mjs",
  "scripts/check-syntax.mjs",
  "scripts/run-tests.mjs"
];
export function pathMatches(pattern,path) {
 const re=pattern.split(/(\*\*|\*)/).map(x=>x==='**'?'.*':x==='*'?'[^/]*':x.replace(/[|\\{}()[\]^$+?.]/g,'\\$&')).join('');
 return new RegExp('^'+re+'$').test(path);
}
export function selectPlan(changed,{manual=false}={}) {
 if(!Array.isArray(changed)||changed.some(p=>typeof p!=='string'))throw new TypeError('invalid paths');
 const all=manual||!changed.length||changed.some(p=>sharedPaths.includes(p));
 const matched=suites.filter(s=>all||changed.some(p=>[...s.paths,...s.tests,...s.syntax].some(g=>pathMatches(g,p))));
 const active=matched.length?matched:suites;
 return {
  suites:active.map(s=>s.name),
  tests:[...new Set(active.flatMap(s=>s.tests))].sort(),
  syntax:[...new Set(active.flatMap(s=>s.syntax))].sort(),
  security:active.some(s=>s.security),
  check:manual||active.some(s=>s.check),
  full:manual||active.some(s=>s.full)
 };
}
