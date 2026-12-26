import { assertModuleLabArtifacts } from '../modules/module-lab-artifacts.js';

function required(value, code) {
  const normalized = String(value ?? '').trim();
  if (!normalized) throw new Error(code);
  return normalized;
}

function capabilities(values) {
  if (!Array.isArray(values) || values.length === 0) throw new Error('SKILL_BRIDGE_CAPABILITIES_REQUIRED');
  const normalized = [...new Set(values.map(value => required(value, 'SKILL_BRIDGE_CAPABILITY_INVALID')))];
  normalized.sort();
  return normalized;
}

// Historical candidates contain an ordered stage summary. When a full
// report is provided, check it before reducing it to non-sensitive metadata.
// This consistency check never authorizes activation or replaces release proof.
function consistentModuleEvidence(pipeline) {
  const e = pipeline.evidence;
  const council = e?.council;
  if (council?.status !== 'COMPLETE' || council.degraded === true ||
      council.phase !== 'STATE_OF_PLAY_BEFORE_DEVELOPMENT' ||
      typeof pipeline.goal !== 'string' || !pipeline.goal.trim() || council.goal !== pipeline.goal ||
      council.all_required_roles_satisfied !== true || council.synthesis?.status !== 'COMPLETE' ||
      typeof council.synthesis.text !== 'string' || !council.synthesis.text.trim() ||
      !Array.isArray(council.providers_succeeded) || !Array.isArray(council.responses)) return false;
  const providers = new Set(council.responses.map(r => r?.answer?.provider_id)
    .filter(id => typeof id === 'string' && id.trim()));
  if (providers.size < 2 || providers.size !== council.providers_succeeded.length ||
      ![...providers].every(id => council.providers_succeeded.includes(id))) return false;
  try {
    assertModuleLabArtifacts(e, { moduleId: pipeline.module_id, candidateRef: pipeline.candidate_ref });
    return true;
  } catch {
    return false;
  }
}

function assertModuleCandidatePipeline(pipeline) {
  if (!pipeline || pipeline.ok !== true || pipeline.status !== 'CANDIDATE') {
    throw new Error('SKILL_BRIDGE_MODULE_CANDIDATE_REQUIRED');
  }
  if (pipeline.activation_allowed !== false || pipeline.release_gate_required !== true) {
    throw new Error('SKILL_BRIDGE_MODULE_RELEASE_GATE_REQUIRED');
  }
  const requiredStages = [
    'AI_STATE_OF_PLAY',
    'INSPECTION',
    'PLAN_GATE',
    'SPEC',
    'GENERATE',
    'VALIDATE',
    'TEST',
    'SANDBOX',
    'SECURITY_REVIEW',
  ];
  const stages = pipeline.stages;
  if (!Array.isArray(stages)) throw new Error('SKILL_BRIDGE_MODULE_STAGE_SEQUENCE_REQUIRED');
  for (const [i,expected] of requiredStages.entries()) {
    const row = stages[i];
    if (typeof row?.stage !== 'string' || row.stage.toUpperCase() !== expected ||
        typeof row.status !== 'string' || row.status.toUpperCase() !== 'PASS') {
      throw new Error(`SKILL_BRIDGE_MODULE_STAGE_MISSING:${expected}`);
    }
  }
  if (stages.length !== requiredStages.length) throw new Error('SKILL_BRIDGE_MODULE_STAGE_SEQUENCE_INVALID');
  if (typeof pipeline.module_id !== 'string' || !pipeline.module_id.trim()) throw new Error('SKILL_BRIDGE_MODULE_ID_REQUIRED');
  if (typeof pipeline.candidate_ref !== 'string' || !pipeline.candidate_ref.trim()) throw new Error('SKILL_BRIDGE_CANDIDATE_REF_REQUIRED');
  if (Object.hasOwn(pipeline, 'evidence') && !consistentModuleEvidence(pipeline)) {
    throw new Error('SKILL_BRIDGE_MODULE_EVIDENCE_INVALID');
  }
  return pipeline;
}

// Historical shape checks remain useful for diagnosis, never for admission.
export function inspectHistoricalModuleCandidate(pipeline) {
  const checked = assertModuleCandidatePipeline(pipeline);
  return Object.freeze({
    status: 'HISTORICAL_REPORT_SHAPE_ONLY',
    module_id: checked.module_id,
    candidate_ref: checked.candidate_ref,
    pipeline_evidence: Object.hasOwn(checked, 'evidence') ? 'checked' : 'summary',
    registry_write_allowed: false,
    activation_allowed: false,
  });
}

function refuseModuleLab() {
  const code = 'MODULE_LAB_INDEPENDENT_PROOF_REQUIRED';
  throw Object.assign(new Error(code), { code, status: 409 });
}

function assertActiveLearningAdapter(active) {
  if (!active || typeof active !== 'object' || Array.isArray(active)) {
    throw new Error('SKILL_BRIDGE_ACTIVE_ADAPTER_REQUIRED');
  }
  if (active?.approval?.approved !== true) throw new Error('SKILL_BRIDGE_ADAPTER_APPROVAL_REQUIRED');
  if (active?.benchmark?.decision?.promote !== true) throw new Error('SKILL_BRIDGE_ADAPTER_BENCHMARK_REQUIRED');
  required(active?.adapter?.id, 'SKILL_BRIDGE_ADAPTER_ID_REQUIRED');
  required(active?.adapter?.digest, 'SKILL_BRIDGE_ADAPTER_DIGEST_REQUIRED');
  required(active?.dataset_digest, 'SKILL_BRIDGE_ADAPTER_DATASET_REQUIRED');
  return active;
}

async function maybePersist(registry, persist) {
  if (!persist) return false;
  if (typeof registry?.persist !== 'function') throw new Error('SKILL_BRIDGE_REGISTRY_PERSIST_REQUIRED');
  await registry.persist();
  return true;
}

/**
 * Evidence-only bridge into the immutable SkillRegistry.
 *
 * LearningEngine integration remains independent. Module Lab entrypoints
 * are closed until separately qualified admission is integrated.
 */
export class SkillRegistryEvidenceBridge {
  constructor(registry) {
    if (!registry || typeof registry.register !== 'function' || typeof registry.activate !== 'function') {
      throw new Error('SKILL_BRIDGE_REGISTRY_REQUIRED');
    }
    this.registry = registry;
  }

  // Legacy direct callers cannot bypass the independent proof gate through
  // this in-process bridge. Historic snapshots are still readable unchanged.
  async registerModuleCandidate() {
    refuseModuleLab();
  }

  async verifyModuleRelease() {
    refuseModuleLab();
  }

  async registerLearningAdapter({
    skillId,
    name,
    version,
    capabilities: skillCapabilities,
    activeAdapter,
    metadata = {},
    activate = true,
    persist = false,
  } = {}) {
    const active = assertActiveLearningAdapter(activeAdapter);
    const normalizedSkillId = required(skillId, 'SKILL_BRIDGE_SKILL_ID_REQUIRED');
    const normalizedVersion = required(version, 'SKILL_BRIDGE_VERSION_REQUIRED');

    const record = this.registry.register({
      skillId: normalizedSkillId,
      name: required(name, 'SKILL_BRIDGE_SKILL_NAME_REQUIRED'),
      version: normalizedVersion,
      capabilities: capabilities(skillCapabilities),
      state: 'verified',
      evidence: [
        {
          id: 'learning-engine:adapter-active',
          status: 'verified',
          adapter_id: String(active.adapter.id),
          adapter_digest: String(active.adapter.digest),
          finetune_id: String(active.finetune_id || active.adapter.finetune_id || ''),
          dataset_digest: String(active.dataset_digest),
          plan_id: String(active.plan_id || ''),
        },
        {
          id: 'learning-engine:benchmark',
          status: 'pass',
          reason: String(active.benchmark?.decision?.reason || ''),
          baseline: active.benchmark?.baseline ?? null,
          candidate: active.benchmark?.candidate ?? null,
        },
      ],
      metadata: {
        ...metadata,
        source: 'learning-engine',
        adapter_id: String(active.adapter.id),
        adapter_digest: String(active.adapter.digest),
        dataset_digest: String(active.dataset_digest),
      },
    });

    const activation = activate ? this.registry.activate(normalizedSkillId, normalizedVersion) : null;
    await maybePersist(this.registry, persist);
    return { record, activation };
  }

  async syncLearningEngine({
    learningEngine,
    skillId,
    name,
    version,
    capabilities: skillCapabilities,
    metadata = {},
    activate = true,
    persist = false,
  } = {}) {
    if (!learningEngine || typeof learningEngine.activeAdapter !== 'function') {
      throw new Error('SKILL_BRIDGE_LEARNING_ENGINE_REQUIRED');
    }
    const activeAdapter = await learningEngine.activeAdapter();
    if (!activeAdapter) return { synced: false, reason: 'NO_ACTIVE_ADAPTER' };
    const result = await this.registerLearningAdapter({
      skillId,
      name,
      version,
      capabilities: skillCapabilities,
      activeAdapter,
      metadata,
      activate,
      persist,
    });
    return { synced: true, ...result };
  }
}
