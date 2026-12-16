import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  assessUniversalPilotage,
  describeUniversalPilotage,
  WITHHELD_SCREENSHOT_GUIDANCE
} from '../src/devices/companion-universal-pilotage.js';
import { handleCompanionMcp } from '../src/devices/companion-mcp-readonly.js';

const control = readFileSync(new URL('../src/devices/companion-mcp-control.js', import.meta.url), 'utf8');
const agent = readFileSync(new URL('../src/devices/computer-agent.js', import.meta.url), 'utf8');
const mcp = readFileSync(new URL('../src/devices/companion-mcp-readonly.js', import.meta.url), 'utf8');

test('ordinary Cloudflare, GitHub and Windows administration stays actionable', () => {
  for (const text of ['mel-worker', 'Deploy production', 'nom du jeton']) {
    const verdict = assessUniversalPilotage({ action: 'windows.input.type', payload: { text } });
    assert.equal(verdict.allowed, true, text);
    assert.equal(verdict.code, 'ORDINARY_ADMIN');
  }
  assert.equal(assessUniversalPilotage({
    action: 'windows.input.click', payload: { x: 40, y: 40 }
  }).allowed, true);
  assert.equal(assessUniversalPilotage({
    action: 'windows.input.key', payload: { key: 'ENTER' }
  }).code, 'ORDINARY_ADMIN');
  for (const window_title of ['Workers & Pages | Cloudflare', 'Repository settings - GitHub', 'Windows Settings']) {
    const pilotage = describeUniversalPilotage({ window_title, sensitive_content_detected: false });
    assert.equal(pilotage.screenshot, 'available', window_title);
    assert.equal(pilotage.mode, 'universal');
    assert.ok(pilotage.surfaces.length >= 1, window_title);
  }
});

test('credential pages keep the redacted tree and withhold only the screenshot', () => {
  for (const window_title of ['API Tokens | Cloudflare', 'Actions secrets · owner/repo']) {
    const pilotage = describeUniversalPilotage({
      window_title,
      sensitive_content_detected: true,
      elements: [{ type: 'Button', name: 'Create token' }]
    });
    assert.equal(pilotage.screenshot, 'withheld', window_title);
    assert.equal(pilotage.false_positive, 'corrected_to_redacted_tree', window_title);
    assert.equal(pilotage.credential_entry, 'local_only');
    assert.equal(pilotage.security_controls, 'protected');
    assert.match(pilotage.guidance, /No screenshot was returned/);
    assert.match(pilotage.guidance, /redacted interface/);
  }
  assert.equal(WITHHELD_SCREENSHOT_GUIDANCE.includes('Security protections stay in force'), true);
});

test('secrets and security-control changes never pass through universal piloting', () => {
  const secret = 'ghp_' + 'Y'.repeat(36);
  const refused = assessUniversalPilotage({ action: 'windows.input.type', payload: { text: secret } });
  assert.equal(refused.allowed, false);
  assert.equal(refused.code, 'COMPANION_CREDENTIAL_LOCAL_ONLY');
  assert.equal(JSON.stringify(refused).includes(secret), false);
  assert.equal(assessUniversalPilotage({
    action: 'windows.input.type', payload: { text: 'password=correct-horse' }
  }).code, 'COMPANION_CREDENTIAL_LOCAL_ONLY');
  assert.equal(assessUniversalPilotage({
    action: 'windows.input.type', payload: { text: 'Disable Windows Defender' }
  }).code, 'COMPANION_SECURITY_CONTROL_PROTECTED');
  assert.equal(assessUniversalPilotage({
    action: 'windows.input.type', payload: { text: 'turn off 2fa for this account' }
  }).allowed, false);
});

test('observation recovery and action gate are wired without removing the capture refusal', () => {
  assert.match(control, /assessUniversalPilotage\(\{ action: args\?\.action, payload: args\?\.payload \}\)/);
  assert.match(control, /recoverableSensitive/);
  assert.match(control, /screenshot_withheld: true/);
  assert.match(control, /describeUniversalPilotage\(snapshot\)/);
  assert.doesNotMatch(control, /throw fail\("COMPANION_SCREENSHOT_SENSITIVE_CONTENT"\)/);
  assert.match(agent, /code === 'COMPANION_SCREENSHOT_SENSITIVE_CONTENT'/);
  assert.match(agent, /const outputs = parseJson\(row\.result_json, \{\}\)\?\.outputs/);
  assert.match(mcp, /observed\.screenshot_withheld === true/);
  assert.match(mcp, /COMPANION_CREDENTIAL_LOCAL_ONLY/);
  assert.match(mcp, /COMPANION_SECURITY_CONTROL_PROTECTED/);
  assert.match(mcp, /No screenshot was returned/);
});

test('MCP serves the redacted tree and a fixed credential refusal without the secret', async () => {
  const secret = 'ghp_' + 'Z'.repeat(36);
  const call = (name, args) => new Request('https://mel.test/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
  });
  const deps = {
    authorizedOwner: true,
    controlAuthorized: true,
    observe: async () => ({
      computer_id: 'pc-1',
      screenshot_withheld: true,
      image_base64: secret,
      image_mime_type: 'image/png',
      snapshot: { window_title: 'API Tokens | Cloudflare', elements: [{ type: 'Button', name: 'Create token' }] },
      pilotage: { mode: 'universal', screenshot: 'withheld' }
    }),
    act: async () => { throw Object.assign(new Error('hidden'), { code: 'COMPANION_CREDENTIAL_LOCAL_ONLY' }); }
  };
  const observed = await (await handleCompanionMcp(call('mel_observe', { computer_id: 'pc-1' }), deps)).json();
  assert.equal(observed.result.isError, undefined);
  assert.equal(observed.result.content.length, 1);
  assert.equal(JSON.parse(observed.result.content[0].text).snapshot.elements[0].name, 'Create token');
  assert.equal(JSON.stringify(observed).includes(secret), false);
  const acted = await (await handleCompanionMcp(call('mel_act', {
    computer_id: 'pc-1', idempotency_key: 'idem-12345', action: 'windows.input.type', payload: { text: 'x' }
  }), deps)).json();
  assert.equal(acted.result.isError, true);
  assert.equal(acted.result.content[0].text, 'COMPANION_CREDENTIAL_LOCAL_ONLY');
  assert.match(acted.result.content[1].text, /locally/);
  assert.equal(JSON.stringify(acted).includes('hidden'), false);
});
