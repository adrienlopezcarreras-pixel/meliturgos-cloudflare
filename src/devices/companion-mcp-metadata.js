import { configuredPowerShellPrincipal, POWERSHELL_SCOPE } from '../companion-auth/powershell-scope.js';

/**
 * RFC 9728 OAuth Protected Resource Metadata for the MEL Companion MCP endpoint.
 * This is a pure response builder, NOT a public route or authorization server.
 * Only publish after the HTTPS MCP resource and trusted OAuth issuer are configured.
 */
export function companionMcpProtectedResourceMetadata(env) {
  const resource = env?.MCP_RESOURCE_URL;
  const issuer = env?.MCP_OAUTH_ISSUER;
  let resourceUrl, issuerUrl;
  try {
    resourceUrl = new URL(resource);
    issuerUrl = new URL(issuer);
  } catch {
    return Response.json({ error: 'MCP_METADATA_NOT_CONFIGURED' }, { status: 503 });
  }
  if (resourceUrl.protocol !== 'https:' || issuerUrl.protocol !== 'https:' ||
      resourceUrl.username || resourceUrl.password || resourceUrl.hash ||
      issuerUrl.username || issuerUrl.password || issuerUrl.hash ||
      !resourceUrl.pathname.endsWith('/mcp')) {
    return Response.json({ error: 'MCP_METADATA_NOT_CONFIGURED' }, { status: 503 });
  }
  const powerShellEnabled = !!configuredPowerShellPrincipal(env);
  return Response.json({
    resource: resourceUrl.toString(),
    authorization_servers: [issuer],
    bearer_methods_supported: ['header'],
    scopes_supported: ['companion:status',...(env?.COMPANION_MCP_DESKTOP_ENABLED === 'false'?[]:['companion:control']),...(env?.MEL_CAPABILITY_MCP_ENABLED === 'true'?['mel:capabilities']:[]),...(powerShellEnabled?[POWERSHELL_SCOPE]:[])]
  }, { headers: { 'Cache-Control': 'no-store' } });
}
