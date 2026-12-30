import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { BOOTSTRAP_CORRECTIONS } from '../src/learning/bootstrap-corrections.js';
import { DEVELOPMENT_EXPERIENCE_PACK } from '../src/learning/development-experience-pack.js';
import { LearningEngine } from '../src/learning/learning-engine.js';
import { XP_CANONICAL_FILE, createAgentExperience, formatExperienceHandoff, validateAgentExperience } from '../src/learning/agent-xp-protocol.js';
import { MULTI_AI_PROTOCOL, buildMultiPageResumePrompt, createMultiAiHandoff, validateMultiAiHandoff } from '../src/coordination/multi-ai-protocol.js';

class MemoryStub {
  async recent() { return []; }
}

test('root AGENTS entrypoint exposes canonical multi-page and mandatory XP protocols', async () => {
  const root = await readFile(new URL('../AGENTS.md', import.meta.url), 'utf8');
  const resume = await readFile(new URL('../.agents/MULTI_PAGE_RESUME.md', import.meta.url), 'utf8');
  const xp = await readFile(new URL('../.agents/XP_PROTOCOL.md', import.meta.url), 'utf8');
  const index = await readFile(new URL('../.agents/DEVELOPMENT_EXPERIENCE_INDEX.md', import.meta.url), 'utf8');

  assert.match(root, /candidate\/mel-clean-autonomy/);
  assert.match(root, /MEL_OPERATING_MANUAL\.md/);
  assert.match(root, /MULTI_PAGE_RESUME\.md/);
  assert.match(root, /XP_PROTOCOL\.md/);
  assert.match(root, /OBLIGATOIRE après chaque opération/i);
  assert.match(root, /XP MEL : OUI\/NON/);
  assert.match(root, /NETTOYER/i);
  assert.match(root, /UNIFIER/i);
  assert.match(root, /RÉCONCILIER/i);
  assert.match(root, /ADAPTER/i);
  assert.match(resume, /celui qui finit réellement/i);
  assert.match(resume, /ne force jamais/i);
  assert.match(resume, /CHECKPOINT XP OBLIGATOIRE/i);
  assert.match(xp, /Checkpoint XP obligatoire après chaque opération/i);
  assert.match(xp, /development-experience-pack\.js/);
  assert.match(index, /bootstrap-mandatory-xp-checkpoint-20260916/);
});

test('multi-AI protocol produces a collision-safe resume prompt and enforces XP completion', () => {
  assert.equal(MULTI_AI_PROTOCOL.canonicalCandidate, 'candidate/mel-clean-autonomy');
  assert.equal(MULTI_AI_PROTOCOL.canonicalRelease, 'release/mel-2026-09-10-r3-3');
  assert.ok(MULTI_AI_PROTOCOL.writeRules.includes('never force-update the canonical candidate'));
  assert.ok(MULTI_AI_PROTOCOL.postPassRules.includes('read relevant MEL experience before closing the pass'));
  assert.ok(MULTI_AI_PROTOCOL.completionRules.includes('never mark a pass DONE before post-pass clean/unify/reconcile/adapt is complete'));
  assert.ok(MULTI_AI_PROTOCOL.completionRules.includes('run the XP checkpoint after every development operation'));
  assert.ok(MULTI_AI_PROTOCOL.completionRules.includes('finish every operation with XP MEL: OUI or XP MEL: NON'));

  const prompt = buildMultiPageResumePrompt({ scope: 'continuer GEN2 sans collision' });
  assert.match(prompt, /candidate\/mel-clean-autonomy/);
  assert.match(prompt, /release\/mel-2026-09-10-r3-3/);
  assert.match(prompt, /collisions/i);
  assert.match(prompt, /priorité au déploiement/i);
  assert.match(prompt, /fin de toute opération/i);
  assert.match(prompt, /XP MEL : OUI/);
  assert.match(prompt, /XP MEL : NON/);

  const handoffYes = createMultiAiHandoff({
    item: 'GEN2-XX',
    status: 'DONE_VERIFIED',
    sourceSha: '0123456789abcdef',
    files: ['src/example.js'],
    proofs: ['full CI: success'],
    xpStatus: 'OUI',
    xpIds: ['bootstrap-example'],
    postPass: { experienceRead:true, cleaned:true, unified:true, reconciled:true, adapted:true, branchUnicity:true },
  });
  assert.equal(validateMultiAiHandoff(handoffYes).ok, true);

  const handoffNo = createMultiAiHandoff({
    item: 'GEN2-YY',
    status: 'DONE_VERIFIED',
    sourceSha: 'fedcba9876543210',
    xpStatus: 'NON',
    postPass: { experienceRead:true, cleaned:true, unified:true, reconciled:true, adapted:true, branchUnicity:true },
  });
  assert.equal(validateMultiAiHandoff(handoffNo).ok, true);

  const incompletePostPass = createMultiAiHandoff({
    item: 'GEN2-INCOMPLETE',
    status: 'DONE_VERIFIED',
    sourceSha: 'bbbbbbbbbbbbbbbb',
    xpStatus: 'NON',
    postPass: { experienceRead:true, cleaned:false, unified:true, reconciled:true, adapted:true, branchUnicity:true },
  });
  const incompleteChecked = validateMultiAiHandoff(incompletePostPass);
  assert.equal(incompleteChecked.ok, false);
  assert.ok(incompleteChecked.issues.includes('post_pass:cleaned-required'));

  const missingXpId = createMultiAiHandoff({
    item: 'GEN2-ZZ',
    status: 'DONE_VERIFIED',
    sourceSha: 'aaaaaaaaaaaaaaaa',
    xpStatus: 'OUI',
  });
  const checked = validateMultiAiHandoff(missingXpId);
  assert.equal(checked.ok, false);
  assert.ok(checked.issues.includes('xp_status:oui-requires-id'));
});

test('XP helper enforces canonical evidence-bearing records', () => {
  assert.equal(XP_CANONICAL_FILE, 'src/learning/development-experience-pack.js');
  const invalid = validateAgentExperience({ id: 'incomplete', validated: true, tests: [] });
  assert.equal(invalid.ok, false);
  assert.ok(invalid.issues.includes('validated:requires-proof'));

  const row = createAgentExperience({
    id: 'bootstrap-test-only',
    domain: 'testing',
    task: 'Prouver le protocole XP.',
    input: 'Un agent termine un lot.',
    before: 'Oublier la preuve.',
    after: 'Attacher une preuve.',
    rationale: 'La preuve rend la leçon auditable.',
    tests: ['unit proof'],
    tags: ['xp', 'test'],
    validated: true,
  });
  const handoff = formatExperienceHandoff(row);
  assert.equal(handoff.id, row.id);
  assert.equal(handoff.file, XP_CANONICAL_FILE);
  assert.equal(handoff.validated, true);
});

test('development experience pack is deduplicated and available to MEL training', async () => {
  const ids = BOOTSTRAP_CORRECTIONS.map(row => row.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(DEVELOPMENT_EXPERIENCE_PACK.length >= 9);

  const required = [
    'bootstrap-multi-ai-orchestrator-20260916',
    'bootstrap-agent-xp-handoff-protocol-20260916',
    'bootstrap-non-idle-blocker-escape-20260916',
    'bootstrap-capability-proof-levels-20260916',
    'bootstrap-observation-boundary-20260916',
    'bootstrap-post-deploy-proof-chain-20260916',
    'bootstrap-provider-neutral-explicit-binding-20260916',
    'bootstrap-roadmap-same-lot-truth-20260916',
    'bootstrap-mandatory-xp-checkpoint-20260916',
  ];
  for (const id of required) assert.ok(ids.includes(id), `missing ${id}`);

  const engine = new LearningEngine({ memory: new MemoryStub() });
  const corrections = await engine.corrections({ limit: 500 });
  const bundle = await engine.trainingBundle({ minQuality: 0.95, limit: 500 });
  for (const id of required) {
    assert.ok(corrections.some(row => row.id === id), `corrections missing ${id}`);
    const pair = bundle.preference.find(row => row.id === id);
    assert.ok(pair, `training bundle missing ${id}`);
    const lesson = DEVELOPMENT_EXPERIENCE_PACK.find(row => row.id === id);
    assert.equal(pair.chosen, lesson.after);
    assert.equal(pair.rejected, lesson.before);
  }
});

test('MAX2 and Worker transport lessons load once and only qualify for training with validation',async()=>{
  const engine=new LearningEngine({memory:new MemoryStub()});
  const corrections=await engine.corrections({limit:500});
  const bundle=await engine.trainingBundle({minQuality:0.95,limit:500});
  for(const id of ['codex-max2-controle-interrompu-et-file-20261222','codex-max2-controle-pendant-rafraichissement-20261222','codex-max2-preference-et-echec-local-20261222','codex-max2-apprentissage-format-local-20261222','codex-mel-preuve-publication-en-cours-20261222','codex-max2-verification-apres-enregistrement-20261222','codex-max2-parametres-du-plan-revu-20261222','codex-max2-controle-d1-par-etape-20261222','codex-max2-interruption-du-codeur-20261222','codex-max2-second-passage-code-local-20261222','codex-max2-refus-structurel-sortie-locale-20261222','codex-max2-code-incomplet-et-test-compact-20261221','codex-max2-cycle-reel-priorite-et-livraison-20261221','codex-max2-fin-calcul-local-apres-prise-20261221','codex-max2-predeploy-mandat-local-20261221','codex-max2-expiration-plan-sans-prise-20261221','codex-max2-validation-puis-conseil-20261221','codex-max2-reprise-plan-cpu-20261221','codex-max2-plan-local-paire-revue-20261221','codex-max2-continuite-decision-et-recus-20261221','codex-ci-observation-livraison-20261221','codex-max2-preuves-cumulatives-20261221','codex-max2-preuve-bus-20261221','codex-max2-preuve-pendant-attente-20261221','codex-max2-pause-et-chronologie-20261220','codex-max2-profile-commande-20261220',
    'codex-max2-admission-et-diagnostic-20261220','codex-workers-fetch-recepteur-20261220']){
    const lesson=DEVELOPMENT_EXPERIENCE_PACK.find(item=>item.id===id);
    assert.equal(validateAgentExperience(lesson).ok,true);
    assert.equal(corrections.filter(item=>item.id===id).length,1);
    const archived = ['codex-max2-cycle-reel-priorite-et-livraison-20261221','codex-max2-validation-puis-conseil-20261221'].includes(id);
    assert.equal(bundle.preference.some(item=>item.id===id),lesson.validated && !archived);
    if (archived) assert.ok(bundle.rejected_records.some(row => row.id === id && row.reason === 'RETIRED_COUNCIL_EXPERIENCE'));
  }
});

test('owner-intent release safety lesson is validated and exposed through the canonical corpus', async () => {
  const id='codex-owner-intent-version-release-cas-20261023';
  const row=DEVELOPMENT_EXPERIENCE_PACK.find(item=>item.id===id);
  assert.equal(validateAgentExperience(row).ok,true);
  assert.equal(BOOTSTRAP_CORRECTIONS.filter(item=>item.id===id).length,1);
  const engine=new LearningEngine({memory:new MemoryStub()});
  const corrections=await engine.corrections({limit:500});
  assert.ok(corrections.some(item=>item.id===id));
});

test('public FIDES meter and answer-ceiling lessons are validated for MEL', async () => {
  const ids = [
    'grok-fides-502-is-internal-neuron-meter-20261112',
    'grok-fides-guest-answer-ceiling-20261112',
    'grok-use-verified-software-roadmap-20261112',
  ];
  const engine = new LearningEngine({ memory: new MemoryStub() });
  const corrections = await engine.corrections({ limit: null });
  const bundle = await engine.trainingBundle({ minQuality: 0.95, limit: null });
  for (const id of ids) {
    const row = DEVELOPMENT_EXPERIENCE_PACK.find(item => item.id === id);
    assert.equal(validateAgentExperience(row).ok, true);
    assert.equal(row.validated, true);
    assert.equal(BOOTSTRAP_CORRECTIONS.filter(item => item.id === id).length, 1);
    assert.ok(corrections.some(item => item.id === id));
    const pair = bundle.preference.find(item => item.id === id);
    if (['grok-fides-502-is-internal-neuron-meter-20261112','grok-use-verified-software-roadmap-20261112'].includes(id)) {
      assert.equal(pair, undefined);
      assert.ok(bundle.rejected_records.some(item => item.id === id && item.reason === 'RETIRED_COUNCIL_EXPERIENCE'));
      continue;
    }
    assert.equal(pair.chosen, row.after);
    assert.equal(pair.rejected, row.before);
  }
});

for(const id of ['codex-max2-preserve-tests-during-planning-20261218',
  'codex-max2-reinspect-in-held-second-pass-20261218',
  'codex-max2-bound-instrumentation-plan-20261218',
  'codex-work-probe-before-insert-20261218',
  'codex-core-verify-incident-before-claim-20261218',
  'codex-max2-guided-message-budget-20261218',
  'codex-max2-incident-plan-reinspection-20261218',
  'codex-max2-incident-transport-20261218',
  'codex-max2-incident-plan-quality-20261218',
  'codex-core-verified-incident-plan-20261218',
  'codex-max2-terminal-receipt-before-reinspection-20261218',
  'codex-core-check-after-repair-20261218',
  'codex-max2-separate-command-history-20261218',
  'codex-max2-recover-before-submission-20261218'])test('MAX2 keeps one validated learning record for '+id,async()=>{
  const records=DEVELOPMENT_EXPERIENCE_PACK.filter(item=>item.id===id);
  assert.equal(records.length,1);
  assert.equal(validateAgentExperience(records[0]).ok,true);
  assert.equal(BOOTSTRAP_CORRECTIONS.filter(item=>item.id===id).length,1);
  const engine=new LearningEngine({memory:new MemoryStub()});
  const bundle=await engine.trainingBundle({minQuality:0.95,limit:500});
  const pair=bundle.preference.find(item=>item.id===id);
  assert.equal(pair.chosen,records[0].after);
  assert.equal(pair.rejected,records[0].before);
});

test('integrated Code, bridge, Teacher and MAX3 experiences are indexed and loaded exactly once',async()=>{
 const index=await readFile(new URL('../.agents/DEVELOPMENT_EXPERIENCE_INDEX.md',import.meta.url),'utf8');
 for(const id of ['codex-code-turn-admission-before-inference-20261230','codex-dev-bridge-child-test-proof-20261230',
   'codex-teacher-double-controle-stores-independants-20261230','codex-max3-fixture-recu-apres-stop-20261230']){
  const rows=DEVELOPMENT_EXPERIENCE_PACK.filter(row=>row.id===id);
  assert.equal(rows.length,1);assert.equal(validateAgentExperience(rows[0]).ok,true);assert.equal(rows[0].validated,true);
  assert.equal(BOOTSTRAP_CORRECTIONS.filter(row=>row.id===id).length,1);assert.ok(index.includes(id));
 }
});
