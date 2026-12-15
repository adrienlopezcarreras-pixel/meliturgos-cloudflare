import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { isConfiguredGitHubOAuthClientId } from '../src/companion-auth/github-client-id.js';
import { stableProductionVersionId } from './read-production-provenance.mjs';

const worker = 'mel-companion-auth';
const fail = code => { throw Object.assign(new Error(code), { code }); };
export function prepareAuthRefreshConfig(template, settings, { expectedPowerShell = false, expectedCapabilityOAuth = false } = {}) {
  if (typeof expectedPowerShell !== 'boolean' || typeof expectedCapabilityOAuth !== 'boolean') fail('AUTH_EXPECTED_MODE_INVALID');
  if (template?.name !== worker || template.main !== 'src/companion-auth/index.js') fail('AUTH_TEMPLATE_INVALID');
  if (settings?.success !== true || !Array.isArray(settings.result?.bindings)) fail('AUTH_SETTINGS_UNAVAILABLE');
  const current = settings.result;
  const bindings = new Map();
  for (const binding of current.bindings) {
    if (typeof binding?.name !== 'string' || bindings.has(binding.name)) fail('AUTH_BINDINGS_INVALID');
    bindings.set(binding.name, binding);
    if (!['plain_text','secret_text'].includes(binding.type) &&
        !(binding.type === 'kv_namespace' && binding.name === 'OAUTH_KV')) fail('AUTH_UNEXPECTED_RESOURCE_BINDING');
  }
  const plain = name => {
    const b = bindings.get(name);
    if (b?.type !== 'plain_text' || typeof b.text !== 'string') fail('AUTH_REQUIRED_VARIABLE_MISSING');
    return b.text;
  };
  if (plain('GITHUB_OAUTH_ENABLED') !== 'true' ||
      plain('GITHUB_OWNER_USER_ID') !== template.vars.GITHUB_OWNER_USER_ID ||
      plain('GITHUB_OAUTH_REDIRECT_URI') !== template.vars.GITHUB_OAUTH_REDIRECT_URI) fail('AUTH_OWNER_OR_CALLBACK_MISMATCH');
  const client = plain('GITHUB_OAUTH_CLIENT_ID');
  if (!isConfiguredGitHubOAuthClientId(client)) fail('AUTH_CLIENT_ID_INVALID');
  const kv = bindings.get('OAUTH_KV');
  if (kv?.type !== 'kv_namespace' || !/^[0-9a-f]{32}$/i.test(kv.namespace_id || '') ||
      /^0+$/.test(kv.namespace_id)) fail('AUTH_KV_INVALID');
  if (bindings.get('GITHUB_OAUTH_CLIENT_SECRET')?.type !== 'secret_text') fail('AUTH_SECRET_MISSING');
  const flag = bindings.has('COMPANION_MCP_POWERSHELL_ENABLED') ? plain('COMPANION_MCP_POWERSHELL_ENABLED') : 'false';
  if (flag !== String(expectedPowerShell)) fail(expectedPowerShell ? 'AUTH_POWERSHELL_NOT_ENABLED' : 'AUTH_POWERSHELL_ALREADY_ENABLED');
  const capabilityFlagPresent = bindings.has('MEL_CAPABILITY_MCP_OAUTH_ENABLED');
  const capabilityFlag = capabilityFlagPresent ? plain('MEL_CAPABILITY_MCP_OAUTH_ENABLED') : 'false';
  if (capabilityFlag !== String(expectedCapabilityOAuth))
    fail(expectedCapabilityOAuth ? 'AUTH_CAPABILITY_SCOPE_NOT_ENABLED' : 'AUTH_CAPABILITY_SCOPE_ALREADY_ENABLED');
  if (current.compatibility_date !== template.compatibility_date ||
      !Array.isArray(current.compatibility_flags) ||
      JSON.stringify([...current.compatibility_flags].sort()) !== JSON.stringify([...template.compatibility_flags].sort()))
    fail('AUTH_COMPATIBILITY_MISMATCH');
  // Wrangler compares vars before --keep-vars takes effect. Preserve only
  // validated legacy switches from the immutable serving version.
  const existingSwitches={};
  for (const name of ['COMPANION_MCP_HTTP_ENABLED','COMPANION_MCP_DESKTOP_ENABLED']) {
    if (!bindings.has(name)) continue;
    const value=plain(name);
    if (!['true','false'].includes(value)) fail('AUTH_EXISTING_SWITCH_INVALID');
    existingSwitches[name]=value;
  }
  // Do not copy secret values or arbitrary dashboard variables. Keep them on
  // Cloudflare with keep_vars; use the existing KV, never a new namespace.
  return {
    ...template, keep_vars: true,
    kv_namespaces: [{binding:'OAUTH_KV',id:kv.namespace_id}],
    vars: {...template.vars,...existingSwitches,GITHUB_OAUTH_ENABLED:'true',GITHUB_OAUTH_CLIENT_ID:client,
      COMPANION_MCP_POWERSHELL_ENABLED:String(expectedPowerShell),
      MEL_CAPABILITY_MCP_OAUTH_ENABLED:String(expectedCapabilityOAuth)},
    capabilityFlagPresent
  };
}

// Read immutable version resources, never the script-level latest settings.
// An uploaded but unpromoted candidate can change /settings independently.
const versionPattern=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function authReader({accountId,apiToken,fetchImpl=fetch}){
  if (!/^[0-9a-f]{32}$/i.test(accountId || '') || !apiToken) fail('AUTH_READ_CREDENTIALS_MISSING');
  const base='https://api.cloudflare.com/client/v4/accounts/'+accountId+'/workers/scripts/'+worker;
  return async path=>{
    const res=await fetchImpl(base+path,{method:'GET',headers:{authorization:'Bearer '+apiToken},
      redirect:'error',cache:'no-store',signal:AbortSignal.timeout(20000)});
    if(res.status!==200)fail('AUTH_API_READ_FAILED');
    return res.json();
  };
}

export function authVersionSettings(body,versionId){
  const version=body?.result,resources=version?.resources,runtime=resources?.script_runtime;
  if(!versionPattern.test(versionId||'')||body?.success!==true||version?.id!==versionId||
    !Array.isArray(resources?.bindings)||!runtime||typeof runtime.compatibility_date!=='string')
    fail('AUTH_VERSION_SETTINGS_INVALID');
  // Cloudflare documents midnight UTC timestamps in version responses,
  // while Wrangler's compatibility_date is a calendar date.
  const date = /^(\d{4}-\d{2}-\d{2})(?:T00:00:00(?:\.0{1,3})?Z)?$/.exec(runtime.compatibility_date)?.[1];
  if (!date) fail('AUTH_VERSION_SETTINGS_INVALID');
  return {success:true,result:{bindings:resources.bindings,compatibility_date:date,
    compatibility_flags:runtime.compatibility_flags??[]}};
}

// Only the guarded publisher may use this complete view. Never print it or
// serialize it into the workflow's ordinary preparation file or artifacts.
export function privateAuthVariables(bindings) {
  if (!Array.isArray(bindings)) fail('AUTH_VARIABLE_SNAPSHOT_INVALID');
  const vars=new Map();
  for(const item of bindings){
    if(item?.type!=='plain_text') continue;
    const {name,text}=item;
    if(typeof name!=='string' || !/^[a-zA-Z_][a-zA-Z0-9_]{0,255}$/.test(name) ||
       Object.hasOwn(Object.prototype,name) || name==='prototype' || vars.has(name) ||
       typeof text!=='string') fail('AUTH_VARIABLE_SNAPSHOT_INVALID');
    if(/(?:^|_)(?:SECRET|PASSWORD|TOKEN|CREDENTIALS?|PRIVATE_KEY|API_KEY)(?:_|$)/i.test(name))
      fail('AUTH_SENSITIVE_PLAINTEXT_REVIEW');
    vars.set(name,text);
  }
  return Object.fromEntries([...vars.keys()].sort().map(key=>[key,vars.get(key)]));
}

export async function inspectAuthVersion(template,{versionId,expectedPowerShell=false,expectedCapabilityOAuth=false,privatePublication=false,...credentials}={}){
  if(!versionPattern.test(versionId||''))fail('AUTH_VERSION_ID_INVALID');
  const get=authReader(credentials);
  const settings=authVersionSettings(await get('/versions/'+versionId),versionId);
  const config=prepareAuthRefreshConfig(template,settings,{expectedPowerShell,expectedCapabilityOAuth});
  if(privatePublication===true){
    const vars=privateAuthVariables(settings.result.bindings);
    config.powerShellFlagPresent=Object.hasOwn(vars,'COMPANION_MCP_POWERSHELL_ENABLED');
    config.capabilityFlagPresent=Object.hasOwn(vars,'MEL_CAPABILITY_MCP_OAUTH_ENABLED');
    delete vars.COMPANION_MCP_POWERSHELL_ENABLED;
    delete vars.MEL_CAPABILITY_MCP_OAUTH_ENABLED;
    config.vars={...vars,
      COMPANION_MCP_POWERSHELL_ENABLED:String(expectedPowerShell),
      MEL_CAPABILITY_MCP_OAUTH_ENABLED:String(expectedCapabilityOAuth)};
  }
  return config;
}

export async function inspectAuthRefresh(template,{expectedPowerShell=false,expectedCapabilityOAuth=false,privatePublication=false,...credentials}={}){
  const get=authReader(credentials);
  const before=stableProductionVersionId(await get('/deployments'));
  const config=await inspectAuthVersion(template,{...credentials,versionId:before,expectedPowerShell,expectedCapabilityOAuth,privatePublication});
  const after=stableProductionVersionId(await get('/deployments'));
  if(before!==after)fail('AUTH_DEPLOYMENT_CHANGED');
  return {config,previousVersion:before};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const template=JSON.parse(readFileSync(new URL('../wrangler.companion-auth.jsonc',import.meta.url),'utf8'));
    const expectedPowerShell=process.env.EXPECTED_COMPANION_POWERSHELL==='true';
    const expectedCapabilityOAuth=process.env.EXPECTED_CAPABILITY_MCP_OAUTH==='true';
    const {config,previousVersion}=await inspectAuthRefresh(template,{accountId:process.env.CLOUDFLARE_ACCOUNT_ID,
      apiToken:process.env.CLOUDFLARE_API_TOKEN,expectedPowerShell,expectedCapabilityOAuth});
    const {capabilityFlagPresent,...wranglerConfig}=config;
    // This local file is temporary, never an artifact or a commit. Strip
    // publisher-only metadata before passing the manifest to Wrangler.
    writeFileSync('.companion-auth-release.json',JSON.stringify(wranglerConfig),{flag:'wx',mode:0o600});
    if (process.env.GITHUB_OUTPUT) writeFileSync(process.env.GITHUB_OUTPUT,'previous_version='+previousVersion+'\n',{flag:'a'});
    console.log('AUTH_REFRESH_CONFIG_READY_POWERSHELL_DISABLED');
  } catch (error) {
    console.error(error?.code && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'AUTH_REFRESH_PREPARATION_FAILED');
    process.exitCode=1;
  }
}
