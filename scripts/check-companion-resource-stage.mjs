import { pathToFileURL } from 'node:url';
import { stableProductionVersionId } from './read-production-provenance.mjs';
import { inspectPowerShellDiscovery } from './check-companion-powershell-discovery.mjs';

const worker = 'meliturgos';
const resource = 'https://meliturgos.adrien-lopezcarreras.workers.dev/mcp';
const issuer = 'https://mel-companion-auth.adrien-lopezcarreras.workers.dev';
const subject = 'github%3A325292704';
const fail = code => { throw Object.assign(new Error(code), { code }); };
const valid = value => typeof value === 'string' && value.length > 0 &&
  value.length <= 80 && value === value.trim() && !/[\x00-\x1f\x7f]/.test(value);

export function verifyResourceStageBaseline(settings, { expectedActor, expectedBrokerOwner } = {}) {
  // Explicit expectations, never derive the desired owner from the running worker.
  if (!valid(expectedActor) || !valid(expectedBrokerOwner)) fail('RESOURCE_EXPECTED_OWNER_MISSING');
  if (settings?.success !== true || !Array.isArray(settings.result?.bindings)) fail('RESOURCE_SETTINGS_UNAVAILABLE');
  const bindings = new Map();
  for (const binding of settings.result.bindings) {
    if (typeof binding?.name !== 'string' || bindings.has(binding.name)) fail('RESOURCE_BINDINGS_INVALID');
    bindings.set(binding.name, binding);
  }
  const plain = (name, optional = false) => {
    const b = bindings.get(name);
    if (!b && optional) return undefined;
    if (b?.type !== 'plain_text' || typeof b.text !== 'string') fail('RESOURCE_REQUIRED_VARIABLE_MISSING');
    return b.text;
  };
  if (plain('MCP_RESOURCE_URL') !== resource || plain('MCP_OAUTH_ISSUER') !== issuer ||
      plain('MCP_OAUTH_OWNER_SUB') !== subject || plain('MCP_OAUTH_VALIDATION_MODE') !== 'service-binding')
    fail('RESOURCE_OAUTH_CONFIGURATION_MISMATCH');
  const auth = bindings.get('AUTH_SERVER');
  if (auth?.type !== 'service' || auth.service !== 'mel-companion-auth' ||
      (auth.environment !== undefined && auth.environment !== 'production') ||
      (auth.entrypoint !== undefined && auth.entrypoint !== null))
    fail('RESOURCE_AUTH_BINDING_MISMATCH');
  const actor = plain('MELITURGOS_USER');
  const configuredOwner = plain('MEL_PERMISSION_OWNER_ID', true);
  const owner = configuredOwner ?? actor;
  if (!valid(actor) || !valid(owner) || actor !== expectedActor || owner !== expectedBrokerOwner)
    fail('RESOURCE_BROKER_OWNER_MISMATCH');
  if (plain('COMPANION_MCP_HTTP_ENABLED') !== 'true' || plain('COMPANION_MCP_DESKTOP_ENABLED') !== 'true')
    fail('RESOURCE_EXISTING_ACCESS_MISMATCH');
  const flag = plain('COMPANION_MCP_POWERSHELL_ENABLED', true);
  if (flag !== undefined && flag !== 'false') fail('RESOURCE_POWERSHELL_NOT_DISABLED');
  const mappedSubject = plain('MCP_OAUTH_POWERSHELL_OWNER_SUB', true);
  const mappedOwner = plain('MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID', true);
  if ((mappedSubject !== undefined && mappedSubject !== subject) ||
      (mappedOwner !== undefined && mappedOwner !== expectedBrokerOwner))
    fail('RESOURCE_EXISTING_MAPPING_CONFLICT');
  // Return only booleans. Never return raw settings or secret values.
  return { owner_mapping_verified:true, service_binding_verified:true, desktop_preserved:true, powershell_disabled:true };
}

export async function inspectResourceStage({accountId, apiToken, expectedActor, expectedBrokerOwner, fetchImpl=fetch} = {}) {
  if (!/^[0-9a-f]{32}$/i.test(accountId || '') || !apiToken) fail('RESOURCE_READ_CREDENTIALS_MISSING');
  if (!valid(expectedActor) || !valid(expectedBrokerOwner)) fail('RESOURCE_EXPECTED_OWNER_MISSING');
  const base = 'https://api.cloudflare.com/client/v4/accounts/' + accountId + '/workers/scripts/' + worker;
  async function get(path) {
    const r = await fetchImpl(base + path,{method:'GET',headers:{authorization:'Bearer '+apiToken},
      redirect:'error',cache:'no-store',signal:AbortSignal.timeout(20000)});
    if (r.status !== 200) fail('RESOURCE_API_READ_FAILED');
    return r.json();
  }
  const before = stableProductionVersionId(await get('/deployments'));
  const verified = verifyResourceStageBaseline(await get('/settings'),{expectedActor,expectedBrokerOwner});
  const discovery = await inspectPowerShellDiscovery('auth-only',fetchImpl,{requireDesktop:true});
  if (!discovery.ok) fail('RESOURCE_ISSUER_STAGE_NOT_VERIFIED');
  const after = stableProductionVersionId(await get('/deployments'));
  if (before !== after) fail('RESOURCE_DEPLOYMENT_CHANGED');
  return {ok:true,active_version:before,...verified,issuer_only_discovery_verified:true,activation_approved:false};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await inspectResourceStage({accountId:process.env.CLOUDFLARE_ACCOUNT_ID,apiToken:process.env.CLOUDFLARE_API_TOKEN,
      expectedActor:process.env.EXPECTED_COMPANION_ACTOR,expectedBrokerOwner:process.env.EXPECTED_COMPANION_BROKER_OWNER});
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(typeof error?.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'RESOURCE_STAGE_PREFLIGHT_FAILED');
    process.exitCode = 1;
  }
}
