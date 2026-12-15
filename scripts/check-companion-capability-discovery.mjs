import { pathToFileURL } from 'node:url';

const issuer = 'https://mel-companion-auth.adrien-lopezcarreras.workers.dev';
const resource = 'https://meliturgos.adrien-lopezcarreras.workers.dev/mcp';
const capabilityResource = 'https://meliturgos.adrien-lopezcarreras.workers.dev/mcp/capabilities';
const capabilityScope = 'mel:capabilities:full';
const powerShellScope = 'companion:powershell';

function validDocument(value, expectedResource, errors, label) {
  if (value?.resource !== expectedResource) errors.push(label + '_RESOURCE_MISMATCH');
  if (!Array.isArray(value?.authorization_servers) ||
      value.authorization_servers.length !== 1 ||
      value.authorization_servers[0] !== issuer) errors.push(label + '_ISSUER_MISMATCH');
  if (!Array.isArray(value?.scopes_supported) ||
      !value.scopes_supported.every(scope => typeof scope === 'string') ||
      !value.scopes_supported.includes('companion:status')) {
    errors.push(label + '_SCOPES_INVALID');
    return [];
  }
  return value.scopes_supported;
}

/**
 * Qualifies the issuer-only CapabilityBus OAuth stage while preserving the
 * already-live desktop/PowerShell scopes. It never authenticates or executes
 * an MCP request. Resource-side discovery must remain closed until its own
 * separately approved stage.
 */
export function checkCapabilityDiscovery(auth, protectedResource, capabilityMetadata, expected = 'disabled', {
  requirePowerShell = true,
  capabilityHttpStatus = 404,
} = {}) {
  if (!['disabled', 'auth-only', 'enabled'].includes(expected)) throw new Error('INVALID_EXPECTED_MODE');
  const errors = [];
  if (auth?.issuer !== issuer) errors.push('ISSUER_MISMATCH');
  const issuerScopes = Array.isArray(auth?.scopes_supported) ? auth.scopes_supported : [];
  if (!issuerScopes.includes('companion:status')) errors.push('AUTH_STATUS_SCOPE_MISSING');
  if (!issuerScopes.includes('companion:control')) errors.push('AUTH_CONTROL_SCOPE_MISSING');
  if (requirePowerShell && !issuerScopes.includes(powerShellScope)) errors.push('AUTH_POWERSHELL_SCOPE_MISSING');
  const issuerHasCapability = issuerScopes.includes(capabilityScope);
  if (issuerHasCapability !== (expected !== 'disabled')) errors.push('AUTH_CAPABILITY_SCOPE_MISMATCH');

  const resourceScopes = validDocument(protectedResource, resource, errors, 'RESOURCE');
  if (!resourceScopes.includes('companion:control')) errors.push('RESOURCE_CONTROL_SCOPE_MISSING');
  if (requirePowerShell && !resourceScopes.includes(powerShellScope)) errors.push('RESOURCE_POWERSHELL_SCOPE_MISSING');
  if (resourceScopes.includes(capabilityScope)) errors.push('RESOURCE_CAPABILITY_SCOPE_EARLY');

  if (expected === 'enabled') {
    const capabilityScopes = validDocument(capabilityMetadata, capabilityResource, errors, 'CAPABILITY_RESOURCE');
    if (!capabilityScopes.includes(capabilityScope)) errors.push('CAPABILITY_RESOURCE_SCOPE_MISSING');
  } else {
    if (Number(capabilityHttpStatus) === 200) {
      const capabilityScopes = Array.isArray(capabilityMetadata?.scopes_supported)
        ? capabilityMetadata.scopes_supported : [];
      if (capabilityMetadata?.resource === capabilityResource && capabilityScopes.includes(capabilityScope))
        errors.push('CAPABILITY_RESOURCE_OPEN_BEFORE_RESOURCE_STAGE');
    }
  }

  return {
    ok: errors.length === 0,
    expected,
    issuer_capability_scope: issuerHasCapability,
    resource_capability_scope: resourceScopes.includes(capabilityScope),
    capability_resource_http_status: Number(capabilityHttpStatus) || null,
    resource_closed: expected !== 'enabled' && Number(capabilityHttpStatus) !== 200,
    powerShell_preserved: issuerScopes.includes(powerShellScope) && resourceScopes.includes(powerShellScope),
    errors,
  };
}

async function get(fetcher, url, allowUnavailable = false) {
  const response = await fetcher(url, {
    method: 'GET',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
    headers: { accept: 'application/json' },
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (allowUnavailable) return { status: response.status, document: null };
    throw new Error('DISCOVERY_HTTP_ERROR');
  }
  return { status: response.status, document: await response.json() };
}

export async function inspectCapabilityDiscovery(expected = 'disabled', fetcher = globalThis.fetch, options = {}) {
  const [auth, protectedResource, capability] = await Promise.all([
    get(fetcher, issuer + '/.well-known/oauth-authorization-server'),
    get(fetcher, new URL(resource).origin + '/.well-known/oauth-protected-resource/mcp'),
    get(fetcher, new URL(capabilityResource).origin + '/.well-known/oauth-protected-resource/mcp/capabilities', true),
  ]);
  return checkCapabilityDiscovery(auth.document, protectedResource.document, capability.document, expected, {
    ...options,
    capabilityHttpStatus: capability.status,
  });
}

// Diagnostic only: this observation is never approval or consent evidence.
export async function observeCapabilityDiscovery(fetcher = globalThis.fetch) {
  const modes = ['disabled', 'auth-only', 'enabled'];
  const results = [];
  for (const mode of modes) {
    try {
      const result = await inspectCapabilityDiscovery(mode, fetcher);
      if (result.ok) results.push(mode);
    } catch {}
  }
  return {
    observed_mode: results.length === 1 ? results[0] : 'inconsistent',
    metadata_consistent: results.length === 1,
    activation_approved: false,
    consent_verified: false,
    execution_verified: false,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const mode = process.argv[2] || 'disabled';
    if (mode === '--observe') {
      const observation = await observeCapabilityDiscovery();
      console.log(JSON.stringify(observation));
      if (!observation.metadata_consistent) process.exitCode = 1;
    } else {
      const result = await inspectCapabilityDiscovery(mode);
      console.log(JSON.stringify(result));
      if (!result.ok) process.exitCode = 1;
    }
  } catch {
    // Public discovery output only; never print response bodies or credentials.
    console.error('CAPABILITY_MCP_DISCOVERY_CHECK_FAILED');
    process.exitCode = 1;
  }
}
