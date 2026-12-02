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

export async function inspectPowerShellDiscovery(expected = 'disabled', fetcher = globalThis.fetch, options = {}) {
  async function get(url) {
    const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(10000), headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error('DISCOVERY_HTTP_ERROR');
    return response.json();
  }
  const [auth, protectedResource] = await Promise.all([
    get(issuer + '/.well-known/oauth-authorization-server'),
    get(new URL(resource).origin + '/.well-known/oauth-protected-resource/mcp')
  ]);
  return checkPowerShellDiscovery(auth, protectedResource, expected, options);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await inspectPowerShellDiscovery(process.argv[2] || 'disabled');
    console.log(JSON.stringify(result));
    if (!result.ok) process.exitCode = 1;
  } catch {
    // Never print response bodies, credentials, or environment contents.
    console.error('COMPANION_POWERSHELL_DISCOVERY_CHECK_FAILED');
    process.exitCode = 1;
  }
}
