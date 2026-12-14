import { createGen2Runtime } from '../core/orchestrator/gen2-runtime.js';
import { approvedCapabilitiesFromRequest } from '../security/approval-gates.js';
import { createMcpCapabilityAdapter, MCP_MODERN_VERSION } from '../mcp/capability-adapter.js';
import { MEL_CAPABILITY_MCP_SCOPE, verifyMelCapabilityCloudflareOAuthOwner } from './mel-capability-mcp-oauth.js';

const MAX_BODY_BYTES = 1024 * 1024;
const METADATA_SUFFIX = '/.well-known/oauth-protected-resource';

function json(data, status = 200, headers = {}) {
  return Response.json(data, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'MCP-Protocol-Version': MCP_MODERN_VERSION,
      ...headers
    }
  });
}

function configuredResource(env) {
  try {
    const value = new URL(env?.MEL_CAPABILITY_MCP_RESOURCE_URL);
    if (value.protocol !== 'https:' || value.username || value.password || value.hash ||
        !value.pathname.endsWith('/mcp/capabilities') || value.search) return null;
    return value;
  } catch { return null; }
}

function discoveryResponse(env, resource) {
  const issuer = env?.MCP_OAUTH_ISSUER;
  try {
    const authorizationServer = new URL(issuer);
    if (authorizationServer.protocol !== 'https:' || authorizationServer.username ||
        authorizationServer.password || authorizationServer.hash) return json({ error: 'MCP_OAUTH_NOT_CONFIGURED' }, 503);
    return json({
      resource: resource.href,
      authorization_servers: [authorizationServer.href.replace(/\/$/, '')],
      scopes_supported: ['companion:status', MEL_CAPABILITY_MCP_SCOPE],
      bearer_methods_supported: ['header']
    });
  } catch {
    return json({ error: 'MCP_OAUTH_NOT_CONFIGURED' }, 503);
  }
}

/**
 * Authenticated HTTP transport for the entire live CapabilityBus.
 * Permissions are derived from the server-side bus, never from client input.
 * The bus still performs its normal permission, approval, validation, health,
 * idempotency and audit checks for every tools/call.
 */
export async function handleAuthenticatedMelCapabilityMcp(
  request,
  env,
  verifyOwner = verifyMelCapabilityCloudflareOAuthOwner,
  runtimeFactory = createGen2Runtime
) {
  if (env?.MEL_CAPABILITY_MCP_HTTP_ENABLED !== 'true' ||
      env?.MEL_CAPABILITY_MCP_OAUTH_ENABLED !== 'true') {
    return json({ error: 'MEL_CAPABILITY_MCP_DISABLED' }, 404);
  }

  let identity;
  try { identity = await verifyOwner(request, env); }
  catch { identity = null; }
  if (identity?.authenticated !== true || identity?.owner !== true ||
      !Array.isArray(identity?.scopes) || !identity.scopes.includes(MEL_CAPABILITY_MCP_SCOPE)) {
    const resource = configuredResource(env);
    if (!resource) return json({ error: 'MCP_NOT_CONFIGURED' }, 503);
    const metadata = new URL(METADATA_SUFFIX + resource.pathname, resource.origin);
    return json({ error: 'UNAUTHORIZED' }, 401, {
      'WWW-Authenticate': 'Bearer error="invalid_token", resource_metadata="' + metadata.href + '"'
    });
  }

  if (request.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED' }, 405, { Allow: 'POST' });
  const contentType = (request.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') return json({ error: 'JSON_CONTENT_TYPE_REQUIRED' }, 415);
  const declaredLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES)
    return json({ error: 'REQUEST_TOO_LARGE' }, 413);

  let bodyText;
  try { bodyText = await request.text(); }
  catch { return json({ error: 'REQUEST_BODY_UNREADABLE' }, 400); }
  if (new TextEncoder().encode(bodyText).byteLength > MAX_BODY_BYTES)
    return json({ error: 'REQUEST_TOO_LARGE' }, 413);
  let message;
  try { message = JSON.parse(bodyText); }
  catch { return json({ error: 'INVALID_JSON' }, 400); }

  const runtime = runtimeFactory({ env });
  const bus = runtime?.bus;
  if (!bus || typeof bus.list !== 'function' || typeof bus.execute !== 'function')
    return json({ error: 'CAPABILITY_BUS_UNAVAILABLE' }, 503);
  const owner = String(env?.MELITURGOS_USER || '').trim();
  if (!owner) return json({ error: 'OWNER_CONTEXT_UNAVAILABLE' }, 503);

  const permissions = [...new Set(bus.list().flatMap(record =>
    Array.isArray(record.permissions) ? record.permissions : []
  ))].sort();
  const context = {
    owner,
    permissions,
    approvedCapabilities: approvedCapabilitiesFromRequest(request),
    requestId: 'mcp:' + crypto.randomUUID()
  };
  const adapter = createMcpCapabilityAdapter({
    bus,
    serverInfo: { name: 'meliturgos-capabilities', version: '1.0.0' },
    instructions: 'Owner-authenticated MEL CapabilityBus. Connector OAuth and API credentials remain separately scoped. Each call is checked by CapabilityBus; approval-gated actions require an explicit x-mel-approve-capability approval and are never authorized by the OAuth scope alone.',
    listTtlMs: 0,
    cacheScope: 'private'
  });
  let result;
  try { result = await adapter.handle(message, context); }
  catch { return json({ error: 'MCP_REQUEST_FAILED' }, 500); }
  if (result === null) return new Response(null, {
    status: 202,
    headers: { 'Cache-Control': 'no-store', 'MCP-Protocol-Version': MCP_MODERN_VERSION }
  });
  return json(result);
}

/** Strict, opt-in route. No generic auth fallback and no Companion route reuse. */
export async function dispatchMelCapabilityMcp(request, env) {
  if (env?.MEL_CAPABILITY_MCP_HTTP_ENABLED !== 'true' ||
      env?.MEL_CAPABILITY_MCP_OAUTH_ENABLED !== 'true') {
    return json({ error: 'MEL_CAPABILITY_MCP_DISABLED' }, 404);
  }
  const resource = configuredResource(env);
  if (!resource) return json({ error: 'MCP_NOT_CONFIGURED' }, 503);
  const url = new URL(request.url);
  const metadataPath = METADATA_SUFFIX + resource.pathname;
  if (url.origin !== resource.origin) return json({ error: 'MCP_WRONG_ORIGIN' }, 404);
  if (url.pathname === metadataPath && request.method === 'GET') return discoveryResponse(env, resource);
  if (url.pathname !== resource.pathname || url.href !== resource.href)
    return json({ error: 'MCP_NOT_FOUND' }, 404);
  return handleAuthenticatedMelCapabilityMcp(request, env);
}
