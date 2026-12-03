import { pathToFileURL } from 'node:url';

const issuer = 'https://mel-companion-auth.adrien-lopezcarreras.workers.dev';
const resource = 'https://meliturgos.adrien-lopezcarreras.workers.dev/mcp';
const scope = 'companion:powershell';

export function checkPowerShellDiscovery(auth, protectedResource, expected = 'disabled', { requireDesktop = false } = {}) {
  if (!['disabled', 'auth-only', 'enabled'].includes(expected)) throw new Error('INVALID_EXPECTED_MODE');
  const errors = [];
  if (auth?.issuer !== issuer) errors.push('ISSUER_MISMATCH');
  if (protectedResource?.resource !== resource) errors.push('RESOURCE_MISMATCH');
  if (!Array.isArray(protectedResource?.authorization_servers) ||
      protectedResource.authorization_servers.length !== 1 ||
      protectedResource.authorization_servers[0] !== issuer) errors.push('RESOURCE_ISSUER_MISMATCH');
  for (const [label, document] of [['AUTH', auth], ['RESOURCE', protectedResource]]) {
    const scopes = document?.scopes_supported;
    if (!Array.isArray(scopes) || !scopes.every(value => typeof value === 'string') ||
        !scopes.includes('companion:status')) {
      errors.push(label + '_SCOPES_INVALID');
      continue;
    }
    if (requireDesktop && !scopes.includes('companion:control')) errors.push(label + '_DESKTOP_SCOPE_MISSING');
    const expectedPowerShell = expected === 'enabled' || (expected === 'auth-only' && label === 'AUTH');
    if (scopes.includes(scope) !== expectedPowerShell) errors.push(label + '_POWERSHELL_SCOPE_MISMATCH');
  }
  return { ok: errors.length === 0, expected, errors };
}

async function readDiscovery(fetcher) {
  async function get(url) {
    const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(10000), headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error('DISCOVERY_HTTP_ERROR');
    return response.json();
  }
  const [auth, protectedResource] = await Promise.all([
    get(issuer + '/.well-known/oauth-authorization-server'),
    get(new URL(resource).origin + '/.well-known/oauth-protected-resource/mcp')
  ]);
  return { auth, protectedResource };
}

export async function inspectPowerShellDiscovery(expected = 'disabled', fetcher = globalThis.fetch, options = {}) {
  const { auth, protectedResource } = await readDiscovery(fetcher);
  return checkPowerShellDiscovery(auth, protectedResource, expected, options);
}

// Diagnostic only. Never substitute this observation for an expected-mode release gate.
export async function observePowerShellDiscovery(fetcher = globalThis.fetch) {
  const { auth, protectedResource } = await readDiscovery(fetcher);
  const matches = ['disabled', 'auth-only', 'enabled'].filter(mode =>
    checkPowerShellDiscovery(auth, protectedResource, mode, { requireDesktop: true }).ok);
  return {
    observed_mode: matches.length === 1 ? matches[0] : 'inconsistent',
    metadata_consistent: matches.length === 1,
    activation_approved: false,
    consent_verified: false,
    execution_verified: false,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv[2] === '--observe') {
      const observation = await observePowerShellDiscovery();
      console.log(JSON.stringify(observation));
      if (!observation.metadata_consistent) process.exitCode = 1;
    } else {
      const result = await inspectPowerShellDiscovery(process.argv[2] || 'disabled');
      console.log(JSON.stringify(result));
      if (!result.ok) process.exitCode = 1;
    }
  } catch {
    // Never print response bodies, credentials, or environment contents.
    console.error('COMPANION_POWERSHELL_DISCOVERY_CHECK_FAILED');
    process.exitCode = 1;
  }
}
