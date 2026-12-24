import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { injectEvolutionPreflightCapability } from '../src/evolution/chat-intent.js';
import { inferDirectCurrentWebCapability } from '../src/api/native-chat-intents.js';
import { ownerForbidsExecution, isSocialSmallTalk, isObservationOnlyCapability } from '../src/evolution/turn-intent.js';
import { htmlToText, stripRawHtmlFromReply } from '../src/api/plain-text.js';
import { summarizeToolResult } from '../src/api/native-chat-evidence.js';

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
    const response = await worker.fetch(new Request('https://mel.example/api/chat', { method: 'POST', headers: { authorization: 'Basic ' + btoa('fixture:local-only'), 'content-type': 'application/json' }, body: JSON.stringify({ text }) }), env);
    const result = await response.json();
    const jobs = (await DB.prepare('SELECT COUNT(*) AS n FROM dev_jobs').first()).n;
    return { response, result, jobs };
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
