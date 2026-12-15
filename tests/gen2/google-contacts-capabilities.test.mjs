import test from 'node:test';
import assert from 'node:assert/strict';

import { CapabilityBus } from '../../src/capabilities/capability-bus.js';
import { createDefaultCapabilityBus } from '../../src/capabilities/default-bus.js';
import { registerGoogleContactsCapabilities } from '../../src/capabilities/google-contacts-capabilities.js';
import { googleOAuthManifest } from '../../src/connectors/google-oauth-runtime.js';
import { connectorDefinitions } from '../../src/connectors/registry.js';
import { runtimeCapabilityPermissions } from '../../src/security/runtime-permissions.js';

const OWNER = { owner: 'adrien', permissions: [], requestId: 'google-contacts-native-test' };
const token = async connectorId => connectorId === 'google-contacts' ? 'google-contacts-test-token' : '';

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeBus(fetchImpl = async () => json({ connections: [] })) {
  const instance = new CapabilityBus();
  const ids = registerGoogleContactsCapabilities(instance, {
    env: { MELITURGOS_USER: 'adrien' },
    fetchImpl,
    resolveAccessToken: token,
  });
  return { bus: instance, ids };
}

test('Google Contacts OAuth manifest requests only the read-only People API grant', () => {
  const manifest = googleOAuthManifest('google-contacts');
  assert.deepEqual(manifest.scopes.required, ['https://www.googleapis.com/auth/contacts.readonly']);
  assert.deepEqual(manifest.scopes.optional, []);
  assert.deepEqual(manifest.capabilities, ['contacts.list','contacts.search','contacts.read']);
});

test('native Google Contacts capabilities register once with read-only risk and permission', () => {
  const { bus: runtime, ids } = makeBus();
  assert.deepEqual(ids, ['contacts.list', 'contacts.search', 'contacts.read']);
  for (const id of ids) {
    assert.equal(runtime.describe(id).provider, 'google-people-native');
    assert.equal(runtime.describe(id).risk, 'LOW');
    assert.equal(runtime.describe(id).permissions.includes('google.contacts.read'), true);
    assert.equal(runtime.describe(id).approval?.required || false, false);
  }
  assert.equal(new Set(runtime.list().map(row => row.id)).size, runtime.list().length);
});

test('canonical default CapabilityBus discovers Google Contacts exactly once without D1', () => {
  const runtime = createDefaultCapabilityBus({
    env: { MELITURGOS_USER: 'adrien' },
    fetchImpl: async () => json({ connections: [] }),
  });
  for (const id of ['contacts.list','contacts.search','contacts.read']) {
    const matches = runtime.list().filter(row => row.id === id);
    assert.equal(matches.length, 1, 'duplicate or missing native Contacts capability ' + id);
    assert.equal(matches[0].provider, 'google-people-native');
  }
  assert.equal(runtime.describe('drive.files.update').provider, 'google-drive-native');
  assert.equal(runtime.describe('outlook.messages.search').provider, 'microsoft-native');
});

test('People API list, search and read use only native Google endpoints with the D1-resolved token', async () => {
  const calls = [];
  const { bus: runtime } = makeBus(async (url, init) => {
    const value = String(url);
    calls.push({ url: value, init });
    if (value.includes('/people/me/connections?')) {
      return json({ connections: [{ resourceName: 'people/c1', names: [{ displayName: 'Marie Curie' }] }], nextPageToken: 'next-1' });
    }
    if (value.includes('/people:searchContacts?')) {
      const query = new URL(value).searchParams.get('query');
      assert.equal(init.method || 'GET', 'GET');
      if (query === '') return json({ results: [] });
      assert.equal(query, 'Jean');
      return json({ results: [{ person: { resourceName: 'people/c2', names: [{ displayName: 'Jean Dupont' }] } }] });
    }
    if (value.includes('/people/c3?')) {
      return json({ resourceName: 'people/c3', names: [{ displayName: 'Ada Lovelace' }] });
    }
    return json({});
  });
  const context = { ...OWNER, permissions: ['google.contacts.read'] };
  const listed = await runtime.execute('contacts.list', { limit: 5 }, context);
  assert.equal(listed.provider, 'google-people-api');
  assert.equal(listed.contacts[0].resourceName, 'people/c1');
  assert.equal(listed.next_page_token, 'next-1');
  const searched = await runtime.execute('contacts.search', { query: 'Jean', limit: 5 }, context);
  assert.equal(searched.contacts[0].names[0].displayName, 'Jean Dupont');
  const read = await runtime.execute('contacts.read', { resource_name: 'people/c3' }, context);
  assert.equal(read.contact.names[0].displayName, 'Ada Lovelace');
  assert.ok(calls.every(call => call.url.startsWith('https://people.googleapis.com/v1/')));
  assert.ok(calls.every(call => call.init.headers.authorization === 'Bearer google-contacts-test-token'));
  const searches = calls.filter(call => call.url.includes('/people:searchContacts?'));
  assert.equal(searches.length, 2);
  assert.equal(new URL(searches[0].url).searchParams.get('query'), '');
  assert.equal(new URL(searches[1].url).searchParams.get('query'), 'Jean');
  assert.ok(searches.every(call => (call.init.method || 'GET') === 'GET' && call.init.body === undefined));
});

test('invalid resource names fail before any People API request', async () => {
  const calls = [];
  const { bus: runtime } = makeBus(async url => {
    calls.push(String(url));
    return json({});
  });
  await assert.rejects(
    () => runtime.execute('contacts.read', { resource_name: 'people/../../secret' }, {
      ...OWNER,
      permissions: ['google.contacts.read'],
    }),
    error => error?.code === 'GOOGLE_CONTACT_RESOURCE_INVALID',
  );
  assert.equal(calls.length, 0);
});

test('Google Contacts tools register without D1 but refuse execution without a vault or injected resolver', async () => {
  const runtime = new CapabilityBus();
  registerGoogleContactsCapabilities(runtime, {
    env: { MELITURGOS_USER: 'adrien' },
    fetchImpl: async () => { throw new Error('NETWORK_MUST_NOT_BE_CALLED'); },
  });
  assert.equal(runtime.describe('contacts.list').enabled, true);
  await assert.rejects(
    () => runtime.execute('contacts.list', {}, {
      ...OWNER,
      permissions: ['google.contacts.read'],
    }),
    error => error?.code === 'GOOGLE_OAUTH_DB_REQUIRED',
  );
});

test('owner personal-agent permissions include read-only Google Contacts but no mutation permission', () => {
  const permissions = runtimeCapabilityPermissions({ MEL_OWNER_PERSONAL_AGENT: 'true' });
  assert.ok(permissions.includes('google.contacts.read'));
  assert.equal(permissions.some(value => value.startsWith('google.contacts.') && value !== 'google.contacts.read'), false);
});

test('connector registry exposes the exact native Google Contacts capabilities and read-only scope', () => {
  const definition = connectorDefinitions.find(row => row.id === 'google-contacts');
  assert.ok(definition);
  assert.deepEqual(definition.capabilities, ['contacts.list','contacts.search','contacts.read']);
  assert.equal(definition.oauth_scopes.read, 'https://www.googleapis.com/auth/contacts.readonly');
  assert.equal(JSON.stringify(definition).includes('google-contacts-test-token'), false);
});
