export { MODULE_PIPELINE, MODULE_STATES, transition } from '../core/lifecycle/extension.js';
import { port } from '../core/contracts.js';

/**
 * Development policy:
 * Independent authorization remains unavailable until its evidence is qualified.
 * Reuse existing components and collect a test plan before generation.
 *
 * Stage persistence and idempotent resumption still require implementation.
 */
export const MODULE_DEVELOPMENT_POLICY = Object.freeze({
  first_stage: 'INDEPENDENT_DEVELOPMENT_AUTHORIZATION',
  authorization_available: false,
  read_only_inspection_adapter_required: true,
  code_generation_requires_authorization: true,
  reuse_existing_components_first: true,
  evidence_and_test_plan_required: true
});

export function authorizeModuleDevelopment() {
  throw Object.assign(new Error('INDEPENDENT_DEVELOPMENT_AUTHORIZATION_REQUIRED'), {
    code: 'INDEPENDENT_DEVELOPMENT_AUTHORIZATION_REQUIRED',
    status: 409,
  });
}

export const methods = ['need','spec','manifest','generate','validate','test','sandbox','securityReview','candidate','activate','monitor','rollback'];
export const createModuleLab = adapters => port('module-lab',methods,adapters);

export { runModuleLabPipeline, inspectModuleLabRequest } from './module-development-pipeline.js';

// Separate trusted isolated composition; the legacy pipeline remains closed.
export { reserveModuleLabAdmission } from './module-lab-admission-reservation.js';
export { generateReservedModuleLabCandidate, createModuleLabIsolatedGenerator } from './module-lab-isolated-generation.js';

// Independent candidate evidence is read-only and never grants release authority.
export { verifyModuleLabCandidateEvidence } from './module-lab-candidate-evidence.js';

// Verification of completed exact owner releases; no registry mutation.
export { verifyModuleLabReleaseEvidence } from './module-lab-release-evidence.js';

// Inert isolated receipt; never the production skill registry.
export { registerModuleLabInertReceipt } from './module-lab-registry-admission.js';

// Manifest derived only from reviewed, signed candidate bytes.
export { verifyModuleLabRegistryManifest } from './module-lab-registry-manifest.js';

// Private, explicitly enabled candidate-only production registry composition.
export { registerModuleLabProductionCandidate } from './module-lab-production-registry.js';

// Separate, private owner-authorized registry activation; no public binding.
export { inspectModuleLabActivationContext, activateModuleLabProductionCandidate } from './module-lab-activation.js';
