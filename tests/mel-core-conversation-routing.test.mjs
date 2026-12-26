import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import browserWorker from '../src/ui-entry.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { injectEvolutionPreflightCapability } from '../src/evolution/chat-intent.js';
import { inferDirectCurrentWebCapability } from '../src/api/native-chat-intents.js';
import { ownerForbidsExecution, isExplicitChatGPTConsultRequest, isSocialSmallTalk, isObservationOnlyCapability } from '../src/evolution/turn-intent.js';
import { htmlToText, stripRawHtmlFromReply } from '../src/api/plain-text.js';
import { summarizeToolResult } from '../src/api/native-chat-evidence.js';
import { createChatGPTConsultationService } from '../src/capabilities/chatgpt-consultation.js';

async function route(text) {
  const request = new Request('https://mel.example/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
  return (await (await injectEvolutionPreflightCapability(request, {})).json()).capability?.id || null;
}

test('pleasantries never become web research or a job', async () => {
  for (const text of ["Bonjour MEL, comment vas-tu aujourd'hui ?", 'Salut, ça va ?', 'Bonsoir ! Quoi de neuf en ce moment ?']) {
    assert.ok(isSocialSmallTalk(text), text);
    assert.equal(inferDirectCurrentWebCapability(text), null, text);
    assert.equal(await route(text), null, text);
  }
  assert.equal(isSocialSmallTalk("Bonjour, quelle est la météo aujourd'hui ?"), false);
  assert.equal(inferDirectCurrentWebCapability("Bonjour, quelle est la météo aujourd'hui ?")?.id, 'web.research');
});

test('an explicit prohibition or a request for an opinion creates no job', async () => {
  for (const text of [
    'Ne modifie pas le code de MAX3, je veux juste discuter de son architecture',
    'Sans rien lancer, explique-moi où en est le routage du chat',
    "Je ne veux pas que tu ajoutes un module, explique-moi comment fonctionne le routage du chat",
    "Donne-moi ton avis sur l'architecture de MAX3",
    'Pas de mission pour le moment, analyse seulement le chat',
  ]) {
    const id = await route(text);
    assert.ok(id === null || isObservationOnlyCapability(id), `${text} -> ${id}`);
  }
});

test('legitimate orders keep their capability, including after a prohibition', async () => {
  assert.equal(await route('Corrige le bug du chat'), 'evolution.enqueue');
  assert.equal(await route('Analyse MAX3 et améliore le code si besoin'), 'evolution.enqueue');
  assert.equal(await route('Ne lance rien pour le moment, mais corrige le bug du chat'), 'evolution.enqueue');
  assert.equal(await route("Cherche sur internet les news du jour"), 'web.research');
  assert.equal(ownerForbidsExecution('Corrige le bug du chat'), false);
});

test('HTML from tools or replies is reduced to readable text', () => {
  const page = '<!DOCTYPE html><html><head><title>x</title><style>a{}</style><script>evil()</script></head><body><h1>Titre</h1><p>Bonjour &amp; bienvenue</p></body></html>';
  const text = htmlToText(page);
  assert.match(text, /Titre/);
  assert.match(text, /Bonjour & bienvenue/);
  assert.doesNotMatch(text, /<|evil|a\{\}/);
  assert.doesNotMatch(JSON.stringify(summarizeToolResult({ body: page.repeat(3) })), /<html|<script/i);
  assert.equal(stripRawHtmlFromReply('Voici :\n```html\n<html><body>ok</body></html>\n```'), 'Voici :\n```html\n<html><body>ok</body></html>\n```');
  assert.doesNotMatch(stripRawHtmlFromReply(page), /<[a-z]/i);
});

async function chat(text, ai) {
  const DB = sqliteD1({ maintenanceFence: true });
  const env = { DB, MELITURGOS_USER: 'fixture', MELITURGOS_PASSWORD: 'local-only', AI: { async run(model, input) { ai.calls.push({ model, input }); return { response: ai.reply }; } } };
  try {
    await createChatGPTConsultationService({ db: DB, owner: 'fixture' }).list();
    const response = await worker.fetch(new Request('https://mel.example/api/chat', { method: 'POST', headers: { authorization: 'Basic ' + btoa('fixture:local-only'), 'content-type': 'application/json' }, body: JSON.stringify({ text }) }), env);
    const result = await response.json();
    const jobs = (await DB.prepare('SELECT COUNT(*) AS n FROM dev_jobs').first()).n;
    const consultations = (await DB.prepare('SELECT question, status FROM chatgpt_consultations').all()).results;
    return { response, result, jobs, consultations };
  } finally { DB.close(); }
}

test('end to end: a greeting and a no-execution analysis answer in conversation only', async () => {
  for (const text of ["Bonjour MEL, comment vas-tu aujourd'hui ?", 'Ne modifie rien : donne-moi ton avis sur MAX3.']) {
    const ai = { calls: [], reply: 'Bonjour ! Je vais bien, merci.' };
    const { response, result, jobs } = await chat(text, ai);
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.match(result.text, /Je vais bien/);
    assert.equal(jobs, 0);
    const used = (result.tool_results || []).map(row => row.capability);
    assert.deepEqual(used.filter(id => /^(?:web\.|knowledge\.|evolution\.|autonomy\.tick)/.test(id)), [], text);
  }
});

test('an explicit request to ask ChatGPT is detected unless the owner forbids it', () => {
  for (const text of ['Demande à ChatGPT comment corriger ce test', 'Peux-tu consulter ChatGPT là-dessus ?', "Je voudrais l'avis de ChatGPT"]) assert.equal(isExplicitChatGPTConsultRequest(text), true, text);
  for (const text of ['Ne demande pas à ChatGPT, réponds seul', 'Sans consulter ChatGPT, explique-moi', 'Bonjour MEL', 'Explique-moi ce qu’est un ChatGPT']) assert.equal(isExplicitChatGPTConsultRequest(text), false, text);
});

test('end to end: an explicit ask queues exactly one consultation, with no job, and a prohibition on ChatGPT queues none', async () => {
  const asked = await chat('Ne modifie rien. Demande à ChatGPT comment structurer ce test.', { calls: [], reply: 'Je transmets.' });
  assert.equal(asked.response.status, 200, JSON.stringify(asked.result));
  assert.equal(asked.jobs, 0);
  assert.equal(asked.consultations.length, 1);
  assert.match(asked.result.text, /ChatGPT/);
  const refused = await chat('Ne demande pas à ChatGPT, réponds seul : que fais-tu ?', { calls: [], reply: 'Voici.' });
  assert.equal(refused.response.status, 200, JSON.stringify(refused.result));
  assert.equal(refused.jobs, 0);
  assert.equal(refused.consultations.length, 0);
});

test('continuity: the ChatGPT answer returns once in the same conversation, and a failed turn does not break the next one', async () => {
  const DB = sqliteD1({ maintenanceFence: true });
  let mode = 'ok';
  const env = { DB, MELITURGOS_USER: 'fixture', MELITURGOS_PASSWORD: 'local-only', AI: { async run() { if (mode === 'down') throw new Error('MODEL_INTERRUPTED'); return { response: 'Bien reçu.' }; } } };
  const turn = async text => (await worker.fetch(new Request('https://mel.example/api/chat', { method: 'POST', headers: { authorization: 'Basic ' + btoa('fixture:local-only'), 'content-type': 'application/json' }, body: JSON.stringify({ text, conversation_id: 'conv-continuity' }) }), env));
  try {
    assert.equal((await turn('Demande à ChatGPT la meilleure structure de test.')).status, 200);
    const svc = createChatGPTConsultationService({ db: DB, owner: 'fixture' });
    const [pending] = (await svc.list()).consultations;
    assert.ok(pending);
    await svc.answer({ id: pending.id, answer: 'Utilise une fixture par test.' });

    mode = 'down';
    const interrupted = await turn('Bonjour, tu es là ?');
    assert.ok(interrupted.status >= 200 && interrupted.status < 600);
    const interruptedBody = await interrupted.json();
    mode = 'ok';

    const resumed = await (await turn('Merci, on continue.')).json();
    // An unavailable model may still emit a valid, durably archived fallback
    // answer. Whether the interruption or resumed turn returns the advice,
    // the canonical archive must contain it exactly once.
    assert.equal([interruptedBody,resumed].filter(row=>/Utilise une fixture par test/.test(row.text || '')).length,1);
    const archived = (await DB.prepare("SELECT content, provenance, metadata FROM archive_messages WHERE conversation_id=? AND provenance='chatgpt-consultation:advisory'").bind('conv-continuity').all()).results;
    assert.equal(archived.length,1);
    assert.match(archived[0].content,/Utilise une fixture par test/);
    assert.equal(JSON.parse(archived[0].metadata).answer_is_advisory,true);
    const next = await (await turn('Et ensuite ?')).json();
    assert.doesNotMatch(next.text, /Utilise une fixture par test/);
    assert.equal((await DB.prepare('SELECT COUNT(*) AS n FROM dev_jobs').first()).n, 0);
  } finally { DB.close(); }
});

test('end to end: a collided consultation request is visibly refused, not delivered from another conversation', async () => {
  const DB = sqliteD1({ maintenanceFence: true });
  const env = {
    DB, MELITURGOS_USER: 'fixture', MELITURGOS_PASSWORD: 'local-only',
    MEL_AUTONOMY_ENGINE: 'DISABLED', MEL_MAX2_RUNTIME_ENABLED: 'false',
    MEL_MAX2_LOCAL_RUNTIME_ENABLED: 'false', MAX3_ORCHESTRATOR_ENABLED: 'false',
    AI: { async run() { return {response:'Je transmets.'}; } },
  };
  const turn = async conversation_id => worker.fetch(new Request('https://mel.example/api/chat', {
    method:'POST', headers:{authorization:'Basic '+btoa('fixture:local-only'),'content-type':'application/json'},
    body:JSON.stringify({text:'Demande à ChatGPT la meilleure structure de test.', conversation_id, request_id:'fixture-shared-request'}),
  }),env);
  try {
    const first = await turn('conv-original');
    assert.equal(first.status,200);
    const svc = createChatGPTConsultationService({db:DB,owner:'fixture'});
    const [row] = (await svc.list()).consultations;
    assert.equal(row.conversation_id,'conv-original');
    const second = await turn('conv-other');
    const body = await second.json();
    assert.equal(second.status,200,JSON.stringify(body));
    assert.match(body.text,/consultation de ChatGPT n’a pas été confirmée/);
    const event = body.tool_results.find(item=>item.capability==='chatgpt.consult.request');
    assert.equal(event.status,'FAILED');
    assert.equal(event.error,'CONSULTATION_REQUEST_KEY_CONFLICT');
    assert.doesNotMatch(JSON.stringify(body),new RegExp(row.id));
    assert.equal((await svc.list()).consultations.length,1);
    assert.equal((await DB.prepare('SELECT COUNT(*) AS n FROM dev_jobs').first()).n,0);
  } finally { DB.close(); }
});

test('browser history recovers an archived ChatGPT advisory after the original response is discarded', async () => {
  const DB=sqliteD1({maintenanceFence:true});
  const env={DB,MELITURGOS_USER:'fixture',MELITURGOS_PASSWORD:'local-only',
    MEL_AUTONOMY_ENGINE:'DISABLED',MEL_MAX2_RUNTIME_ENABLED:'false',
    MEL_MAX2_LOCAL_RUNTIME_ENABLED:'false',MAX3_ORCHESTRATOR_ENABLED:'false',
    AI:{async run(){return {response:'Bien reçu.'};}}};
  const credentials='Basic '+btoa('fixture:local-only');
  const id='conv-advisory-recovery', other='conv-other-recovery';
  const turn=(conversation_id,text)=>worker.fetch(new Request('https://mel.example/api/chat',{
    method:'POST',headers:{authorization:credentials,'content-type':'application/json'},
    body:JSON.stringify({conversation_id,text}),
  }),env);
  const history=(conversation_id,authorization=credentials)=>browserWorker.fetch(new Request(
    'https://mel.example/api/mel/conversations/by-id?id='+encodeURIComponent(conversation_id),
    {headers:{authorization}}),env,{waitUntil(){}});
  const marker='Conseil synthétique de récupération exacte.';
  try {
    assert.equal((await turn(id,'Demande à ChatGPT la meilleure structure de test.')).status,200);
    const svc=createChatGPTConsultationService({db:DB,owner:'fixture'});
    const [pending]=(await svc.list()).consultations;
    assert.equal(pending.conversation_id,id);
    await svc.answer({id:pending.id,answer:marker});
    const discarded=await turn(id,'Bonjour, on reprend ?');
    assert.equal(discarded.status,200);
    // Simulate the browser losing the response after the server committed.
    // Do not recover the advice from this response or send the turn again.
    await discarded.body?.cancel();
    assert.ok((await DB.prepare('SELECT delivered_at FROM chatgpt_consultations WHERE id=?').bind(pending.id).first()).delivered_at);
    assert.equal((await turn(other,'Bonjour MEL.')).status,200);
    for(let i=0;i<2;i++){
      const restored=await history(id);
      assert.equal(restored.status,200);
      const data=await restored.json();
      assert.equal(data.conversation.id,id);
      const messages=data.messages.filter(row=>String(row.content||row.text||'').includes(marker));
      assert.equal(messages.length,1);
      assert.equal(messages[0].role,'assistant');
      assert.match(messages[0].content||messages[0].text,/non vérifié/);
      assert.equal(messages[0].metadata?.consultation_id,pending.id);
      assert.equal(messages[0].metadata?.answer_is_advisory,true);
    }
    const foreign=await history(other);
    assert.equal(foreign.status,200);
    assert.doesNotMatch(JSON.stringify(await foreign.json()),/Conseil synthétique de récupération exacte/);
    const denied=await history(id,'Basic '+btoa('fixture:wrong'));
    assert.ok([401,403].includes(denied.status));
    assert.doesNotMatch(await denied.text(),/Conseil synthétique de récupération exacte/);
    assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM archive_messages WHERE conversation_id=? AND provenance='chatgpt-consultation:advisory'").bind(id).first()).n,1);
    assert.equal((await DB.prepare('SELECT COUNT(*) AS n FROM dev_jobs').first()).n,0);
  } finally { DB.close(); }
});
