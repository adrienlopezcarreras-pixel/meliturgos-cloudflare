import test from 'node:test';
import {sqliteD1} from './helpers/sqlite-d1.mjs';
import {codeChatTransport} from './helpers/code-chat-transport.mjs';
import assert from 'node:assert/strict';
import { handleNativeChat, inferNativeCodeCapability } from '../src/api/native-chat.js';

const example = 'En Python, écris une fonction carre(n) qui renvoie le carré de n. Réponds uniquement avec le code.';
test('a standalone code exercise never requests the MEL repository, but an explicit inspection retains its target', () => {
  for (const text of [example, 'Écris une fonction JavaScript qui additionne deux nombres.',
    'Donne un exemple de classe en Java.', 'Write a Python function that adds two numbers.']) {
    assert.equal(inferNativeCodeCapability(text, [{ role: 'user', content: 'Lis src/index.js.' }]), null, text);
  }
  assert.equal(inferNativeCodeCapability('Dans le dépôt, cherche une fonction en Python puis écris un exemple.').id, 'code.search');
  assert.equal(inferNativeCodeCapability('Lis src/index.js puis écris une fonction JavaScript.').id, 'code.read');
  assert.equal(inferNativeCodeCapability('Vérifie l’intégrité du code puis donne un exemple en Python.').id, 'code.integrity');
});

for (const [mode, text] of [
  ['normal', 'Pourquoi la mer semble-t-elle bleue ? Réponds en une phrase en français.'],
  ['assistant', 'Combien font 17 × 23 ? Donne seulement le nombre.'],
  ['code', example],
]) test('short ' + mode + ' conversation keeps the full safety envelope and no unrelated runbook', async t => {
  const calls = [];
  let network = 0;
  t.mock.method(globalThis, 'fetch', async () => { network++; return new Response('No fixture', { status: 501 }); });
  const ai = { async run(model, payload) {
    calls.push(payload);
    return { response: 'Réponse de test.' };
  } };
  const intent = mode === 'normal' ? undefined : {
    surface: 'mel-full', role: mode === 'code' ? 'developer' : 'assistant', requested_mode: mode,
  };
  const req = new Request('https://mel.test/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, stream: true, use_companion_compute: mode==='code', intent_context: intent }) });
  const env={AI:ai};
  if(mode==='code'){env.DB=sqliteD1();t.after(()=>env.DB.close());}
  const local=mode==='code'?await codeChatTransport(env,'Réponse de test.'):null;
  const response = await handleNativeChat(req, env, { authorized: true });
  const answer = await response.text();
  assert.match(answer, /Réponse de test/);
  assert.equal(network, 0);
  if(local){assert.equal(calls.length,0);calls.push(...await local());}
  assert.equal(calls.length, 1);
  assert.equal(calls[0].stream, !local);
  assert.deepEqual(calls[0].messages.at(-1), { role: 'user', content: text });
  const system = calls[0].messages[0].content;
  for (const phrase of ['MEL', 'recherche web', 'tâches planifiées', 'PARE-FEU INJECTION', 'PRIORITÉ DU TOUR ACTUEL',
    'CONTEXT_INTERPRETER', 'AUCUN OUTIL', 'Ne demande jamais', 'format']) assert.ok(system.includes(phrase), phrase);
  assert.ok(system.length < 6400, 'prompt size ' + system.length);
  if (mode === 'code') assert.match(system, /CODE/);
});
