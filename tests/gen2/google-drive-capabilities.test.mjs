import test from 'node:test';
import assert from 'node:assert/strict';

import { CapabilityBus } from '../../src/capabilities/capability-bus.js';
import { createDefaultCapabilityBus } from '../../src/capabilities/default-bus.js';
import { registerGoogleDriveCapabilities } from '../../src/capabilities/google-drive-capabilities.js';
import { googleOAuthManifest } from '../../src/connectors/google-oauth-runtime.js';

const OWNER = { owner: 'adrien', permissions: [], requestId: 'google-drive-native-test' };
const token = async connectorId => connectorId === 'google-drive' ? 'google-drive-test-token' : '';

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeBus(fetchImpl = async () => json({ files: [] })) {
  const instance = new CapabilityBus();
  const ids = registerGoogleDriveCapabilities(instance, {
    env: { MELITURGOS_USER: 'adrien' },
    fetchImpl,
    resolveAccessToken: token,
  });
  return { bus: instance, ids };
}

test('Google Drive uses the existing restricted drive.file OAuth grant', () => {
  const manifest = googleOAuthManifest('google-drive');
  assert.deepEqual(manifest.scopes.required, ['https://www.googleapis.com/auth/drive.file']);
  assert.deepEqual(manifest.scopes.optional, []);
  assert.deepEqual(manifest.capabilities, [
    'drive.files.list',
    'drive.files.search',
    'drive.files.read',
    'drive.files.create',
    'drive.files.update',
    'drive.files.delete',
  ]);
});

test('native Google Drive capabilities register once with separated read and mutation gates', () => {
  const { bus: runtime, ids } = makeBus();
  assert.deepEqual(ids, [
    'drive.files.list',
    'drive.files.search',
    'drive.files.read',
    'drive.files.create',
    'drive.files.update',
    'drive.files.delete',
  ]);
  assert.equal(new Set(runtime.list().map(row => row.id)).size, runtime.list().length);
  for (const id of ['drive.files.list','drive.files.search','drive.files.read']) {
    assert.equal(runtime.describe(id).risk, 'LOW');
    assert.equal(runtime.describe(id).approval?.required || false, false);
  }
  for (const id of ['drive.files.create','drive.files.update','drive.files.delete']) {
    assert.equal(runtime.describe(id).risk, 'HIGH');
    assert.equal(runtime.describe(id).approval?.required, true);
    assert.equal(runtime.describe(id).approval?.scope, id);
    assert.equal(runtime.contract(id).explicit_approval_gate, true);
  }
});

test('canonical default CapabilityBus registers native Google Drive exactly once without D1', () => {
  const runtime = createDefaultCapabilityBus({
    env: { MELITURGOS_USER: 'adrien' },
    fetchImpl: async () => json({ files: [] }),
  });
  for (const id of ['drive.files.list','drive.files.search','drive.files.read','drive.files.create','drive.files.update','drive.files.delete']) {
    const matches = runtime.list().filter(row => row.id === id);
    assert.equal(matches.length, 1, 'duplicate or missing native Drive capability ' + id);
    assert.equal(matches[0].provider, 'google-drive-native');
  }
  assert.equal(runtime.describe('drive.files.create').approval.required, true);
  assert.equal(runtime.describe('drive.files.update').approval.required, true);
  assert.equal(runtime.describe('onedrive.files.list').provider, 'microsoft-native');
});

test('Drive listing, name search and metadata/content read use only native Google APIs', async () => {
  const calls = [];
  const { bus: runtime } = makeBus(async (url, init) => {
    const value = String(url);
    calls.push({ url: value, init });
    if (value.includes('/files?pageSize=1')) return json({ files: [] });
    if (value.includes('name+contains')) return json({ files: [{ id: 'file-1', name: 'Budget 2026.txt' }] });
    if (value.includes('/files/file-1?fields=')) {
      return json({ id: 'file-1', name: 'Budget 2026.txt', mimeType: 'text/plain' });
    }
    if (value.includes('/files/file-1?alt=media')) return new Response('Budget content', { status: 200 });
    return json({ files: [{ id: 'file-2', name: 'Created file.txt' }] });
  });
  const context = { ...OWNER, permissions: ['google.drive.read'] };
  const listed = await runtime.execute('drive.files.list', { limit: 5 }, context);
  assert.equal(listed.provider, 'google-drive-api');
  assert.equal(listed.files[0].id, 'file-2');
  const searched = await runtime.execute('drive.files.search', { query: 'Budget', limit: 5 }, context);
  assert.equal(searched.files[0].name, 'Budget 2026.txt');
  const read = await runtime.execute('drive.files.read', { file_id: 'file-1', include_content: true }, context);
  assert.equal(read.metadata.id, 'file-1');
  assert.equal(read.content, 'Budget content');
  assert.ok(calls.every(call => call.url.startsWith('https://www.googleapis.com/drive/v3/')));
  assert.ok(calls.every(call => call.init.headers.authorization === 'Bearer google-drive-test-token'));
});

test('Google Sheets content uses CSV export and binary files are not decoded as text', async () => {
  const calls = [];
  const { bus: runtime } = makeBus(async (url, init) => {
    const value = String(url);
    calls.push(value);
    if (value.includes('/files?pageSize=1')) return json({ files: [] });
    if (value.includes('/files/sheet-1?fields=')) {
      return json({ id: 'sheet-1', name: 'Budget', mimeType: 'application/vnd.google-apps.spreadsheet' });
    }
    if (value.includes('/files/sheet-1/export?mimeType=text%2Fcsv')) return new Response('Category,Amount\\nBooks,30', { status: 200 });
    if (value.includes('/files/image-1?fields=')) {
      return json({ id: 'image-1', name: 'Photo', mimeType: 'image/png' });
    }
    throw new Error('UNEXPECTED_CONTENT_FETCH:' + value);
  });
  const context = { ...OWNER, permissions: ['google.drive.read'] };
  const sheet = await runtime.execute('drive.files.read', { file_id: 'sheet-1', include_content: true }, context);
  assert.equal(sheet.content, 'Category,Amount\\nBooks,30');
  assert.equal(sheet.content_mime_type, 'text/csv');
  assert.ok(calls.some(url => url.includes('/files/sheet-1/export?mimeType=text%2Fcsv')));
  const image = await runtime.execute('drive.files.read', { file_id: 'image-1', include_content: true }, context);
  assert.equal(image.content, null);
  assert.equal(image.content_unavailable_reason, 'NON_TEXT_CONTENT');
  assert.equal(calls.some(url => url.includes('/files/image-1?alt=media')), false);
});

test('Google Doc content uses native Drive export and remains bounded', async () => {
  const calls = [];
  const { bus: runtime } = makeBus(async (url, init) => {
    const value = String(url);
    calls.push(value);
    if (value.includes('/files?pageSize=1')) return json({ files: [] });
    if (value.includes('/files/doc-1?fields=')) {
      return json({ id: 'doc-1', name: 'Notes', mimeType: 'application/vnd.google-apps.document' });
    }
    if (value.includes('/files/doc-1/export?mimeType=text%2Fplain')) return new Response('Exported notes', { status: 200 });
    return json({});
  });
  const result = await runtime.execute('drive.files.read', { file_id: 'doc-1', include_content: true }, {
    ...OWNER,
    permissions: ['google.drive.read'],
  });
  assert.equal(result.content, 'Exported notes');
  assert.ok(calls.some(url => url.includes('/files/doc-1/export?mimeType=text%2Fplain')));
});

test('Drive create is not dispatched without exact approval, then uses native upload endpoints', async () => {
  const calls = [];
  const { bus: runtime } = makeBus(async (url, init) => {
    const value = String(url);
    calls.push({ url: value, init });
    if (value.includes('/files?pageSize=1')) return json({ files: [] });
    if (init?.method === 'POST' && value.includes('/drive/v3/files?fields=')) {
      return json({ id: 'created-1', name: 'notes.txt', mimeType: 'text/plain' });
    }
    if (init?.method === 'PATCH' && value.includes('/upload/drive/v3/files/created-1')) {
      return json({ id: 'created-1', name: 'notes.txt', webViewLink: 'https://drive.example.test/created-1' });
    }
    return json({});
  });
  const input = { name: 'notes.txt', content: 'line 1\nline 2\n', format: 'txt' };
  const permissioned = { ...OWNER, permissions: ['google.drive.write'] };
  await assert.rejects(
    () => runtime.execute('drive.files.create', input, permissioned),
    error => error?.code === 'EXPLICIT_APPROVAL_REQUIRED',
  );
  assert.equal(calls.length, 0);
  const created = await runtime.execute('drive.files.create', input, {
    ...permissioned,
    approvedCapabilities: ['drive.files.create'],
  });
  assert.equal(created.provider, 'google-drive-api');
  assert.equal(created.file.id, 'created-1');
  const metadataCreate = calls.find(call => call.init?.method === 'POST' && call.url.includes('/drive/v3/files?fields='));
  const mediaUpload = calls.find(call => call.init?.method === 'PATCH' && call.url.includes('/upload/drive/v3/files/created-1'));
  assert.ok(metadataCreate);
  assert.equal(JSON.parse(metadataCreate.init.body).name, 'notes.txt');
  assert.ok(mediaUpload);
  assert.equal(mediaUpload.init.body, 'line 1\nline 2\n');
  assert.equal(mediaUpload.init.headers.authorization, 'Bearer google-drive-test-token');
});

test('Google Slides creation and population use the native Slides API', async () => {
  const calls = [];
  const { bus: runtime } = makeBus(async (url, init) => {
    const value = String(url);
    calls.push({ url: value, init });
    if (value.includes('/files?pageSize=1')) return json({ files: [] });
    if (value === 'https://slides.googleapis.com/v1/presentations') {
      return json({ presentationId: 'slides-1', slides: [{ objectId: 'slide-1' }] });
    }
    if (value.endsWith('/presentations/slides-1:batchUpdate')) return json({ replies: [] });
    return json({});
  });
  const result = await runtime.execute('drive.files.create', {
    name: 'Présentation',
    content: 'Première diapositive\n\nDeuxième diapositive',
    format: 'gslides',
  }, {
    ...OWNER,
    permissions: ['google.drive.write'],
    approvedCapabilities: ['drive.files.create'],
  });
  assert.equal(result.file.id, 'slides-1');
  assert.ok(calls.some(call => call.url === 'https://slides.googleapis.com/v1/presentations'));
  const batch = calls.find(call => call.url.endsWith('/presentations/slides-1:batchUpdate'));
  assert.ok(batch);
  assert.ok(JSON.parse(batch.init.body).requests.length >= 2);
});

test('Google Form creation and population use the native Forms API', async () => {
  const calls = [];
  const { bus: runtime } = makeBus(async (url, init) => {
    const value = String(url);
    calls.push({ url: value, init });
    if (value.includes('/files?pageSize=1')) return json({ files: [] });
    if (value === 'https://forms.googleapis.com/v1/forms') return json({ formId: 'form-1' });
    if (value.endsWith('/forms/form-1:batchUpdate')) return json({ replies: [] });
    return json({});
  });
  const result = await runtime.execute('drive.files.create', {
    name: 'Questionnaire',
    content: 'Question 1\nQuestion 2',
    format: 'gform',
  }, {
    ...OWNER,
    permissions: ['google.drive.write'],
    approvedCapabilities: ['drive.files.create'],
  });
  assert.equal(result.file.id, 'form-1');
  assert.ok(calls.some(call => call.url === 'https://forms.googleapis.com/v1/forms'));
  assert.ok(calls.some(call => call.url.endsWith('/forms/form-1:batchUpdate')));
});

test('Drive text update is approval-gated and refuses binary or Google-native files', async () => {
  const calls = [];
  const { bus: runtime } = makeBus(async (url, init) => {
    const value = String(url);
    calls.push({ url: value, init });
    if (value.includes('/files?pageSize=1')) return json({ files: [] });
    if (value.includes('/files/text-1?fields=')) {
      return json({ id: 'text-1', name: 'notes.txt', mimeType: 'text/plain' });
    }
    if (value.includes('/files/sheet-1?fields=')) {
      return json({ id: 'sheet-1', name: 'Budget', mimeType: 'application/vnd.google-apps.spreadsheet' });
    }
    if (init?.method === 'PATCH' && value.includes('/upload/drive/v3/files/text-1')) {
      return json({ id: 'text-1', name: 'notes.txt', mimeType: 'text/plain', webViewLink: 'https://drive.example.test/text-1' });
    }
    return json({});
  });
  const context = { ...OWNER, permissions: ['google.drive.write'] };
  await assert.rejects(
    () => runtime.execute('drive.files.update', { file_id: 'text-1', content: 'updated text' }, context),
    error => error?.code === 'EXPLICIT_APPROVAL_REQUIRED',
  );
  assert.equal(calls.length, 0);
  const updated = await runtime.execute('drive.files.update', { file_id: 'text-1', content: 'updated text' }, {
    ...context,
    approvedCapabilities: ['drive.files.update'],
  });
  assert.equal(updated.accepted, true);
  const upload = calls.find(call => call.init?.method === 'PATCH');
  assert.ok(upload);
  assert.equal(upload.init.body, 'updated text');
  assert.equal(upload.init.headers.authorization, 'Bearer google-drive-test-token');
  await assert.rejects(
    () => runtime.execute('drive.files.update', { file_id: 'sheet-1', content: 'A,B' }, {
      ...context,
      approvedCapabilities: ['drive.files.update'],
    }),
    error => error?.code === 'GOOGLE_DRIVE_UPDATE_TEXT_ONLY',
  );
  assert.equal(calls.some(call => call.url.includes('/upload/drive/v3/files/sheet-1')), false);
});

test('Drive delete refuses missing approval and sends a native DELETE only when approved', async () => {
  const calls = [];
  const { bus: runtime } = makeBus(async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('/files?pageSize=1')) return json({ files: [] });
    return new Response(null, { status: 204 });
  });
  const input = { file_id: 'owned-file' };
  const context = { ...OWNER, permissions: ['google.drive.delete'] };
  await assert.rejects(
    () => runtime.execute('drive.files.delete', input, context),
    error => error?.code === 'EXPLICIT_APPROVAL_REQUIRED',
  );
  assert.equal(calls.length, 0);
  const result = await runtime.execute('drive.files.delete', input, {
    ...context,
    approvedCapabilities: ['drive.files.delete'],
  });
  assert.equal(result.accepted, true);
  const deletion = calls.find(call => call.init?.method === 'DELETE');
  assert.ok(deletion);
  assert.ok(deletion.url.endsWith('/drive/v3/files/owned-file'));
});

test('Google Drive tools register without D1 but refuse execution without a vault or injected resolver', async () => {
  const runtime = new CapabilityBus();
  registerGoogleDriveCapabilities(runtime, {
    env: { MELITURGOS_USER: 'adrien' },
    fetchImpl: async () => { throw new Error('NETWORK_MUST_NOT_BE_CALLED'); },
  });
  assert.equal(runtime.describe('drive.files.list').enabled, true);
  await assert.rejects(
    () => runtime.execute('drive.files.list', {}, {
      ...OWNER,
      permissions: ['google.drive.read'],
    }),
    error => error?.code === 'GOOGLE_OAUTH_DB_REQUIRED',
  );
});

test('native Drive list and search report partial pages and reject malformed collection responses', async () => {
  const context = { ...OWNER, permissions: ['google.drive.read'] };
  for (const [id, input, code] of [
    ['drive.files.list', {}, 'GOOGLE_DRIVE_LIST_FAILED_INVALID_RESPONSE'],
    ['drive.files.search', { query: 'Budget' }, 'GOOGLE_DRIVE_SEARCH_FAILED_INVALID_RESPONSE'],
  ]) {
    for (const malformed of [null, [], { files: null }, { files: [null] }, { nextPageToken: 42 }, { incompleteSearch: 'true' }]) {
      const { bus } = makeBus(async () => json(malformed));
      await assert.rejects(() => bus.execute(id, input, context), error => error?.code === code);
    }
    const calls = [];
    const { bus } = makeBus(async url => {
      calls.push(String(url));
      return json({ files: [{ id: 'one' }, { id: 'two' }], nextPageToken: 'next', incompleteSearch: true });
    });
    const result = await bus.execute(id, { ...input, limit: 1 }, context);
    assert.equal(result.count, 1);
    assert.equal(result.has_more, true);
    assert.equal(result.next_page_token, 'next');
    assert.equal(result.incomplete_search, true);
    assert.ok(new URL(calls.at(-1)).searchParams.get('fields').includes('incompleteSearch'));
  }
});

test('native Drive text reads distinguish exact bound from truncation and cancel excess stream', async () => {
  const context = { ...OWNER, permissions: ['google.drive.read'] };
  for (const [value, expected, truncated] of [
    ['a'.repeat(120000), 120000, false],
    ['a'.repeat(120001), 120000, true],
    ['a'.repeat(119999) + '😀', 119999, true],
  ]) {
    const { bus } = makeBus(async url => {
      if (String(url).includes('alt=media')) return new Response(value);
      return json({ id: 'fixture', mimeType: 'text/plain' });
    });
    const result = await bus.execute('drive.files.read', { file_id: 'fixture', include_content: true }, context);
    assert.equal(result.content.length, expected);
    assert.equal(result.content_truncated, truncated);
  }
  let cancelled = false;
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    pull(controller) { controller.enqueue(encoder.encode('a'.repeat(60001))); },
    cancel() { cancelled = true; },
  });
  const { bus } = makeBus(async url => String(url).includes('alt=media')
    ? new Response(stream) : json({ id: 'fixture', mimeType: 'text/plain' }));
  const result = await bus.execute('drive.files.read', { file_id: 'fixture', include_content: true }, context);
  assert.equal(result.content.length, 120000);
  assert.equal(result.content_truncated, true);
  assert.equal(cancelled, true);
});

test('Drive rejects malformed file identities before reading or updating content', async () => {
  const calls = [];
  const { bus } = makeBus(async (url, init) => {
    calls.push({url:String(url),method:init?.method});
    return String(url).includes('/files?pageSize=1') ? json({files:[]}) : json({id:'wrong',mimeType:'text/plain'});
  });
  await assert.rejects(() => bus.execute('drive.files.read',{file_id:'expected',include_content:true},
    {...OWNER,permissions:['google.drive.read']}),{code:'GOOGLE_DRIVE_READ_FAILED_INVALID_RESPONSE'});
  await assert.rejects(() => bus.execute('drive.files.update',{file_id:'expected',content:'text'},
    {...OWNER,permissions:['google.drive.write'],approvedCapabilities:['drive.files.update']}),
    {code:'GOOGLE_DRIVE_UPDATE_READ_FAILED_INVALID_RESPONSE'});
  assert.equal(calls.some(c=>c.method==='PATCH'||c.url.includes('alt=media')),false);
});
test('Drive does not substitute stale metadata for an unconfirmed content write', async () => {
  for (const body of [null,{}, {id:'wrong'}, {id:''}]) {
    const { bus } = makeBus(async (url, init) => {
      if (init?.method==='PATCH') return json(body);
      if (String(url).includes('/files?pageSize=1')) return json({files:[]});
      return json({id:'expected',mimeType:'text/plain'});
    });
    const ctx = {...OWNER,permissions:['google.drive.write']};
    await assert.rejects(() => bus.execute('drive.files.update',{file_id:'expected',content:'text'},
      {...ctx,approvedCapabilities:['drive.files.update']}),
      {code:'GOOGLE_DRIVE_UPDATE_FAILED_INVALID_RESPONSE',retryable:false,action_may_have_run:true});
    await assert.rejects(() => bus.execute('drive.files.create',{name:'notes.txt',format:'txt',content:'text'},
      {...ctx,approvedCapabilities:['drive.files.create']}),
      {code:'GOOGLE_DRIVE_UPLOAD_FAILED_INVALID_RESPONSE',retryable:false,action_may_have_run:true});
  }
});

test('Drive multi-stage creation failures preserve the created resource and forbid full retry', async () => {
  for (const [format, createResponse, code] of [
    ['txt', {id:'partial-file'}, 'GOOGLE_DRIVE_UPLOAD_FAILED_RATE_LIMITED'],
    ['gslides', {presentationId:'partial-file',slides:[{objectId:'slide-1'}]}, 'GOOGLE_DRIVE_CREATE_CONTENT_FAILED_RATE_LIMITED'],
    ['gform', {formId:'partial-file'}, 'GOOGLE_DRIVE_CREATE_CONTENT_FAILED_RATE_LIMITED'],
  ]) {
    let creates=0, contentWrites=0;
    const { bus } = makeBus(async (url, init) => {
      if ((init?.method || 'GET') === 'GET') return json({files:[]});
      if (init.method === 'PATCH' || String(url).endsWith(':batchUpdate')) {
        contentWrites++;
        return new Response(null,{status:429});
      }
      creates++;
      return json(createResponse);
    });
    await assert.rejects(() => bus.execute('drive.files.create',{name:'Test',content:'Line one',format},
      {...OWNER,permissions:['google.drive.write'],approvedCapabilities:['drive.files.create']}),
      {code,retryable:false,action_may_have_run:true,partial_creation:true,created_file_id:'partial-file'});
    assert.equal(creates,1);
    assert.equal(contentWrites,1);
  }
});
