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

// Use the browser-bound approved request, never a requested scope in a
// submitted form. The extra acknowledgement cannot confer any permission.
export function powerShellConsentAcknowledged(request, form) {
  if (!Array.isArray(request?.scope)) return false;
  if (!request.scope.includes(POWERSHELL_SCOPE)) return true;
  const values = form?.getAll?.('powershell_ack');
  return Array.isArray(values) && values.length === 1 && values[0] === 'yes';
}

// Static configuration only: this is not authentication or a grant.
// Share the exact same predicate between resource discovery and token verification.
export function configuredPowerShellPrincipal(env) {
  if (env?.MCP_OAUTH_VALIDATION_MODE !== 'service-binding' ||
      !powerShellAuthorizationAllowed(env, { resource: env?.MCP_RESOURCE_URL, scope: ['companion:status', POWERSHELL_SCOPE] }) ||
      typeof env?.AUTH_SERVER?.validateToken !== 'function') return null;
  const actor = env.MELITURGOS_USER;
  const owner = env.MEL_PERMISSION_OWNER_ID || actor;
  const subject = env.MCP_OAUTH_OWNER_SUB;
  const valid = value => typeof value === 'string' && value.length > 0 &&
    value.length <= 80 && value === value.trim() && !/[\x00-\x1f\x7f]/.test(value);
  if (!valid(actor) || !valid(owner) || typeof subject !== 'string' || !subject ||
      subject !== subject.trim() || /[\x00-\x1f\x7f]/.test(subject) ||
      subject !== env.MCP_OAUTH_POWERSHELL_OWNER_SUB ||
      owner !== env.MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID) return null;
  return { actor, owner };
}

// Use only after the private service binding has verified token audience,
// expiry and subject. Static readiness cannot replace verified consent.
export function powerShellOAuthPrincipal(env, verifiedSubject, scopes) {
  const principal = configuredPowerShellPrincipal(env);
  if (!principal || typeof verifiedSubject !== 'string' ||
      verifiedSubject !== env.MCP_OAUTH_OWNER_SUB ||
      !Array.isArray(scopes) || !scopes.every(scope => typeof scope === 'string') ||
      !scopes.includes(POWERSHELL_SCOPE) || !scopes.includes('companion:status')) return null;
  return principal;
}
