#!/usr/bin/env node
// MEL-UI-AUDIT (production, read-only): open MEL's real pages in a browser
// with the exact-SHA release-smoke identity, switch to every panel (a pure
// client-side tab change, never a mutation) and record what the owner would
// see broken: JavaScript errors, API calls failing on the server, and panels
// still stuck on a loading placeholder. API calls the read-only identity may
// not make answer 401/403: they are BLOCKED, never counted as failures.
// Usage: BASE_URL=… MEL_PARALLEL_PROOF=… node scripts/ui-production-audit.mjs > report.json

import { classifyCompanionHardwareControl } from '../src/api/native-companion-fallback.js';

export const PAGES = ['/', '/professor'];
import { PANELS, readDeployment, pairedObservations, openPanel, measureControls, finalizeUiAudit } from './ui-browser-checks.mjs';
const LOADING_RE = /^(chargement…?|chargement\.\.\.|lecture de l’état…|vérification…|état à charger…)$/i;
const SETTLE_MS = 6000;
// Requested by every panel; never evidence that a given panel loaded its data.
const SHARED_API = new Set(['/api/learning/progress']);

/** Pure classification, unit-tested: raw browser observations → report. */
export function summarizeUiAudit(observations = []) {
  const findings = [];
  let blocked = 0;
  let stuckBlocked = 0;
  let checked = 0;
  for (const page of observations) {
    for (const error of page.errors || []) findings.push({ code: 'UI_JS_ERROR', detail: `${page.path}${page.panel ? '#' + page.panel : ''} : ${String(error).slice(0, 200)}` });
    for (const call of page.responses || []) {
      checked++;
      if (call.status === 401 || call.status === 403) { blocked++; continue; }
      if (call.status >= 500) findings.push({ code: 'UI_API_SERVER_ERROR', detail: `${page.path} → ${call.method} ${call.path} HTTP ${call.status}` });
    }
    // Production proof 26/10: under the read-only identity most panels never
    // request their own data (only the shared progress call). A placeholder
    // there proves nothing about MEL: it is BLOCKED, not a finding.
    const ownCalls = new Set((page.responses || []).map(call => call.path).filter(path => !SHARED_API.has(path)));
    if (!ownCalls.size) { stuckBlocked += (page.stuck || []).length; continue; }
    for (const id of page.stuck || []) findings.push({ code: 'UI_STUCK_LOADING', detail: `${page.path}#${page.panel || '-'} : #${id} reste en chargement` });
  }
  // One finding per distinct problem, however many panels repeat it.
  const unique = [...new Map(findings.map(row => [row.code + row.detail.replace(/#[a-z-]+ :/, ':'), row])).values()];
  return { schema: 'mel.ui-production-audit/v1', pages: observations.length, api_calls: checked, blocked_calls: blocked, blocked_stuck: stuckBlocked, findings: unique.slice(0, 40) };
}


// A separate offline recipe: no mutating browser click, no physical-hardware
// success claim from software mocks, and no second Companion dispatch.
export function offlineHardwareControlReceipt(observations = []) {
 const controls=['screen','keyboard','mouse','stop'];
 const rows=controls.map(control=>{
   const observation=(Array.isArray(observations)?observations:[])
     .find(row=>row?.control===control);
   return classifyCompanionHardwareControl(control, observation || {});
 });
 const count=status=>rows.filter(row=>row.status===status).length;
 return {schema:'mel.ui-hardware-offline-receipt/v1',controls:rows,
   pass:count('PASS'),blocked:count('BLOCKED'),mutations_performed:0,
   simulated_physical_passes:0};
}

// MEL-UI-AUDIT-01: executable inventory of the visible controls. Each button
// is linked to the script that handles it (directly or through its form), the
// API paths that handler calls, and whether it would mutate (non-GET).
export function inventoryControls(html) {
  const source = String(html || '');
  const script = [...source.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]).join('\n');
  const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const reference = id => new RegExp(`(#${escape(id)}\\b|getElementById\\(['"]${escape(id)}['"]\\))`);
  const controls = [];
  const seenControlIds = new Set();
  for (const match of source.matchAll(/<button\b([^>]*)>/g)) {
    const id = match[1].match(/\bid="([^"]+)"/)?.[1];
    if (!id) continue;
    const duplicate_id = seenControlIds.has(id);
    seenControlIds.add(id);
    let via = null, at = script.search(reference(id));
    if (at >= 0) via = 'script';
    else if (/\btype="submit"/.test(match[1])) {
      const form = source.slice(0, match.index).match(/<form\b[^>]*\bid="([^"]+)"[^>]*>(?![\s\S]*<\/form>)/)?.[1];
      if (form && (at = script.search(reference(form))) >= 0) via = 'form';
    }
    const handler = at >= 0 ? script.slice(at, at + 700) : '';
    // These shared POST helpers are far from the selector declarations.
    // Never infer a read from a nearby, unrelated script fragment.
    if (id === 'melFullNextMission' || id === 'melFullDeleteMission') {
      const next = id === 'melFullNextMission';
      const alias = next ? 'nextMission' : 'deleteMission';
      const path = '/api/gen2/autonomy/' + (next ? 'next-mission' : 'delete-mission');
      const bound = script.includes(alias + "=qs('#" + id + "')") &&
        script.split('\n').some(line => line.includes(alias + '.onclick=') &&
          line.includes("autonomyAction(" + alias + ",'" + path + "'"));
      controls.push({ id, duplicate_id, handled: bound, via: bound ? 'script' : null,
        api: bound ? [path] : [], mutating: true });
      continue;
    }
    // MAX controls call a shared guarded POST helper. A lookup or a label
    // update is not a handler, and this action is never safe to click in audit.
    if(id==='melFullMax'||id==='mobileMax'){
      const alias=id==='melFullMax'?'topMax':'mobileMax';
      const bound=new RegExp('\\b'+alias+'\\.onclick=\\(\\)=>requestMaxLaunch\\('+alias+',').test(script)
        &&script.includes("autonomyAction(button,'/api/gen2/autonomy/max',{enabled:!view.active,expected_engine:'MAX3_ONLY',...binding}");
      controls.push({id,duplicate_id,handled:bound,via:bound?'script':null,api:bound?['/api/gen2/autonomy/max']:[],mutating:true});
      continue;
    }
    controls.push({ id, duplicate_id, handled: via !== null, via,
      api: [...new Set([...handler.matchAll(/['"](\/api\/[A-Za-z0-9/_.-]+)/g)].map(m => m[1]))].slice(0, 6),
      mutating: /method:\s*['"](?:POST|PUT|PATCH|DELETE)['"]/i.test(handler) });
  }
  return controls;
}

// Receipt per control: FAIL without a handler or with a JavaScript error,
// BLOCKED when its action would mutate (never clicked by a read-only audit),
// PASS otherwise. No unauthorized mutation is ever performed.
export function controlReceipt(controls = [], { jsErrors = [] } = {}) {
  const rows = controls.map(control => ({ id: control.id, api: control.api,
    status: !control.handled || control.duplicate_id || jsErrors.length ? 'FAIL' : control.mutating ? 'BLOCKED' : 'PASS' }));
  const count = status => rows.filter(row => row.status === status).length;
  return { schema: 'mel.ui-control-receipt/v1', controls: rows, pass: count('PASS'), fail: count('FAIL'), blocked: count('BLOCKED'), mutations_performed: 0 };
}

// MEL-UI-AUDIT-02: browser recipe of the chat and media journeys. Each step
// (send, stream, interrupt, resume, attachment) must keep the requested mode
// and the references, and its render must say RESULT or ERROR — an error is
// never shown as a result.
export const CHAT_JOURNEY_STEPS = ['send', 'stream', 'interrupt', 'resume', 'attachment'];
export function chatJourneyReceipt(steps = []) {
  const rows = CHAT_JOURNEY_STEPS.map(step => {
    const matches = (Array.isArray(steps) ? steps : []).filter(row => row?.step === step);
    if (!matches.length) return { step, status: 'BLOCKED', reason: 'NOT_OBSERVED' };
    if (matches.length !== 1) return { step, status: 'FAIL', problems: ['AMBIGUOUS_OBSERVATION'] };
    const seen = matches[0];
    const problems = [];
    const present = value => typeof value === 'string' && value.trim().length > 0;
    const reference = ref => typeof ref === 'string' ? ref : ref?.url;
    const missing = !present(seen.requested_mode) || !present(seen.mode) || typeof seen.failed !== 'boolean'
      || !present(seen.archived_outcome) || seen.sent_references == null || seen.references == null;
    if (present(seen.requested_mode) && present(seen.mode) && seen.mode !== seen.requested_mode) problems.push('MODE_LOST');
    if ([seen.sent_references, seen.references].some(list => list != null &&
      (!Array.isArray(list) || !list.every(ref => present(reference(ref)))))) {
      problems.push('INVALID_REFERENCES');
    } else if (seen.sent_references && seen.references) {
      const kept = new Set(seen.references.map(reference));
      if (seen.sent_references.some(ref => !kept.has(reference(ref)))) problems.push('REFERENCE_LOST');
    }
    if (!['RESULT', 'ERROR', 'PARTIAL_ERROR'].includes(seen.outcome)) problems.push('OUTCOME_UNMARKED');
    if (seen.failed === true && seen.outcome === 'RESULT') problems.push('ERROR_RENDERED_AS_RESULT');
    if (seen.failed === false && ['ERROR','PARTIAL_ERROR'].includes(seen.outcome)) problems.push('RESULT_RENDERED_AS_ERROR');
    if (present(seen.archived_outcome) && seen.archived_outcome !== seen.outcome) problems.push('ARCHIVE_OUTCOME_MISMATCH');
    if (missing && !problems.length) return { step, status: 'BLOCKED', reason: 'INCOMPLETE_EVIDENCE' };
    return { step, status: problems.length ? 'FAIL' : 'PASS', problems };
  });
  const count = status => rows.filter(row => row.status === status).length;
  return { schema: 'mel.ui-chat-journey/v1', steps: rows, pass: count('PASS'), fail: count('FAIL'), blocked: count('BLOCKED') };
}

// MEL-UI-AUDIT-07: accessibility and release-path regression. Keyboard,
// focus, navigation, disabled states and restoration are checked on desktop
// and mobile, and the report names the exact SHA it was run against — a
// report with no SHA proves nothing about what is deployed.
export const AUDIT_VIEWPORTS = Object.freeze([
  Object.freeze({ name: 'desktop', width: 1440, height: 900 }),
  Object.freeze({ name: 'mobile', width: 390, height: 844 }),
]);

export function accessibilityFindings(observation = {}) {
  const findings = [];
  const where = `${observation.path || '/'}#${observation.panel || '-'} (${observation.viewport || 'desktop'})`;
  for (const control of Array.isArray(observation.controls) ? observation.controls : []) {
    const id = String(control?.id || '?');
    if (!control?.accessible_name) findings.push({ code: 'UI_CONTROL_WITHOUT_ACCESSIBLE_NAME', detail: `${where} : #${id}` });
    if (control?.focusable === false && control?.disabled !== true) findings.push({ code: 'UI_CONTROL_NOT_KEYBOARD_REACHABLE', detail: `${where} : #${id}` });
    // A disabled control must be inert: reachable by reading, never by tabbing.
    if (control?.disabled === true && control?.focusable === true) findings.push({ code: 'UI_DISABLED_CONTROL_STILL_FOCUSABLE', detail: `${where} : #${id}` });
  }
  if (observation.focus_restored === false) findings.push({ code: 'UI_FOCUS_NOT_RESTORED', detail: where });
  if (observation.horizontal_scroll === true) findings.push({ code: 'UI_HORIZONTAL_SCROLL', detail: where });
  return findings;
}

// MEL-UI-AUDIT-03. Compare the displayed window with each fresh GET. Keep
// mission IDs, messages, event labels and raw responses out of the receipt.
export function activityJourneyReceipt({ first, second, steps, blocked } = {}) {
  const result = (status, events_checked = 0) => ({ status, events_checked });
  if (blocked === true) return result('BLOCKED');
  const required = ['folded','expanded','scrolled','closed','reopened','refreshed'];
  if (!required.every(k => steps?.[k] === true)) return result('FAIL');
  const same = (rows, expected) => Array.isArray(rows) && rows.length === expected.length
    && expected.every((v, i) => rows[i] === v);
  let checked = 0, incomplete = false;
  for (const { api, dom } of [first || {}, second || {}]) {
    if (api?.ok !== true || dom?.separate !== true || dom.stale !== false ||
        !Array.isArray(api.jobs) || !Array.isArray(api.timeline) ||
        !api.jobs.every(j => j?.id && ['ACTIVE','WAITING','TERMINAL'].includes(j.queue_state)) ||
        new Set(api.jobs.map(j => j.id)).size !== api.jobs.length) return result('FAIL');
    const pending = api.jobs.filter(j => j.queue_state === 'WAITING');
    const active = api.jobs.filter(j => j.queue_state === 'ACTIVE');
    const visible = api.jobs.filter(j => j.queue_state !== 'WAITING').slice(0, 12);
    const label = j => (j.roadmap_id || j.id) + ' · ' + j.status;
    if (active.length > 1 || dom.active !== active.length || api.counts?.active !== active.length ||
        dom.waiting !== pending.length || api.counts.waiting !== pending.length ||
        !same(dom.jobs, visible.map(j => j.id)) ||
        !same(dom.activeRows, active.map(label)) || !same(dom.waitingRows, pending.map(label))) return result('FAIL');
    const log = api.timeline;
    if (log.some(e => !e?.stage_text)) return result('FAIL');
    const labels = log.map(e => e.stage_text + ' · ' + (e.status || '') + ' · ' + (e.evolution_id || '')
      + (e.repeat > 1 ? ' ×' + e.repeat : ''));
    if (!same(dom.events, labels.map(text => text.trim()))) return result('FAIL');
    checked += log.length;
    if (!log.length || !visible.length) incomplete = true;
  }
  return result(incomplete ? 'BLOCKED' : 'PASS', checked);
}

async function activityDom(panel) {
  return panel.evaluate(root => {
    const active = root.querySelector('.act-queue-columns > div:first-child');
    const waiting = root.querySelector('.act-waiting-passive');
    const journal = [...root.querySelectorAll('.act-sec')].find(section =>
      section.querySelector('.act-title')?.textContent.startsWith('Journal ('));
    const labels = parent => [...parent.querySelectorAll(':scope > .act-kv')].map(el => el.textContent);
    const a = active?.querySelector('strong')?.textContent.match(/\((\d+)\/1\)/);
    const w = waiting?.querySelector('summary')?.textContent.match(/\((\d+)\)/);
    if (!a || !w || !journal) return null;
    return {
      active:Number(a[1]), waiting:Number(w[1]), activeRows:labels(active), waitingRows:labels(waiting),
      separate:!active.contains(waiting) && !waiting.contains(active),
      stale:!!root.querySelector('.act-stale'),
      jobs:[...root.querySelectorAll('details.act-job')].map(el => el.dataset.activityJob),
      events:[...journal.querySelectorAll('.act-ev')].map(el => [...el.childNodes].slice(1)
        .filter(n => n.nodeName !== 'DIV').map(n => n.textContent).join('').trim()),
    };
  });
}

// The Cloud panel deliberately has no historical disclosures. Check its
// actual rows against two independent reads, without exporting their text.
export function cloudViewReceipt(api, view) {
  const cloud = api?.max3_cloud;
  if (api?.ok !== true || cloud?.enabled !== true || cloud.available !== true) return 'BLOCKED';
  if (!view?.isolated || !/^[a-f0-9]{40}$/.test(cloud.sha) ||
      !view.summary?.startsWith('Version ' + cloud.sha.slice(0,12)) ||
      !Array.isArray(cloud.receipts) || !Array.isArray(view.rows) ||
      view.rows.length !== cloud.receipts.length || !Number.isSafeInteger(cloud.counts?.running) ||
      cloud.counts.running < 0 || cloud.counts.running > 1) return 'FAIL';
  const labels = new Map([['TESTED','tests réussis'],['PROPOSAL_TESTED','proposition testée'],
    ['RUNNING','prise en charge récente'],['FAILED','échec'],['CLAIM_STALE','prise en charge non active']]);
  const seen = new Set();
  for (const [i,r] of cloud.receipts.entries()) {
    const row = view.rows[i];
    if (!r?.id || seen.has(r.id) || !labels.has(r.status) || !Number.isSafeInteger(r.run_id) || r.run_id <= 0 ||
        row?.id !== r.id || row.label !== labels.get(r.status) ||
        row.href !== 'https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/actions/runs/' + r.run_id)
      return 'FAIL';
    seen.add(r.id);
  }
  if (cloud.receipts.some(r => ['TESTED','PROPOSAL_TESTED'].includes(r.status)) && !view.disclaimer)
    return 'FAIL';
  if (api.control?.reason === 'OWNER_STOP' && !view.title?.includes('En pause à ta demande')) return 'FAIL';
  return seen.size ? 'PASS' : 'BLOCKED';
}

async function cloudDom(panel) {
  return panel.evaluate(root => ({
    isolated: root.querySelectorAll('.act-sec').length === 1 &&
      !root.querySelector('.act-stale,.act-job,.act-waiting-passive,.act-queue-columns') &&
      ![...document.querySelectorAll('#melFullNextMission,#melFullDeleteMission,#melClearActivity,#mobileClearActivity')]
        .some(el => el.getClientRects().length),
    title:root.querySelector('.act-title')?.textContent,
    summary:root.querySelector('.act-kv')?.textContent,
    disclaimer:root.textContent.includes('Livraison de code non vérifiée.'),
    rows:[...root.querySelectorAll('.act-ev')].map(row => ({
      id:row.querySelector('b')?.textContent,
      label:row.querySelector('b')?.nextSibling?.textContent?.split('·')[1]?.trim(),
      href:row.querySelector('a')?.getAttribute('href'),
    })),
  }));
}

// Only navigation and disclosure controls. readOnlyRoute remains installed
// for the entire journey. A refused read never counts as a successful test.
export async function observeActivityJourney(page) {
  const unavailable = () => activityJourneyReceipt({blocked:true});
  const failed = () => activityJourneyReceipt();
  const timeout = 3000;
  const press = button => button.press('Enter', {timeout});
  try {
    const mobile = await page.locator('#mobileActivityAutonomy').isVisible();
    const button = page.locator(mobile ? '#mobileActivityAutonomy' : '#melFullActivity');
    const panel = page.locator(mobile ? '#mobileActivityPanel' : '#desktopActivityBody');
    if (!mobile && !await button.isVisible()) await press(page.locator('.advanced-controls > summary').first());
    if (!await button.isVisible() || !await button.isEnabled()) return unavailable();
    const origin = new URL(page.url()).origin;
    const read = async () => {
      const [response] = await Promise.all([
        page.waitForResponse(r => {
          const url = new URL(r.url());
          return r.request().method() === 'GET' && url.origin === origin &&
            url.pathname === '/api/gen2/autonomy/activity';
        }, {timeout:14000}),
        press(button),
      ]);
      if ([401,403].includes(response.status())) return null;
      if (response.status() !== 200) throw Error('UI_ACTIVITY_RESPONSE');
      const api = await response.json();
      if (api?.ok !== true) throw Error('UI_ACTIVITY_UNAVAILABLE');
      const ready = api.max3_cloud?.enabled ? '.act-title' : '.act-foot';
      await panel.locator(ready).first().waitFor({state:'visible',timeout});
      return api;
    };
    const api = await read();
    if (!api) return unavailable();
    if (api.max3_cloud?.enabled) {
      const firstStatus = cloudViewReceipt(api, await cloudDom(panel));
      if (firstStatus !== 'PASS') return {status:firstStatus,events_checked:0};
      const prior = await panel.locator('.act-title').first().elementHandle({timeout});
      await press(mobile ? button : page.locator('#desktopActivityClose'));
      if (await panel.isVisible()) return failed();
      const next = await read();
      if (!next) return unavailable();
      await prior.waitForElementState('hidden', {timeout});
      if (await prior.evaluate(el => el.isConnected) || next.max3_cloud?.sha !== api.max3_cloud.sha) return failed();
      const status = cloudViewReceipt(next, await cloudDom(panel));
      return {status,cloud_sha:api.max3_cloud.sha,events_checked:status === 'PASS'
        ? api.max3_cloud.receipts.length + next.max3_cloud.receipts.length : 0};
    }
    const first = {api,dom:await activityDom(panel)};
    if (!first.dom || !Array.isArray(api.jobs)) return failed();
    if (!api.jobs.length) return unavailable();
    const item = panel.locator('details.act-job').first();
    if (!await item.count()) return api.jobs.every(j => j.queue_state === 'WAITING') ? unavailable() : failed();
    const summary = item.locator(':scope > summary');
    const expanded = () => item.evaluate(el => el.open);
    if (!await expanded()) await press(summary);
    await press(summary);
    const steps = {folded:!await expanded()};
    await press(summary);
    steps.expanded = await expanded();
    const scroll = await panel.evaluate(root => {
      const scroller = root.closest('#desktopActivityPanel') || root;
      const el = scroller.scrollHeight > scroller.clientHeight ? scroller : document.scrollingElement;
      const max = el.scrollHeight - el.clientHeight;
      if (max <= 1) return null;
      const from = el.scrollTop;
      el.scrollTop = from > max / 2 ? 0 : max;
      return Math.abs(el.scrollTop - from) > 0;
    });
    if (scroll === null) return unavailable();
    steps.scrolled = scroll;
    const beforeClose = await activityDom(panel);
    if (JSON.stringify(beforeClose) !== JSON.stringify(first.dom)) return failed();
    const footer = await panel.locator('.act-foot').elementHandle({timeout});
    await press(mobile ? button : page.locator('#desktopActivityClose'));
    steps.closed = !await panel.isVisible();
    if (!steps.closed) return failed();
    const refreshed = await read();
    if (!refreshed) return unavailable();
    await footer.waitForElementState('hidden', {timeout});
    steps.refreshed = await footer.evaluate(el => !el.isConnected);
    steps.reopened = await panel.isVisible();
    return activityJourneyReceipt({first,second:{api:refreshed,dom:await activityDom(panel)},steps});
  } catch { return failed(); }
}

export function releaseAuditReport(observations = [], { sha = '', baseUrl = '' } = {}) {
  const rows = Array.isArray(observations) ? observations.map(r => r ?? {}) : [];
  const findings = rows.flatMap(row => {
    const issues = accessibilityFindings(row);
    const detail = [row.path, row.panel, row.viewport].filter(Boolean).join(' ');
    if (row.activity && !['PASS','BLOCKED'].includes(row.activity.status)) issues.push({code:'UI_ACTIVITY_JOURNEY_FAILED',detail});
    if (row.loaded && row.navigation_ok === false) issues.push({ code: 'UI_NAVIGATION_FAILED', detail });
    if (row.loaded && row.keyboard_complete === false) issues.push({ code: 'UI_KEYBOARD_INCOMPLETE', detail });
    return issues;
  });
  const unique = [...new Map(findings.map(row => [row.code + row.detail, row])).values()];
  const viewports = [...new Set(rows.map(row => row.viewport).filter(Boolean))];
  const activity = rows.filter(r => r.activity).map(r => ({
    viewport:r.viewport,
    status:['BLOCKED','PASS'].includes(r.activity.status) ? r.activity.status : 'FAIL',
    events_checked:Number.isSafeInteger(r.activity.events_checked) ? r.activity.events_checked : 0,
  }));
  const complete = pairedObservations(rows, AUDIT_VIEWPORTS);
  const activityComplete = AUDIT_VIEWPORTS.every(v => {
    const overview = rows.find(r => r.viewport === v.name && r.path === '/professor' && r.panel === 'overview');
    return overview?.activity?.status === 'PASS' &&
      (!overview.activity.cloud_sha || overview.activity.cloud_sha === sha) && Number.isSafeInteger(overview.activity.events_checked)
      && overview.activity.events_checked >= 2;
  }) && activity.length === AUDIT_VIEWPORTS.length;
  const pinned = /^[a-f0-9]{40}$/i.test(String(sha || ''))
    && rows.every(r => !('tested_sha' in r) || r.tested_sha === sha.toLowerCase());
  return {
    schema: 'mel.ui-release-audit/v1',
    // Never present an unpinned run as proof about a deployed revision.
    tested_sha: pinned ? String(sha).toLowerCase() : null,
    sha_pinned: pinned,
    base_url: URL.canParse(baseUrl) ? new URL(baseUrl).origin : null,
    viewports,
    viewports_complete: complete,
    findings: unique.slice(0, 40),
    activity,
    conclusive: pinned && complete && activityComplete && rows.length > 0,
  };
}

// Never put credential headers on a browser context. A redirect or external
// resource must not be able to carry them away from the audited origin.
export async function readOnlyRoute(route, origin, headers, aborted) {
  const request = route.request();
  const url = new URL(request.url());
  if (url.origin !== origin || request.method() !== 'GET' || url.username || url.password) {
    aborted.push(url.origin === origin ? request.method() + ' ' + url.pathname : 'FOREIGN_ORIGIN');
    return route.abort();
  }
  if (!Object.keys(headers).length) {
    if (route.request().method() === 'GET') return route.continue();
  }
  try {
    const response = await route.fetch({ headers: { ...request.headers(), ...headers }, maxRedirects: 0, timeout: 15000 });
    if (response.status() >= 300 && response.status() < 400) {
      aborted.push('REDIRECT');
      return route.abort();
    }
    await route.fulfill({ response });
  } catch {
    aborted.push('NETWORK_ERROR');
    await route.abort().catch(() => {});
  }
}

export async function observe(browser, baseUrl, headers, path, panel, viewport = AUDIT_VIEWPORTS[0], settleMs = SETTLE_MS) {
  const { width, height, name } = viewport;
  const context = await browser.newContext({ viewport: { width, height }, serviceWorkers: 'block' });
  try {
    const page = await context.newPage();
    const errors = [];
    const responses = [];
    const aborted = [];
    // Requests this audit aborts (non-GET) reject as "Failed to fetch"; they
    // are the audit's own read-only guard, not a defect of the page.
    page.on('pageerror', error => { if (!/failed to fetch/i.test(error.message)) errors.push(error.message); });
    page.on('response', response => {
      const url = new URL(response.url());
      if (url.origin === new URL(baseUrl).origin && url.pathname.startsWith('/api/')) {
        responses.push({ method: response.request().method(), path: url.pathname, status: response.status() });
      }
    });
    const origin = new URL(baseUrl).origin;
    await context.route('**/*', route => readOnlyRoute(route, origin, headers, aborted));
    await context.routeWebSocket('**/*', socket => socket.close());
    const response = await page.goto(baseUrl + path, { waitUntil: 'domcontentloaded', timeout: 45000 });
    const loaded = response?.status() === 200 && new URL(page.url()).origin === origin;
    const navigation_ok = loaded && await openPanel(page, panel);
    await page.waitForTimeout(settleMs);
    const measured = navigation_ok ? await measureControls(page, inventoryControls(await page.content())) : { controls: [] };
    const stuck = await page.evaluate(source => {
      const re = new RegExp(source, 'i');
      const visible = el => el.offsetParent !== null;
      // Only the open panel: header elements depend on loaders this panel never ran.
      const scope = document.querySelector('section.view.active') || document;
      return [...scope.querySelectorAll('[id]')]
        .filter(el => el.children.length === 0 && visible(el) && re.test(el.textContent.trim()))
        .map(el => el.id).slice(0, 20);
    }, LOADING_RE.source);
    const activity = path === '/professor' && panel === 'overview'
      ? navigation_ok ? await observeActivityJourney(page) : activityJourneyReceipt({blocked:true}) : null;
    return { path, panel, viewport: name, loaded, navigation_ok, errors, responses,
      stuck: navigation_ok ? stuck : [], aborted, ...measured, ...(activity ? {activity} : {}) };
  } finally { await context.close(); }
}

async function main() {
  const baseUrl = String(process.env.BASE_URL || '').replace(/\/$/, '');
  const proof = String(process.env.MEL_PARALLEL_PROOF || '');
  if (!/^https:\/\//.test(baseUrl) || proof.length < 32) throw new Error('UI_AUDIT_CONFIG_MISSING');
  const { chromium } = await import('playwright-core').catch(() => import('playwright'));
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  const headers = { 'x-mel-release-smoke': '1', 'x-mel-parallel-proof': proof };
  const observations = [];
  const before = await readDeployment(baseUrl, headers);
  try {
    for (const viewport of AUDIT_VIEWPORTS) {
      observations.push(await observe(browser, baseUrl, headers, '/', null, viewport));
      for (const panel of PANELS) observations.push(await observe(browser, baseUrl, headers, '/professor', panel, viewport));
    }
  } finally {
    await browser.close();
  }
  const after = await readDeployment(baseUrl, headers);
  const report = finalizeUiAudit(observations, summarizeUiAudit(observations), releaseAuditReport, { before, after, baseUrl });
  if (process.env.UI_AUDIT_TRACE) console.error(JSON.stringify(observations.map(o => ({ panel: o.panel, responses: o.responses, aborted: o.aborted })), null, 1));
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(error => { console.error(error.message); process.exit(1); });
}
