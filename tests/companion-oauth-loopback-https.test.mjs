import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:https';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const run = promisify(execFile);

// This fixture exercises the actual fetch/TLS boundary, rather than replacing
// global fetch. It does not enroll an OAuth client or contact an identity provider.
test('OAuth introspection over real loopback TLS: rotation, claims and redirects fail closed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mel-oauth-https-'));
  const key = join(dir, 'key.pem');
  const cert = join(dir, 'cert.pem');
  let server;
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-days', '1', '-subj', '/CN=MEL OAuth isolated test',
      '-addext', 'subjectAltName=IP:127.0.0.1',
      '-keyout', key, '-out', cert], { stdio: 'ignore' });
    const observed = [];
    let priorUses = 0;
    let redirected = 0;
    let rejectedTls = 0;
    const good = () => ({ active: true, sub: 'fixture-owner', iss: 'fixture-issuer',
      aud: 'fixture-resource', exp: Math.floor(Date.now() / 1000) + 60,
      scope: 'companion:status companion:control unrelated:write' });
    server = createServer({ key: await readFile(key), cert: await readFile(cert) }, async (req, res) => {
      if (req.url === '/redirect-target') {
        redirected++;
        res.writeHead(500).end();
        return;
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const form = new URLSearchParams(Buffer.concat(chunks).toString());
      const token = form.get('token');
      // These are synthetic credentials only, deliberately containing characters
      // requiring RFC 6749 form encoding. Do not retain the authorization header.
      const expected = 'Basic ' + Buffer.from('fixture%3Aclient:fixture+secret%2B%25').toString('base64');
      observed.push({ token, tls: req.socket.encrypted === true,
        method: req.method, basic: req.headers.authorization === expected,
        path: req.url, hint: form.get('token_type_hint'),
        contentType: req.headers['content-type'] });
      if (token === 'redirect') {
        res.writeHead(307, { location: '/redirect-target' }).end();
        return;
      }
      if (token === 'slow-body') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.flushHeaders();
        await new Promise(resolve => setTimeout(resolve, 900));
        if (!res.destroyed) res.end(JSON.stringify(good()));
        return;
      }
      let data = good();
      if (token === 'prior') { if (priorUses++ > 0) data.active = false; }
      else if (token === 'expired') data.exp = 1;
      else if (token === 'wrong-audience') data.aud = 'other-resource';
      else if (token === 'wrong-owner') data.sub = 'other-owner';
      else if (token === 'missing-status') data.scope = 'companion:control';
      else if (token !== 'replacement') data.active = false;
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(data));
    });
    server.on('tlsClientError', () => { rejectedTls++; });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const endpoint = 'https://127.0.0.1:' + server.address().port + '/introspect';
    const moduleUrl = new URL('../src/devices/companion-mcp-oauth.js', import.meta.url).href;
    const client = `
      import assert from 'node:assert/strict';
      import { verifyConfiguredCompanionOAuthOwner } from ${JSON.stringify(moduleUrl)};
      let fallbackCalls = 0;
      const env = {
        MCP_OAUTH_VALIDATION_MODE: 'introspection',
        MCP_OAUTH_INTROSPECTION_URL: process.argv[1],
        MCP_OAUTH_CLIENT_ID: 'fixture:client',
        MCP_OAUTH_CLIENT_SECRET: 'fixture secret+%',
        MCP_OAUTH_OWNER_SUB: 'fixture-owner',
        MCP_OAUTH_AUDIENCE: 'fixture-resource',
        MCP_OAUTH_ISSUER: 'fixture-issuer',
        AUTH_SERVER: { validateToken() { fallbackCalls++; throw new Error('unexpected fallback'); } }
      };
      const verify = token => verifyConfiguredCompanionOAuthOwner(
        new Request('https://fixture.invalid/mcp', {headers: {authorization: 'Bearer '+token}}), env);
      const denied = result => { assert.equal(result.authenticated,false); assert.equal(result.owner,false); };
      if (process.argv[2] === 'untrusted') {
        denied(await verify('replacement'));
      } else {
        for (const token of ['prior','replacement']) {
          const value = await verify(token);
          assert.equal(value.authenticated,true);
          assert.equal(value.owner,true);
          assert.deepEqual(value.scopes,['companion:status','companion:control']);
          if (token === 'prior') denied(await verify('prior'));
        }
        for (const token of ['expired','wrong-audience','wrong-owner','missing-status','redirect'])
          denied(await verify(token));
        const abortBefore = new AbortController();
        abortBefore.abort();
        denied(await verifyConfiguredCompanionOAuthOwner(new Request('https://fixture.invalid/mcp',
          {headers:{authorization:'Bearer pre-aborted'},signal:abortBefore.signal}),env));
        const abortBody = new AbortController();
        const startedAt = performance.now();
        const pending = verifyConfiguredCompanionOAuthOwner(new Request('https://fixture.invalid/mcp',
          {headers:{authorization:'Bearer slow-body'},signal:abortBody.signal}),env);
        const timer = setTimeout(()=>abortBody.abort(),200);
        try {
          denied(await pending);
          assert.ok(performance.now()-startedAt<800,'real TLS abort must not wait for complete body');
        } finally { clearTimeout(timer); }

      }
      assert.equal(fallbackCalls, 0);
    `;
    const env = { ...process.env };
    delete env.NODE_TLS_REJECT_UNAUTHORIZED;
    delete env.NODE_EXTRA_CA_CERTS;
    delete env.NODE_OPTIONS;
    for (const name of Object.keys(env)) {
      if (/^(?:https?_proxy|all_proxy|no_proxy|node_use_env_proxy)$/i.test(name)) delete env[name];
    }
    // Trust only for the subprocess carrying the ephemeral fixture CA.
    await run(process.execPath, ['--input-type=module', '-e', client, endpoint, 'trusted'],
      { env: { ...env, NODE_EXTRA_CA_CERTS: cert }, timeout: 20_000 });
    await run(process.execPath, ['--input-type=module', '-e', client, endpoint, 'untrusted'],
      { env, timeout: 10_000 });
    assert.deepEqual(observed.map(item => item.token), [
      'prior', 'prior', 'replacement', 'expired', 'wrong-audience',
      'wrong-owner', 'missing-status', 'redirect', 'slow-body',
    ]);
    for (const item of observed) {
      assert.equal(item.tls, true);
      assert.equal(item.method, 'POST');
      assert.equal(item.basic, true);
      assert.equal(item.path, '/introspect');
      assert.equal(item.hint, 'access_token');
      assert.equal(item.contentType, 'application/x-www-form-urlencoded');
    }
    assert.ok(rejectedTls >= 1, 'untrusted certificate was rejected at the TLS boundary');
    assert.equal(redirected, 0, 'never forwards the token or Basic credentials to redirect target');
  } finally {
    if (server) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    await rm(dir, { recursive: true, force: true });
  }
});
