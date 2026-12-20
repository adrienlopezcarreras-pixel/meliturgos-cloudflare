import test from 'node:test';
import assert from 'node:assert/strict';
import { connectorDefinitions } from '../src/connectors/registry.js';
import { testConnection, Connector } from '../src/connectors/sdk.js';
import { ModuleRunner } from '../src/modules/module-runner.js';

test('connector catalog is declarative, unique and stores only secret references', () => {
  assert.ok(connectorDefinitions.length>=10);
  const ids=connectorDefinitions.map(row=>row.id);
  assert.equal(new Set(ids).size,ids.length);
  assert.equal(ids.includes('sharepoint'), false);
  assert.equal(ids.includes('vercel'), false);
  for(const row of connectorDefinitions){
    assert.ok(row.id);
    assert.ok(row.auth_type);
    assert.ok(Array.isArray(row.capabilities));
    assert.ok(Array.isArray(row.secret_references));
    const serialized=JSON.stringify(row);
    assert.doesNotMatch(serialized,/Bearer\s+[A-Za-z0-9._-]{8,}|sk-[A-Za-z0-9]{8,}/i);
  }
});

test('Google and Microsoft connector catalog entries resolve OAuth through encrypted vault clients', () => {
  for (const id of ['gmail','google-calendar','google-tasks','google-drive','google-contacts']) {
    const row = connectorDefinitions.find(item => item.id === id);
    assert.ok(row, 'missing ' + id);
    assert.equal(row.oauth_connector_id, id);
    assert.ok(row.secret_references.includes('GOOGLE_OAUTH_CLIENT_ID'));
    assert.ok(row.secret_references.includes('GOOGLE_OAUTH_CLIENT_SECRET'));
    assert.equal(row.secret_references.some(name => /ACCESS_TOKEN/.test(name)), false);
  }
  for (const id of ['outlook','onedrive']) {
    const row = connectorDefinitions.find(item => item.id === id);
    assert.ok(row, 'missing ' + id);
    assert.ok(row.secret_references.includes('MICROSOFT_OAUTH_CLIENT_ID'));
    assert.ok(row.secret_references.includes('MICROSOFT_OAUTH_CLIENT_SECRET'));
    assert.equal(row.secret_references.some(name => /ACCESS_TOKEN/.test(name)), false);
  }
});

test('connector execution stays fail-closed until an authorized bus adapter is supplied', async () => {
  const runner=new ModuleRunner({});
  await assert.rejects(()=>runner.run('gmail.messages.read',{}),/MODULE_EXECUTOR_UNCONFIGURED/);
});

test('managed OAuth probe never sends client configuration as a bearer token', async () => {
  for (const def of connectorDefinitions.filter(row => row.auth_type === 'OAUTH2' && row.oauth_connector_id)) {
    const env = Object.fromEntries(def.secret_references.map(name => [name, 'fixture-client-config']));
    let calls = 0;
    const report = await testConnection(def, { env, mode: 'REAL', fetcher: async () => { calls++; return new Response('{}'); } });
    assert.equal(calls, 0);
    assert.equal(report.AUTH_PRESENT, 'NO');
    assert.equal(report.AUTH_VALID, 'NOT_TESTED');
    assert.equal(report.STATUS, 'AUTH_REQUIRED');
  }
});

test('managed OAuth probe uses only the injected owner vault access token', async () => {
  const def = connectorDefinitions.find(row => row.id === 'outlook');
  const oauthContext = { owner: 'fixture-owner' };
  const env = Object.fromEntries(def.secret_references.map(name => [name, 'fixture-client-config']));
  const calls = [];
  const connector = new Connector(def, { env, oauthContext,
    resolveAccessToken: async (id, context) => {
      assert.equal(id, 'microsoft-mail');
      assert.deepEqual(context, oauthContext);
      return 'fixture-access-token';
    },
    fetcher: async (url, init) => { calls.push([url, init]); return new Response('{}'); }
  });
  const report = await connector.health();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], def.probe);
  assert.equal(calls[0][1].headers.authorization, 'Bearer fixture-access-token');
  assert.equal(calls[0][1].redirect, 'manual');
  assert.equal(report.AUTH_VALID, 'YES');
  assert.equal(report.STATUS, 'CONNECTED');
  assert.doesNotMatch(JSON.stringify(report), /fixture-access-token|fixture-client-config/);
});

test('managed OAuth resolver failure does not leak errors or dispatch probes', async () => {
  const def = connectorDefinitions.find(row => row.id === 'google-drive');
  for (const resolveAccessToken of [async () => '', async () => { throw new Error('fixture-private'); }]) {
    const report = await testConnection(def, { mode: 'REAL', resolveAccessToken,
      fetcher: async () => { assert.fail('must not fetch'); } });
    assert.equal(report.STATUS, 'AUTH_REQUIRED');
    assert.equal(report.AUTH_PRESENT, 'NO');
    assert.doesNotMatch(JSON.stringify(report), /fixture-private/);
  }
});
