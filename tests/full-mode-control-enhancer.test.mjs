import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { enhanceFullModeControls, FULL_MODE_CONTROL_PATCH } from '../src/pages/full-mode-control-enhancer.js';
import { enhanceMvpBehavior } from '../src/pages/mvp-behavior-enhancer.js';

test('legacy status explanations do not infer proof from the status alone', () => {
  const definition = FULL_MODE_CONTROL_PATCH.match(/function explainStatus\(status\)\{[^\n]+\}/)?.[0];
  assert.ok(definition);
  const explainStatus = runInNewContext(`(${definition})`);
  assert.match(explainStatus('COMPLETED'), /déclaré terminé/i);
  assert.match(explainStatus('READY_FOR_REVIEW'), /restent à vérifier/i);
  assert.doesNotMatch(explainStatus('COMPLETED'), /preuve corrélée/i);
});

test('full mode receives cycle, STOP, activity and one global clickable recall line without a MAX launch', async () => {
  const source = new Response(`<!doctype html><html><body>
    <header class="top"><h1>Mode complet</h1></header>
    <section data-panel="chat"><div id="chatlog"></div><div class="composer"><input id="chatInput"><button id="chatSend">Envoyer</button></div><div id="chatStatus"></div></section>
  </body></html>`, { headers: { 'content-type': 'text/html; charset=utf-8' } });
  const html = await (await enhanceFullModeControls(source)).text();
  assert.doesNotMatch(html, /melFullMax|\/api\/gen2\/autonomy\/max/);
  assert.match(html, /melFullStop/);
  assert.match(html, /melFullActivity/);
  assert.match(html, /href="\/veille"/);
  assert.match(html, /maximum\?'MAX':'NORMAL SUPERVISÉ'/);
  assert.doesNotMatch(html, /melFullWatch/);
  assert.doesNotMatch(html, /\/api\/mel\/capability-watch\/run/);
  assert.match(html, /Reprendre le dernier échange/);
  assert.match(html, /\/api\/mel\/conversations\/latest/);
  assert.match(html, /role','link/);
  assert.doesNotMatch(html, /<button[^>]*>Reprendre le dernier échange/i);
});

test('a page that already has the chat resume button is not given a second recall control', async () => {
  const source = new Response(`<!doctype html><html><body>
    <section data-panel="chat"><div class="composer"><input id="chatInput"><button id="resumeLatestChat" type="button">Reprendre</button></div></section>
  </body></html>`, { headers: { 'content-type': 'text/html' } });
  const html = await (await enhanceFullModeControls(source)).text();
  const recall = html.slice(html.indexOf('function installRecall'), html.indexOf('function richifyMelMessages'));
  assert.match(recall, /getElementById\('resumeLatestChat'\)\)return/);
});

test('normal MVP behavior does not inject duplicate recall/autonomy controls', async () => {
  const source = new Response(`<!doctype html><html><body>
    <main class="app"><div class="avatar-wrap"></div><section class="window"><div id="messages"></div><div class="composer"><textarea id="input"></textarea><div class="controls"><button id="send">Envoyer</button><button id="full">Mode complet</button></div><div id="status"></div></div></section></main>
  </body></html>`, { headers: { 'content-type': 'text/html; charset=utf-8' } });
  const html = await (await enhanceMvpBehavior(source)).text();
  assert.doesNotMatch(html, /Rappeler la dernière conversation|Reprendre la dernière conversation|Continuer depuis la dernière phrase/);
  assert.doesNotMatch(html, /mel-recall-link|melFullMax|melMaxAutonomy/);
  assert.match(html, /CHAT_TIMEOUT_MS=120000/);
});

test('MVP enhancer delegates full-mode HTML to the full-mode enhancer', async () => {
  const source = new Response(`<!doctype html><html><body><header class="top"></header><section data-panel="chat"><div id="chatlog"></div><div class="composer"><input id="chatInput"><button id="chatSend">Envoyer</button></div></section></body></html>`, { headers: { 'content-type': 'text/html' } });
  const html = await (await enhanceMvpBehavior(source)).text();
  assert.match(html, /mel-full-control-runtime/);
  assert.doesNotMatch(html, /melFullMax|\/api\/gen2\/autonomy\/max/);
  assert.doesNotMatch(html, /mel-mvp-behavior-runtime/);
});


test('full mode keeps watch UI out of activity panel and chat', async () => {
  const source = new Response(`<!doctype html><html><body>
    <header class="top"><h1>Mode complet</h1></header>
    <section data-panel="chat"><div id="chatlog"></div><div class="composer"><input id="chatInput"><button id="chatSend">Envoyer</button></div></section>
  </body></html>`, { headers: { 'content-type': 'text/html; charset=utf-8' } });
  const html = await (await enhanceFullModeControls(source)).text();
  assert.match(html, /href="\/veille"/);
  assert.doesNotMatch(html, /Veille IA, plugins & arts/);
  assert.doesNotMatch(html, /Propositions de MEL/);
  assert.doesNotMatch(html, /\/api\/mel\/capability-watch\/proposal/);
  assert.doesNotMatch(html, /melProposalChatNotice/);
  assert.doesNotMatch(html, /Handoff veille/);
});
