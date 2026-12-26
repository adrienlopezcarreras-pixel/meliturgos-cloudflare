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
