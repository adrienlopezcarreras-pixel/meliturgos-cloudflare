import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MemorySkillRegistryStore,
  SkillRegistry,
} from '../../src/evolution/skill-registry.js';
import { SkillRegistryEvidenceBridge, inspectHistoricalModuleCandidate } from '../../src/evolution/skill-registry-evidence-bridge.js';

function candidatePipeline() {
  return {
    ok: true,
    status: 'CANDIDATE',
    module_id: 'fixture.module',
    candidate_ref: 'candidate/fixture-module',
    activation_allowed: false,
    release_gate_required: true,
    stages: [
      'AI_STATE_OF_PLAY',
      'INSPECTION',
      'PLAN_GATE',
      'SPEC',
      'GENERATE',
      'VALIDATE',
      'TEST',
      'SANDBOX',
      'SECURITY_REVIEW',
    ].map(stage => ({ stage, status: 'PASS' })),
  };
}

const releaseEvidence = {
  approved: true,
  approval_id: 'release-1',
  tests_passed: true,
  sandbox_passed: true,
  security_passed: true,
  artifact_digest: 'sha256:' + 'a'.repeat(64),
  source_sha: 'b'.repeat(40),
};

function activeAdapter() {
  return {
    plan_id: 'plan-1',
    finetune_id: 'ft-1',
    dataset_digest: 'fnv1a-12345678',
    approval: { approved: true, approval_id: 'adapter-release' },
    adapter: {
      id: 'adapter-1',
      digest: 'sha256:' + 'c'.repeat(64),
      finetune_id: 'ft-1',
    },
    benchmark: {
      baseline: { overall: 0.70 },
      candidate: { overall: 0.82 },
      decision: { promote: true, reason: 'measured gain' },
    },
  };
}

test('direct Module Lab bridge refuses even complete historic reports without touching registry or store', async () => {
  const store = new MemorySkillRegistryStore();
  const registry = new SkillRegistry({store});
  const bridge = new SkillRegistryEvidenceBridge(registry);
  const input = {skillId:'skill.fixture',name:'Fixture',version:'candidate-1',capabilities:['fixture.run'],
    pipeline:candidatePipeline(),persist:true};
  await assert.rejects(bridge.registerModuleCandidate(input),{code:'MODULE_LAB_INDEPENDENT_PROOF_REQUIRED'});
  assert.equal(registry.list().length,0);
  assert.equal(await store.load(),null);
  // A prior historical candidate may exist, but caller evidence cannot verify or activate it.
  registry.register({skillId:'skill.fixture',name:'Fixture',version:'candidate-1',capabilities:['fixture.run'],
    state:'candidate',metadata:{source:'module-lab'}});
  const before=registry.exportSnapshot();
  for(const activate of [true,false]) {
    await assert.rejects(bridge.verifyModuleRelease({skillId:'skill.fixture',candidateVersion:'candidate-1',
      verifiedVersion:'1',releaseEvidence,activate,persist:true}),{code:'MODULE_LAB_INDEPENDENT_PROOF_REQUIRED'});
  }
  assert.deepEqual(registry.exportSnapshot(),before);
  assert.equal(await store.load(),null);
  assert.throws(()=>registry.resolve('skill.fixture'),/SKILL_REGISTRY_NO_ACTIVE_VERSION/);
});

test('LearningEngine adapter can enter the registry only with real activation evidence', async () => {
  const registry = new SkillRegistry();
  const bridge = new SkillRegistryEvidenceBridge(registry);

  await assert.rejects(
    () => bridge.registerLearningAdapter({
      skillId: 'skill.learned-model',
      name: 'Learned model',
      version: 'adapter-1',
      capabilities: ['model.inference'],
      activeAdapter: {
        ...activeAdapter(),
        approval: { approved: false },
      },
    }),
    /SKILL_BRIDGE_ADAPTER_APPROVAL_REQUIRED/,
  );

  const result = await bridge.registerLearningAdapter({
    skillId: 'skill.learned-model',
    name: 'Learned model',
    version: 'adapter-1',
    capabilities: ['model.inference'],
    activeAdapter: activeAdapter(),
  });

  assert.equal(result.record.state, 'verified');
  assert.equal(result.activation.active, 'adapter-1');
  assert.equal(result.record.metadata.adapter_id, 'adapter-1');
  assert.ok(result.record.evidence.some(row => row.id === 'learning-engine:benchmark' && row.status === 'pass'));
});

test('syncLearningEngine is truthful when there is no active adapter', async () => {
  const registry = new SkillRegistry();
  const bridge = new SkillRegistryEvidenceBridge(registry);

  const result = await bridge.syncLearningEngine({
    learningEngine: { activeAdapter: async () => null },
    skillId: 'skill.none',
    name: 'No adapter',
    version: 'none',
    capabilities: ['model.inference'],
  });

  assert.deepEqual(result, { synced: false, reason: 'NO_ACTIVE_ADAPTER' });
  assert.equal(registry.list().length, 0);
});

test('bridge can persist the verified registry through its configured store', async () => {
  const store = new MemorySkillRegistryStore();
  const registry = new SkillRegistry({ store });
  const bridge = new SkillRegistryEvidenceBridge(registry);

  await bridge.registerLearningAdapter({
    skillId: 'skill.persisted',
    name: 'Persisted learned skill',
    version: 'adapter-1',
    capabilities: ['model.inference'],
    activeAdapter: activeAdapter(),
    persist: true,
  });

  const restored = await SkillRegistry.restore(store);
  assert.equal(restored.resolve('skill.persisted').version, 'adapter-1');
});

test('GEN2-16 contradictory, repeated or out-of-order stages are refused before registration',async()=>{
 for(const change of [
   stages=>stages.reverse(),
   stages=>stages.push({stage:'TEST',status:'FAIL'}),
   stages=>stages.push({stage:'TEST',status:'PASS'}),
   stages=>stages.push({stage:'EXTRA',status:'PASS'}),
   stages=>{stages[0].stage=['AI_STATE_OF_PLAY'];},
   stages=>{stages[3].status=['PASS'];}
 ]){
   const pipeline=candidatePipeline();
   change(pipeline.stages);
   assert.throws(()=>inspectHistoricalModuleCandidate(pipeline),/SKILL_BRIDGE_MODULE_STAGE/);
 }
});

test('historical stage summary stays a read-only shape inspection, never proof', async()=>{
  const result=inspectHistoricalModuleCandidate(candidatePipeline());
  assert.equal(result.pipeline_evidence,'summary');
  assert.equal(result.status,'HISTORICAL_REPORT_SHAPE_ONLY');
  assert.equal(result.registry_write_allowed,false);
  assert.equal(result.activation_allowed,false);
});
