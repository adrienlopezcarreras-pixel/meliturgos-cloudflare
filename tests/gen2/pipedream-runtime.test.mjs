import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createPipedreamRuntime,
  listPipedreamRuntimeAccounts,
  pipedreamRuntimeAccessToken,
} from '../../src/connectors/pipedream-runtime.js';

const config = {
  project_id: 'proj_demo123',
  client_id: 'client-id',
  client_secret: 'client-secret',
  environment: 'production',
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('Pipedream runtime token exchange never sends environment in OAuth body', async () => {
  const calls = [];
  const token = await pipedreamRuntimeAccessToken(config, {
    fetcher: async (url, init) => {
      calls.push({ url: String(url), init });
      return json({ access_token: 'server-token' });
    },
  });
  assert.equal(token, 'server-token');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.pipedream.com/v1/oauth/token');
  assert.equal(calls[0].init.headers['x-pd-environment'], 'production');
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.grant_type, 'client_credentials');
  assert.equal('environment' in body, false);
});


test('Pipedream runtime classifies non-JSON gateway responses without exposing the upstream body', async () => {
  await assert.rejects(
    () => pipedreamRuntimeAccessToken(config, {
      fetcher: async () => new Response('<html>upstream gateway failure</html>', {
        status: 502,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cf-ray': 'ray-12345',
        },
      }),
    }),
    error => {
      assert.equal(error.code, 'PIPEDREAM_AUTH_FAILED_INVALID_RESPONSE');
      assert.equal(error.status, 502);
      assert.equal(error.upstream_status, 502);
      assert.equal(error.upstream_content_type, 'text/html; charset=utf-8');
      assert.equal(error.upstream_request_id, 'ray-12345');
      assert.equal(error.upstream_response_format, 'non_json');
      assert.equal(error.message, 'PIPEDREAM_AUTH_FAILED_INVALID_RESPONSE');
      assert.equal(error.message.includes('upstream gateway failure'), false);
      return true;
    },
  );
});

test('Pipedream account inventory retries Development after Production 401', async () => {
  const calls = [];
  const result = await listPipedreamRuntimeAccounts(config, 'adrien', {
    fetcher: async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith('/v1/oauth/token')) return json({ access_token: 'server-token' });
      if (init.headers['x-pd-environment'] === 'production') {
        return json({ error: 'Unauthorized' }, 401);
      }
      return json({
        data: [
          { id: 'apn_calendar', healthy: true, app: { name_slug: 'google_calendar' } },
          { id: 'apn_outlook', healthy: true, app: { name_slug: 'microsoft_outlook' } },
        ],
      });
    },
  });
  assert.equal(result.environment, 'development');
  assert.equal(result.environment_fallback_used, true);
  assert.deepEqual(result.accounts.map(row => row.app), ['google_calendar', 'microsoft_outlook']);
  assert.ok(calls.some(row => row.init?.headers?.['x-pd-environment'] === 'production'));
  assert.ok(calls.some(row => row.init?.headers?.['x-pd-environment'] === 'development'));
});

test('Pipedream proxy selects the healthy linked account and forwards only through the Connect proxy', async () => {
  const calls = [];
  const runtime = createPipedreamRuntime({
    env: { MELITURGOS_USER: 'adrien' },
    configResolver: async () => ({ ...config, environment: 'development' }),
    fetcher: async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith('/v1/oauth/token')) return json({ access_token: 'server-token' });
      if (String(url).includes('/accounts?')) {
        return json({
          data: [
            { id: 'apn_calendar', healthy: true, app: { name_slug: 'google_calendar' } },
          ],
        });
      }
      if (String(url).includes('/proxy/')) {
        return json({ items: [{ id: 'event-1' }] });
      }
      return json({}, 404);
    },
  });

  const result = await runtime.proxy({
    app: 'google_calendar',
    url: 'https://www.googleapis.com/calendar/v3/calendars/primary/events?maxResults=1',
  });
  assert.equal(result.provider, 'pipedream');
  assert.equal(result.app, 'google_calendar');
  assert.equal(result.account_id, 'apn_calendar');
  assert.equal(result.environment, 'development');
  assert.equal(result.body.items[0].id, 'event-1');

  const proxy = calls.find(row => row.url.includes('/proxy/'));
  assert.ok(proxy);
  assert.match(proxy.url, /external_user_id=adrien/);
  assert.match(proxy.url, /account_id=apn_calendar/);
  assert.equal(proxy.init.headers.authorization, 'Bearer server-token');
  assert.equal(proxy.init.headers['x-pd-environment'], 'development');
  assert.equal(calls.some(row => row.url.startsWith('https://www.googleapis.com/')), false);
});

test('Pipedream proxy fails closed when the requested linked account is absent', async () => {
  const runtime = createPipedreamRuntime({
    env: { MELITURGOS_USER: 'adrien' },
    configResolver: async () => ({ ...config, environment: 'development' }),
    fetcher: async (url) => {
      if (String(url).endsWith('/v1/oauth/token')) return json({ access_token: 'server-token' });
      if (String(url).includes('/accounts?')) return json({ data: [] });
      throw new Error('proxy must not be called');
    },
  });
  await assert.rejects(
    () => runtime.proxy({
      app: 'microsoft_outlook',
      url: 'https://graph.microsoft.com/v1.0/me/messages?$top=1',
    }),
    /PIPEDREAM_MICROSOFT_OUTLOOK_ACCOUNT_REQUIRED/,
  );
});


test('OAuth retries transient gateway responses and recovers within three attempts', async () => { let calls=0; const token=await pipedreamRuntimeAccessToken(config,{fetcher:async()=>++calls<3?new Response('gateway',{status:503}):json({access_token:'recovered'})}); assert.equal(token,'recovered'); assert.equal(calls,3); });
test('OAuth does not retry rejected credentials', async () => { let calls=0; await assert.rejects(()=>pipedreamRuntimeAccessToken(config,{fetcher:async()=>{calls++;return json({error:'invalid_client'},401);}})); assert.equal(calls,1); });
test('OAuth stops after three transient gateway failures', async () => { let calls=0; await assert.rejects(()=>pipedreamRuntimeAccessToken(config,{fetcher:async()=>{calls++;return new Response('gateway',{status:503});}}),error=>error.upstream_status===503&&error.code==='PIPEDREAM_AUTH_FAILED_INVALID_RESPONSE'); assert.equal(calls,3); });
test('OAuth does not retry after cancellation', async () => { const controller=new AbortController(); let calls=0; await assert.rejects(()=>pipedreamRuntimeAccessToken(config,{signal:controller.signal,fetcher:async()=>{calls++;controller.abort();return new Response('gateway',{status:503});}})); assert.equal(calls,1); });


test('Pipedream runtime refuses unknown account health before dispatching a proxy request', async () => {
  let proxyCalls = 0;
  const runtime = createPipedreamRuntime({
    env: { MELITURGOS_USER: 'fixture-owner' },
    configResolver: async () => ({ ...config, environment: 'development' }),
    fetcher: async url => {
      if (String(url).endsWith('/v1/oauth/token')) return json({ access_token: 'server-token' });
      if (String(url).includes('/accounts?')) return json({ data: [
        { id: 'apn_unknown', app: { name_slug: 'microsoft_outlook' } },
        { id: 'apn_dead', healthy: true, dead: true, app: { name_slug: 'microsoft_outlook' } },
        { id: 'apn_alive', dead: false, app: { name_slug: 'microsoft_onedrive' } },
      ] });
      proxyCalls++;
      return json({});
    },
  });
  const status = await runtime.status();
  assert.deepEqual(status.connected_apps, ['microsoft_onedrive']);
  await assert.rejects(() => runtime.proxy({ app: 'microsoft_outlook',
    url: 'https://graph.microsoft.com/v1.0/me/messages?$top=1' }),
    /PIPEDREAM_MICROSOFT_OUTLOOK_ACCOUNT_REQUIRED/);
  assert.equal(proxyCalls, 0);
});
