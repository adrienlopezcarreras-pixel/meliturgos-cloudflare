import {mountChatChannelFilter} from '../src/pages/chat-channel-filter.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import vm from 'node:vm';
import { onRequestGet } from '../src/pages/full-interface-v2.js';
import { AUDIT_VIEWPORTS, readOnlyRoute, releaseAuditReport } from '../scripts/ui-production-audit.mjs';
import { PANELS, readDeployment, liveReceipts } from '../scripts/ui-browser-checks.mjs';

const origin = 'https://mel.example';
const sha = 'a'.repeat(40);
const row = { path: '/professor', panel: 'chat', viewport: 'desktop', focus_restored: true, horizontal_scroll: false,
  controls: [{ id: 'tab', tag: 'button', navigation: 'chat', accessible_name: true, focusable: true, disabled: false }],
  errors: [], loaded: true, navigation_ok: true, keyboard_complete: true };
// The release contract now requires all panels on both viewports plus
// activity evidence, not merely a matching pair for the chat panel.
const mobile = { ...row, viewport: 'mobile' };
const completeObservations = () => AUDIT_VIEWPORTS.flatMap(({name: viewport}) =>
  [{path: '/', panel: null}, ...PANELS.map(panel => ({path: '/professor', panel}))].map(page => ({
    ...row, ...page, viewport, tested_sha: sha,
    controls: [{...row.controls[0], id: page.panel || 'home', navigation: page.panel}],
    ...(page.panel === 'overview' ? { activity: { status: 'PASS', events_checked: 2 } } : {}),
  })));
const isMobileChat = r => r.viewport === 'mobile' && r.panel === 'chat';

test('release evidence pairs each observed panel and rejects missing, stale or blocked observations', () => {
  const observations = completeObservations();
  const valid = releaseAuditReport(observations, { sha, baseUrl: origin + '/?proof=redacted' });
  assert.equal(valid.base_url, origin);
  assert.equal(valid.conclusive, true);
  for (const change of [{ panel: 'overview' }, { controls: [] }, { focus_restored: null }, { keyboard_complete: false },
    { loaded: false }, { navigation_ok: false }, { tested_sha: 'b'.repeat(40) }, { controls: [{}] }]) {
    assert.equal(releaseAuditReport(observations.map(r => isMobileChat(r) ? {...r, ...change} : r), { sha }).conclusive, false);
  }
  assert.equal(releaseAuditReport([...observations, mobile], { sha }).conclusive, false);
  assert.equal(releaseAuditReport([row, mobile], { sha }).conclusive, false);
  assert.equal(releaseAuditReport(observations, { sha: '' }).conclusive, false);
  assert.equal(releaseAuditReport(observations.filter(r => !isMobileChat(r)), { sha }).conclusive, false);
  assert.equal(releaseAuditReport(observations.map(r => r.panel === 'overview' && r.viewport === 'mobile'
    ? {...r, activity: {status: 'BLOCKED', events_checked: 0}} : r), {sha}).conclusive, false);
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
  const pages = completeObservations().map(page => ({ ...page, aborted: [] }));
  const finalize = (after, blocked_calls = 0) => finalizeUiAudit(pages, { findings: [], blocked_calls }, releaseAuditReport, { before: sha, after, baseUrl: origin });
  assert.equal(finalize(sha).release.read_only_checks_passed, true);
  assert.equal(finalize('b'.repeat(40)).release.conclusive, false);
  assert.equal(finalize(null).release.sha_pinned, false);
  assert.equal(finalize(sha, 1).release.read_only_checks_passed, false);
});

test('chat restores one unread owner update after history, stream and clock drift, with no message replay',async()=>{
 const html=await (await onRequestGet()).text();
 const dom=new JSDOM(html,{url:origin,pretendToBeVisual:true,runScripts:'outside-only'});
 try{
  const js=html.slice(html.indexOf('const coreReadKey='),html.indexOf('let autonomyRefreshFlight='));
  const window=dom.window;
  window.chatChannel=mountChatChannelFilter({log:window.document.querySelector('#chatlog'),controls:window.document.querySelector('#chatChannelFilter'),storage:window.localStorage});
  window.eval("const qs=s=>document.querySelector(s);let chatActiveController=null;"+js+
   ";window.paint=showCoreMessages;window.hold=x=>chatActiveController=x;");
  const doc=window.document,log=doc.querySelector('#chatlog');
  const at=Date.now()+3600000,notice={at,key:'test',title:'Teacher',text:'<script>bad</script>'};
  window.hold(true);window.paint([notice],at);
  assert.equal(log.querySelectorAll('.core-notice').length,0);
  window.hold(false);window.paint();assert.equal(log.querySelectorAll('.core-notice').length,1);
  log.replaceChildren();window.paint();
  for(let i=0;i<40;i++)window.paint([{...notice,text:'nouvelle étape'}],at);
  assert.equal(log.querySelectorAll('.core-notice').length,1);
  assert.match(log.textContent,/nouvelle étape/);assert.equal(log.querySelector('script'),null);
  log.querySelector('.core-notice button:last-child').click();
  window.paint();assert.equal(log.querySelectorAll('.core-notice').length,0);
 }finally{dom.window.close();}
});

