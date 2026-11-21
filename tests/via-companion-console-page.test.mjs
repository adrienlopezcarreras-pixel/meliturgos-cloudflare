import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { renderViaCompanionConsolePage } from '../src/pages/via-companion-console.js';

test('Firefox Companion console uses only the owner-authenticated same-origin MEL routes', () => {
  const html = renderViaCompanionConsolePage();
  assert.ok(html.includes("fetch('/api/computer/v1/status'"));
  assert.ok(html.includes("fetch('/api/computer/v1/proposals'"));
  assert.match(html, /credentials:'same-origin'/);
  assert.match(html, /cache:'no-store'/);
  assert.match(html, /redirect:'error'/);
  assert.doesNotMatch(html, /https:\/\/api\.openai\.com|OPENAI_API_KEY|api\.anthropic\.com|api\.googleapis\.com/);
});

test('Firefox console limits proposals to one bounded click or seven fixed keys', () => {
  const html = renderViaCompanionConsolePage();
  assert.match(html, /windows\.input\.click/);
  assert.match(html, /windows\.input\.key/);
  for (const key of ['escape', 'tab', 'up', 'down', 'left', 'right', 'f5']) {
    assert.ok(html.includes('value="' + key + '"'));
  }
  assert.match(html, /x>30000/);
  assert.match(html, /y>30000/);
  assert.doesNotMatch(html, /keyboard\.type|system\.exec|powershell|cmd\.exe|launch_program/);
});

test('Firefox console never reports a queued proposal as an executed click', () => {
  const html = renderViaCompanionConsolePage();
  assert.match(html, /confirmation native Windows/i);
  assert.match(html, /executed:false|Exécution non confirmée/);
  assert.match(html, /data\.status!=='PENDING'/);
  assert.match(html, /confirmation native Windows/i);
  assert.doesNotMatch(html, /data\.executed\s*=\s*true|executed:\s*true/);
});

test('Firefox console avoids browser storage and unsafe HTML insertion', () => {
  const html = renderViaCompanionConsolePage();
  assert.match(html, /textContent/);
  assert.doesNotMatch(html, /innerHTML|localStorage|sessionStorage|document\.cookie/);
  assert.doesNotMatch(html, /<script\s+src=/i);
  assert.doesNotMatch(html, /<iframe/i);
});

test('Worker exposes the Firefox console only after owner authentication and with a restrictive CSP', async () => {
  const router = await readFile(new URL('../src/router.js', import.meta.url), 'utf8');
  const authOffset = router.indexOf('const auth = requireAuth(request, env);');
  const routeOffset = router.indexOf('url.pathname === "/via-companion"');
  assert.ok(authOffset >= 0);
  assert.ok(routeOffset > authOffset);
  const route = router.slice(routeOffset, routeOffset + 1100);
  assert.match(route, /cache-control.*no-store/);
  assert.match(route, /content-security-policy/);
  assert.match(route, /connect-src 'self'/);
  assert.match(route, /script-src 'unsafe-inline'/);
});

test('Owner-only exact receipt lookup is read-only and reports verified execution only', async () => {
 const source = await readFile(new URL('../src/devices/computer-companion-api.js', import.meta.url), 'utf8');
 const start = source.indexOf('async function ownerCompanionProposalStatus(');
 const end = source.indexOf('async function ownerQueueCompanionProposal(', start);
 assert.ok(start >= 0 && end > start);
 const body = source.slice(start, end);
 assert.match(body, /requireAuth\(request,env\)/);
 assert.match(body, /computer_id/);
 assert.match(body, /request_id/);
 assert.match(body, /device_id=\? AND nonce=\?/);
 assert.match(body, /row\.status==="RECEIVED"/);
 assert.match(body, /receipt\?\.execution_verified===true/);
 assert.doesNotMatch(body, /receipt_json\s*:/);
 assert.doesNotMatch(body, /signature\s*:/);
 assert.ok(source.includes('url.pathname===COMPUTER_ROUTES.proposalsStatus&&request.method==="GET"'));
});

test('Browser can request a signed receipt result but never equates queueing with execution', () => {
 const html = renderViaCompanionConsolePage();
 assert.ok(html.includes("fetch('/api/computer/v1/proposals/status?'"));
 assert.ok(html.includes("data.status==='RECEIVED'&&data.executed===true&&data.execution_verified===true"));
 assert.ok(html.includes("data.receipt_status==='completed'"));
 assert.ok(html.includes('Exécution non confirmée'));
});
