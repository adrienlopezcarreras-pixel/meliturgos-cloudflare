import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

test('workerd verifies the dedicated credential using its native timing-safe primitive', async t => {
  const token = 'melcp_' + 'A'.repeat(43);
  const audience = 'https://mel.example/mcp';
  const record = JSON.stringify({
    enabled: true, revoked: false, audience, scope: 'companion:status',
    expires_at: Math.floor(Date.now() / 1000) + 60,
    sha256: createHash('sha256').update(token).digest('hex')
  });

  await t.test('workerd reads and revokes a D1 status credential without a Worker restart', async t => {
    const token = 'melcp_' + 'C'.repeat(43), audience = 'https://mel.example/mcp';
    const source = readFileSync(new URL('../src/devices/companion-mcp-copilot-auth.js', import.meta.url), 'utf8');
    const mf = new Miniflare(convertV4MiniflareOptions({
      compatibilityDate: '2026-09-04',
      modules: [
        { type: 'ESModule', path: 'fixture.js', contents: `
          import { verifyCopilotCredential } from './auth.js';
          export default { async fetch(request, env) { return Response.json(await verifyCopilotCredential(request, env)); } };
        ` },
        { type: 'ESModule', path: 'auth.js', contents: source }
      ],
      bindings: { MCP_RESOURCE_URL: audience, MELITURGOS_USER: 'owner', COPILOT_MCP_D1_CREDENTIALS_ENABLED: 'true' },
      d1Databases: { DB: 'copilot-status-credential-fixture' }
    }));
    t.after(() => mf.dispose());
    const db = await mf.getD1Database('DB');
    await db.prepare(`CREATE TABLE copilot_status_credentials
      (credential_id TEXT,owner_id TEXT,audience TEXT,digest TEXT,status TEXT,expires_at INTEGER)`).run();
    await db.prepare('INSERT INTO copilot_status_credentials VALUES(?,?,?,?,?,?)').bind(
      '12345678-1234-4234-8234-123456789abc', 'owner', audience, createHash('sha256').update(token).digest('hex'), 'ACTIVE', Date.now() + 60000
    ).run();
    const read = async () => (await (await mf.dispatchFetch(audience, {
      headers: { authorization: 'Bearer ' + token }
    })).json()).authenticated;
    assert.equal(await read(), true);
    await db.prepare("UPDATE copilot_status_credentials SET status='REVOKED'").run();
    assert.equal(await read(), false);
  });
  const source = readFileSync(new URL('../src/devices/companion-mcp-copilot-auth.js', import.meta.url), 'utf8');
  const mf = new Miniflare(convertV4MiniflareOptions({
    compatibilityDate: '2026-09-04',
    modules: [
      { type: 'ESModule', path: 'fixture.js', contents: `
        import { verifyCopilotCredential } from './auth.js';
        export default { async fetch(request, env) {
          return Response.json(await verifyCopilotCredential(request, env));
        }};
      ` },
      { type: 'ESModule', path: 'auth.js', contents: source }
    ],
    bindings: { MCP_RESOURCE_URL: audience, COPILOT_MCP_CREDENTIAL: record }
  }));
  t.after(() => mf.dispose());
  for (const [value, expected] of [[token, true], ['melcp_' + 'B'.repeat(43), false]]) {
    const response = await mf.dispatchFetch(audience, { headers: { authorization: 'Bearer ' + value } });
    assert.equal((await response.json()).authenticated, expected);
  }
});
