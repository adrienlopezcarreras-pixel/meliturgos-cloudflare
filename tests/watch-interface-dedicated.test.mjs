import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { onRequestGet as watchPage } from '../src/pages/watch-interface.js';
import { enhanceFullModeControls } from '../src/pages/full-mode-control-enhancer.js';

test('watch owns a dedicated page with a test-all control', async () => {
  const response = await watchPage();
  const html = await response.text();
  assert.match(html, /<title>Veille MEL<\/title>/);
  assert.match(html, /Tester toutes les options de la veille/);
  assert.match(html, /\/api\/mel\/capability-watch\/test-all/);
  assert.match(html, /\/api\/mel\/capability-watch\/run/);
  assert.match(html, /\/api\/mel\/capability-watch\/proposal/);
  assert.match(html, /href="\/professor"/);
  assert.match(html, /Rien n'est injecté dans le chat/);
});

test('Professor exposes only navigation to watch and no watch runtime UI', async () => {
  const source = new Response(`<!doctype html><html><body>
    <header class="top"><h1>Mode complet</h1></header>
    <section data-panel="chat"><div id="chatlog"></div><div class="composer"><input id="chatInput"><button id="chatSend">Envoyer</button></div><div id="chatStatus"></div></section>
  </body></html>`, { headers: { 'content-type': 'text/html; charset=utf-8' } });
  const html = await (await enhanceFullModeControls(source)).text();
  assert.match(html, /href="\/veille"/);
  assert.doesNotMatch(html, /capability-watch\/run/);
  assert.doesNotMatch(html, /capability-watch\/proposal/);
  assert.doesNotMatch(html, /melProposalChatNotice/);
});

test('test-all endpoint hands discoveries to the Mentor through the canonical watch engine', async () => {
  const [ui, runtime, router, preview] = await Promise.all([
    readFile(new URL('../src/ui-entry.js', import.meta.url), 'utf8'),
    readFile(new URL('../src/evaluation/capability-watch-runtime.js', import.meta.url), 'utf8'),
    readFile(new URL('../src/router.js', import.meta.url), 'utf8'),
    readFile(new URL('../src/preview-auth-entry.js', import.meta.url), 'utf8'),
  ]);
  assert.match(ui, /\/api\/mel\/capability-watch\/test-all/);
  assert.doesNotMatch(ui, /allowHandoff:\s*false/);
  assert.match(runtime, /allowHandoff\s*=\s*true/);
  assert.match(runtime, /if \(allowHandoff && \(result\.status === 'RAN' \|\| workItems\.length > 0\)/);
  assert.match(router, /url\.pathname === "\/veille"/);
  assert.match(preview, /'\/veille'/);
});

test('watch runs outlive the request: the server starts them in the background and the page follows them', async () => {
  const [entry, page] = await Promise.all([
    readFile(new URL('../src/ui-entry.js', import.meta.url), 'utf8'),
    readFile(new URL('../src/pages/watch-interface.js', import.meta.url), 'utf8'),
  ]);
  assert.equal((entry.match(/ctx\.waitUntil\(run\.catch/g) || []).length, 2);
  assert.match(entry, /started: true \}, 202\)/);
  assert.match(page, /if\(d\.started\)\{[^}]*followRun\(\)/);
  assert.match(page, /Réponse serveur invalide \(HTTP '\+r\.status/);
});

test('the preview watch proof waits for the full result with transport heartbeats instead of a 202 start', async () => {
  const [entry, workflow] = await Promise.all([
    readFile(new URL('../src/ui-entry.js', import.meta.url), 'utf8'),
    readFile(new URL('../.github/workflows/deploy-candidate-preview.yml', import.meta.url), 'utf8'),
  ]);
  assert.match(entry, /const wait = body\?\.wait === true;/);
  assert.match(entry, /if \(!wait && typeof ctx\?\.waitUntil === 'function'\)/);
  assert.match(workflow, /--data '\{"force":true,"wait":true,"heartbeat":true\}'/);
  assert.match(entry, /if \(wait && body\?\.heartbeat === true\)/);
  assert.match(workflow, /if payload\.get\('ok'\) is not True:/);
});

test('watch distinguishes a background start, a deferred decision, and a real Teacher receipt', async () => {
  const html = await (await watchPage()).text();
  const body = html.slice(html.indexOf('function handoffMessage('), html.indexOf('async function testAll('));
  const message = new Function(body + '\nreturn handoffMessage;')();
  assert.match(message({ handoff_deferred: 'ROADMAP_MISSION_AVAILABLE' }), /prioritaire/);
  assert.match(message({ handoff_deferred: 'AUTONOMY_PAUSED' }), /pause/);
  assert.doesNotMatch(message({ handoff: { job_id: 'waiting' } }), /transmise/);
  assert.match(message({ handoff: { job_id: 'active', teacher_request_id: 'receipt' } }), /transmise/);
  assert.doesNotMatch(html, /découvertes (?:sont )?transmises au mentor/);
});
