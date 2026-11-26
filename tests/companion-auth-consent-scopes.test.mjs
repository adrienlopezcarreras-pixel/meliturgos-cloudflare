import test from 'node:test';
import assert from 'node:assert/strict';
import { selectedCompanionScopes } from '../src/companion-auth/consent-scopes.js';

const form = (...values) => ({ getAll: name => name === 'scope' ? values : [] });

test('status scope is mandatory and granted alone by default', () => {
  assert.deepEqual(selectedCompanionScopes(form('companion:status')), ['companion:status']);
});

test('control scope is granted only after explicit selection', () => {
  assert.deepEqual(selectedCompanionScopes(form('companion:status', 'companion:control')),
    ['companion:status', 'companion:control']);
});

test('missing status, unknown scope, malformed form and missing form are rejected', () => {
  assert.equal(selectedCompanionScopes(form('companion:control')), null);
  assert.equal(selectedCompanionScopes(form('companion:status', 'admin')), null);
  assert.equal(selectedCompanionScopes({ getAll: () => ['companion:status', 42] }), null);
  assert.equal(selectedCompanionScopes({ getAll: () => 'companion:status' }), null);
  assert.equal(selectedCompanionScopes(null), null);
});

test('offline refresh scope is accepted only when explicitly selected by consent', () => {
  assert.deepEqual(
    selectedCompanionScopes(form('companion:status', 'offline_access')),
    ['companion:status', 'offline_access']
  );
  assert.deepEqual(
    selectedCompanionScopes(form('companion:status', 'companion:control', 'offline_access')),
    ['companion:status', 'companion:control', 'offline_access']
  );
  assert.equal(selectedCompanionScopes(form('companion:status', 'unknown_scope')), null);
});
