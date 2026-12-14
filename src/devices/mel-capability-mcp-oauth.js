/**
 * Resource-server verifier for MEL's general CapabilityBus MCP endpoint.
 * The full capability grant is independent of Companion desktop input and
 * PowerShell. It is issued only by the owner OAuth server with fresh consent.
 */
export const MEL_CAPABILITY_MCP_SCOPE = 'mel:capabilities:full';

function denied() {
  return { authenticated: false, owner: false, scopes: [] };
}

export async function verifyMelCapabilityCloudflareOAuthOwner(request, env) {
  if (env?.MEL_CAPABILITY_MCP_OAUTH_ENABLED !== 'true' ||
      env?.MCP_OAUTH_VALIDATION_MODE !== 'service-binding' ||
      typeof env?.MEL_CAPABILITY_MCP_RESOURCE_URL !== 'string' ||
      typeof env?.MCP_OAUTH_OWNER_SUB !== 'string' || !env.MCP_OAUTH_OWNER_SUB ||
      typeof env?.MCP_OAUTH_ISSUER !== 'string' || !env.MCP_OAUTH_ISSUER ||
      typeof env?.AUTH_SERVER?.validateToken !== 'function') return denied();

  const resource = env.MEL_CAPABILITY_MCP_RESOURCE_URL;
  const issuer = env.MCP_OAUTH_ISSUER;
  try {
    const resourceUrl = new URL(resource);
    const issuerUrl = new URL(issuer);
    const requestUrl = new URL(request.url);
    if (resourceUrl.protocol !== 'https:' || resourceUrl.username || resourceUrl.password ||
        resourceUrl.hash || !resourceUrl.pathname.endsWith('/mcp/capabilities') ||
        issuerUrl.protocol !== 'https:' || issuerUrl.username || issuerUrl.password ||
        issuerUrl.hash || requestUrl.href !== resourceUrl.href) return denied();
  } catch { return denied(); }

  const authorization = request.headers.get('authorization') || '';
  const match = /^Bearer ([A-Za-z0-9._~+/%:-]+=*)$/i.exec(authorization);
  if (!match || match[1].length > 4096) return denied();

  try {
    const data = await env.AUTH_SERVER.validateToken(resource, match[1]);
    const now = Math.floor(Date.now() / 1000);
    if (!data || data.audience !== resource || data.userId !== env.MCP_OAUTH_OWNER_SUB ||
        !Number.isSafeInteger(data.expiresAt) || data.expiresAt <= now ||
        !Array.isArray(data.scope) || !data.scope.every(scope => typeof scope === 'string') ||
        !data.scope.includes('companion:status') ||
        !data.scope.includes(MEL_CAPABILITY_MCP_SCOPE)) return denied();
    return {
      authenticated: true,
      owner: true,
      scopes: ['companion:status', MEL_CAPABILITY_MCP_SCOPE]
    };
  } catch { return denied(); }
}
