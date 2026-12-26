import test from 'node:test';
import assert from 'node:assert/strict';
import { proposeModuleDraft, proposePluginDraft, enterModuleLabForGap } from '../src/capabilities/module-proposal-capability.js';
import { createGen2Runtime } from '../src/core/orchestrator/gen2-runtime.js';
import { createModuleLab } from '../src/modules/module-lab.js';

const councilReport = {
  status: 'COMPLETE',
  phase: 'STATE_OF_PLAY_BEFORE_DEVELOPMENT',
  development_allowed: false,
  responses: [
    { member: 'zero-a', answer: 'reuse first, then bounded need' },
    { member: 'zero-b', answer: 'keep code generation behind Teacher' },
  ],
};

test('module proposal drafts a valid non-activating manifest only for a real gap', () => {
  const result = proposeModuleDraft({
    goal: 'analyser automatiquement un format stellaire totalement nouveau',
    capabilities: [],
  });
  assert.equal(result.decision, 'PROPOSE_MODULE');
  assert.equal(result.proposal_only, true);
  assert.equal(result.activation_allowed, false);
  assert.ok(result.manifest.id.startsWith('mel-'));
  assert.equal(result.manifest.version, '0.1.0');
  assert.equal(result.manifest.author, 'MEL');
  assert.equal(Array.isArray(result.acceptance_tests), true);
  assert.match(result.next_action, /evolution\.preflight/);
});

test('module proposal refuses to duplicate an available matching capability', () => {
  const result = proposeModuleDraft({
    goal: 'recherche web',
    capabilities: [{ id: 'web.research', name: 'Recherche web', category: 'web', description: 'research search web', health: 'HEALTHY', enabled: true }],
    threshold: 1,
  });
  assert.equal(result.decision, 'REUSE_EXISTING');
  assert.equal(result.manifest, null);
  assert.equal(result.activation_allowed, false);
});

test('module proposal raises risk for mutating or sensitive goals without granting permissions', () => {
  const result = proposeModuleDraft({ goal: 'modifier un fichier puis déployer en production', capabilities: [] });
  assert.equal(result.manifest.risk, 'HIGH');
  assert.deepEqual(result.manifest.permissions, []);
  assert.deepEqual(result.manifest.secrets_required, []);
  assert.equal(result.activation_allowed, false);
});

test('real capability gap enters only the non-generative need stage, without inherited Council authority', async () => {
  const calls = [];
  const moduleLab = createModuleLab({
    async need(input, context) {
      calls.push({ input, context });
      return { status: 'NEED_CAPTURED', module_id: input.manifest.id };
    },
  });

  const result = await enterModuleLabForGap({
    goal: 'analyser automatiquement un format stellaire totalement nouveau',
    capabilities: [],
    councilReport,
    moduleLab,
    context: { owner: 'mel-autonomy', requestId: 'mel-evol-02-test' },
  });

  assert.equal(result.decision, 'MODULE_LAB_NEED');
  assert.equal(result.module_lab_entered, true);
  assert.equal(result.module_lab_stage, 'need');
  assert.equal(result.module_lab_need.status, 'NEED_CAPTURED');
  assert.deepEqual(result.development_gate,{authorized:false,code:'INDEPENDENT_DEVELOPMENT_AUTHORIZATION_REQUIRED'});
  assert.equal(result.council_gate,undefined);
  assert.equal(result.code_generation_allowed, false);
  assert.equal(result.activation_allowed, false);
  assert.equal(result.teacher_required, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input.gap.classification, 'POSSIBLE_GAP');
  assert.equal(calls[0].input.proposal_only, true);
  assert.equal(calls[0].input.activation_allowed, false);
});

test('gap to Module Lab bridge rejects invalid need receipts even without Council', async () => {
  let calls = 0;
  const moduleLab = createModuleLab({ need: async () => { calls += 1; return { status: 'UNEXPECTED' }; } });
  await assert.rejects(
    () => enterModuleLabForGap({
      goal: 'analyser automatiquement un format stellaire totalement nouveau',
      capabilities: [],
      councilReport: null,
      moduleLab,
    }),
    error => error?.code === 'MODULE_LAB_NEED_EVIDENCE_INVALID',
  );
  assert.equal(calls, 1);
});

test('existing healthy capability never enters Module Lab', async () => {
  let calls = 0;
  const moduleLab = createModuleLab({ need: async () => { calls += 1; return { status: 'UNEXPECTED' }; } });
  const result = await enterModuleLabForGap({
    goal: 'recherche web',
    capabilities: [{ id: 'web.research', name: 'Recherche web', category: 'web', description: 'research search web', health: 'HEALTHY', enabled: true }],
    threshold: 1,
    councilReport: null,
    moduleLab,
  });
  assert.equal(result.decision, 'REUSE_EXISTING');
  assert.equal(result.module_lab_entered, false);
  assert.equal(result.module_lab_stage, null);
  assert.equal(result.code_generation_allowed, false);
  assert.equal(calls, 0);
});

test('real gap fails closed when Module Lab need adapter is unavailable', async () => {
  await assert.rejects(
    () => enterModuleLabForGap({
      goal: 'analyser automatiquement un format stellaire totalement nouveau',
      capabilities: [],
      councilReport,
      moduleLab: null,
    }),
    error => error?.code === 'MODULE_LAB_NEED_ADAPTER_REQUIRED',
  );
});

test('Gen2 runtime exposes evolution.module.propose as low risk', () => {
  const runtime = createGen2Runtime({ env: { MEL_GITHUB_FETCH: async () => new Response('{}', { status: 500 }) } });
  const row = runtime.bus.list().find(item => item.id === 'evolution.module.propose');
  assert.ok(row);
  assert.equal(row.risk, 'LOW');
  assert.equal(row.enabled, true);
});


test('plugin proposal reuses the same gap detector and creates a non-activating valid plugin manifest', () => {
  const result = proposePluginDraft({ goal: 'nouveau connecteur culturel externe', capabilities: [] });
  assert.equal(result.decision, 'PROPOSE_PLUGIN');
  assert.equal(result.extension_kind, 'plugin');
  assert.equal(result.activation_allowed, false);
  assert.match(result.manifest.entrypoint, /^src\/plugins\/generated\//);
  assert.equal(result.manifest.healthcheck, 'generated-provider-health');
});

test('Gen2 runtime exposes evolution.plugin.propose without duplicating module proposal', () => {
  const runtime = createGen2Runtime({ env: {} });
  const ids = runtime.bus.list().map(row => row.id);
  assert.equal(ids.filter(id => id === 'evolution.module.propose').length, 1);
  assert.equal(ids.filter(id => id === 'evolution.plugin.propose').length, 1);
});


test('a legacy approved report or unsafe need result never authorizes generation',async()=>{
 const goal='nouveau format de spectrométrie stellaire';
 for (const unsafe of [{authorized:true},{activation_allowed:true},{code_generation_allowed:true},{proposal_only:false},{manifest_id:'different-module'}]){
  const moduleLab={need:async input=>({status:'NEED_READY',manifest_id:input.manifest.id,...unsafe}),generate:()=>assert.fail('generation forbidden')};
  await assert.rejects(enterModuleLabForGap({goal,capabilities:[],councilReport,moduleLab}),{code:'MODULE_LAB_NEED_EVIDENCE_INVALID'});
 }
});
