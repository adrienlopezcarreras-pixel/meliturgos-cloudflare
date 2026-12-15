import test from 'node:test';
import assert from 'node:assert/strict';

import { createMailOAuthRuntime, mailOAuthConnectorIds } from '../../src/connectors/mail-oauth-runtime.js';
import { definition as oneDrive } from '../../src/connectors/microsoft-onedrive.js';

class TransactionVault {
  constructor(){ this.rows=new Map(); }
  key(o,c,s){ return o+'::'+c+'::'+s; }
  async put({owner,connector_id,state,record}){ this.rows.set(this.key(owner,connector_id,state), structuredClone(record)); }
  async take({owner,connector_id,state}){ const k=this.key(owner,connector_id,state); const v=this.rows.get(k); this.rows.delete(k); return v ? structuredClone(v) : null; }
}
class TokenVault {
  constructor(){ this.rows=new Map(); }
  key(o,c){ return o+'::'+c; }
  async put({owner,connector_id,token_set}){ this.rows.set(this.key(owner,connector_id), structuredClone(token_set)); }
  async get({owner,connector_id}){ const v=this.rows.get(this.key(owner,connector_id)); return v ? structuredClone(v) : null; }
  async delete({owner,connector_id}){ return this.rows.delete(this.key(owner,connector_id)); }
}
const vaults=()=>({transactionVault:new TransactionVault(),tokenVault:new TokenVault()});
const env={
  MICROSOFT_OAUTH_CLIENT_ID:'ms-client',
  MICROSOFT_OAUTH_CLIENT_SECRET:'ms-secret',
  MEL_PUBLIC_ORIGIN:'https://mel.example',
};

test('Microsoft OAuth catalog exposes mail and OneDrive connectors only', () => {
  assert.deepEqual(new Set(mailOAuthConnectorIds('microsoft')), new Set([
    'microsoft-mail',
    'microsoft-onedrive',
  ]));
});

test('OneDrive begin requests read scope by default and write only when selected', async () => {
  const runtime=createMailOAuthRuntime({providerId:'microsoft',env,vaults:vaults(),fetcher:async()=>{throw new Error('not called')}});
  const basic=await runtime.oauth.begin({connector_id:'microsoft-onedrive',optional_scopes:[]},{owner:'adrien'});
  const basicScopes=new Set(new URL(basic.authorization_url).searchParams.get('scope').split(' '));
  assert.ok(basicScopes.has('https://graph.microsoft.com/Files.Read.All'));
  assert.ok(basicScopes.has('offline_access'));
  assert.equal(basicScopes.has('https://graph.microsoft.com/Files.ReadWrite.All'),false);

  const full=await runtime.oauth.begin({
    connector_id:'microsoft-onedrive',
    optional_scopes:['https://graph.microsoft.com/Files.ReadWrite.All'],
  },{owner:'adrien'});
  const fullScopes=new Set(new URL(full.authorization_url).searchParams.get('scope').split(' '));
  assert.ok(fullScopes.has('https://graph.microsoft.com/Files.ReadWrite.All'));
});

test('connector manifests stay explicit about Graph probes and capabilities', () => {
  assert.equal(oneDrive.id,'microsoft-onedrive');
  assert.match(oneDrive.probe,/graph\.microsoft\.com\/v1\.0\/me\/drive\/root/);
  assert.ok(oneDrive.capabilities.includes('onedrive.files.read'));
  assert.ok(oneDrive.capabilities.includes('onedrive.files.write'));

  assert.ok(!mailOAuthConnectorIds('microsoft').includes('microsoft-sharepoint'));
});

test('Microsoft native refresh uses encrypted per-owner application credentials without Worker bindings', async () => {
  const durable = vaults();
  const calls = [];
  const runtime = createMailOAuthRuntime({
    providerId: 'microsoft', env: { MEL_PUBLIC_ORIGIN: 'https://mel.example' }, vaults: durable,
    fetcher: async (url, init) => {
      calls.push({ url: String(url), form: new URLSearchParams(init.body) });
      return Response.json({ access_token: 'new-access', token_type: 'Bearer', expires_in: 3600,
        scope: 'https://graph.microsoft.com/Files.Read.All offline_access' });
    },
  });
  for (const owner of ['adrien', 'second-owner']) {
    await durable.tokenVault.put({ owner, connector_id: 'oauth-app-microsoft', token_set: {
      client_id: owner + '-client-id', client_secret: owner + '-client-secret',
    } });
    await durable.tokenVault.put({ owner, connector_id: 'microsoft-onedrive', token_set: {
      access_token: 'expired', refresh_token: owner + '-refresh', expires_at: Date.now() - 1000,
      scopes: ['https://graph.microsoft.com/Files.Read.All', 'offline_access'],
    } });
    assert.equal(await runtime.accessTokenResolver('microsoft-onedrive', { owner }), 'new-access');
  }
  assert.equal(calls.length, 2);
  for (const [i, owner] of ['adrien', 'second-owner'].entries()) {
    assert.equal(calls[i].form.get('client_id'), owner + '-client-id');
    assert.equal(calls[i].form.get('client_secret'), owner + '-client-secret');
    assert.equal(calls[i].form.get('refresh_token'), owner + '-refresh');
  }
  assert.equal(await runtime.accessTokenResolver('microsoft-onedrive', { owner: 'unconfigured-owner' }), '');
});

test('Microsoft refuses expired nonrenewable tokens without provider calls', async () => {
  const durable = vaults();
  let calls = 0;
  const runtime = createMailOAuthRuntime({ providerId: 'microsoft', env, vaults: durable,
    fetcher: async () => { calls++; throw new Error('unexpected network call'); } });
  await durable.tokenVault.put({ owner: 'adrien', connector_id: 'microsoft-onedrive', token_set: {
    access_token: 'expired', expires_at: Date.now() - 1000, scopes: ['https://graph.microsoft.com/Files.Read.All'],
  } });
  assert.equal(await runtime.accessTokenResolver('microsoft-onedrive', { owner: 'adrien' }), '');
  assert.equal((await runtime.status('microsoft-onedrive', { owner: 'adrien' })).authorized, false);
  assert.equal(calls, 0);
});
