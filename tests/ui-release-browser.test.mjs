import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import vm from 'node:vm';
import { onRequestGet } from '../src/pages/full-interface-v2.js';
import { readOnlyRoute, releaseAuditReport } from '../scripts/ui-production-audit.mjs';
import { readDeployment, liveReceipts } from '../scripts/ui-browser-checks.mjs';

const origin = 'https://mel.example';
const sha = 'a'.repeat(40);
const row = { path: '/professor', panel: 'chat', viewport: 'desktop', focus_restored: true, horizontal_scroll: false,
  controls: [{ id: 'tab', tag: 'button', navigation: 'chat', accessible_name: true, focusable: true, disabled: false }],
  errors: [], loaded: true, navigation_ok: true, keyboard_complete: true };
const mobile = { ...row, viewport: 'mobile' };

test('release evidence pairs each observed panel and rejects missing, stale or blocked observations', () => {
  const valid = releaseAuditReport([row, mobile], { sha, baseUrl: origin + '/?proof=redacted' });
  assert.equal(valid.base_url, origin);
  assert.equal(valid.conclusive, true);
  for (const change of [{ panel: 'overview' }, { controls: [] }, { focus_restored: null }, { keyboard_complete: false },
    { loaded: false }, { navigation_ok: false }, { tested_sha: 'b'.repeat(40) }, { controls: [{}] }]) {
    assert.equal(releaseAuditReport([row, { ...mobile, ...change }], { sha }).conclusive, false);
  }
  assert.equal(releaseAuditReport([row, mobile, mobile], { sha }).conclusive, false);
  assert.equal(releaseAuditReport([row, mobile], { sha: '' }).conclusive, false);
});

test('release proof uses only the deployed revision returned by an exact code self-check', async () => {
  const fixture = async (data, status = 200) => readDeployment(origin, {}, async (url, opts) => {
    assert.equal(url.pathname, '/api/gen2/code/self-check');
    assert.equal(opts.redirect, 'error');
    return Response.json(data, { status });
  });
  const result = { ok: true, exact_deployment_identity_known: true, sha: 'b'.repeat(40), deployed_sha: sha };
  assert.equal(await fixture(result), sha);
  for (const data of [{ ok: false }, { deployed_sha: null }, { deployed_sha: 'main' }, { exact_deployment_identity_known: false }]) {
    assert.equal(await fixture({ ...result, ...data }), null);
  }
  assert.equal(await fixture(result, 403), null);
  assert.equal(await readDeployment(origin, {}, () => { throw Error('offline'); }), null);
});

test('the browser does not send proof headers off-origin or on a write or follow a redirect', async () => {
  const calls = [];
  const drive = (url, method, status) => readOnlyRoute({
    request: () => ({ method: () => method, url: () => url, headers: () => ({}) }),
    abort: () => calls.push('abort'), continue: () => calls.push('continue'),
    fetch: async args => { assert.equal(args.maxRedirects, 0); assert.equal(args.headers.proof, 'fixture'); calls.push('get'); return { status: () => status }; },
    fulfill: () => calls.push('fulfill'),
  }, origin, { proof: 'fixture' }, []);
  await drive('https://mel.example.untrusted.invalid/', 'GET', 200);
  await drive(origin, 'POST', 200);
  await drive(origin, 'GET', 307);
  await drive(origin, 'GET', 200);
  assert.deepEqual(calls, ['abort', 'abort', 'get', 'abort', 'get', 'fulfill']);
});

test('visible controls without a verified action and mutating controls remain blocked', () => {
  const control = row.controls[0];
  const receipt = liveReceipts({ ...row, controls: [control,
    { ...control, id: 'save', mutating: true }, { ...control, id: 'other', navigation: null },
    { ...control, id: 'no-name', accessible_name: false }] });
  assert.deepEqual(receipt.controls.map(c => c.status), ['PASS', 'BLOCKED', 'BLOCKED', 'FAIL']);
  assert.equal(receipt.mutations_performed, 0);
});

test('Professor moves the original overview between mobile and desktop without losing its binding', async () => {
  const html = await (await onRequestGet()).text();
  const dom = new JSDOM(html);
  try {
    const doc = dom.window.document;
    const menu = doc.getElementById('mobileMoreMenu');
    assert.equal(doc.getElementById('mobileMoreNav').getAttribute('aria-controls'), menu.id);
    const original = doc.querySelector('#nav [data-view="overview"]');
    let clicks = 0, resize;
    original.onclick = () => { clicks++; };
    const narrow = { matches: true, addEventListener(type, cb) { assert.equal(type, 'change'); resize = cb; } };
    const bind = html.slice(html.indexOf('function bindOverviewNavigation('), html.indexOf('bindOverviewNavigation(document,'));
    vm.runInNewContext(bind + 'bindOverviewNavigation(doc,narrow)', { doc, narrow });
    const overview = menu.querySelector('.more-overview[data-jump="overview"]');
    assert.equal(overview, original);
    assert.equal(overview.type, 'button');
    assert.match(overview.textContent, /Vue d’ensemble/);
    assert.ok(doc.querySelector('section[data-panel="overview"]'));
    overview.click();
    narrow.matches = false;
    resize();
    assert.equal(doc.querySelector('#nav [data-view="overview"]'), original);
    assert.equal(menu.querySelector('[data-jump="overview"]'), null);
    original.click();
    assert.equal(clicks, 2);
    assert.equal(doc.querySelectorAll('button[data-view="overview"]').length, 1);
  } finally { dom.window.close(); }
});

test('a deploy during the audit or a blocked API never receives a successful release receipt', async () => {
  const { finalizeUiAudit } = await import('../scripts/ui-browser-checks.mjs');
  const pages = [row, mobile].map(page => ({ ...page, aborted: [] }));
  const finalize = (after, blocked_calls = 0) => finalizeUiAudit(pages, { findings: [], blocked_calls }, releaseAuditReport, { before: sha, after, baseUrl: origin });
  assert.equal(finalize(sha).release.read_only_checks_passed, true);
  assert.equal(finalize('b'.repeat(40)).release.conclusive, false);
  assert.equal(finalize(null).release.sha_pinned, false);
  assert.equal(finalize(sha, 1).release.read_only_checks_passed, false);
});
