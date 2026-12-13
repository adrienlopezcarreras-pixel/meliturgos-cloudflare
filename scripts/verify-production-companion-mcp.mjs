import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const resource = 'https://meliturgos.adrien-lopezcarreras.workers.dev/mcp';
const issuer = 'https://mel-companion-auth.adrien-lopezcarreras.workers.dev';
const metadataUrl = new URL('/.well-known/oauth-protected-resource/mcp', resource).href;

async function checkMetadata(request, desktop, powerShell) {
  const metadata = await request(metadataUrl, {
    redirect: 'error', signal: AbortSignal.timeout(10_000)
  });
  if (!metadata.ok) throw new Error('COMPANION_METADATA_UNAVAILABLE');
  const document = await metadata.json();
  if (document.resource !== resource ||
      !Array.isArray(document.authorization_servers) ||
      document.authorization_servers.length !== 1 || document.authorization_servers[0] !== issuer ||
      !Array.isArray(document.scopes_supported) ||
      !document.scopes_supported.includes('companion:status') ||
      (desktop !== undefined && document.scopes_supported.includes('companion:control') !== desktop) ||
      document.scopes_supported.includes('companion:powershell') !== powerShell) {
    throw new Error('COMPANION_METADATA_MISMATCH');
  }
}

// Desktop access can change during an approved release. PowerShell cannot.
export async function verifyExistingPowerShellMode(mode, request = fetch) {
  if (!['true','false'].includes(mode)) throw new Error('COMPANION_POWERSHELL_MODE_INVALID');
  await checkMetadata(request, undefined, mode === 'true');
}

export async function verifyProductionCompanionMcp({ desktop, powerShell = false, request = fetch }) {
  if (typeof desktop !== 'boolean' || typeof powerShell !== 'boolean') {
    throw new Error('COMPANION_SCOPE_MODE_INVALID');
  }
  await checkMetadata(request, desktop, powerShell);
  const endpoint = await request(resource, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
  });
  const challenge = endpoint.headers.get('www-authenticate') || '';
  if (endpoint.status !== 401 || !/^Bearer\b/i.test(challenge) ||
      !challenge.includes(`resource_metadata="${metadataUrl}"`)) {
    throw new Error('COMPANION_BEARER_CHALLENGE_MISMATCH');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2];
  if (!['true', 'false'].includes(mode)) throw new Error('COMPANION_DESKTOP_MODE_INVALID');
  const powerShellMode = process.argv[3] ?? 'false';
  if (!['true', 'false'].includes(powerShellMode)) throw new Error('COMPANION_POWERSHELL_MODE_INVALID');
  for (let attempt = 1; ; attempt++) {
    try {
      await verifyProductionCompanionMcp({ desktop: mode === 'true', powerShell: powerShellMode === 'true' });
      console.log('Production Companion OAuth discovery and Bearer challenge verified.');
      break;
    } catch (error) {
      if (attempt === 6) throw error;
      await delay(2_000);
    }
  }
}
