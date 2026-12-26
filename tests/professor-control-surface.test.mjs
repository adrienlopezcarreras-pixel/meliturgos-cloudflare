import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

const canonicalButtonHandlers = Object.freeze({
  chatSend: ['#chatForm', 'sendChat'],
  refreshSkills: ['#refreshSkills', 'loadSkills'],
  multiRun: ['#multiRun', '/api/gen2/augmentio/fanout'],
  workCreate: ['#workCreate', '/api/work/jobs'],
  workRefresh: ['#workRefresh', 'loadWork'],
  memoryRefresh: ['#memoryRefresh', 'loadMemory'],
  chatgptImport: ['#chatgptImport', '/api/gen2/import/chatgpt-archive'],
  codeSelfCheck: ['#codeSelfCheck', '/api/gen2/code/self-check'],
  diagCaps: ['#diagCaps', '/api/gen2/capabilities'],
  diagRoadmap: ['#diagRoadmap', '/api/gen2/roadmap'],
  diagAug: ['#diagAug', 'augmentio.fanout'],
});

const canonicalApiPaths = Object.freeze([
  '/api/chat',
  '/api/gen2/capabilities',
  '/api/gen2/roadmap',
  '/api/gen2/dashboard-summary',
  '/api/gen2/code/self-check',
  '/api/gen2/augmentio/fanout',
  '/api/memory/status',
  '/api/export',
  '/api/gen2/import/chatgpt-archive',
  '/api/work/health',
  '/api/work/jobs',
  '/api/work/screen-interpretation',
  '/api/work/screen-consent',
]);

function sourceHasHtmlId(source, id) {
  return source.includes(`id="${id}"`) || source.includes(`id=\\"${id}\\"`);
}

function sourceHasHref(source, href) {
  return source.includes(`href="${href}"`) || source.includes(`href=\\"${href}\\"`);
}

test('every canonical Professor button has a concrete client-side handler', async () => {
  const source = await read('src/pages/full-interface-v2.js');
  for (const [id, evidence] of Object.entries(canonicalButtonHandlers)) {
    assert.ok(sourceHasHtmlId(source, id), `missing button #${id}`);
    for (const token of evidence) assert.ok(source.includes(token), `button #${id} lost handler evidence: ${token}`);
  }
  assert.ok(source.includes("qsa('#nav button[data-view]').forEach"), 'navigation buttons lost generic handler');
  assert.ok(source.includes("qsa('[data-jump]').forEach"), 'overview jump buttons lost generic handler');
  assert.ok(source.includes("qs('#rmStatus').onchange=renderRoadmap"), 'roadmap status filter lost handler');
  assert.ok(source.includes("qs('#rmPriority').onchange=renderRoadmap"), 'roadmap priority filter lost handler');
});

test('every API path called by canonical Professor is implemented in the active Worker chain', async () => {
  const [page, index, router] = await Promise.all([
    read('src/pages/full-interface-v2.js'),
    read('src/index.js'),
    read('src/router.js'),
  ]);
  const backend = `${index}\n${router}`;
  for (const path of canonicalApiPaths) {
    assert.ok(page.includes(path), `canonical UI no longer references expected path ${path}`);
    assert.ok(backend.includes(path), `backend route missing for canonical UI path ${path}`);
  }
  assert.ok(!sourceHasHref(page, '/professor-legacy'), 'legacy compatibility route must not appear as a second Professor UI');
  assert.ok(router.includes('/professor-legacy'), 'legacy bookmark redirect is missing');
});

test('canonical learning controls are wired to authenticated Worker endpoints', async () => {
  const [page, entry, actions] = await Promise.all([
    read('src/pages/full-interface-v2.js'),
    read('src/professor-live-learning-entry.js'),
    read('src/learning/operator-actions.js'),
  ]);
  for (const id of ['melRunBenchmark', 'melPrepareLora', 'melLearningActionState']) {
    assert.ok(page.includes(id), `missing canonical control ${id}`);
  }
  for (const path of ['/api/learning/benchmark/run', '/api/learning/lora/prepare']) {
    assert.ok(page.includes(path), `canonical page missing learning action ${path}`);
    assert.ok(entry.includes(path), `missing learning endpoint ${path}`);
  }
  assert.ok(entry.includes('requireAuth(request, env)'), 'learning operator routes must remain authenticated');
  assert.ok(!entry.includes('PROFESSOR_LIVE_LEARNING_PATCH'), 'learning entry must not rewrite Professor HTML');
  assert.ok(actions.includes('runLearningBenchmark'), 'benchmark action must execute the benchmark suite');
  assert.ok(actions.includes('recordBenchmark'), 'benchmark action must persist evidence');
  assert.ok(actions.includes('prepareLora'), 'LoRA action must build the persisted plan');
  assert.ok(actions.includes("available: false"), 'LoRA control must not pretend an external trainer exists');
});

test('Professor Work routes remain usable with owner auth while privileged bridge routes keep bridge-token protection', async () => {
  const [entry, index] = await Promise.all([
    read('src/professor-live-learning-entry.js'),
    read('src/index.js'),
  ]);
  assert.ok(!entry.includes('PROFESSOR_SAFE_DEV_BRIDGE_PATHS'), 'internal bridge must have no owner-auth bypass allowlist');
  assert.ok(entry.includes('authorizeDevBridge(request, env)'), 'all internal dev-bridge paths must retain bridge-token authorization');
  assert.ok(index.includes("'/api/work/health'"), 'owner Work health route must use /api/work namespace');
  assert.ok(index.includes("'/api/work/jobs'"), 'owner Work jobs route must use /api/work namespace');
  assert.ok(index.includes("mode: 'preflight-only'"), 'owner Work route must remain preflight-only');
  assert.ok(index.includes("rule: 'INDEPENDENT_DEVELOPMENT_AUTHORIZATION'"), 'Work health and preflight must declare the independent gate');
  assert.ok(index.includes('...verified.preflightContext'), 'only the redacted context may reach preflight');
  assert.ok(!index.includes('verified.councilContext'), 'no active Council context remains');
  assert.ok(index.includes('requireAuth(request, env)'), 'owner Work route must retain owner authentication');
});

test('MEL cycle and pause controls are canonical in Professor and use authenticated endpoints', async () => {
  const [page, index, autonomy] = await Promise.all([
    read('src/pages/full-interface-v2.js'),
    read('src/index.js'),
    read('src/evolution/autonomy-api.js'),
  ]);
  for (const path of ['/api/gen2/autonomy/state','/api/gen2/autonomy/tick','/api/gen2/autonomy/pause','/api/gen2/autonomy/resume']) {
    assert.ok(page.includes(path), `canonical Professor missing ${path}`);
  }
  for (const id of ['melFullCycle','melFullMax','melFullStop','melFullActivity']) {
    assert.ok(sourceHasHtmlId(page,id), `canonical top control missing ${id}`);
  }
  assert.match(page,/expected_engine:'MAX3_ONLY'/);
  assert.ok(autonomy.includes('/api/gen2/autonomy/max'));
  assert.ok(!index.includes('mvp-behavior-enhancer'), 'hot path must not inject a second Professor controller');
  for (const path of ['/api/gen2/autonomy/state', '/api/gen2/autonomy/tick']) {
    assert.ok(autonomy.includes(path), `autonomy backend missing ${path}`);
  }
  assert.ok(autonomy.includes('requireAuth(request, env)'), 'state-changing autonomy routes must remain authenticated');
  assert.ok(autonomy.includes('runAutonomyRuntimeTick'), 'autonomy tick must execute the real runtime');
});

test('full mode exposes the zero-cost LoRA pipeline with real status endpoint and external handoff links', async () => {
  const [page, entry, notebook, agenticNotebook, workflow] = await Promise.all([
    read('src/pages/full-interface-v2.js'),
    read('src/professor-live-learning-entry.js'),
    read('notebooks/MEL-QLORA-UNCENSORED-MAX-COLAB.ipynb'),
    read('notebooks/MEL-QLORA-AGENTIC-MAX-COLAB.ipynb'),
    read('.github/workflows/lora-promote-from-huggingface.yml'),
  ]);
  for (const id of ['freeLoraRefresh', 'freeLoraColab', 'freeLoraHf', 'freeTrainingExamples', 'freeCheckpointStage', 'freeCompatibleLoras']) {
    assert.ok(sourceHasHtmlId(page, id), `missing free LoRA UI control #${id}`);
  }
  assert.ok(page.includes("data-view=\"lora\""), 'LoRA free panel is missing from full-mode navigation');
  assert.ok(page.includes('/api/learning/lora/free-status'), 'full mode does not read the free LoRA status endpoint');
  assert.ok(entry.includes("'/api/learning/lora/free-status'"), 'free LoRA status route is missing');
  assert.ok(entry.includes("cost_policy: 'NO_PAID_GPU_TRIGGER'"), 'free LoRA status must explicitly forbid paid GPU triggers');
  assert.ok(entry.includes("Meliturgos/mel-lora-uncensored"), 'free LoRA status lost the canonical Hugging Face bundle');
  assert.ok(notebook.includes('scripts/publish-lora-hf.py'), 'Colab notebook no longer publishes the trained bundle');
  assert.ok(notebook.includes('scripts/prepare-mel-max-lora.py'), 'UNCENSORED MAX notebook no longer builds the maximal verbatim corpus');
  assert.ok(notebook.includes('--stage'), 'UNCENSORED MAX notebook no longer pins the training stage');
  assert.ok(notebook.includes('resume-from-checkpoint'), 'UNCENSORED MAX notebook lost resumable training');
  assert.ok(notebook.includes('Meliturgos/mel-lora-uncensored'), 'Colab notebook no longer targets the canonical free bundle repo');
  assert.ok(workflow.includes('default: "Meliturgos/mel-lora-uncensored"'), 'promotion workflow lost its zero-entry default repository');
  assert.ok(workflow.includes('activate_preview'), 'promotion workflow must keep preview activation explicit');
  assert.ok(entry.includes('MEL-QLORA-AGENTIC-MAX-COLAB.ipynb'), 'free LoRA status must expose the gated AGENTIC notebook');
  assert.ok(page.includes("impact.next_stage||''")==false || page.includes("AGENTIC_READY"), 'full mode must gate AGENTIC on measured impact');
  assert.ok(agenticNotebook.includes("AGENTIC_READY = False"), 'AGENTIC notebook must fail closed before the gate is approved');
  assert.ok(agenticNotebook.includes("--parent-adapter-dir"), 'AGENTIC notebook must continue from the UNCENSORED parent');
  assert.ok(agenticNotebook.includes("--parent-artifact-digest"), 'AGENTIC notebook must bind the exact UNCENSORED parent digest');
  assert.ok(agenticNotebook.includes("Meliturgos/mel-lora-agentic"), 'AGENTIC notebook must publish to a separate repository');
});

test('IA and Work share one canonical surface and development tab loads Work on demand', async () => {
  const page = await read('src/pages/full-interface-v2.js');
  assert.ok(page.includes('id="melUnifiedTabs"'));
  assert.ok(page.includes('data-mode-panel="development" hidden'));
  assert.ok(!page.includes('data-panel="work"'));
  assert.ok(!page.includes('mel-control-center-runtime'));
  assert.ok(page.includes("if(development){await loadWork().catch(()=>{})"));
  assert.ok(page.includes('/api/gen2/dashboard-summary'));
});


test('MEL Work keeps verified screenshot analysis inside Work behind explicit consent', async () => {
  const page = await read('src/pages/full-interface-v2.js');
  for (const id of ['workComputerAnalyze','workComputerScreen','workComputerOut','workComputerInterpretConsent','workComputerRevokeConsent']) {
    assert.ok(sourceHasHtmlId(page,id), `MEL Work missing capture-analysis control #${id}`);
  }
  const analyzeStart=page.indexOf("qs('#workComputerAnalyze').onclick=async()=>");
  const revokeStart=page.indexOf("qs('#workComputerRevokeConsent').onclick=async e=>",analyzeStart);
  assert.ok(analyzeStart>=0&&revokeStart>analyzeStart,'Work capture analysis handler must be present and bounded');
  const analysisHandler=page.slice(analyzeStart,revokeStart);
  assert.ok(analysisHandler.includes("qs('#workComputerInterpretConsent')?.checked!==true"), 'analysis must require explicit per-capture consent');
  assert.ok(analysisHandler.includes("'/api/work/screen-interpretation'"), 'analysis must use the server-verified Work vision endpoint');
  assert.ok(analysisHandler.includes('await loadWorkComputer();const pc=selectedWorkComputer();'), 'analysis must re-check authorization and Companion heartbeat');
  assert.ok(!analysisHandler.includes('uploadChatFiles'), 'Work analysis must not copy the capture into chat attachments');
  assert.ok(!analysisHandler.includes('sendChat('), 'Work analysis must not send a chat message');
  assert.ok(analysisHandler.includes("qs('#workComputerInterpretConsent').checked=false"), 'consent checkbox must reset after the attempt');
  const revokeHandler=page.slice(revokeStart,page.indexOf("qs('#workCreate').onclick=async()=>",revokeStart));
  assert.ok(revokeHandler.includes("'/api/work/screen-consent'"), 'revocation must call the authenticated Work consent endpoint');
  assert.ok(revokeHandler.includes('d.image_deleted!==true'), 'UI must reject unconfirmed image deletion');
  assert.ok(revokeHandler.includes("CAPTURE SUPPRIMÉE"), 'UI must expose deletion state');
});

test('MEL Work is wired to the authorized Windows Companion view-only channel', async () => {
  const page = await read('src/pages/full-interface-v2.js');
  for (const id of ['workComputerCard','workComputerState','workComputerSelect','workComputerPermission','workComputerWindow','workComputerView','workComputerOpen','workComputerInterpretConsent','workComputerAnalysis','workComputerScreen','workComputerScreenState','workComputerOut']) {
    assert.ok(sourceHasHtmlId(page,id), `MEL Work missing Companion control #${id}`);
  }
  assert.ok(page.includes("qs('#workComputerState').onclick=()=>loadWorkComputer().catch(()=>{})"), 'Work must refresh the Companion state without adding a redundant button');
  assert.ok(page.includes("'/api/computer/v1/status'"), 'Work must read the real paired computer status');
  assert.ok(page.includes("'/api/computer/v1/desktop-view-request'"), 'Work must use the existing short-lived desktop view request, not create a second command API');
  assert.ok(page.includes("pc.metadata?.remote_access_enabled!==true"), 'Work must fail closed when local remote access is disabled');
  assert.ok(page.includes('pc.halted'), 'Work must respect the owner HALT state');
  assert.ok(page.includes('engine_heartbeat_at'), 'Work must require a fresh Companion engine heartbeat');
  assert.ok(page.includes("if(command.status!=='SUCCEEDED')continue;"), 'Work must ignore pending/nonterminal commands and only display a capture after SUCCEEDED');
  assert.ok(page.includes('DESKTOP_VIEW_TIMEOUT'), 'Work must expose a timeout rather than claim a capture succeeded');
  assert.ok(page.includes("scope:'VIEW_ONLY'"), 'initial Work integration must remain view-only');
  assert.ok(page.includes('screen_capture:capture'), 'Work sends only the capture reference for server verification');
  assert.ok(!page.includes('remote_access_enabled:pc.metadata?.remote_access_enabled===true,active_window'), 'Work does not assert computer status to the server');
  assert.ok(page.includes("'/api/work/screen-interpretation'"), 'Work uses the server-verified vision route');
  assert.ok(page.includes("qs('#workComputerInterpretConsent')?.checked===true"), 'Work-job screen interpretation requires opt-in');
  assert.ok(!page.includes('id=\\"workComputerInterpretConsent\\" type=\\"checkbox\\" checked'), 'screen interpretation consent must default off');
  assert.ok(!sourceHasHtmlId(page,'workComputerShareText'), 'retired Council consent must not be offered');
  assert.ok(!page.includes('share_screen_interpretation_with_council'), 'Work never sends Council sharing permission');
  assert.ok(!page.includes('<h2>Cycle d’évolution</h2>'), 'static progress labels must not masquerade as real state');
  assert.ok(page.includes('await loadWorkComputer()'), 'refreshing the Work view must load Companion state');
});


test('Compétences combines CapabilityBus, verified active Skill Registry and real XP', async () => {
  const page = await read('src/pages/full-interface-v2.js');
  for (const id of ['skillsHealthy','skillsProtected','skillsDegraded','skillsWaiting','skillsUnavailable','skillsFailed','skillsLearned','skillsXp','skillsLearnedList','skillsLearningState']) {
    assert.ok(sourceHasHtmlId(page,id), `missing Compétences truth field #${id}`);
  }
  assert.ok(page.includes("id:'skill.list'"), 'Compétences must read the durable Skill Registry through CapabilityBus');
  assert.ok(page.includes("active_only:true"), 'Compétences must only present active learned skills');
  assert.ok(page.includes('/api/learning/progress'), 'Compétences must read real learning XP');
  assert.ok(page.includes("row?.state==='verified'"), 'learned skill rendering must require verified state');
  assert.ok(page.includes("['verified','pass']"), 'learned skill rendering must require passing evidence');
  assert.ok(page.includes('ACTIVE · VÉRIFIÉE'), 'verified active skills must be labelled explicitly');
  assert.ok(page.includes('Aucune compétence apprise active et vérifiée'), 'empty registry must fail closed instead of inventing skills');
});


test('connections UI isolates Google reconfiguration from the other provider cards', async()=>{
  const source=await import('node:fs/promises').then(fs=>fs.readFile(new URL('../src/pages/full-interface-v2.js',import.meta.url),'utf8'));
  assert.match(source,/id="googleAppConfig"/);
  assert.match(source,/RECONNEXION REQUISE/);
  assert.match(source,/Google doit être reconfiguré, mais les autres connexions restent indépendantes/);
  assert.match(source,/details\.open=true/);
});

// Extract the actual panel functions and control only the network and DOM.
// A slow request stays unresolved until the test explicitly releases it.
function skillsHarness(page){
  const waits={};
  const defer=key=>{
    let resolve,reject;
    const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
    (waits[key]??=[]).push({resolve,reject});
    return promise;
  };
  const views=new Map();
  const qs=id=>{
    if(!views.has(id))views.set(id,{textContent:'',appendChild(){}});
    return views.get(id);
  };
  qs('#skillsLearningState').textContent='VÉRIFICATION…';
  const fetch=url=>defer(url==='/api/learning/progress'?'xp':'registry');
  const source=page.slice(page.indexOf('function finiteMetric('),page.indexOf('function setMetric('))+
    page.slice(page.indexOf('async function loadActiveSkillRegistry('),page.indexOf("qs('#refreshSkills').onclick="));
  const document={createDocumentFragment:()=>({appendChild(){}}),createElement:()=>({})};
  const load=new Function('qs','jfetch','loadCapabilitiesData','document','renderCapabilitySummary','esc',
    source+'\nreturn loadSkills;')(qs,fetch,()=>defer('health'),document,()=>{},String);
  return {load,waits,view:id=>qs('#skills'+id).textContent,flush:()=>new Promise(r=>setTimeout(r,0))};
}

test('Skills shows a refused registry without waiting for health or XP and keeps the later XP',async()=>{
  const {load,waits,view,flush}=skillsHarness(await read('src/pages/full-interface-v2.js'));
  const all=load(true);
  waits.registry[0].reject(new Error('Lecture refusée'));
  await flush();
  assert.equal(view('LearningState'),'REGISTRE INDISPONIBLE');
  assert.match(view('LearnedList'),/Lecture refusée/);
  assert.equal(view('Learned'),'—');
  waits.xp[0].resolve({xp:18});
  await flush();
  assert.equal(view('Xp'),'18');
  assert.equal(view('LearningState'),'REGISTRE INDISPONIBLE');
  waits.health[0].resolve({capabilities:[]});
  assert.deepEqual(await all,[]);
});

test('Skills renders the registry immediately and ignores superseded replies',async()=>{
  const {load,waits,view,flush}=skillsHarness(await read('src/pages/full-interface-v2.js'));
  const stale=load(true),fresh=load(true);
  waits.registry[1].resolve({result:[{state:'verified',name:'test',evidence:[{status:'pass'}]},{state:'pending'}]});
  await flush();
  assert.equal(view('LearningState'),'VÉRIFIÉ · 1 ACTIVE');
  waits.xp[1].resolve({xp:42});
  await flush();
  assert.match(view('LearningSummary'),/42 XP/);
  waits.health[1].reject(new Error('indisponible'));
  await assert.rejects(fresh,/indisponible/);
  waits.health[0].resolve({capabilities:[]});
  waits.registry[0].reject(new Error('ancienne requête'));
  waits.xp[0].resolve({xp:1});
  await stale;
  await flush();
  assert.equal(view('LearningState'),'VÉRIFIÉ · 1 ACTIVE');
  assert.equal(view('Xp'),'42');
});

test('Skills shows health even when both independent reads are still pending',async()=>{
  const {load,waits,view,flush}=skillsHarness(await read('src/pages/full-interface-v2.js'));
  const all=load(true);
  waits.health[0].resolve({capabilities:[]});
  await flush();
  assert.equal(view('List'),'Aucune capacité enregistrée.');
  waits.xp[0].reject(new Error('XP indisponible'));
  waits.registry[0].resolve({result:[]});
  await all;
  await flush();
  assert.equal(view('Xp'),'—');
  assert.equal(view('LearningState'),'VÉRIFIÉ · 0 ACTIVES');
});
