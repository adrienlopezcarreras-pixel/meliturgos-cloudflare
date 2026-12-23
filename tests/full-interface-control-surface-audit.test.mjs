import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync(new URL('../src/pages/full-interface-v2.js', import.meta.url), 'utf8');
const objectiveRuntime = fs.readFileSync(new URL('../src/pages/objective-panel-runtime.js', import.meta.url), 'utf8');
const max2MandateRuntime = fs.readFileSync(new URL('../src/pages/max2-owner-mandate-ui.js', import.meta.url), 'utf8');

function buttons() {
  return [...source.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)].map((match, index) => ({
    index,
    attrs: match[1],
    label: match[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
  }));
}

function attr(attrs, name) {
  const match = new RegExp('(?:^|\\s)' + name + '="([^"]+)"').exec(attrs);
  return match?.[1] || null;
}

test('full control surface stays bounded and free of retired Vercel controls', () => {
  const rows = buttons();
  const missionControls = new Set(['melFullNextMission', 'melFullDeleteMission']);
  for (const id of missionControls) {
    assert.equal(rows.filter(row => attr(row.attrs, 'id') === id).length, 1, id + ' must be unique');
  }
  assert.ok(rows.filter(row => !missionControls.has(attr(row.attrs, 'id'))).length <= 102,
    'existing control surface budget unchanged');
  assert.equal(rows.filter(row=>attr(row.attrs,'id')==='melFullMax'&&row.label==='Lancer MAX2').length,1);
  assert.equal(rows.filter(row=>attr(row.attrs,'id')==='melFullMax2Mandate'&&row.label==='Mandat local Teacher MAX2').length,1);
  assert.ok(!rows.some(row=>['mobileMax2Mandate','mobileMaxAutonomy'].includes(attr(row.attrs,'id'))));
  assert.ok(max2MandateRuntime.includes("if(el('melFullMax2Mandate'))document.getElementById('melFullMax2Mandate').onclick=open"),
    'the single advanced MAX2 mandate control must open the guarded local Teacher dialogue');
  assert.equal(rows.filter(row => attr(row.attrs, 'id') === 'pcMode').length, 1, 'one PC mode light');
  assert.equal(rows.filter(row => attr(row.attrs, 'id') === 'chatLoraMode').length, 1, 'one canonical LoRA mode button');
  assert.equal(rows.filter(row => /id="melRole(?:Assistant|Code)"/.test(row.attrs)).length, 2, 'exactly two role controls in Professor');
  assert.match(source, /let melChatRole='code'/);
  assert.match(source, /id="melClearActivity"/);
  assert.match(source, /id="mobileClearActivity"/);
  assert.match(source, /\/api\/gen2\/autonomy\/activity\/reset/);
  assert.match(source, /Rien n’est effacé de la base/);
  assert.ok(source.includes('href="/revenus"'), 'reconciled MEL WORK revenue route must remain in the desktop navigation');
  assert.ok(source.includes('<a class="nav-entry" href="/revenus">'), 'MEL WORK is a main navigation entry on desktop and in the mobile bar');
  assert.ok(source.includes('href="/test/contingence"'), 'the contingency test page is in the menu');
  assert.equal((source.match(/href="\/test\/contingence"/g) || []).length, 1, 'Contingence must appear only in the main navigation, never as a duplicate link in Plus');
  assert.ok(source.includes('<a class="nav-entry" href="/test/contingence">'), 'Contingence keeps its canonical styled button');
  assert.ok(!/\.nav a\[href="\/revenus"\][^{]*\{display:none/.test(source), 'MEL WORK is never hidden in the mobile bar');
  for (const retired of [
    'vercelSave',
    'vercelTest',
    'vercelRefresh',
    'vercelRedeployPreview',
    'vercelRedeployProduction',
  ]) {
    assert.equal(source.includes('id="' + retired + '"'), false, retired + ' must remain retired from the owner UI');
  }
  assert.equal(source.includes('<h2>Vercel</h2>'), false, 'retired Vercel card must not return');
});

test('every id-bearing button is uniquely declared and wired outside its markup declaration', () => {
  const rows = buttons();
  const ids = rows.map(row => attr(row.attrs, 'id')).filter(Boolean);
  assert.equal(new Set(ids).size, ids.length, 'button IDs must remain unique');

  for (const id of ids) {
    const occurrences = source.split(id).length - 1;
    // Submit controls are wired by their containing form. The Professor
    // objective form delegates its submit action to the imported runtime.
    const objectiveSubmit = id === 'objectiveAddSubmit'
      && source.includes('<form id="objectiveAdd"')
      && source.includes('<button id="objectiveAddSubmit" type="submit">')
      && objectiveRuntime.includes("document.getElementById('objectiveAdd').addEventListener('submit'");
    const objectiveControls = new Set(['objectiveCollapse', 'objectiveHide', 'objectiveShow']);
    const objectiveWired = objectiveControls.has(id)
      && objectiveRuntime.includes("document.getElementById('" + id + "')")
      && objectiveRuntime.includes(id + ".addEventListener('click'");
    const max2MandateWired = id === 'melFullMax2Mandate'
      && max2MandateRuntime.includes("document.getElementById('melFullMax2Mandate').onclick=open");
    assert.ok(occurrences >= 2 || objectiveSubmit || objectiveWired || max2MandateWired,
      'orphan button without runtime wiring: ' + id);
  }
});

test('all navigation and jump controls target an existing canonical panel', () => {
  const panels = new Set([...source.matchAll(/data-panel="([^"]+)"/g)].map(match => match[1]));
  assert.ok(panels.size >= 8, 'canonical panel inventory unexpectedly shrank');

  for (const row of buttons()) {
    const view = attr(row.attrs, 'data-view');
    const jump = attr(row.attrs, 'data-jump');
    if (view) assert.ok(panels.has(view), 'data-view targets missing panel: ' + view);
    if (jump) assert.ok(panels.has(jump), 'data-jump targets missing panel: ' + jump);
  }
});

test('generic control families keep their delegated handlers', () => {
  const families = [
    ['data-view', "qsa('#nav button[data-view]')"],
    ['data-jump', "qsa('[data-jump]')"],
    ['data-mode', "qsa('#melUnifiedTabs [data-mode]')"],
    ['data-pc-app', "qsa('[data-pc-app]')"],
    ['data-pc-key', "qsa('[data-pc-key]')"],
    ['data-pd-connect', "qsa('[data-pd-connect]')"],
  ];

  for (const [attribute, handlerMarker] of families) {
    const count = buttons().filter(row => attr(row.attrs, attribute)).length;
    if (!count) continue;
    assert.ok(source.includes(handlerMarker), attribute + ' controls exist without delegated handler');
  }
});

test('responsive duplicate controls are limited to the audited autonomy/navigation cases', () => {
  const normalized = buttons().map(row => row.label.toLowerCase());
  const duplicates = [...new Set(normalized.filter((label, index) => normalized.indexOf(label) !== index))];
  const allowed = new Set([
    'max 100%',
    '▶ démarrer cycle mel',
    'mettre mel en pause',
    'activité',
    'annuler les travaux ouverts', // Desktop and mobile both confirm the same cancellation.
    'compétences',
    'feuille de route',
    'ordinateur',
    'terminal mel',
    'lora',
    'diagnostic',
    'développement',
    'actualiser',
    'tester',
    'enregistrer chiffré',
    'réduire', // floating Professor objective and activity panel have independent collapse controls
  ]);

  for (const label of duplicates) {
    assert.ok(allowed.has(label), 'new duplicate control label requires explicit audit: ' + label);
  }
});

test('owner UI keeps event wiring out of inline HTML attributes', () => {
  assert.equal(/<button\b[^>]*\bonclick\s*=/.test(source), false);
});

test('mission controls stay together before activity cancellation on desktop and mobile', async () => {
  const { runInNewContext } = await import('node:vm');
  const start = source.indexOf('function placeNextMission()');
  const end = source.indexOf('\nplaceNextMission();', start);
  assert.ok(start >= 0 && end > start);
  const nextMission = {};
  const deleteMission = {};
  const placements = [];
  const missionMobile = { matches: false };
  const anchors = {
    '#melClearActivity': { before: button => placements.push(['desktop', button]) },
    '#mobileClearActivity': { before: button => placements.push(['mobile', button]) },
  };
  const place = runInNewContext(source.slice(start, end) + '\nplaceNextMission',
    { nextMission, deleteMission, missionMobile, qs: selector => anchors[selector] });
  place();
  missionMobile.matches = true;
  place();
  assert.deepEqual(placements, [['desktop', nextMission], ['desktop', deleteMission],
    ['mobile', nextMission], ['mobile', deleteMission]]);
  assert.match(source, /missionMobile\.addEventListener\('change',placeNextMission\)/);
  assert.equal((source.match(/qs\(missionMobile\.matches\?'#mobileAutonomyFeedback':'#activityResetResult'\)/g) || []).length, 2);
});

test('cloud quota banner does not describe a pause of local MAX', async () => {
  const { runInNewContext } = await import('node:vm');
  const handler = source.split('\n').find(line => line.startsWith('async function loadNeuronBudget()'));
  assert.ok(handler, 'real browser handler must be present');
  const button = buttons().find(row => attr(row.attrs, 'id') === 'neuronAddDay');
  assert.equal(button?.label, '+1 jour cloud');
  assert.match(attr(button.attrs, 'title'), /inutile pour le moteur local/);
  const chip = {};
  const add = {};
  const clock = 1765324800000;
  let data = { paused: true, reset_at: new Date(clock + 3660000).toISOString(), remaining: 0, cap: 9000 };
  const ctx = {
    qs: selector => selector === '#neuronBudget' ? chip : add,
    jfetch: async url => {
      assert.equal(url, '/api/mel/neuron-budget');
      if (!data) throw new Error('unavailable');
      return data;
    },
    window: {},
    Date: { now: () => clock, parse: Date.parse },
  };
  await runInNewContext(handler + '\nloadNeuronBudget()', ctx);
  assert.equal(chip.textContent, 'Quota IA cloud épuisé · reset dans 1 h 01');
  assert.equal(add.hidden, false);
  assert.doesNotMatch(chip.textContent, /Pause budget|reprise dans/);
  data = { paused: false, remaining: 7000, cap: 9000 };
  await runInNewContext(handler + '\nloadNeuronBudget()', ctx);
  assert.equal(chip.textContent, 'Neurones cloud : 7000 / 9000');
  assert.equal(add.hidden, true);
  data = null;
  await runInNewContext(handler + '\nloadNeuronBudget()', ctx);
  assert.equal(chip.textContent, 'Quota IA cloud : inconnu');
});

test('cycle feedback separates runtime veto, no progress and reported progress', async () => {
  const { runInNewContext } = await import('node:vm');
  const start = source.indexOf('function autonomyCycleFeedback(');
  const end = source.indexOf('async function autonomyAction(', start);
  assert.ok(start >= 0 && end > start);
  const feedback = runInNewContext(source.slice(start, end) + '\nautonomyCycleFeedback');
  const label = 'Cycle MEL';
  assert.equal(feedback(label, {ok:true,status:'MAX2_RUNTIME_DISABLED',advanced:false,progress:{block_reason:'MAX2_RUNTIME_DISABLED'}}),
    'Cycle MEL : bloqué / en attente (MAX2_RUNTIME_DISABLED)');
  assert.equal(feedback(label, {status:'MAX2_LOCAL_RUNTIME_DISABLED',max2:{kind:'WAIT'}}),
    'Cycle MEL : bloqué / en attente (MAX2_LOCAL_RUNTIME_DISABLED)');
  assert.equal(feedback(label, {status:'OK',advanced:false}), 'Cycle MEL : aucune progression confirmée (OK)');
  assert.equal(feedback(label, {advanced:true,status:'RUNNING'}), 'Cycle MEL : progression signalée (RUNNING)');
  assert.equal(feedback(label, {advanced:true,max2:{kind:'WAIT',code:'MAX2_LOCAL_BRIDGE_LIVE_QUALIFICATION_REQUIRED'},progress:{block_reason:'MAX2_LOCAL_BRIDGE_LIVE_QUALIFICATION_REQUIRED'}}),
    'Cycle MEL : progression signalée ; attente signalée (MAX2_LOCAL_BRIDGE_LIVE_QUALIFICATION_REQUIRED)');
  assert.equal(feedback(label, {advanced:true,max2:{kind:'TEACHER_REQUEST_QUEUED',code:'REQUEST_RECORDED'}}),
    'Cycle MEL : progression signalée (REQUEST_RECORDED)');
  assert.equal(feedback(label, undefined), 'Cycle MEL : aucune progression confirmée');
  assert.ok(source.includes("if(feedback)feedback.textContent=autonomyCycleFeedback(label,d?.tick)"));
  assert.ok(source.includes("d?.mission_request==='RUNTIME_TICK'"), 'manual mission requests show the real cycle result');
  assert.match(source, /exécution IPC et Ollama à confirmer par une preuve de travail/);
});

test('MAX2 CPU busy copy identifies the Companion threshold without conflating the strict local guard', () => {
  assert.match(source, /PC_CPU_BUSY:\[70,80\]\.includes\(admission\.reason_detail\?\.threshold_percent\)/);
  assert.doesNotMatch(source, /PC_CPU_BUSY:'[^']*strictement inférieur à 15 %'/);
});
