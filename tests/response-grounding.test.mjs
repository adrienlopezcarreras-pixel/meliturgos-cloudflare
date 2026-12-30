import test from 'node:test';
import assert from 'node:assert/strict';
import { formatVerifiedSelfStateResponse, formatVerifiedCapabilityAuditResponse, formatCommunicationAuditResponse, formatVerifiedAutonomyActivityResponse, formatVerifiedDevBridgeStatusResponse, formatVerifiedAutonomyRuntimeResponse } from '../src/api/response-grounding.js';


test('autonomy tick launch-gate result is explained in natural language without raw payload fields', () => {
  const text = formatVerifiedAutonomyRuntimeResponse({
    ok: false,
    status: 'LAUNCH_GATE_REQUIRED',
    advanced: false,
    progress: { advanced: false, events: [], work_remaining: true, next_roadmap_id: 'MEL-WORK-01', block_reason: 'LAUNCH_GATE_REQUIRED' },
    control: { paused: true, max_autonomy: false, launch_approved_sha: 'old-sha' },
    launch_gate: { code: 'LAUNCH_GATE_REQUIRED', deployed_sha: 'a'.repeat(40), approved_sha: 'b'.repeat(40) },
  });
  assert.match(text, /n’a pas lancé de nouveau travail/);
  assert.match(text, /SHA actuellement déployé/);
  assert.match(text, /MAX est désactivé/);
  assert.equal(text.includes('"control"'), false);
});

test('autonomy tick never claims a selected job was executed without explicit advancement', () => {
  const text = formatVerifiedAutonomyRuntimeResponse({
    ok: true,
    status: 'IDLE',
    advanced: false,
    progress: { advanced: false, events: [], work_remaining: true, job_id: 'queued-job', job_status: 'QUEUED' },
    control: { paused: false, max_autonomy: false },
  });
  assert.match(text, /aucune nouvelle progression n’est prouvée/);
  assert.ok(text.includes('queued-job (QUEUED)'));
  assert.doesNotMatch(text, /a enregistré une progression/);
});

test('autonomy status summarizes controls without suggesting execution happened', () => {
  const text = formatVerifiedAutonomyRuntimeResponse({
    status: 'NOT_READY',
    ready: false,
    control: { paused: true, max_autonomy: false },
  }, { operation: 'status' });
  assert.match(text, /en pause/);
  assert.match(text, /MAX est désactivé/);
  assert.match(text, /pas la preuve qu’une tâche vient d’être exécutée/);
});

test('verified self-state response states evidence and preserves observation boundaries', () => {
  const text = formatVerifiedSelfStateResponse({
    observed_at: '2026-09-20T10:00:00.000Z',
    sections: {
      code: { ok:true, data:{ status:'PASS', branch:'candidate/mel-clean-autonomy', head:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', self_code:{ exact_identity_known:true, branch:'release/test', commit:'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' } } },
      work: { ok:true, data:{ count:2, work:[{status:'RUNNING'},{status:'WAITING'}] } },
      recent_work: { ok:true, data:{ work:[{job_id:'job-1',status:'RUNNING'}] } },
      memory: { ok:true, data:{ status:'ONLINE', memory_count:10, archive_count:200, conversation_count:20 } },
      chatgpt_import: { ok:true, data:{ conversations:15, messages:180, memory_sync_complete:true, full_archive_confirmed:false } },
      autonomy: { ok:true, data:{ status:'BUILDING_AUTONOMY', jobs:{ current:null }, control:{paused:false} } },
      system: { ok:true, data:{ ai:true, db:true, github_repository:'owner/repo', github_branch:'candidate/mel-clean-autonomy' } },
    },
    capabilities: { registered:60, enabled:59, health:{HEALTHY:58,DEGRADED:2} },
  }, "est-ce que tu vois les changements et toutes les mémoires récupérées de ChatGPT ?");

  assert.match(text, /HEAD aaaaaaaa/);
  assert.match(text, /10 mémoire\(s\)/);
  assert.match(text, /15 conversation\(s\), 180 message\(s\)/);
  assert.match(text, /ne vois pas ce qui reste uniquement dans un autre onglet/i);
  assert.match(text, /ne charge pas toute l’archive dans chaque réponse/i);
  assert.doesNotMatch(text, /je n['’]ai pas accès/i);
});

test('self-state formatter reports a local observation failure without claiming global incapacity', () => {
  const text = formatVerifiedSelfStateResponse({
    sections: {
      code: { ok:false, error:'CODE_HEAD_READ_FAILED' },
      memory: { ok:true, data:{ status:'ONLINE', memory_count:4, archive_count:5, conversation_count:2 } },
      chatgpt_import: { ok:false, error:'IMPORT_STATUS_FAILED' },
    },
    capabilities: { registered:12, enabled:12, health:{HEALTHY:12} },
  }, 'quel est ton état réel ?');

  assert.match(text, /Code indisponible pour cette vérification \(CODE_HEAD_READ_FAILED\)/);
  assert.match(text, /Mémoire persistante : ONLINE/);
  assert.doesNotMatch(text, /je n['’]ai accès à rien/i);
});


test('capability audit formatter distinguishes tested from merely registered', () => {
  const text = formatVerifiedCapabilityAuditResponse({
    total:4,
    deep:false,
    counts:{ EXISTANT_ET_TESTE:1, EXISTANT_NON_TESTE:1, PARTIEL:1, BLOCKED:1 },
    capabilities:[
      { id:'code.read', truth_status:'EXISTANT_ET_TESTE' },
      { id:'web.research', truth_status:'EXISTANT_NON_TESTE' },
      { id:'computer.status', truth_status:'PARTIEL' },
      { id:'future', truth_status:'BLOCKED' },
    ],
  });
  assert.match(text, /4 capacités runtime/);
  assert.match(text, /Testées maintenant : 1/);
  assert.match(text, /Existantes mais non testées maintenant : 1/);
  assert.match(text, /inventaire n’est pas un test de bout en bout/i);
  assert.match(text, /Carte de mes capacités par domaine/);
  assert.match(text, /code : code\.read\[EXISTANT_ET_TESTE\]/);
});


test('communication audit formatter reports concrete detected patterns', () => {
  const text = formatCommunicationAuditResponse({
    scanned_messages:120,
    scanned_conversations:3,
    total_messages:150,
    truncated:true,
    issue_counts:{ POSSIBLE_OFF_TOPIC:4, POSSIBLE_SELF_CONTRADICTION:2 },
    issues:[{ type:'POSSIBLE_OFF_TOPIC', conversation_id:'c1', summary:'Réponse sans rapport avec la question.' }],
  });
  assert.match(text, /120 message\(s\)/);
  assert.match(text, /POSSIBLE_OFF_TOPIC=4/);
  assert.match(text, /Réponse sans rapport/);
  assert.match(text, /borné/i);
});


test('autonomy activity formatter reports live MAX/jobs/ledger and rejects archive-style claims', () => {
  const text = formatVerifiedAutonomyActivityResponse({
    ok:true,
    observed_at:'2026-09-29T18:00:00.000Z',
    source:'production_d1',
    control:{ paused:false, max_autonomy:true },
    counts:{ supervised_total:3, by_status:{TEACHER_APPROVED:1,COMPLETED:2} },
    recent_jobs:[{
      job_id:'mel-ui-06',
      status:'TEACHER_APPROVED',
      roadmap_id:'MEL-UI-06',
      goal:'Clipboard direct',
      teacher_verdict:'APPROVE_PLAN',
      owner_override:true,
      bridge_preparation_status:'READY',
    }],
    recent_events:[{
      seq:42,
      evolution_id:'mel-ui-06',
      stage:'JOB_UPDATED',
      status:'TEACHER_APPROVED',
      source_sha:'a'.repeat(40),
    }],
  }, { fallback:'stale Ligier memory' });

  assert.match(text, /MAX est actif/);
  assert.match(text, /mel-ui-06/);
  assert.match(text, /Teacher=APPROVE_PLAN \+ override MAX/);
  assert.match(text, /bridge=READY/);
  assert.match(text, /Derniers événements du ledger/);
  assert.match(text, /#42/);
  assert.doesNotMatch(text, /Ligier/);
  assert.match(text, /n’utilise pas une ancienne conversation/i);
});


test('Dev Bridge formatter reports live polling truth instead of asking for confirmation', () => {
  const text = formatVerifiedDevBridgeStatusResponse({
    ok:true,
    observed_at:'2026-09-30T06:30:00.000Z',
    source:'production_d1',
    local_bridge:{bridge_id:'primary',status:'ONLINE',age_ms:120000,online_60s:false},
    autonomy_lease:{bridge_id:'runtime-lease:autonomy-heartbeat',status:'RELEASED',age_ms:0},
    counts:{ready:1,claimed:0,repair_required:0,ready_for_review:0},
    ready_packages:[{
      job_id:'mel-autonomy-mel-ui-06-1',
      status:'TEACHER_APPROVED',
      teacher_verdict:'APPROVE_PLAN',
      owner_override:true,
      bridge_preparation_status:'READY',
      candidate_branch:'candidate/mel-clean-autonomy',
    }],
    claimed_jobs:[],
    repair_jobs:[],
    review_jobs:[],
    local_polling_effective:false,
  }, { fallback:'Tu confirmes que je vérifie ?' });

  assert.match(text, /Bridge local primary : OFFLINE/);
  assert.match(text, /Polling local effectif maintenant : non/);
  assert.match(text, /mel-autonomy-mel-ui-06-1/);
  assert.match(text, /poller local ne consomme pas actuellement/i);
  assert.doesNotMatch(text, /Tu confirmes/);
  assert.match(text, /je ne te demande pas de confirmer/i);
});

test('persistent capability stress formatter exposes job progress then final per-capability report', () => {
  const running = formatVerifiedCapabilityAuditResponse({
    persistent:true,
    job_id:'cap-stress-123',
    status:'RUNNING',
    progress:{done:12,total:80,pass:1,current_capability:'echo'},
    summary:{phase:'RUNNING'},
  });
  assert.match(running, /cap-stress-123/);
  assert.match(running, /RUNNING/);
  assert.match(running, /12\/80/);
  assert.match(running, /echo/);

  const complete = formatVerifiedCapabilityAuditResponse({
    persistent:true,
    job_id:'cap-stress-123',
    status:'COMPLETE_WITH_FAILURES',
    progress:{done:2,total:2,pass:2,current_capability:null},
    summary:{
      remaining_runtime_failures:['bad.capability'],
      blocked_count:1,
    },
    report:{
      total:2,
      deep:true,
      counts:{EXISTANT_ET_TESTE:1,EXISTANT_MAIS_ECHEC_RUNTIME:1},
      capabilities:[
        {id:'echo',category:'diagnostic',truth_status:'EXISTANT_ET_TESTE'},
        {id:'bad.capability',category:'diagnostic',truth_status:'EXISTANT_MAIS_ECHEC_RUNTIME'},
      ],
    },
  });
  assert.match(complete, /COMPLETE_WITH_FAILURES/);
  assert.match(complete, /bad\.capability/);
  assert.match(complete, /Testées maintenant : 1/);
  assert.match(complete, /Partielles ou en échec runtime : 1/);
  assert.match(complete, /Capacités non auto-exécutées par garde-fou : 1/);
});


test('ordinary user prompts do not get replaced by self-state diagnostics', () => {
  const state = {
    observed_at: '2026-10-17T06:23:19.933Z',
    sections: { autonomy: { ok: true, data: { status: 'BUILDING_AUTONOMY' } } },
    capabilities: { registered: 165, enabled: 165, truth: { EXISTANT_NON_TESTE: 155, PARTIEL: 10 } },
  };
  for (const question of ['Bonjour', 'Raconte-moi une histoire', 'Aide-moi à écrire une lettre']) {
    assert.equal(formatVerifiedSelfStateResponse(state, question, { fallback: 'Réponse naturelle du modèle' }), 'Réponse naturelle du modèle');
  }
  assert.match(formatVerifiedSelfStateResponse(state, 'Quel est ton état réel ?', { fallback: 'Réponse naturelle du modèle' }), /BUILDING_AUTONOMY/);
});

test('ordinary action prompts with system keywords preserve the model answer', () => {
  const state = {
    observed_at: '2026-10-17T06:23:19.933Z',
    sections: {
      code: { ok: true, data: { status: 'PASS', branch: 'main', head: 'a'.repeat(40) } },
      work: { ok: true, data: { count: 1, work: [{ status: 'RUNNING' }] } },
      communication_quality: { ok: true, data: { count: 0, events: [] } },
    },
    capabilities: { registered: 165, enabled: 165 },
  };
  const natural = 'Réponse normale du modèle';
  for (const prompt of [
    'Peux-tu corriger ton code ?',
    'Déploie ton code et avance.',
    'Continue tes travaux et rédige une réponse claire.',
    'Aide-moi à rédiger une réponse sur les compétences.',
    'Écris un programme sur les systèmes et les mémoires.',
    'Raconte une histoire qui contient le mot autonomie.',
  ]) {
    assert.equal(formatVerifiedSelfStateResponse(state, prompt, { fallback: natural }), natural, prompt);
  }
  assert.match(formatVerifiedSelfStateResponse(state, 'Quel est le statut de ton code ?', { fallback: natural }), /Code :/);
  assert.match(formatVerifiedSelfStateResponse(state, 'Quelles sont tes tâches en cours ?', { fallback: natural }), /Travaux persistants/);
});

test('MAX2 explanation preserves authorization and evidence, never claims automatic execution',async()=>{
 const {MAX_MODE_EXPLANATION}=await import('../src/api/response-grounding.js');
 assert.match(MAX_MODE_EXPLANATION,/moteur d’auto-développement/);
 assert.match(MAX_MODE_EXPLANATION,/preuve d’exécution/);
 assert.doesNotMatch(MAX_MODE_EXPLANATION,/approuve à la place du propriétaire|sans intervention humaine/);
});

test('legacy Council receipts are not surfaced as current approval actions', () => {
  const historical = Object.freeze({head:'a'.repeat(40), attempts:1, reason:'legacy-council-sentinel', action:true});
  const result = {
    status:'READY', control:{paused:false,max_autonomy:false},
    work:{max2:{runtime_enabled:false,local_ready:false},active_jobs:[],council:[historical],
      supervision:{lines:['Supervision conservée.']}}
  };
  const rendered = formatVerifiedAutonomyRuntimeResponse(result,{operation:'status'});
  assert.match(rendered,/MAX2 est désactivé/);
  assert.match(rendered,/Supervision conservée/);
  assert.doesNotMatch(rendered,/Council|legacy-council-sentinel/);
  assert.equal(result.work.council[0], historical);
  assert.equal(historical.action,true);
});
