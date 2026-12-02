// Explicit, production-only permission. Neither desktop control nor a remembered
// consent may confer the ability to submit PowerShell commands.
export const POWERSHELL_SCOPE = 'companion:powershell';
export const POWERSHELL_RESOURCE = 'https://meliturgos.adrien-lopezcarreras.workers.dev/mcp';

export function powerShellAuthorizationAllowed(env, request) {
  if (!Array.isArray(request?.scope)) return false;
  if (!request.scope.includes(POWERSHELL_SCOPE)) return true;
  return env?.COMPANION_MCP_POWERSHELL_ENABLED === 'true' &&
    request.resource === POWERSHELL_RESOURCE &&
    request.scope.includes('companion:status');
}

// Use only after the private service binding has verified token audience,
// expiry and subject. The explicit mapping is not inferred from a username.
export function powerShellOAuthPrincipal(env, verifiedSubject, scopes) {
  if (env?.MCP_OAUTH_VALIDATION_MODE !== 'service-binding' ||
      !powerShellAuthorizationAllowed(env, { resource: env?.MCP_RESOURCE_URL, scope: scopes }) ||
      !Array.isArray(scopes) || !scopes.includes(POWERSHELL_SCOPE)) return null;
  const actor = env.MELITURGOS_USER;
  const owner = env.MEL_PERMISSION_OWNER_ID || actor;
  const valid = value => typeof value === 'string' && value.length > 0 &&
    value.length <= 80 && value === value.trim() && !/[\x00-\x1f\x7f]/.test(value);
  if (!valid(actor) || !valid(owner) || typeof verifiedSubject !== 'string' || !verifiedSubject ||
      verifiedSubject !== env.MCP_OAUTH_OWNER_SUB ||
      verifiedSubject !== env.MCP_OAUTH_POWERSHELL_OWNER_SUB ||
      owner !== env.MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID) return null;
  return { actor, owner };
}
