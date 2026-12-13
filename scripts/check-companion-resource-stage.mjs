// Read-only resource activation prerequisites. Never creates a grant or changes a Worker.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { inspectAuthRefresh } from './prepare-companion-auth-release.mjs';
import { inspectPowerShellDiscovery } from './check-companion-powershell-discovery.mjs';
import { stableProductionVersionId, observeProductionProvenance } from './read-production-provenance.mjs';

const fail=code=>Object.assign(new Error(code),{code});

// Report bounded stage/transport labels only; never raw exception text, URLs,
// headers, bodies or credentials. Existing semantic gate codes stay intact.
export async function resourcePreflightStep(stage,operation){
  if(!['ISSUER_BEFORE','PROVENANCE_BEFORE','RESOURCE_VERSION','MODULES','CANDIDATE_VERSION',
    'DISCOVERY','PROVENANCE_AFTER','ISSUER_AFTER','RESOURCE_DEPLOYMENTS','LATEST_VERSION'].includes(stage))
    throw fail('RESOURCE_DIAGNOSTIC_STAGE_INVALID');
  try{return await operation();}
  catch(error){
    const code=error?.code;
    if(typeof code==='string'&&/^(?:AUTH|RESOURCE|PRODUCTION)_[A-Z_]{1,100}$/.test(code))
      throw error;
    const cause=error?.cause?.code||code;
    const kind=error?.name==='TimeoutError'||cause==='UND_ERR_CONNECT_TIMEOUT'?'TIMEOUT':
      ['ENOTFOUND','EAI_AGAIN'].includes(cause)?'DNS_FAILED':
      ['ECONNRESET','ECONNREFUSED','UND_ERR_SOCKET'].includes(cause)?'CONNECTION_FAILED':
      ['UND_ERR_INVALID_ARG','ERR_INVALID_CHAR','ERR_INVALID_ARG_VALUE'].includes(cause)?'REQUEST_INVALID':
      error instanceof SyntaxError?'RESPONSE_INVALID_JSON':
      error instanceof TypeError?'TRANSPORT_OR_TYPE_ERROR':'UNEXPECTED_ERROR';
    throw fail('RESOURCE_'+stage+'_'+kind);
  }
}

// Avoid a repeated-group regexp on multi-megabyte Worker modules: V8 can
// exhaust its regexp stack on otherwise valid base64. Canonical roundtrip
// rejects whitespace, URL-safe variants, bad padding and nonzero pad bits.
function decodeCanonicalModuleBase64(value){
  if(typeof value!=='string'||value.length%4!==0)throw fail('RESOURCE_MODULE_INVALID');
  const bytes=Buffer.from(value,'base64');
  if(bytes.toString('base64')!==value)throw fail('RESOURCE_MODULE_INVALID');
  return bytes;
}

const resource='https://meliturgos.adrien-lopezcarreras.workers.dev/mcp';
const issuer='https://mel-companion-auth.adrien-lopezcarreras.workers.dev';
const validId=value=>typeof value==='string' && value.length>0 && value.length<=80 &&
  value===value.trim() && !/[\x00-\x1f\x7f]/.test(value);

export function verifyResourceStageSettings(settings,{expectedSubject,expectedActor,expectedOwner}={}) {
  if(!validId(expectedSubject)||!validId(expectedActor)||!validId(expectedOwner)) throw fail('RESOURCE_EXPECTED_IDENTITY_INVALID');
  if(settings?.success!==true||!Array.isArray(settings.result?.bindings)) throw fail('RESOURCE_SETTINGS_UNAVAILABLE');
  const bindings=new Map();
  for(const entry of settings.result.bindings){
    if(typeof entry?.name!=='string'||bindings.has(entry.name)) throw fail('RESOURCE_BINDINGS_INVALID');
    bindings.set(entry.name,entry);
  }
  const read=(name,optional=false)=>{
    if(!bindings.has(name)&&optional)return undefined;
    const value=bindings.get(name);
    if(value?.type!=='plain_text'||typeof value.text!=='string')throw fail('RESOURCE_REQUIRED_VARIABLE_INVALID');
    return value.text;
  };
  if(read('MCP_RESOURCE_URL')!==resource||read('MCP_OAUTH_ISSUER')!==issuer||
      read('MCP_OAUTH_VALIDATION_MODE')!=='service-binding') throw fail('RESOURCE_OAUTH_CONFIGURATION_MISMATCH');
  const auth=bindings.get('AUTH_SERVER');
  if(auth?.type!=='service'||auth.service!=='mel-companion-auth'||
      (auth.environment!==undefined&&auth.environment!=='production')||
      (auth.entrypoint!==undefined&&auth.entrypoint!==null)) throw fail('RESOURCE_AUTH_BINDING_MISMATCH');
  if(read('MCP_OAUTH_OWNER_SUB')!==expectedSubject||
      read('MELITURGOS_USER')!==expectedActor||
      (read('MEL_PERMISSION_OWNER_ID',true)||expectedActor)!==expectedOwner) throw fail('RESOURCE_OWNER_MISMATCH');
  if(read('COMPANION_MCP_HTTP_ENABLED')!=='true'||read('COMPANION_MCP_DESKTOP_ENABLED')!=='true')
    throw fail('RESOURCE_EXISTING_ACCESS_NOT_PRESERVED');
  const flag=read('COMPANION_MCP_POWERSHELL_ENABLED',true);
  const sub=read('MCP_OAUTH_POWERSHELL_OWNER_SUB',true);
  const owner=read('MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID',true);
  if((sub!==undefined&&sub!==expectedSubject)||(owner!==undefined&&owner!==expectedOwner))throw fail('RESOURCE_EXISTING_MAPPING_CONFLICT');
  // The disabled baseline is mandatory even when both mappings match.
  if(flag!==undefined&&flag!=='false'){
    if(flag!=='true')throw fail('RESOURCE_POWERSHELL_FLAG_INVALID');
    if(sub===undefined&&owner===undefined)throw fail('RESOURCE_POWERSHELL_BOTH_MAPPINGS_MISSING');
    if(sub===undefined)throw fail('RESOURCE_POWERSHELL_SUBJECT_MISSING');
    if(owner===undefined)throw fail('RESOURCE_POWERSHELL_BROKER_MISSING');
    throw fail('RESOURCE_POWERSHELL_NOT_DISABLED');
  }
  return {resource_configuration_verified:true,resource_scope_enabled:false};
}

// Compare the binding sets of the serving baseline and an uploaded candidate.
 // This is a read-only configuration contract, not proof of code identity,
 // unchanged secret values, consent, grants, or authorization to activate.
export function verifyResourceStageBindingDelta(baseline,candidate,identities) {
  verifyResourceStageSettings(baseline,identities);
  const expected=new Map([
    ['COMPANION_MCP_POWERSHELL_ENABLED','true'],
    ['MCP_OAUTH_POWERSHELL_OWNER_SUB',identities.expectedSubject],
    ['MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID',identities.expectedOwner]
  ]);
  if(candidate?.success!==true||!Array.isArray(candidate.result?.bindings))throw fail('RESOURCE_CANDIDATE_BINDINGS_INVALID');
  const entries=new Map();
  for(const entry of candidate.result.bindings){
    if(typeof entry?.name!=='string'||entries.has(entry.name))throw fail('RESOURCE_CANDIDATE_BINDINGS_INVALID');
    entries.set(entry.name,entry);
  }
  for(const [name,value] of expected){
    const entry=entries.get(name);
    if(entry?.type!=='plain_text'||entry.text!==value||
      Object.keys(entry).some(key=>!['name','type','text'].includes(key)))throw fail('RESOURCE_CANDIDATE_MAPPING_INVALID');
  }
  // Normalize only object key order, not arrays or values. Do not log any binding.
  const canonical=value=>Array.isArray(value)?value.map(canonical):
    value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
  const unchanged=settings=>JSON.stringify(settings.result.bindings.filter(entry=>!expected.has(entry.name))
    .sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0).map(canonical));
  if(unchanged(baseline)!==unchanged(candidate))throw fail('RESOURCE_UNRELATED_BINDINGS_CHANGED');
  return {binding_delta_verified:true,activation_approved:false,device_grant_verified:false,secret_values_verified:false,code_identity_verified:false};
}

// Pure transition contract for a future owner-approved publication adapter.
 // No network access, no authorization source, no traffic mutation.
 // A caller must independently verify these proofs and implement atomic fencing.
export function planResourceStageTransition({phase,expected,observation,proof}={}){
  const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  if(!['promote','verify','recover'].includes(phase)||
    !/^[a-f0-9]{40}$/.test(expected?.sha||'')||
    ![expected?.resourceVersion,expected?.candidateVersion,expected?.authVersion].every(v=>uuid.test(v||''))||
    new Set([expected.resourceVersion,expected.candidateVersion,expected.authVersion]).size!==3)
    throw fail('RESOURCE_TRANSITION_INPUT_INVALID');
  const deny=reason=>({action:'none',reason,activation_approved:false});
  if(!observation||!uuid.test(observation.resourceVersion||'')||!uuid.test(observation.authVersion||''))
    return deny('RESOURCE_LIVE_VERSION_UNPROVEN');
  const {resourceVersion:baseline,candidateVersion:candidate,authVersion:issuerVersion,sha}=expected;
  const live=observation.resourceVersion;
  if(live!==baseline&&live!==candidate)return deny('RESOURCE_CONCURRENT_DEPLOYMENT_MANUAL_REVIEW');
  const consistent=observation.authVersion===issuerVersion&&observation.sha===sha;
  const matchesAttempt=proof?.candidateVersion===candidate&&proof?.previousVersion===baseline&&
    proof?.authVersion===issuerVersion&&proof?.sha===sha;
  if(phase==='recover'){
    if(live===baseline)return deny(consistent&&observation.mode==='auth-only'?'RESOURCE_BASELINE_RESTORED':'RESOURCE_BASELINE_REQUIRES_REVIEW');
    // Never plan a rollback merely from seeing the candidate: require a receipt
    // of this exact attempt from the trusted future publication adapter.
    if(!consistent)return deny('RESOURCE_BASELINE_CHANGED');
    if(proof?.promotionReceiptVerified!==true||!matchesAttempt)return deny('RESOURCE_PROMOTION_RECEIPT_REQUIRED');
    return {action:'restore',fromVersion:candidate,toVersion:baseline,
      requireAtomicVersionFence:true,requirePostRestoreProof:true,activation_approved:false};
  }
  if(!consistent)return deny('RESOURCE_BASELINE_CHANGED');
  if(phase==='verify'){
    if(live!==candidate||observation.mode!=='enabled'||proof?.postDeploymentVerified!==true||
       !matchesAttempt)
      return deny('RESOURCE_POSTDEPLOY_PROOF_REQUIRED');
    return {action:'complete',reason:'RESOURCE_METADATA_VERIFIED',activation_approved:false,execution_verified:false};
  }
  if(live!==baseline||observation.mode!=='auth-only')return deny('RESOURCE_BASELINE_CHANGED');
  if(proof?.ownerApprovalVerified!==true||proof?.bindingDeltaVerified!==true||
     proof?.codeIdentityVerified!==true||proof?.secretPreservationVerified!==true||
     proof?.assetContentVerified!==true||proof?.durableDataVerified!==true||
     proof?.runtimeMetadataVerified!==true||proof?.atomicVersionFenceAvailable!==true||!matchesAttempt)
    return deny('RESOURCE_PROMOTION_PROOFS_REQUIRED');
  return {action:'promote',fromVersion:baseline,toVersion:candidate,
    requireAtomicVersionFence:true,requirePostDeployProof:true,activation_approved:false};
}

// Compare the executable modules returned for two exact Worker version IDs.
 // Cloudflare beta version GET with include=modules omits secret values.
 // This proves module equality only, not assets, runtime settings or secret values.
export function verifyResourceStageModules(baseline,candidate,{baselineVersion,candidateVersion}={}){
  const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  if(!uuid.test(baselineVersion||'')||!uuid.test(candidateVersion||'')||baselineVersion===candidateVersion)
    throw fail('RESOURCE_MODULE_VERSION_INVALID');
  const read=(response,id)=>{
    const value=response?.result;
    if(response?.success!==true||value?.id!==id||typeof value.main_module!=='string'||
      !Array.isArray(value.modules)||value.modules.length===0)
      throw fail('RESOURCE_MODULES_UNAVAILABLE');
    const modules=new Map();
    for(const entry of value.modules){
      if(typeof entry?.name!=='string'||!entry.name||modules.has(entry.name)||
        typeof entry.content_type!=='string'||!entry.content_type||
        typeof entry.content_base64!=='string')
        throw fail('RESOURCE_MODULE_INVALID');
      const bytes=decodeCanonicalModuleBase64(entry.content_base64);
      modules.set(entry.name,{type:entry.content_type,bytes});
    }
    if(!modules.has(value.main_module)||modules.get(value.main_module).bytes.length===0)
      throw fail('RESOURCE_MAIN_MODULE_INVALID');
    return {main:value.main_module,modules};
  };
  const a=read(baseline,baselineVersion),b=read(candidate,candidateVersion);
  if(a.main!==b.main||a.modules.size!==b.modules.size)throw fail('RESOURCE_MODULES_CHANGED');
  for(const [name,module] of a.modules){
    const other=b.modules.get(name);
    if(!other||module.type!==other.type||!module.bytes.equals(other.bytes))
      throw fail('RESOURCE_MODULES_CHANGED');
  }
  return {module_identity_verified:true,module_count:a.modules.size,
    code_identity_verified:false,secret_values_verified:false,activation_approved:false};
}

// Compare the runtime metadata of exact immutable versions, excluding bindings
// (checked independently). Unknown or unavailable runtime metadata fails closed.
// Secret binding presence does not prove preservation of secret values.
export function verifyResourceStageRuntime(baseline,candidate,{baselineVersion,candidateVersion}={}){
  const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  if(!uuid.test(baselineVersion||'')||!uuid.test(candidateVersion||'')||baselineVersion===candidateVersion)
    throw fail('RESOURCE_RUNTIME_VERSION_INVALID');
  const canonical=value=>Array.isArray(value)?value.map(canonical):
    value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
  const read=(response,id)=>{
    const value=response?.result,resources=value?.resources;
    const runtime=resources?.script_runtime;
    if(response?.success!==true||value?.id!==id||!runtime||typeof runtime!=='object'||Array.isArray(runtime)||
       typeof runtime.compatibility_date!=='string'||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}(?:T00:00:00(?:[.]000)?Z)?$/.test(runtime.compatibility_date)||
       !Array.isArray(runtime.compatibility_flags)||runtime.compatibility_flags.some(flag=>typeof flag!=='string'||!flag)||
       new Set(runtime.compatibility_flags).size!==runtime.compatibility_flags.length)
      throw fail('RESOURCE_RUNTIME_UNAVAILABLE');
    // Preserve all visible resource settings, including unknown fields.
    const {bindings,...rest}=resources;
    return canonical({...rest,script_runtime:{...runtime,compatibility_date:runtime.compatibility_date.slice(0,10),compatibility_flags:[...runtime.compatibility_flags].sort()}});
  };
  if(JSON.stringify(read(baseline,baselineVersion))!==JSON.stringify(read(candidate,candidateVersion)))
    throw fail('RESOURCE_RUNTIME_CHANGED');
  return {runtime_metadata_verified:true,code_identity_verified:false,secret_values_verified:false,activation_approved:false};
}

// Build only the binding portion of a future beta Versions API request.
// Never copy a secret value, use "latest", or silently omit existing bindings.
// Cloudflare's exact-version inheritance is not a proof of a successful upload.
export function planResourceStageInheritance(baseline,{baselineVersion,expectedSubject,expectedActor,expectedOwner}={}){
  if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(baselineVersion||'')||
    baseline?.result?.id!==baselineVersion)throw fail('RESOURCE_INHERITANCE_VERSION_INVALID');
  const bindings=baseline.result.bindings;
  verifyResourceStageSettings(baseline,{expectedSubject,expectedActor,expectedOwner});
  const changes=new Map([
    ['COMPANION_MCP_POWERSHELL_ENABLED','true'],
    ['MCP_OAUTH_POWERSHELL_OWNER_SUB',expectedSubject],
    ['MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID',expectedOwner]
  ]);
  const inherited=[];
  for(const entry of bindings){
    if(!entry.name||entry.name!==entry.name.trim()||/[\x00-\x1f\x7f]/.test(entry.name)||
       typeof entry.type!=='string'||!entry.type||entry.type==='inherit')
      throw fail('RESOURCE_INHERITANCE_BINDING_INVALID');
    if(!changes.has(entry.name))inherited.push({name:entry.name,type:'inherit',version_id:baselineVersion});
  }
  const replacements=Array.from(changes,([name,text])=>({name,type:'plain_text',text}));
  return {bindings:[...inherited,...replacements].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0),
    baseline_version:baselineVersion,inheritance_plan_verified:true,secret_values_verified:false,
    secret_preservation_verified:false,activation_approved:false};
}

// Cloudflare's documented PATCH versions/latest merges individual env entries
// and inherits omitted fields. This is a local request plan only: latest is
// not an atomic compare-and-swap target, and no transport may execute it here.
export function planResourceLatestPatch(baseline,latest,{baselineVersion,expectedSubject,expectedActor,expectedOwner}={}){
  if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(baselineVersion||'')||
    baseline?.success!==true||baseline?.result?.id!==baselineVersion)
    throw fail('RESOURCE_PATCH_BASELINE_INVALID');
  verifyResourceStageSettings({success:true,result:{bindings:baseline.result.resources?.bindings}},
    {expectedSubject,expectedActor,expectedOwner});
  if(latest?.success!==true||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(latest.result?.id||''))
    throw fail('RESOURCE_LATEST_VERSION_UNAVAILABLE');
  if(latest.result.id!==baselineVersion)
    throw fail('RESOURCE_LATEST_NOT_SERVING');
  return {baseline_version:baselineVersion,method:'PATCH',path:'/versions/latest?deploy=false',
    body:{env:{
      COMPANION_MCP_POWERSHELL_ENABLED:{type:'plain_text',text:'true'},
      MCP_OAUTH_POWERSHELL_OWNER_SUB:{type:'plain_text',text:expectedSubject},
      MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID:{type:'plain_text',text:expectedOwner}
    }},mutation_allowed:false,atomic_fence_verified:false,activation_approved:false};
}

// Read-only preparation inventory. A binding plan is not a complete upload body.
// In particular, assets and Durable Object state require separate preservation evidence.
export function summarizeResourceStagePreparation(version,betaVersion,identities){
  const id=identities?.baselineVersion;
  if(version?.success!==true||version.result?.id!==id||!Array.isArray(version.result?.resources?.bindings)||
     betaVersion?.success!==true||betaVersion.result?.id!==id)
    throw fail('RESOURCE_PREPARATION_VERSION_INVALID');
  const resources=version.result.resources,meta=betaVersion.result;
  const inheritance=planResourceStageInheritance({success:true,result:{id,bindings:resources.bindings}},identities);
  if(!meta.main_module||!Array.isArray(meta.modules)||!meta.modules.length||
     !meta.modules.some(module=>module?.name===meta.main_module&&typeof module.content_base64==='string'&&module.content_base64.length>0))
    throw fail('RESOURCE_MODULES_UNAVAILABLE');
  const names=new Set();
  for(const module of meta.modules){
    if(typeof module?.name!=='string'||!module.name||names.has(module.name)||
       typeof module.content_type!=='string'||!module.content_type||
       typeof module.content_base64!=='string')
      throw fail('RESOURCE_MODULE_INVALID');
    decodeCanonicalModuleBase64(module.content_base64);
    names.add(module.name);
  }
  const runtime=resources.script_runtime;
  if(!runtime||typeof runtime.compatibility_date!=='string'||
     !/^[0-9]{4}-[0-9]{2}-[0-9]{2}(?:T00:00:00(?:[.]000)?Z)?$/.test(runtime.compatibility_date)||
     !Array.isArray(runtime.compatibility_flags)||runtime.compatibility_flags.some(flag=>typeof flag!=='string'||!flag)||
     new Set(runtime.compatibility_flags).size!==runtime.compatibility_flags.length)
    throw fail('RESOURCE_RUNTIME_UNAVAILABLE');
  const assets=!!(meta.assets||resources.assets||resources.bindings.some(b=>b.type==='assets'));
  const durable=!!(meta.migration_tag||meta.migrations||meta.durable_object_migration_status||
    resources.bindings.some(b=>b.type==='durable_object_namespace'));
  // Missing metadata is not evidence that these features are absent.
  const blockers=['RESOURCE_UPLOAD_CONTRACT_NOT_QUALIFIED','RESOURCE_ATOMIC_PROMOTION_FENCE_UNPROVEN'];
  if(assets)blockers.push('RESOURCE_ASSET_PRESERVATION_UNPROVEN');
  if(durable)blockers.push('RESOURCE_DURABLE_OBJECT_PRESERVATION_UNPROVEN');
  return {preparation_inventory_verified:true,inheritance_plan_verified:true,
    inherited_binding_count:inheritance.bindings.filter(b=>b.type==='inherit').length,
    replaced_binding_count:3,module_count:names.size,assets_detected:assets,durable_objects_detected:durable,
    candidate_upload_ready:false,blockers,secret_values_verified:false,secret_preservation_verified:false,
    code_identity_verified:false,activation_approved:false};
}

// Compare visible stateful resource identity from the exact beta version reads.
// This does not inspect stored data, asset bytes or execute a migration.
export function verifyResourceStageStatefulMetadata(baseline,candidate,{baselineVersion,candidateVersion}={}){
  const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  if(!uuid.test(baselineVersion||'')||!uuid.test(candidateVersion||'')||baselineVersion===candidateVersion)
    throw fail('RESOURCE_STATEFUL_VERSION_INVALID');
  const canonical=value=>Array.isArray(value)?value.map(canonical):
    value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
  const read=(response,id)=>{
    const value=response?.result;
    if(response?.success!==true||value?.id!==id||!Array.isArray(value.bindings))
      throw fail('RESOURCE_STATEFUL_METADATA_UNAVAILABLE');
    const names=new Set();
    for(const entry of value.bindings){
      if(typeof entry?.name!=='string'||!entry.name||names.has(entry.name))
        throw fail('RESOURCE_STATEFUL_METADATA_UNAVAILABLE');
      names.add(entry.name);
    }
    const assets=value.bindings.some(b=>b.type==='assets'||b.name==='ASSETS');
    if(assets&&(!value.assets?.config||typeof value.assets.config!=='object'||Array.isArray(value.assets.config)))
      throw fail('RESOURCE_ASSET_CONFIG_UNAVAILABLE');
    const objects=value.bindings.filter(b=>b.type==='durable_object_namespace');
    if(objects.length&&(!value.exports||typeof value.exports!=='object'||Array.isArray(value.exports)))
      throw fail('RESOURCE_DURABLE_EXPORTS_UNAVAILABLE');
    for(const binding of objects){
      if(typeof binding.class_name!=='string'||!binding.class_name||
         typeof binding.namespace_id!=='string'||!/^[a-f0-9]{32}$/i.test(binding.namespace_id))
        throw fail('RESOURCE_DURABLE_NAMESPACE_UNAVAILABLE');
      // This contract is deliberately limited to local Durable Objects.
      if(binding.script_name&&binding.script_name!=='meliturgos')
        throw fail('RESOURCE_DURABLE_EXTERNAL_NAMESPACE_UNSUPPORTED');
      const exported=value.exports?.[binding.class_name];
      if(exported?.type!=='durable-object'||!['sqlite','legacy-kv'].includes(exported.storage)||
         (exported.state!==undefined&&exported.state!=='created'))
        throw fail('RESOURCE_DURABLE_EXPORT_NOT_LIVE');
    }
    for(const exported of Object.values(value.exports||{})){
      if(!exported||!['durable-object','worker'].includes(exported.type)||
         (exported.state!==undefined&&exported.state!=='created'))
        throw fail('RESOURCE_DURABLE_EXPORT_NOT_LIVE');
    }
    return {assets,assetConfig:value.assets?.config??null,
      objects:objects.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0),
      exports:value.exports??null};
  };
  const a=read(baseline,baselineVersion),b=read(candidate,candidateVersion);
  if(JSON.stringify(canonical(a))!==JSON.stringify(canonical(b)))throw fail('RESOURCE_STATEFUL_METADATA_CHANGED');
  return {stateful_metadata_verified:true,asset_config_verified:a.assets,
    durable_namespace_identity_verified:a.objects.length>0,durable_namespace_count:a.objects.length,
    asset_content_verified:false,durable_data_verified:false,activation_approved:false};
}

// Compare complete manifests supplied by an independently authenticated
// version-specific source. This helper does not establish their provenance.
// Never substitute keep_assets, a JWT, or a subset of sampled HTTP responses.
export function compareResourceAssetManifests(baseline,candidate,{baselineVersion,candidateVersion}={}){
  const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  if(!uuid.test(baselineVersion||'')||!uuid.test(candidateVersion||'')||baselineVersion===candidateVersion)
    throw fail('RESOURCE_ASSET_VERSION_INVALID');
  const read=(record,id)=>{
    if(record?.version_id!==id||record.complete!==true||!record.manifest||
       typeof record.manifest!=='object'||Array.isArray(record.manifest))
      throw fail('RESOURCE_ASSET_MANIFEST_UNAVAILABLE');
    const entries=Object.entries(record.manifest);
    if(!entries.length)throw fail('RESOURCE_ASSET_MANIFEST_EMPTY');
    for(const [path,entry] of entries){
      if(!path.startsWith('/')||path==='/'||path.includes('\\')||/[?#]/.test(path)||
         path.split('/').slice(1).some(segment=>!segment||segment==='.'||segment==='..')||
         [...path].some(ch=>ch.charCodeAt(0)<32||ch.charCodeAt(0)===127)||
         !entry||typeof entry!=='object'||Array.isArray(entry)||
         Object.keys(entry).some(k=>!['hash','size'].includes(k))||
         typeof entry.hash!=='string'||!/^[a-f0-9]{32}$/.test(entry.hash)||
         !Number.isSafeInteger(entry.size)||entry.size<0)
        throw fail('RESOURCE_ASSET_MANIFEST_INVALID');
    }
    return entries.sort(([a],[b])=>a<b?-1:a>b?1:0).map(([path,entry])=>[path,entry.hash,entry.size]);
  };
  const a=read(baseline,baselineVersion),b=read(candidate,candidateVersion);
  if(JSON.stringify(a)!==JSON.stringify(b))throw fail('RESOURCE_ASSET_MANIFEST_CHANGED');
  return {asset_manifest_equality_verified:true,asset_count:a.length,
    asset_manifest_provenance_verified:false,asset_content_verified:false,activation_approved:false};
}

// Equal module inventories can both omit a binding visible in the version API.
function verifyStatefulInventory(version,modules){
  const inventory=bindings=>bindings
    .filter(b=>b.type==='assets'||b.name==='ASSETS'||b.type==='durable_object_namespace')
    .map(b=>JSON.stringify([b.name,b.type,b.class_name??null]))
    .sort();
  if(JSON.stringify(inventory(version.result.resources.bindings))!==
     JSON.stringify(inventory(modules.result.bindings)))
    throw fail('RESOURCE_STATEFUL_INVENTORY_MISMATCH');
}

export async function inspectResourceStage({accountId,apiToken,expectedSha,expectedSubject,expectedActor,expectedOwner,authTemplate,candidateVersion,prepareCandidate=false,fetchImpl=fetch}={}){
  if(!/^[a-f0-9]{32}$/i.test(accountId||'')||!apiToken||!/^[a-f0-9]{40}$/.test(expectedSha||''))throw fail('RESOURCE_PREFLIGHT_INPUT_INVALID');
  if(!validId(expectedSubject)||!validId(expectedActor)||!validId(expectedOwner))throw fail('RESOURCE_EXPECTED_IDENTITY_INVALID');
  if(candidateVersion!==undefined&&!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(candidateVersion||''))throw fail('RESOURCE_CANDIDATE_VERSION_INVALID');
  if(typeof prepareCandidate!=='boolean'||(prepareCandidate&&candidateVersion!==undefined))throw fail('RESOURCE_PREPARATION_MODE_INVALID');
  const authOptions={accountId,apiToken,fetchImpl,expectedPowerShell:true};
  const productionOptions={accountId,apiToken,fetchImpl};
  const authBefore=await resourcePreflightStep('ISSUER_BEFORE',()=>inspectAuthRefresh(authTemplate,authOptions));
  if(expectedSubject!=='github%3A'+authBefore.config.vars.GITHUB_OWNER_USER_ID)throw fail('RESOURCE_ISSUER_OWNER_MISMATCH');
  const before=await resourcePreflightStep('PROVENANCE_BEFORE',()=>observeProductionProvenance(productionOptions));
  if(before.deployed_sha!==expectedSha)throw fail('RESOURCE_DEPLOYED_SHA_MISMATCH');
  const base='https://api.cloudflare.com/client/v4/accounts/'+accountId+'/workers/scripts/meliturgos';
  const read=async path=>{
    const response=await fetchImpl(base+path,{method:'GET',headers:{authorization:'Bearer '+apiToken},
      redirect:'error',cache:'no-store',signal:AbortSignal.timeout(20000)});
    if(response.status!==200)throw fail('RESOURCE_API_READ_FAILED');
    return response.json();
  };
  // A loaded but inactive version must never serve as the resource baseline.
  const version=await resourcePreflightStep('RESOURCE_VERSION',()=>read('/versions/'+before.cloudflare_version_id));
  if(version?.success!==true||version.result?.id!==before.cloudflare_version_id||
     !Array.isArray(version.result?.resources?.bindings))throw fail('RESOURCE_VERSION_SETTINGS_INVALID');
  verifyResourceStageSettings({success:true,result:{bindings:version.result.resources.bindings}},
    {expectedSubject,expectedActor,expectedOwner});
  const moduleBase='https://api.cloudflare.com/client/v4/accounts/'+accountId+'/workers/workers/meliturgos/versions/';
  const readModules=async id=>{
    const response=await fetchImpl(moduleBase+id+'?include=modules',{method:'GET',headers:{authorization:'Bearer '+apiToken},
      redirect:'error',cache:'no-store',signal:AbortSignal.timeout(20000)});
    if(response.status!==200)throw fail('RESOURCE_MODULES_UNAVAILABLE');
    return response.json();
  };
  const readLatest=async()=>{
    const response=await fetchImpl(moduleBase+'latest',{method:'GET',headers:{authorization:'Bearer '+apiToken},
      redirect:'error',cache:'no-store',signal:AbortSignal.timeout(20000)});
    if(response.status!==200)throw fail('RESOURCE_LATEST_VERSION_UNAVAILABLE');
    return response.json();
  };
  let candidateProof,preparationProof,latestBefore;
  if(prepareCandidate){
    const identities={baselineVersion:before.cloudflare_version_id,expectedSubject,expectedActor,expectedOwner};
    latestBefore=await resourcePreflightStep('LATEST_VERSION',readLatest);
    const plan=planResourceLatestPatch(version,latestBefore,identities);
    preparationProof=summarizeResourceStagePreparation(version,await resourcePreflightStep('MODULES',()=>readModules(before.cloudflare_version_id)),identities);
    // Do not log the request body or any owner binding value.
    preparationProof={...preparationProof,latest_version_matches_serving:true,
      minimal_patch_plan_prepared:true,patch_binding_count:Object.keys(plan.body.env).length,
      patch_mutation_allowed:false};
  }
  if(candidateVersion!==undefined){
    if(candidateVersion===before.cloudflare_version_id)throw fail('RESOURCE_CANDIDATE_ALREADY_SERVING');
    const uploaded=await resourcePreflightStep('CANDIDATE_VERSION',()=>read('/versions/'+candidateVersion));
    if(uploaded?.success!==true||uploaded.result?.id!==candidateVersion||!Array.isArray(uploaded.result?.resources?.bindings))
      throw fail('RESOURCE_CANDIDATE_VERSION_SETTINGS_INVALID');
    candidateProof=verifyResourceStageBindingDelta({success:true,result:{bindings:version.result.resources.bindings}},
      {success:true,result:{bindings:uploaded.result.resources.bindings}},{expectedSubject,expectedActor,expectedOwner});
    candidateProof={...candidateProof,...verifyResourceStageRuntime(version,uploaded,
      {baselineVersion:before.cloudflare_version_id,candidateVersion})};

    const baselineModules=await resourcePreflightStep('MODULES',()=>readModules(before.cloudflare_version_id));
    const candidateModules=await resourcePreflightStep('MODULES',()=>readModules(candidateVersion));
    candidateProof={...candidateProof,...verifyResourceStageModules(baselineModules,candidateModules,
      {baselineVersion:before.cloudflare_version_id,candidateVersion})};
    candidateProof={...candidateProof,...verifyResourceStageStatefulMetadata(baselineModules,candidateModules,
      {baselineVersion:before.cloudflare_version_id,candidateVersion})};
    verifyStatefulInventory(version,baselineModules);
    verifyStatefulInventory(uploaded,candidateModules);
  }
  if(!(await resourcePreflightStep('DISCOVERY',()=>inspectPowerShellDiscovery('auth-only',fetchImpl,{requireDesktop:true}))).ok)throw fail('RESOURCE_ISSUER_ONLY_DISCOVERY_FAILED');
  const after=await resourcePreflightStep('PROVENANCE_AFTER',()=>observeProductionProvenance(productionOptions));
  const authAfter=await resourcePreflightStep('ISSUER_AFTER',()=>inspectAuthRefresh(authTemplate,authOptions));
  if(before.deployed_sha!==after.deployed_sha||before.cloudflare_version_id!==after.cloudflare_version_id||
     after.cloudflare_version_id!==stableProductionVersionId(await resourcePreflightStep('RESOURCE_DEPLOYMENTS',()=>read('/deployments')))||
     authBefore.previousVersion!==authAfter.previousVersion||
     JSON.stringify(authBefore.config)!==JSON.stringify(authAfter.config))throw fail('RESOURCE_PREFLIGHT_BASELINE_CHANGED');
  if(prepareCandidate){
    const latestAfter=await resourcePreflightStep('LATEST_VERSION',readLatest);
    if(latestAfter?.success!==true||latestAfter.result?.id!==latestBefore.result.id)
      throw fail('RESOURCE_LATEST_VERSION_CHANGED');
  }
  return {ok:true,mode:'auth-only',deployed_sha:before.deployed_sha,
    resource_version:before.cloudflare_version_id,auth_version:authBefore.previousVersion,
    resource_scope_enabled:false,activation_approved:false,device_grant_verified:false,
    ...(candidateProof?{candidate_version:candidateVersion,...candidateProof}: {}),
    ...(preparationProof||{})};
}

// Diagnostic only: canonical configuration is not independent owner approval.
// Observe the live SHA, compare owner identities against checked-out main, then
// run the existing read-only gates. Never use this result as an activation grant.
export async function observeCanonicalResourceStage({accountId,apiToken,canonicalConfig,authTemplate,fetchImpl=fetch}={}){
  const vars=canonicalConfig?.vars;
  if(canonicalConfig?.name!=='meliturgos'||!validId(vars?.MCP_OAUTH_OWNER_SUB)||
     !validId(vars?.MELITURGOS_USER)||vars.MCP_RESOURCE_URL!==resource||
     vars.MCP_OAUTH_ISSUER!==issuer||vars.MCP_OAUTH_VALIDATION_MODE!=='service-binding'||
     (vars.MEL_PERMISSION_OWNER_ID!==undefined&&!validId(vars.MEL_PERMISSION_OWNER_ID)))
    throw fail('RESOURCE_CANONICAL_CONFIG_INVALID');
  const observed=await observeProductionProvenance({accountId,apiToken,fetchImpl});
  const options={accountId,apiToken,authTemplate,fetchImpl,expectedSha:observed.deployed_sha,
    expectedSubject:vars.MCP_OAUTH_OWNER_SUB,expectedActor:vars.MELITURGOS_USER,
    expectedOwner:vars.MEL_PERMISSION_OWNER_ID??vars.MELITURGOS_USER};
  const baseline=await inspectResourceStage(options);
  if(baseline.resource_version!==observed.cloudflare_version_id)throw fail('RESOURCE_CANONICAL_BASELINE_CHANGED');
  let preparation=null,preparationError=null;
  try{
    preparation=await inspectResourceStage({...options,prepareCandidate:true});
    if(preparation.resource_version!==baseline.resource_version||preparation.auth_version!==baseline.auth_version)
      throw fail('RESOURCE_CANONICAL_BASELINE_CHANGED');
  }catch(error){
    preparation=null;
    preparationError=error?.code&&/^[A-Z0-9_]+$/.test(error.code)?error.code:'RESOURCE_PREPARATION_OBSERVATION_FAILED';
  }
  // Recheck the baseline even when the optional beta API is unavailable.
  const final=await inspectResourceStage(options);
  if(final.resource_version!==baseline.resource_version||final.auth_version!==baseline.auth_version)
    throw fail('RESOURCE_CANONICAL_BASELINE_CHANGED');
  return {...final,...(preparation||{}),observation_only:true,canonical_identity_match:true,
    independent_owner_approval_verified:false,preparation_observed:!!preparation,
    preparation_error:preparationError,candidate_upload_ready:false,activation_approved:false,
    device_grant_verified:false,consent_verified:false,execution_verified:false};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const template=JSON.parse(readFileSync(new URL('../wrangler.companion-auth.jsonc',import.meta.url),'utf8'));
    if(process.argv[2]==='--observe-canonical'){
      if(process.argv.length!==3)throw fail('RESOURCE_CANONICAL_CONFIG_INVALID');
      const canonicalConfig=JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
      const proof=await observeCanonicalResourceStage({canonicalConfig,authTemplate:template,
        accountId:process.env.CLOUDFLARE_ACCOUNT_ID,apiToken:process.env.CLOUDFLARE_API_TOKEN});
      console.log(JSON.stringify(proof));
    }else{
    if(process.argv.length!==2)throw fail('RESOURCE_PREPARATION_MODE_INVALID');
    const preparation=process.env.PREPARE_CANDIDATE||'false';
    if(!['true','false'].includes(preparation))throw fail('RESOURCE_PREPARATION_MODE_INVALID');
    const proof=await inspectResourceStage({authTemplate:template,accountId:process.env.CLOUDFLARE_ACCOUNT_ID,
      apiToken:process.env.CLOUDFLARE_API_TOKEN,expectedSha:process.env.EXPECTED_DEPLOYED_SHA,
      expectedSubject:process.env.EXPECTED_OAUTH_SUBJECT,expectedActor:process.env.EXPECTED_MEL_ACTOR,
      expectedOwner:process.env.EXPECTED_BROKER_OWNER,candidateVersion:process.env.EXPECTED_CANDIDATE_VERSION,prepareCandidate:preparation==='true'});
    console.log(JSON.stringify(proof));
    }
  }catch(error){
    console.error(error?.code&&/^[A-Z0-9_]+$/.test(error.code)?error.code:'RESOURCE_PREFLIGHT_FAILED');
    process.exitCode=1;
  }
}
