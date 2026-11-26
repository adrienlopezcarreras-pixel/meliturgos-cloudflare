import test from 'node:test';
import assert from 'node:assert/strict';
import { consentPage } from '../src/companion-auth/consent-page.js';

const details = {
  clientName: 'Test app',
  clientDomain: 'client.example',
  redirectHost: 'client.example',
  redirectIsLoopback: false,
  scope: ['companion:status', 'companion:control']
};

test('consent page renders requested scopes and redirect destination', () => {
  const html = consentPage(details, 'opaque-handle');
  assert.match(html, /client\.example/);
  assert.match(html, /companion:status/);
  assert.match(html, /companion:control/);
  assert.match(html, /name="decision" value="approve" disabled/);
  assert.match(html, /name="decision" value="deny"/);
});

test('consent page escapes all attacker-controlled fields', () => {
  const injection = '<img src=x onerror="alert(1)">';
  const html = consentPage({
    ...details,
    clientName: injection,
    clientDomain: injection,
    redirectHost: injection,
    scope: [injection]
  }, injection);
  assert.equal(html.includes(injection), false);
  assert.match(html, /&#60;img/);
  assert.equal(html.includes('<img'), false);
});

test('consent page warns about loopback redirect destinations', () => {
  const html = consentPage({ ...details, redirectHost: 'localhost', redirectIsLoopback: true }, 'h');
  assert.match(html, /application on this computer/);
});

test('consent page never claims client domain is a verified owner identity', () => {
  const html = consentPage(details, 'h');
  assert.match(html, /Client metadata domain:/);
  assert.doesNotMatch(html, /Verified client domain:/);
});

test('approval appears only when upstream owner sign-in is explicitly enabled', () => {
  const enabled = consentPage(details, 'opaque-handle', true);
  assert.match(enabled, /value="approve">Continue to GitHub sign-in/);
  assert.doesNotMatch(enabled, /value="approve" disabled/);
  const disabled = consentPage(details, 'opaque-handle', false);
  assert.match(disabled, /value="approve" disabled/);
});

test('control permission is an unchecked optional checkbox; status is required', () => {
  const html = consentPage(details, 'h', true);
  assert.match(html, /name="scope" value="companion:status" checked disabled/);
  assert.match(html, /name="scope" value="companion:status">/);
  assert.match(html, /name="scope" value="companion:control"/);
  assert.match(html, /companion:control[^]*optional; explicit opt-in/);
  assert.doesNotMatch(html, /value="companion:control" checked/);
});

test('offline refresh token is shown as a separate unchecked option', () => {
  const html = consentPage({
    ...details, scope: ['companion:status', 'offline_access']
  }, 'h', true);
  assert.match(html, /Keep this connection active \(refresh token\)/);
  assert.doesNotMatch(html, /value="offline_access" checked/);
  assert.match(html, /value="offline_access"/);
});

test('optional consent checkboxes are inside the submitted approval form', () => {
  const html = consentPage({
    ...details, scope: ['companion:status', 'companion:control', 'offline_access']
  }, 'h', true);
  const start = html.indexOf('<form method="post">');
  const end = html.indexOf('</form>', start);
  assert.ok(start >= 0 && end > start);
  const form = html.slice(start, end);
  assert.match(form, /name="scope" value="companion:status"/);
  assert.match(form, /name="scope" value="companion:control"/);
  assert.match(form, /name="scope" value="offline_access"/);
  assert.match(form, /name="decision" value="approve"/);
});
