import { handleCompanionMcp } from './companion-mcp-readonly.js';
import { readCompanionStatusFromD1 } from './companion-mcp-d1-status.js';
import { verifyConfiguredCompanionOAuthOwner } from './companion-mcp-oauth.js';
import { companionMcpProtectedResourceMetadata } from './companion-mcp-metadata.js';
import { proposeSignedCompanionActionForVerifiedOwner } from './computer-companion-api.js';

/**
 * Integrates MCP with MEL's D1 database without exposing the endpoint.
 *
 * Security contract: verifyOwner MUST validate an OAuth access token's
 * signature (or introspection), issuer, audience, expiry and owner subject.
 * A successful Basic login, arbitrary bearer string or user-supplied header
 * is not a substitute for OAuth resource-server validation.
 *
 * The caller MUST mount this function only at a protected MCP path.
 * This module intentionally provides no credential issuer or public route.
 */
export async function handleAuthenticatedCompanionMcp(request, env, verifyOwner = verifyConfiguredCompanionOAuthOwner, propose = undefined) {
  if (typeof verifyOwner !== 'function') {
    return Response.json({ error: 'OAUTH_VERIFIER_NOT_CONFIGURED' }, { status: 503 });
  }
  let verified = false;
  let controlAuthorized = false;
  try {
    const identity = await verifyOwner(request, env);
    verified = identity?.authenticated === true && identity?.owner === true;
    // Control is never inferred from owner identity or status scope alone.
    controlAuthorized = verified && env?.COMPANION_MCP_DESKTOP_ENABLED !== "false" &&
      Array.isArray(identity?.scopes) &&
      identity.scopes.includes('companion:control') && typeof propose === 'function';
  } catch {
    verified = false;
  }
  if (!verified) {
    // RFC 9728: advertise protected-resource metadata to OAuth-capable MCP clients.
    // Never return an OAuth challenge pointing at an unconfigured resource.
    let resource;
    try { resource = new URL(env?.MCP_RESOURCE_URL); } catch { resource = null; }
    if (!resource || resource.protocol !== 'https:' || resource.username ||
        resource.password || resource.hash || !resource.pathname.endsWith('/mcp')) {
      return Response.json({ error: 'MCP_OAUTH_NOT_CONFIGURED' }, { status: 503 });
    }
    const metadataUrl = new URL('/.well-known/oauth-protected-resource' + resource.pathname, resource.origin);
    return Response.json({ error: 'UNAUTHORIZED' }, {
      status: 401,
      headers: {
        'Cache-Control': 'no-store',
        'WWW-Authenticate': 'Bearer resource_metadata="' + metadataUrl.toString() + '"'
      }
    });
  }
  return handleCompanionMcp(request, {
    authorizedOwner: true,
    controlAuthorized,
    ...(controlAuthorized ? { propose } : {}),
    expectedOrigin: env?.MCP_ALLOWED_ORIGIN || undefined,
    readStatus: () => readCompanionStatusFromD1(env)
  });
}

/**
 * Dedicated, fail-closed dispatcher for a future explicit MCP mount.
 * Does not mount itself in the production router.
 */
export async function dispatchCompanionMcp(request, env, verifyOwner = verifyConfiguredCompanionOAuthOwner, propose = undefined) {
  const configuredResource = env?.MCP_RESOURCE_URL;
  let resource;
  try { resource = new URL(configuredResource); } catch {
    return Response.json({ error: 'MCP_NOT_CONFIGURED' }, { status: 503 });
  }
  if (resource.protocol !== 'https:' || resource.username || resource.password ||
      resource.hash || !resource.pathname.endsWith('/mcp'))
    return Response.json({ error: 'MCP_NOT_CONFIGURED' }, { status: 503 });
  const url = new URL(request.url);
  if (url.origin !== resource.origin)
    return Response.json({ error: 'MCP_WRONG_ORIGIN' }, { status: 404 });
  if (url.pathname === resource.pathname)
    return handleAuthenticatedCompanionMcp(request, env, verifyOwner, propose);
  if (url.pathname === '/.well-known/oauth-protected-resource' ||
      url.pathname === '/.well-known/oauth-protected-resource' + resource.pathname)
    return companionMcpProtectedResourceMetadata(env);
  return Response.json({ error: 'MCP_NOT_FOUND' }, { status: 404 });
}

// Explicit opt-in entrypoint for a future protected Worker mount.
// OAuth is checked by dispatchCompanionMcp before the callback is reachable.
// No production HTTP route is installed by exporting this function.
export async function dispatchCompanionMcpWithSignedProposals(request, env) {
  return dispatchCompanionMcp(request, env, verifyConfiguredCompanionOAuthOwner,
    proposal => proposeSignedCompanionActionForVerifiedOwner(env, proposal));
}
