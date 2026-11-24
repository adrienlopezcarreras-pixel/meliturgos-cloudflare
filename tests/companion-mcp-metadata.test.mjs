import test from 'node:test';
import assert from 'node:assert/strict';
import { companionMcpProtectedResourceMetadata } from '../src/devices/companion-mcp-metadata.js';

test('OAuth protected resource metadata refuses incomplete configuration', async () => {
  assert.equal(companionMcpProtectedResourceMetadata({}).status, 503);
  assert.equal(companionMcpProtectedResourceMetadata({
    MCP_RESOURCE_URL: 'http://mel.test/mcp',
    MCP_OAUTH_ISSUER: 'https://issuer.test'
  }).status, 503);
});

test('OAuth protected resource metadata publishes only HTTPS issuer and resource', async () => {
  const response = companionMcpProtectedResourceMetadata({
    MCP_RESOURCE_URL: 'https://mel.test/mcp',
    MCP_OAUTH_ISSUER: 'https://issuer.test'
  });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.resource, 'https://mel.test/mcp');
  assert.deepEqual(data.authorization_servers, ['https://issuer.test']);
  assert.deepEqual(data.scopes_supported, ['companion:status', 'companion:control']);
});

test('read-only preview advertises only the status scope', async () => {
  const response = companionMcpProtectedResourceMetadata({
    MCP_RESOURCE_URL: 'https://preview.test/mcp',
    MCP_OAUTH_ISSUER: 'https://issuer.test',
    COMPANION_MCP_DESKTOP_ENABLED: 'false'
  });
  assert.deepEqual((await response.json()).scopes_supported, ['companion:status']);
});
