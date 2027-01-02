import { cp, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'acorn';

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


// Exact predeploy restore suite, its runtime dependencies and the runner
// read as text by that suite. No release tool or production backup is run.
export async function copyBackupProofMissionSources(repo){
  const files=[
    'release-tools/predeploy-backup-refresh/d1-export.mjs',
    'release-tools/predeploy-backup-refresh/d1-restore-proof.mjs',
    'release-tools/predeploy-backup-refresh/runner.mjs',
    'src/backup/backup-service.js','src/backup/encrypted-backup-storage.js',
    'src/backup/r2-byte-backup.js','src/backup/restore-service.js',
    'src/backup/system-backup-runtime.js','src/core/config.js','src/core/contracts.js',
    'src/persistence/migrations.js','src/resilience/cold-standby-object-adapter.js',
    'src/resilience/recovery-bundle.js',
    'src/roadmap/evolution-inbox.js','src/roadmap/evolution-storage.js',
    'tests/helpers/sqlite-d1.mjs','tests/predeploy-d1-restore-proof.test.mjs',
  ];
  for(const file of files){
    const target=path.join(repo,file);
    await mkdir(path.dirname(target),{recursive:true});
    await cp(new URL('../../'+file,import.meta.url),target);
  }
}


// Exact deep-audit suite and runtime dependencies. The regression invokes
// the real registrations and durable stress store against disposable SQLite.
export async function copyDeepAuditMissionSources(repo){
  const files=[
    'src/capabilities/capability-audit-capability.js','src/capabilities/self-audit-capability.js',
    'src/diagnostics/capability-truth-audit.js','src/diagnostics/persistent-capability-stress.js',
    'src/diagnostics/isolated-contract-samples.js','src/memory/portable-export.js',
    'tests/helpers/sqlite-d1.mjs','tests/self-audit-deep.test.mjs',
  ];
  for(const file of files){
    const target=path.join(repo,file);
    await mkdir(path.dirname(target),{recursive:true});
    await cp(new URL('../../'+file,import.meta.url),target);
  }
}

// Follow only static local module dependencies of the actual acceptance
// suite. Include its literal dynamic import as a separate root. This keeps
// the fixture coupled to the real module graph rather than retired modules.
export async function copyManifestReadinessMissionSources(repo){
  await copyStaticMissionSources(repo,['src/roadmap/manifest-01-acceptance.js','tests/autonomy-readiness.test.mjs']);
}

// Include the literal dynamic imports of the unmodified domain audit suite.
export async function copyDomainAuditMissionSources(repo){
  await copyStaticMissionSources(repo,['src/diagnostics/domain-audit.js','tests/domain-audit.test.mjs',
    'src/evaluation/capability-watch.js','tests/helpers/sqlite-d1.mjs']);
}
async function copyStaticMissionSources(repo,roots){
  const root=fileURLToPath(new URL('../../',import.meta.url));
  const queue=[...roots];
  const seen=new Set();
  while(queue.length){
    const file=queue.shift();
    if(seen.has(file))continue;
    if(path.isAbsolute(file)||file==='..'||file.startsWith('..'+path.sep)||seen.size>=200)
      throw Error('MAX3_MISSION_FIXTURE_GRAPH_OUT_OF_BOUNDS');
    seen.add(file);
    const source=path.join(root,file);
    const ast=parse(await readFile(source,'utf8'),{ecmaVersion:'latest',sourceType:'module'});
    for(const node of ast.body){
      const spec=node.source?.value;
      if(typeof spec==='string'&&spec.startsWith('.'))
        queue.push(path.normalize(path.join(path.dirname(file),spec)));
    }
    const target=path.join(repo,file);
    await mkdir(path.dirname(target),{recursive:true});
    await cp(source,target);
  }
}
