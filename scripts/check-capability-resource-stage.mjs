// Read-only CapabilityBus resource proof. Never changes Worker flags, grants, or data.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { inspectAuthRefresh } from './prepare-companion-auth-release.mjs';
import { inspectCapabilityDiscovery } from './check-companion-capability-discovery.mjs';
import { observeProductionProvenance } from './read-production-provenance.mjs';

const RESOURCE='https://meliturgos.adrien-lopezcarreras.workers.dev/mcp';
const CAPABILITY_RESOURCE=RESOURCE+'/capabilities';
const ISSUER='https://mel-companion-auth.adrien-lopezcarreras.workers.dev';
const fail=code=>Object.assign(new Error(code),{code});
const validSha=value=>/^[a-f0-9]{40}$/.test(value||'');
const validUuid=value=>/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value||'');

function canonical(value){
  if(Array.isArray(value))return value.map(canonical);
  if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));
  return value;
}
function digest(value){return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');}

export function verifyCapabilityResourceSettings(settings,canonicalConfig){
  const expected=canonicalConfig?.vars;
  if(canonicalConfig?.name!=='meliturgos'||!expected||typeof expected!=='object')throw fail('CAPABILITY_RESOURCE_CANONICAL_CONFIG_INVALID');
  if(settings?.success!==true||!Array.isArray(settings.result?.bindings))throw fail('CAPABILITY_RESOURCE_SETTINGS_UNAVAILABLE');
  const bindings=new Map();
  for(const entry of settings.result.bindings){
    if(typeof entry?.name!=='string'||!entry.name||bindings.has(entry.name))throw fail('CAPABILITY_RESOURCE_BINDINGS_INVALID');
    bindings.set(entry.name,entry);
  }
  const read=(name,optional=false)=>{
    if(!bindings.has(name)&&optional)return undefined;
    const entry=bindings.get(name);
    if(entry?.type!=='plain_text'||typeof entry.text!=='string')throw fail('CAPABILITY_RESOURCE_VARIABLE_INVALID');
    return entry.text;
  };
  if(read('MCP_RESOURCE_URL')!==RESOURCE||read('MCP_OAUTH_ISSUER')!==ISSUER||
     read('MEL_CAPABILITY_MCP_RESOURCE_URL')!==CAPABILITY_RESOURCE||
     read('MCP_OAUTH_VALIDATION_MODE')!=='service-binding')throw fail('CAPABILITY_RESOURCE_OAUTH_CONFIGURATION_MISMATCH');
  const auth=bindings.get('AUTH_SERVER');
  if(auth?.type!=='service'||auth.service!=='mel-companion-auth'||
     (auth.environment!==undefined&&auth.environment!=='production')||
     (auth.entrypoint!==undefined&&auth.entrypoint!==null))throw fail('CAPABILITY_RESOURCE_AUTH_BINDING_MISMATCH');

  const expectedSubject=expected.MCP_OAUTH_OWNER_SUB;
  const expectedActor=expected.MELITURGOS_USER;
  const expectedOwner=expected.MEL_PERMISSION_OWNER_ID??expectedActor;
  if(!expectedSubject||!expectedActor||read('MCP_OAUTH_OWNER_SUB')!==expectedSubject||
     read('MELITURGOS_USER')!==expectedActor||
     (read('MEL_PERMISSION_OWNER_ID',true)||expectedActor)!==expectedOwner)
    throw fail('CAPABILITY_RESOURCE_OWNER_MAPPING_MISMATCH');

  const flags=['MEL_CAPABILITY_MCP_ENABLED','MEL_CAPABILITY_MCP_HTTP_ENABLED','MEL_CAPABILITY_MCP_OAUTH_ENABLED'];
  for(const name of flags)if(read(name)!=='false')throw fail('CAPABILITY_RESOURCE_NOT_CLOSED');
  // Existing Companion HTTP/desktop and signed-proposal settings are compared
  // with the checked-in canonical policy and are never changed by this proof.
  for(const name of ['COMPANION_MCP_HTTP_ENABLED','COMPANION_MCP_DESKTOP_ENABLED','COMPANION_SIGNED_PROPOSALS_ENABLED']){
    const expectedValue=expected[name];
    const actual=read(name,true);
    if(expectedValue!==undefined&&actual!==String(expectedValue))throw fail('CAPABILITY_RESOURCE_EXISTING_COMPANION_POLICY_DRIFT');
    if(expectedValue===undefined&&actual!==undefined)throw fail('CAPABILITY_RESOURCE_EXISTING_COMPANION_POLICY_UNEXPECTED');
  }

  const powerShell=read('COMPANION_MCP_POWERSHELL_ENABLED',true);
  if(powerShell!==undefined&&!['true','false'].includes(powerShell))throw fail('CAPABILITY_RESOURCE_POWERSHELL_FLAG_INVALID');
  const powerShellSubject=read('MCP_OAUTH_POWERSHELL_OWNER_SUB',true);
  const powerShellOwner=read('MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID',true);
  if(powerShell==='true'&&(powerShellSubject!==expectedSubject||powerShellOwner!==expectedOwner))
    throw fail('CAPABILITY_RESOURCE_POWERSHELL_MAPPING_MISMATCH');

  const counts={
    bindings:bindings.size,
    secret_bindings:[...bindings.values()].filter(x=>x.type==='secret_text').length,
    assets:[...bindings.values()].filter(x=>x.type==='assets'||x.name==='ASSETS').length,
    durable_objects:[...bindings.values()].filter(x=>x.type==='durable_object_namespace').length,
    d1:[...bindings.values()].filter(x=>x.type==='d1').length,
    r2:[...bindings.values()].filter(x=>x.type==='r2_bucket').length,
    services:[...bindings.values()].filter(x=>x.type==='service').length,
  };
  return {
    resource_settings_verified:true,
    auth_service_binding_verified:true,
    owner_identity_verified:true,
    capability_flags_closed:true,
    companion_policy_preserved:true,
    powershell_flag_present:powerShell!==undefined,
    powershell_enabled:powerShell==='true',
    powershell_owner_mapping_verified:powerShell==='true',
    resource_inventory:counts,
    activation_approved:false,
    consent_verified:false,
    device_grant_verified:false,
    execution_verified:false,
  };
}

export function inspectCapabilityResourceVersion(version,modules,{expectedVersion}={}){
  if(!validUuid(expectedVersion)||version?.success!==true||version.result?.id!==expectedVersion||
     !Array.isArray(version.result?.resources?.bindings))throw fail('CAPABILITY_RESOURCE_VERSION_INVALID');
  const runtime=version.result.resources.script_runtime;
  if(!runtime||typeof runtime!=='object'||Array.isArray(runtime)||
     typeof runtime.compatibility_date!=='string'||
     !Array.isArray(runtime.compatibility_flags)||runtime.compatibility_flags.some(x=>typeof x!=='string'))
    throw fail('CAPABILITY_RESOURCE_RUNTIME_METADATA_UNAVAILABLE');
  const main=modules?.result?.main_module;
  const rows=modules?.result?.modules;
  if(modules?.success!==true||modules.result.id!==expectedVersion||
     typeof main!=='string'||!Array.isArray(rows)||!rows.length)throw fail('CAPABILITY_RESOURCE_MODULES_UNAVAILABLE');
  const names=new Set();
  const moduleProof=[];
  for(const row of rows){
    if(typeof row?.name!=='string'||!row.name||names.has(row.name)||
       typeof row.content_type!=='string'||typeof row.content_base64!=='string'||row.content_base64.length%4!==0)
      throw fail('CAPABILITY_RESOURCE_MODULE_INVALID');
    const bytes=Buffer.from(row.content_base64,'base64');
    if(bytes.toString('base64')!==row.content_base64)throw fail('CAPABILITY_RESOURCE_MODULE_INVALID');
    names.add(row.name);
    moduleProof.push({name:row.name,content_type:row.content_type,sha256:createHash('sha256').update(bytes).digest('hex'),bytes:bytes.length});
  }
  if(!names.has(main))throw fail('CAPABILITY_RESOURCE_MAIN_MODULE_MISSING');
  const bindingRows=version.result.resources.bindings;
  const state={
    asset_bindings:bindingRows.filter(x=>x.type==='assets'||x.name==='ASSETS').length,
    durable_object_namespaces:bindingRows.filter(x=>x.type==='durable_object_namespace').length,
    d1_bindings:bindingRows.filter(x=>x.type==='d1').length,
    r2_bindings:bindingRows.filter(x=>x.type==='r2_bucket').length,
  };
  return {
    runtime_metadata_sha256:digest({runtime,assets:version.result.resources.assets??null,migrations:version.result.resources.migrations??null}),
    module_inventory_sha256:digest(moduleProof),
    main_module_present:true,
    module_count:moduleProof.length,
    module_total_bytes:moduleProof.reduce((n,x)=>n+x.bytes,0),
    resource_state_inventory:state,
    code_identity_verified:false,
    asset_content_verified:false,
    durable_data_verified:false,
    secret_values_verified:false,
    activation_approved:false,
  };
}

async function cloudflareJson(fetcher,url,token,code){
  const response=await fetcher(url,{method:'GET',headers:{authorization:'Bearer '+token,accept:'application/json'},
    redirect:'error',cache:'no-store',signal:AbortSignal.timeout(20000)});
  if(response.status!==200)throw fail(code);
  const value=await response.json();
  if(value?.success!==true)throw fail(code);
  return value;
}

export async function observeCapabilityResourceStage({accountId,apiToken,canonicalConfig,authTemplate,fetchImpl=fetch}={}){
  if(!/^[a-f0-9]{32}$/i.test(accountId||'')||typeof apiToken!=='string'||!apiToken)
    throw fail('CAPABILITY_RESOURCE_READ_CREDENTIALS_MISSING');
  const vars=canonicalConfig?.vars;
  if(canonicalConfig?.name!=='meliturgos'||vars?.MCP_RESOURCE_URL!==RESOURCE||
     vars?.MEL_CAPABILITY_MCP_RESOURCE_URL!==CAPABILITY_RESOURCE||vars?.MCP_OAUTH_ISSUER!==ISSUER||
     vars?.MCP_OAUTH_VALIDATION_MODE!=='service-binding'||vars?.MEL_CAPABILITY_MCP_HTTP_ENABLED!=='false'||
     vars?.MEL_CAPABILITY_MCP_OAUTH_ENABLED!=='false')throw fail('CAPABILITY_RESOURCE_CANONICAL_POLICY_INVALID');

  const credentials={accountId,apiToken,fetchImpl};
  const [provenanceBefore,issuerBefore,discoveryBefore]=await Promise.all([
    (await import('./read-production-provenance.mjs')).observeProductionProvenance(credentials),
    inspectAuthRefresh(authTemplate,{...credentials,expectedPowerShell:true,expectedCapabilityOAuth:true,privatePublication:true}),
    inspectCapabilityDiscovery('auth-only',fetchImpl,{requirePowerShell:true}),
  ]);
  if(!discoveryBefore.ok||!discoveryBefore.resource_closed||discoveryBefore.resource_capability_scope||
     !discoveryBefore.issuer_capability_scope||!discoveryBefore.powerShell_preserved)
    throw fail('CAPABILITY_RESOURCE_ISSUER_ONLY_DISCOVERY_MISMATCH');
  const base='https://api.cloudflare.com/client/v4/accounts/'+accountId+'/workers/scripts/meliturgos';
  const version=await cloudflareJson(fetchImpl,base+'/versions/'+provenanceBefore.cloudflare_version_id,apiToken,'CAPABILITY_RESOURCE_VERSION_READ_FAILED');
  const modulesUrl='https://api.cloudflare.com/client/v4/accounts/'+accountId+'/workers/workers/meliturgos/versions/'+provenanceBefore.cloudflare_version_id+'?include=modules';
  const modules=await cloudflareJson(fetchImpl,modulesUrl,apiToken,'CAPABILITY_RESOURCE_MODULES_READ_FAILED');
  const resourceProof=verifyCapabilityResourceSettings({success:true,result:{bindings:version.result.resources?.bindings}},canonicalConfig);
  const versionProof=inspectCapabilityResourceVersion(version,modules,{expectedVersion:provenanceBefore.cloudflare_version_id});

  const [provenanceAfter,issuerAfter,discoveryAfter,deploymentState]=await Promise.all([
    (await import('./read-production-provenance.mjs')).observeProductionProvenance(credentials),
    inspectAuthRefresh(authTemplate,{...credentials,expectedPowerShell:true,expectedCapabilityOAuth:true,privatePublication:true}),
    inspectCapabilityDiscovery('auth-only',fetchImpl,{requirePowerShell:true}),
    cloudflareJson(fetchImpl,base+'/deployments',apiToken,'CAPABILITY_RESOURCE_DEPLOYMENT_READ_FAILED'),
  ]);
  const deployedRows=deploymentState.result?.deployments;
  const deployedVersion=deployedRows?.[0]?.versions;
  if(!Array.isArray(deployedVersion)||deployedVersion.length!==1||Number(deployedVersion[0]?.percentage)!==100||
     deployedVersion[0].version_id!==provenanceBefore.cloudflare_version_id)
    throw fail('CAPABILITY_RESOURCE_DEPLOYMENT_NOT_STABLE');
  if(provenanceBefore.deployed_sha!==provenanceAfter.deployed_sha||
     provenanceBefore.cloudflare_version_id!==provenanceAfter.cloudflare_version_id||
     issuerBefore.previousVersion!==issuerAfter.previousVersion||
     digest(issuerBefore.config)!==digest(issuerAfter.config)||
     !discoveryAfter.ok||!discoveryAfter.resource_closed||!discoveryAfter.issuer_capability_scope||
     discoveryAfter.resource_capability_scope||!discoveryAfter.powerShell_preserved)
    throw fail('CAPABILITY_RESOURCE_OBSERVATION_DRIFT');

  return {
    schema:'mel.capability.resource.readonly/v1',
    observed_at:new Date().toISOString(),
    deployed_sha:provenanceBefore.deployed_sha,
    resource_version:provenanceBefore.cloudflare_version_id,
    issuer_version:issuerBefore.previousVersion,
    issuer_capability_scope_enabled:true,
    resource_capability_scope_enabled:false,
    resource_closed:true,
    discovery:{
      issuer_scope:true,
      resource_scope:false,
      resource_http_status:discoveryAfter.capability_resource_http_status,
      powerShell_preserved:true,
    },
    ...resourceProof,
    ...versionProof,
    binding_and_module_inventory_verified:true,
    asset_content_verified:false,
    durable_data_verified:false,
    secret_values_verified:false,
    code_identity_verified:false,
    activation_approved:false,
    consent_verified:false,
    device_grant_verified:false,
    execution_verified:false,
    interpretation:'Read-only baseline only. This proof does not authorize or perform a Worker resource publication. The CapabilityBus resource remains closed until a separately reviewed candidate and owner consent.',
  };
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    if(process.argv[2]!=='--observe-canonical'||process.argv.length!==3)
      throw fail('CAPABILITY_RESOURCE_OBSERVATION_MODE_INVALID');
    const canonicalConfig=JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
    const authTemplate=JSON.parse(readFileSync(new URL('../wrangler.companion-auth.jsonc',import.meta.url),'utf8'));
    const proof=await observeCapabilityResourceStage({canonicalConfig,authTemplate,
      accountId:process.env.CLOUDFLARE_ACCOUNT_ID,apiToken:process.env.CLOUDFLARE_API_TOKEN});
    console.log(JSON.stringify(proof));
  }catch(error){
    console.error(error?.code&&/^[A-Z0-9_]+$/.test(error.code)?error.code:'CAPABILITY_RESOURCE_OBSERVATION_FAILED');
    process.exitCode=1;
  }
}
