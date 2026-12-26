import { cp, mkdir } from 'node:fs/promises';
import path from 'node:path';

// Exact project sources and transitive imports for the two roadmap suites.
// The real production UI entry is read as text by the existing tests, not run.
const files=[
  'src/diagnostics/architecture-audit-store.js','tests/architecture-audit.test.mjs',
  'tests/ui-production-audit.test.mjs','tests/helpers/sqlite-d1.mjs',
  'scripts/workers-ai-catalog-diff.mjs','.github/workflows/architecture-audit.yml',
  'src/professor-live-learning-entry.js','src/diagnostics/domain-audit.js',
  'src/security/github-actions-oidc.js','scripts/architecture-audit.mjs',
  'scripts/ui-production-audit.mjs','src/models/ModelRegistry.js',
  'src/models/workers-ai-retirements.js','src/api/native-companion-fallback.js',
  'scripts/ui-browser-checks.mjs','src/core/contracts.js',
  'src/portability/companion-sovereignty-executor.js','src/portability/companion-local-ai-adapter.js',
  'src/portability/atomic-dispatch.mjs','src/portability/local-sovereignty-actions.js',
  'src/devices/companion-compute-admission.js',
];
export async function copyArchitectureMissionSources(repo){
  for(const file of files){
    const target=path.join(repo,file);
    await mkdir(path.dirname(target),{recursive:true});
    await cp(new URL('../../'+file,import.meta.url),target);
  }
}

// Both development and catalog contracts execute the exact existing suites.
// All provider invocations in those suites use their own test fixtures.
const developmentFiles=[
  'src/diagnostics/development-audit.js','tests/development-audit.test.mjs',
  'tests/workers-ai-catalog-proposals.test.mjs','scripts/workers-ai-catalog-diff.mjs',
  'src/evolution/autonomy-metrics.js','src/models/ModelRegistry.js',
  'src/augmentio/default-pool.js','src/augmentio/zero-euro-governor.js',
  'src/models/workers-ai-retirements.js','src/core/contracts.js',
  'src/augmentio/zero-cost-proof-store.js','src/augmentio/inference-policy.js',
  'src/augmentio/provider-pool.js','src/augmentio/workers-ai-adapter.js',
  'src/augmentio/workers-ai-zero-cost-proof.js','src/augmentio/http-chat-adapter.js',
  'src/media/browser-run-zero-cost-proof.js','src/platform/github-action-relay.js',
  'src/models/visible-output.js','src/augmentio/provider-adapter.js',
  'src/core/fetch-without-redirect.js','tests/helpers/sqlite-d1.mjs',
];
export async function copyDevelopmentMissionSources(repo){
  for(const file of developmentFiles){
    const target=path.join(repo,file);
    await mkdir(path.dirname(target),{recursive:true});
    await cp(new URL('../../'+file,import.meta.url),target);
  }
}

export async function copyLifeMissionSources(repo){
  for(const file of ['src/continuity/life-contingency.js','src/continuity/contingency-plan.js','tests/life-contingency.test.mjs']){
    const target=path.join(repo,file);
    await mkdir(path.dirname(target),{recursive:true});
    await cp(new URL('../../'+file,import.meta.url),target);
  }
}
