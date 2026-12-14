import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

// Exercise workerd's native fetch implementation. Only its outbound service is
// replaced, so Request construction and redirect processing run inside Workers.
test('GitHub exchange and owner lookup work in workerd and never follow redirects', async t => {
  const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
  const config = JSON.parse(read('wrangler.companion-auth.jsonc'));
  const calls = [];
  let redirectAt;
  const exchange = 'https://github.com/login/oauth/access_token';
  const user = 'https://api.github.com/user';
  const mf = new Miniflare(convertV4MiniflareOptions({
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags,
    modules: [
      { type: 'ESModule', path: 'fixture.js', contents: `
        import {exchangeGitHubCode} from './github-exchange.js';
        import {verifyGitHubOwner} from './github-owner.js';
        export default { async fetch(request, env) {
          const token = await exchangeGitHubCode('fixture-code', 'v'.repeat(43), env);
          const owner = token && await verifyGitHubOwner(token, env);
          return Response.json({verified: owner?.userId === 'github%3A123'});
        }};
      ` },
      ...['github-exchange','github-callback','github-owner','github-credentials','github-client-id','github-json'].map(name => ({
        type:'ESModule',path:name+'.js',contents:read('src/companion-auth/'+name+'.js')
      }))
    ],
    bindings: {
      GITHUB_OAUTH_REDIRECT_URI: config.vars.GITHUB_OAUTH_REDIRECT_URI,
      GITHUB_OAUTH_CLIENT_ID:'fixture-client', GITHUB_OAUTH_CLIENT_SECRET:'fixture-secret-12345',
      GITHUB_OWNER_USER_ID:'123'
    },
    outboundService: async req => {
      calls.push(req.url);
      if (req.url === redirectAt) return Response.redirect('https://invalid.example/blocked',307);
      if (req.url === exchange && req.method === 'POST') {
        const body = new URLSearchParams(await req.text());
        if (body.get('code_verifier') === 'v'.repeat(43) && body.get('client_secret') === 'fixture-secret-12345')
          return Response.json({token_type:'bearer',access_token:'fixture-opaque-token-12345'});
      }
      if (req.url === user && req.method === 'GET' && req.headers.get('authorization') === 'Bearer fixture-opaque-token-12345')
        return Response.json({id:123});
      return new Response(null,{status:403});
    }
  }));
  t.after(() => mf.dispose());
  for (const endpoint of [undefined, exchange, user]) {
    calls.length=0;
    redirectAt=endpoint;
    const result = await (await mf.dispatchFetch('http://localhost/')).json();
    assert.deepEqual(calls,endpoint===exchange?[exchange]:[exchange,user]);
    assert.equal(result.verified,endpoint===undefined);
  }
});
