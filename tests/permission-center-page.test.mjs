import test from 'node:test';
import assert from 'node:assert/strict';
import { permissionCenterPage, PERMISSION_CONTRACT_VERSION, PERMISSION_OPERATIONS } from '../src/companion-auth/permission-center-page.js';

test('renders a read-only disconnected owner view', () => {
  const html = permissionCenterPage({owner:'Adrien'});
  assert.match(html, /Broker : non connecté/);
  assert.doesNotMatch(html, /connecté \(état déclaré, non vérifié\)/);
  assert.match(html, /Contrat préparatoire : MEL_PERMISSION_V1 \(non vérifié auprès du Broker\)/);
  assert.match(html, /Lecture seule/);
  assert.doesNotMatch(html, /<form|onclick=|<script/);
});
test('escapes owner and broker-supplied values', () => {
  const html = permissionCenterPage({owner:'<script>alert(1)</script>', grants:[{
    agent:'<img src=x onerror=alert(1)>', capability:'powershell',
    scope:'C:\\work & tests', state:'active'
  }]});
  assert.doesNotMatch(html, /<script>|<img/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /&lt;img/);
  assert.match(html, /&amp; tests/);
});
test('does not trust arbitrary status markup', () => {
  const html = permissionCenterPage({grants:[{state:'<svg/onload=alert(1)>'}]});
  assert.doesNotMatch(html, /<svg/);
  assert.match(html, /pending/);
});
test('publishes the shared contract names without granting access', () => {
  assert.equal(PERMISSION_CONTRACT_VERSION, 'MEL_PERMISSION_V1');
  assert.equal(PERMISSION_OPERATIONS.length, 9);
  assert.throws(() => permissionCenterPage({grants:{}}), TypeError);
});

test('does not present a truthy non-boolean as a Broker connection', () => {
  const html = permissionCenterPage({brokerConnected:'yes'});
  assert.match(html, /Broker : non connecté/);
});
test('labels a caller-supplied Broker flag as unverified', () => {
  const html = permissionCenterPage({brokerConnected:true});
  assert.match(html, /Broker : connecté \(état déclaré, non vérifié\)/);
});

test('renders malformed broker rows safely without crashing', () => {
  const html = permissionCenterPage({grants:[null, 'unexpected', 42, []]});
  assert.equal((html.match(/<tr>/g) || []).length, 5); // four data rows plus the table header
  assert.equal(html.split('<td>pending</td>').length - 1, 4);
});
test('escapes expiration values supplied by the Broker', () => {
  const html = permissionCenterPage({grants:[{expiresAt:'<svg onload=alert(1)>'}]});
  assert.doesNotMatch(html, /<svg/);
  assert.match(html, /&lt;svg onload=alert\(1\)&gt;/);
});
