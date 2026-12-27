import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { onRequestGet } from '../src/pages/full-interface-v2.js';

const html = await (await onRequestGet()).text();
function panel(t, jfetch, query = '', legacyProfileObserved = true) {
  const dom = new JSDOM(html, { url: 'https://mel.example/professor' + query });
  t.after(() => dom.window.close());
  const { document, location } = dom.window;
  const qs = s => document.querySelector(s), qsa = s => [...document.querySelectorAll(s)];
  const extract = (start, end) => html.slice(html.indexOf(start), html.indexOf(end, html.indexOf(start)));
  const code = extract('async function syncQwenTrainingState()', 'function syncTrainingGlance') +
    extract('const connectionUiMap=', 'async function connectViaPipedream(');
  const api = new Function('document', 'location', 'qs', 'qsa', 'jfetch', 'legacyLoraProfileObserved', code +
    '\nreturn { loadConnections, syncQwenTrainingState, testConnection, testPipedream };');
  return { ...api(document, location, qs, qsa, jfetch, legacyProfileObserved), qs };
}
const google = { ok: true, provider: 'google', app_configured: true, connectors: { gmail: { authorized: true, refreshable: true } } };
const pd = { ok: true, provider: 'pipedream', configured: true };
const linked = { ok: true, provider: 'pipedream', connected_apps: ['imap', 'microsoft_outlook'] };

test('missing vault recovery is a service issue, not a request for fresh Google credentials', async t => {
  let ready = false;
  const ui = panel(t, async url => {
    if (url.includes('/google/')) {
      if (!ready) throw Error('OAUTH_VAULT_RECOVERY_KEY_ID_REQUIRED');
      return google;
    }
    return url.endsWith('/accounts') ? linked : pd;
  });
  await ui.loadConnections();
  assert.match(ui.qs('#connAppGoogle').textContent, /coffre/i);
  assert.equal(ui.qs('#googleAppConfig').open, false);
  assert.match(ui.qs('#connStateYahoo').textContent, /RELIÉ/);
  assert.doesNotMatch(ui.qs('#connStateYahoo').textContent, /DONE_VERIFIED/);
  ready = true;
  await ui.loadConnections();
  assert.match(ui.qs('#connStateGmail').textContent, /CONNECTÉ DURABLEMENT/);
  assert.doesNotMatch(ui.qs('#connNoteGmail').textContent, /coffre/i);
});

test('return URL alone cannot attest a working account and a stale healthy badge cannot survive a failed reload', async t => {
  let ready = true;
  const ui = panel(t, async url => {
    if (!ready) throw Error('unavailable');
    return url.includes('/google/') ? google : url.endsWith('/accounts') ? linked : pd;
  }, '?pd=connected&app=dropbox');
  await ui.loadConnections();
  assert.doesNotMatch(ui.qs('#connectionBanner').textContent, /réussie/);
  assert.equal(ui.qs('[data-pd-connect=microsoft_outlook]').dataset.pdConnected, '1');
  ready = false;
  await ui.loadConnections();
  assert.match(ui.qs('#connStatePipedream').textContent, /INDISPONIBLE/);
  assert.notEqual(ui.qs('[data-pd-connect=microsoft_outlook]').dataset.pdConnected, '1');
  assert.doesNotMatch(ui.qs('#pipedreamPrimaryState').textContent, /1\/2/);
  assert.doesNotMatch(ui.qs('#connNoteYahoo').textContent, /est connecté/);
});

test('a later connection refresh wins even when an old account response arrives last', async t => {
  let release, entered;
  const started = new Promise(r => { entered = r; });
  let first = true;
  const ui = panel(t, async url => {
    if (url.includes('/google/')) return google;
    if (!url.endsWith('/accounts')) return pd;
    if (!first) return { ...linked, connected_apps: [] };
    first = false;
    entered();
    return new Promise(r => { release = r; });
  });
  const slow = ui.loadConnections();
  await started;
  await ui.loadConnections();
  release(linked);
  await slow;
  assert.equal(ui.qs('[data-pd-connect=microsoft_outlook]').dataset.pdConnected, '0');
  assert.match(ui.qs('#pipedreamPrimaryState').textContent, /0\/2/);
});

test('a live Gmail badge requires the right provider, connector and probe, even on HTTP 200', async t => {
  let evidence;
  const ui = panel(t, async () => evidence);
  const good = { ok: true, provider: 'google', connector_id: 'gmail', live_probe: true };
  for (const patch of [{ ok: false }, { connector_id: 'drive' }, { live_probe: false }, { provider: 'other' }]) {
    evidence = { ...good, ...patch };
    await ui.testConnection('google', 'gmail', ui.qs('#gmailTest'));
    assert.match(ui.qs('#connStateGmail').textContent, /ÉCHOUÉ/);
    assert.equal(ui.qs('#gmailTest').disabled, false);
  }
  evidence = good;
  await ui.testConnection('google', 'gmail', ui.qs('#gmailTest'));
  assert.equal(ui.qs('#connStateGmail').textContent, 'TEST RÉEL OK');
  evidence = { ok: true, authenticated: false, provider: 'pipedream' };
  await ui.testPipedream();
  assert.match(ui.qs('#connStatePipedream').textContent, /ÉCHOUÉ/);
});

test('missing GitHub status credentials never imply a failed or successful local training', async t => {
  let state;
  const ui = panel(t, async () => { if (!state) throw Error('GITHUB_DISPATCH_TOKEN_NOT_CONFIGURED'); return state; });
  const el = ui.qs('#qwenTrainingState');
  el.className = 'tag good';
  await ui.syncQwenTrainingState();
  assert.match(el.textContent, /GitHub/);
  assert.ok(!el.classList.contains('good'));
  state = { ok: false, runs: [] };
  await ui.syncQwenTrainingState();
  assert.doesNotMatch(el.textContent, /Non lancé/);
  state = { ok: true, runs: [], track: 'qwen3', mode: 'gpu' };
  await ui.syncQwenTrainingState();
  assert.equal(el.textContent, 'Non lancé');
});

test('only the matching linked account can confirm a return, and the guide never exposes a provider error', async t => {
  let accounts = linked;
  const ui = panel(t, async url => {
    if (url.includes('/google/')) throw Error('private-detail');
    return url.endsWith('/accounts') ? accounts : pd;
  }, '?pd=connected&app=imap');
  await ui.loadConnections();
  assert.ok(ui.qs('#connectionBanner').classList.contains('good'));
  accounts = { ...linked, account_status_degraded: true, reconnect_required: true };
  await ui.loadConnections();
  assert.ok(!ui.qs('#connectionBanner').classList.contains('good'));
  assert.match(ui.qs('#connStatePipedream').textContent, /RECONNEXION/);
  assert.doesNotMatch(ui.qs('#connNoteGmail').textContent, /private-detail/);
});

test('positive project tests require both applications and a real receipt', async t => {
  const valid = { ok: true, provider: 'pipedream', authenticated: true,
    apps: { microsoft_outlook: { reachable: true }, microsoft_onedrive: { reachable: true } } };
  let evidence = { ...valid, apps: {} };
  const ui = panel(t, async () => evidence);
  await ui.testPipedream();
  assert.match(ui.qs('#connStatePipedream').textContent, /ÉCHOUÉ/);
  evidence = valid;
  await ui.testPipedream();
  assert.equal(ui.qs('#connStatePipedream').textContent, 'TEST RÉEL OK');
  assert.equal(ui.qs('#pipedreamTest').disabled, false);
});

test('nonlegacy profile never consults a historical GitHub training status', async t=>{
  let calls=0;
  const ui=panel(t,async()=>{calls++;throw Error('legacy query forbidden');},'',false);
  await ui.syncQwenTrainingState();
  assert.equal(calls,0);
});
