import test from 'node:test';
import assert from 'node:assert/strict';

import { CapabilityBus } from '../../src/capabilities/capability-bus.js';
import { registerMicrosoftWorkspaceCapabilities } from '../../src/capabilities/microsoft-workspace-capabilities.js';
import { createDefaultCapabilityBus } from '../../src/capabilities/default-bus.js';

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const OWNER = { owner: 'adrien', permissions: [], requestId: 'microsoft-native-test' };
const token = async () => 'microsoft-test-token';

function bus(fetchImpl = async () => json({ value: [] })) {
  const instance = new CapabilityBus();
  const ids = registerMicrosoftWorkspaceCapabilities(instance, {
    env: { MELITURGOS_USER: 'adrien' },
    fetchImpl,
    resolveAccessToken: token,
  });
  return { bus: instance, ids };
}

test('canonical default CapabilityBus discovers all native Microsoft tools without D1', () => {
  const runtime = createDefaultCapabilityBus({
    env: { MELITURGOS_USER: 'adrien' },
    fetchImpl: async () => json({ value: [] }),
  });
  const expected = [
    'outlook.messages.search',
    'outlook.messages.read',
    'outlook.messages.send',
    'outlook.messages.move',
    'onedrive.files.list',
    'onedrive.files.search',
    'onedrive.files.read',
    'onedrive.files.write',
    'onedrive.files.delete',
  ];
  const ids = runtime.list().map(row => row.id);
  for (const id of expected) assert.ok(ids.includes(id), 'default bus missing ' + id);
  for (const id of expected) {
    assert.equal(ids.filter(value => value === id).length, 1, 'duplicate ' + id);
    assert.equal(runtime.describe(id).provider, 'microsoft-native');
  }
  assert.equal(runtime.describe('outlook.messages.search').risk, 'LOW');
  assert.equal(runtime.describe('onedrive.files.write').approval.required, true);
});

test('native Microsoft Graph tools register once with separated read and mutation gates', () => {
  const { bus: runtime, ids } = bus();
  assert.deepEqual(ids, [
    'outlook.messages.search',
    'outlook.messages.read',
    'outlook.messages.send',
    'outlook.messages.move',
    'onedrive.files.list',
    'onedrive.files.search',
    'onedrive.files.read',
    'onedrive.files.write',
    'onedrive.files.delete',
  ]);
  assert.equal(new Set(runtime.list().map(row => row.id)).size, runtime.list().length);
  for (const id of ['outlook.messages.search','outlook.messages.read','onedrive.files.list','onedrive.files.search','onedrive.files.read']) {
    assert.equal(runtime.describe(id).risk, 'LOW');
    assert.equal(runtime.describe(id).approval?.required || false, false);
  }
  for (const id of ['outlook.messages.send','outlook.messages.move','onedrive.files.write','onedrive.files.delete']) {
    assert.equal(runtime.describe(id).risk, 'HIGH');
    assert.equal(runtime.describe(id).approval?.required, true);
    assert.equal(runtime.describe(id).approval?.scope, id);
    assert.equal(runtime.contract(id).explicit_approval_gate, true);
  }
});

test('Microsoft native tools register even when D1 is not bound; OAuth stays lazy', () => {
  const instance = new CapabilityBus();
  const ids = registerMicrosoftWorkspaceCapabilities(instance, {
    env: { MELITURGOS_USER: 'adrien' },
    fetchImpl: async () => json({ value: [] }),
  });
  assert.equal(ids.length, 9);
  assert.equal(instance.describe('outlook.messages.search').enabled, true);
  assert.equal(instance.describe('onedrive.files.list').enabled, true);
});

test('Outlook search and read use only the native Microsoft Graph token path', async () => {
  const calls = [];
  const { bus: runtime } = bus(async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('/me/messages?')) {
      return json({ value: [{
        id: 'message-1',
        subject: 'Facture',
        from: { emailAddress: { address: 'billing@example.test' } },
        receivedDateTime: '2026-12-15T08:00:00Z',
        isRead: false,
        bodyPreview: 'Aperçu',
      }] });
    }
    return json({
      id: 'message-1',
      subject: 'Facture',
      body: { contentType: 'text', content: 'Contenu intégral' },
    });
  });
  const result = await runtime.execute('outlook.messages.search', { query: 'Facture', limit: 5 }, {
    ...OWNER,
    permissions: ['microsoft.mail.read'],
  });
  assert.equal(result.provider, 'microsoft-graph');
  assert.equal(result.messages[0].subject, 'Facture');
  assert.equal(calls[0].init.headers.authorization, 'Bearer microsoft-test-token');
  assert.ok(calls.every(call => call.url.startsWith('https://graph.microsoft.com/v1.0/')));
  const read = await runtime.execute('outlook.messages.read', { message_id: 'message-1' }, {
    ...OWNER,
    permissions: ['microsoft.mail.read'],
  });
  assert.equal(read.message.body.content, 'Contenu intégral');
  assert.ok(calls.every(call => !call.url.includes('pipedream')));
});

test('OneDrive listing and search use native Graph endpoints', async () => {
  const calls = [];
  const { bus: runtime } = bus(async (url, init) => {
    calls.push({ url: String(url), init });
    return json({ value: [{ id: 'file-1', name: 'Budget.xlsx' }] });
  });
  const result = await runtime.execute('onedrive.files.list', { limit: 5 }, {
    ...OWNER,
    permissions: ['microsoft.files.read'],
  });
  assert.equal(result.files[0].name, 'Budget.xlsx');
  await runtime.execute('onedrive.files.search', { query: 'Budget', limit: 5 }, {
    ...OWNER,
    permissions: ['microsoft.files.read'],
  });
  assert.ok(calls.some(call => call.url.includes('/me/drive/root/children')));
  assert.ok(calls.some(call => call.url.includes('/me/drive/root/search(')));
  assert.ok(calls.every(call => call.url.startsWith('https://graph.microsoft.com/v1.0/')));
});

test('Outlook send is not dispatched without exact owner approval', async () => {
  let calls = 0;
  const { bus: runtime } = bus(async () => {
    calls++;
    return json({});
  });
  await assert.rejects(
    () => runtime.execute('outlook.messages.send', {
      to: ['target@example.test'],
      subject: 'Test',
      body: 'Test body',
    }, { ...OWNER, permissions: ['microsoft.mail.send'] }),
    error => error?.code === 'EXPLICIT_APPROVAL_REQUIRED',
  );
  assert.equal(calls, 0);
});

test('OneDrive write preserves exact text and remains approval-gated', async () => {
  const calls = [];
  const { bus: runtime } = bus(async (url, init) => {
    calls.push({ url: String(url), init });
    if (init?.method === 'PUT') return json({ id: 'created-1', name: 'notes.txt', webUrl: 'https://drive.example.test/notes' });
    return json({ id: 'root' });
  });
  await assert.rejects(
    () => runtime.execute('onedrive.files.write', { path: 'Folder\\notes.txt', content: 'line 1\nline 2\n' }, {
      ...OWNER,
      permissions: ['microsoft.files.write'],
    }),
    error => error?.code === 'EXPLICIT_APPROVAL_REQUIRED',
  );
  assert.equal(calls.length, 0);
  const result = await runtime.execute('onedrive.files.write', { path: 'Folder\\notes.txt', content: 'line 1\nline 2\n' }, {
    ...OWNER,
    permissions: ['microsoft.files.write'],
    approvedCapabilities: ['onedrive.files.write'],
  });
  assert.equal(result.accepted, true);
  const write = calls.find(call => call.init?.method === 'PUT');
  assert.equal(write.init.body, 'line 1\nline 2\n');
  assert.ok(write.url.includes('/me/drive/root:/Folder/notes.txt:/content'));
  assert.ok(write.url.startsWith('https://graph.microsoft.com/v1.0/'));
});


test('Outlook send uses a validated native recipient and exact owner approval', async () => {
  const calls = [];
  const { bus: runtime } = bus(async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(null, { status: 202 });
  });
  const result = await runtime.execute('outlook.messages.send', {
    to: ['target@example.test'],
    subject: 'Validated send',
    body: 'line 1\nline 2\n',
  }, {
    ...OWNER,
    permissions: ['microsoft.mail.send'],
    approvedCapabilities: ['outlook.messages.send'],
  });
  assert.equal(result.accepted, true);
  const send = calls.find(call => call.url.endsWith('/me/sendMail'));
  assert.ok(send);
  const payload = JSON.parse(send.init.body);
  assert.equal(payload.message.toRecipients[0].emailAddress.address, 'target@example.test');
  assert.equal(payload.message.body.content, 'line 1\nline 2\n');
});

test('native Graph collection capabilities reject malformed successful pages', async () => {
  const cases = [
    ['outlook.messages.search', {}, 'microsoft.mail.read', 'OUTLOOK_SEARCH_FAILED_INVALID_RESPONSE'],
    ['onedrive.files.list', {}, 'microsoft.files.read', 'ONEDRIVE_LIST_FAILED_INVALID_RESPONSE'],
    ['onedrive.files.search', { query: 'Budget' }, 'microsoft.files.read', 'ONEDRIVE_SEARCH_FAILED_INVALID_RESPONSE'],
  ];
  for (const [id, input, permission, code] of cases) {
    for (const body of [null, {}, { value: null }, { value: {} }, { value: [null] }, { value: [42] }]) {
      const { bus: runtime } = bus(async () => json(body));
      await assert.rejects(() => runtime.execute(id, input, { ...OWNER, permissions: [permission] }),
        error => error?.code === code);
    }
  }
});

test('native Graph collection capabilities accurately mark bounded and incomplete pages', async () => {
  const cases = [
    ['outlook.messages.search', 'messages', {}, 'microsoft.mail.read'],
    ['onedrive.files.list', 'files', {}, 'microsoft.files.read'],
    ['onedrive.files.search', 'files', { query: 'Budget' }, 'microsoft.files.read'],
  ];
  for (const [id, key, input, permission] of cases) {
    for (const [body, count, hasMore] of [
      [{ value: [] }, 0, false],
      [{ value: [{ id: 'one' }, { id: 'two' }] }, 1, true],
      [{ value: [{ id: 'one' }], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/next' }, 1, true],
    ]) {
      const { bus: runtime } = bus(async () => json(body));
      const result = await runtime.execute(id, { ...input, limit: 1 }, { ...OWNER, permissions: [permission] });
      assert.equal(result[key].length, count);
      assert.equal(result.count, count);
      assert.equal(result.has_more, hasMore);
    }
  }
});
