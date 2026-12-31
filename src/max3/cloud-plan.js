import { flattenRoadmap, isClosedRoadmapStatus } from '../roadmap/master-roadmap.js';
import { auditContractForTask } from './audit-edit-contracts.js';

// Tests are baseline probes even when a prerequisite is open. Never propose
// an implementation for a dependent task until its prerequisites are closed.
export function cloudPlan(rows = flattenRoadmap()) {
  const closed = new Set(rows.filter(r => isClosedRoadmapStatus(r.status)).map(r => r.id));
  return rows.filter(r => r.mode === 'IMPLEMENT' && !r.proof_recipe_only &&
    ['IN_PROGRESS','PARTIAL','PLANNED'].includes(r.status) && r.contract_revision &&
    /^MEL-[A-Z0-9-]+$/.test(r.id) && r.test_paths?.length &&
    r.test_paths.every(p => /^tests\/(?:[a-z0-9_-]+\/)*[a-z0-9_.-]+\.test\.mjs$/i.test(p)))
    .map(r => ({id:r.id, tests:r.test_paths, revision:r.contract_revision,
      edit:r.depends_on?.every(d => closed.has(d)) && r.code_paths?.length ?
        auditContractForTask({roadmapId:r.id,files:[...r.code_paths,...r.test_paths],tests:r.test_paths}) : null}));
}
