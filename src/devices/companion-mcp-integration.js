import { handleCompanionMcp } from './companion-mcp-readonly.js';
import { readCompanionStatusFromD1 } from './companion-mcp-d1-status.js';
import { verifyCompanionOAuthOwner } from './companion-mcp-oauth.js';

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
export async function handleAuthenticatedCompanionMcp(request, env, verifyOwner = verifyCompanionOAuthOwner) {
  if (typeof verifyOwner !== 'function') {
    return Response.json({ error: 'OAUTH_VERIFIER_NOT_CONFIGURED' }, { status: 503 });
  }
  let verified = false;
  try {
    const identity = await verifyOwner(request, env);
    verified = identity?.authenticated === true && identity?.owner === true;
  } catch {
    verified = false;
  }
  return handleCompanionMcp(request, {
    authorizedOwner: verified,
    expectedOrigin: env?.MCP_ALLOWED_ORIGIN || undefined,
    readStatus: () => readCompanionStatusFromD1(env)
  });
}
