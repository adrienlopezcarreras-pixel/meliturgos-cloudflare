import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

// Read deployed bindings, not a restored D1 snapshot. Absence of a valid
// version response must never be treated as an inactive registry.
const BINDING='COMPANION_HISTORICAL_FENCE_REGISTRY';
const REQUIRED='COMPANION_HISTORICAL_FENCE_REQUIRED';
const EPOCH='COMPANION_HISTORICAL_FENCE_EPOCH';
const CLASS='CompanionHistoricalFenceRegistry';
const TAG='companion-historical-fence-v1';
const HEX32=/^[a-f0-9]{32}$/;
const VERSION=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const fail=code=>({ok:false,code});
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);


const BOOTSTRAP_FIELDS=["COMPANION_HISTORICAL_FENCE_BOOTSTRAP","COMPANION_HISTORICAL_FENCE_BOOTSTRAP_ALLOWED","COMPANION_HISTORICAL_FENCE_BOOTSTRAP_OBJECT_ID","COMPANION_HISTORICAL_FENCE_BOOTSTRAP_EPOCH"];
// Bootstrap is deliberately not a runtime registry. Ordinary production
// releases must never introduce, retain, or silently remove a staging binding.
// Preview configuration is not examined by these top-level production guards.
function versionHasBootstrap(bindings){
  return bindings.some(b=>BOOTSTRAP_FIELDS.includes(b.name)||
    (b.type==='durable_object_namespace'&&b.class_name===CLASS&&b.name!==BINDING));
}
function configHasBootstrap(config){
  return config.durable_objects.bindings.some(b=>BOOTSTRAP_FIELDS.includes(b.name)||
    (b.class_name===CLASS&&b.name!==BINDING))||
    BOOTSTRAP_FIELDS.some(k=>Object.hasOwn(config.vars,k));
}

export function readHistoricalFenceVersion(version){
  const bindings=version?.resources?.bindings;
  if(!Array.isArray(bindings)||bindings.some(b=>!record(b)||typeof b.name!=='string'||typeof b.type!=='string'))
    return fail('HISTORICAL_RELEASE_VERSION_UNVERIFIED');
  if(versionHasBootstrap(bindings))return fail('HISTORICAL_RELEASE_BOOTSTRAP_REQUIRES_DEDICATED_PROCEDURE');
  const named=key=>bindings.filter(b=>b.name===key);
  const b=named(BINDING),r=named(REQUIRED),e=named(EPOCH);
  if(!b.length&&!r.length&&!e.length)return {ok:true,active:false};
  if(b.length!==1||r.length!==1||e.length!==1||
    b[0].type!=='durable_object_namespace'||b[0].class_name!==CLASS||
    !HEX32.test(b[0].namespace_id||'')||
    r[0].type!=='plain_text'||r[0].text!=='true'||
    e[0].type!=='plain_text'||!HEX32.test(e[0].text||''))
    return fail('HISTORICAL_RELEASE_ACTIVE_IDENTITY_UNVERIFIED');
  return {ok:true,active:true,namespace:b[0].namespace_id,epoch:e[0].text};
}

export function readHistoricalFenceConfig(config){
  const vars=config?.vars,bindings=config?.durable_objects?.bindings;
  if(!record(vars)||!Array.isArray(bindings)||bindings.some(b=>!record(b)||typeof b.name!=='string'))
    return fail('HISTORICAL_RELEASE_CONFIG_UNVERIFIED');
  if(configHasBootstrap(config))return fail('HISTORICAL_RELEASE_BOOTSTRAP_REQUIRES_DEDICATED_PROCEDURE');
  const b=bindings.filter(x=>x.name===BINDING);
  if(!b.length&&!Object.hasOwn(vars,REQUIRED)&&!Object.hasOwn(vars,EPOCH))return {ok:true,active:false};
  if(b.length!==1||b[0].class_name!==CLASS||Object.keys(b[0]).some(k=>!['name','class_name'].includes(k))||
    vars[REQUIRED]!=='true'||!HEX32.test(vars[EPOCH]||''))return fail('HISTORICAL_RELEASE_CONFIG_IDENTITY_UNVERIFIED');
  const migrations=config.migrations;
  if(!Array.isArray(migrations)||migrations.some(m=>!record(m))||
    migrations.filter(m=>m.tag===TAG&&Array.isArray(m.new_sqlite_classes)&&m.new_sqlite_classes.includes(CLASS)).length!==1||
    migrations.some(m=>JSON.stringify([m.deleted_classes,m.renamed_classes,m.transferred_classes,m.new_classes]).includes(CLASS)))
    return fail('HISTORICAL_RELEASE_MIGRATION_UNVERIFIED');
  return {ok:true,active:true,epoch:vars[EPOCH]};
}

// No ordinary release may activate the registry. A dedicated owner-approved
// activation procedure must independently prove its provisioned identity.
export function compareHistoricalFenceReleaseConfig(current,config){
  const a=readHistoricalFenceVersion(current),b=readHistoricalFenceConfig(config);
  if(!a.ok)return a;
  if(!b.ok)return b;
  if(!a.active&&!b.active)return {ok:true,active:false};
  if(!a.active&&b.active)return fail('HISTORICAL_RELEASE_ACTIVATION_REQUIRES_PROOF');
  if(!b.active||a.epoch!==b.epoch)return fail('HISTORICAL_RELEASE_CONTINUITY_REQUIRED');
  return {ok:true,active:true};
}

export function compareHistoricalFenceReleaseVersions(current,target){
  const a=readHistoricalFenceVersion(current),b=readHistoricalFenceVersion(target);
  if(!a.ok)return a;
  if(!b.ok)return b;
  if(!a.active&&!b.active)return {ok:true,active:false};
  if(!a.active&&b.active)return fail('HISTORICAL_RELEASE_ACTIVATION_REQUIRES_PROOF');
  if(!b.active||a.namespace!==b.namespace||a.epoch!==b.epoch)
    return fail('HISTORICAL_RELEASE_CONTINUITY_REQUIRED');
  return {ok:true,active:true};
}

// Even matching bindings do not prove older code enforces the registry.
export function allowAutomaticHistoricalFenceRollback(current,target){
  const verdict=compareHistoricalFenceReleaseVersions(current,target);
  if(!verdict.ok)return verdict;
  if(verdict.active)return fail('HISTORICAL_RELEASE_ROLLBACK_REQUIRES_PROOF');
  return {ok:true,active:false};
}

export async function inspectHistoricalFenceRelease({phase,accountId,apiToken,previousVersion,config,fetchImpl=fetch}){
  if(!['predeploy','verify','rollback'].includes(phase)||!HEX32.test(accountId||'')||
    !VERSION.test(previousVersion||'')||typeof apiToken!=='string'||!apiToken)
    return fail('HISTORICAL_RELEASE_INPUT_INVALID');
  const base='https://api.cloudflare.com/client/v4/accounts/'+accountId+'/workers/scripts/meliturgos';
  async function get(suffix){
    try{
      const response=await fetchImpl(base+suffix,{method:'GET',headers:{authorization:'Bearer '+apiToken},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(20000)});
      if(!response.ok)return null;
      const body=await response.json();
      return body?.success===true?body.result:null;
    }catch{return null;}
  }
  async function stable(){
    const result=await get('/deployments');
    const rows=Array.isArray(result)?result:result?.deployments;
    const versions=rows?.[0]?.versions;
    return Array.isArray(versions)&&versions.length===1&&Number(versions[0]?.percentage)===100&&VERSION.test(versions[0]?.version_id||'')?versions[0].version_id:null;
  }
  async function version(id){
    const result=await get('/versions/'+id);
    return result?.id===id?result:null;
  }
  const currentId=await stable();
  if(!currentId||(phase==='predeploy'&&currentId!==previousVersion))return fail('HISTORICAL_RELEASE_CURRENT_VERSION_UNVERIFIED');
  const current=await version(currentId);
  const previous=currentId===previousVersion?current:await version(previousVersion);
  if(!current||!previous||await stable()!==currentId)return fail('HISTORICAL_RELEASE_VERSION_UNVERIFIED');
  if(phase==='predeploy')return compareHistoricalFenceReleaseConfig(current,config);
  if(phase==='verify')return compareHistoricalFenceReleaseVersions(previous,current);
  return allowAutomaticHistoricalFenceRollback(current,previous);
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const phase=process.argv[2];
    const config=phase==='predeploy'?JSON.parse(await readFile('wrangler.jsonc','utf8')):undefined;
    const verdict=await inspectHistoricalFenceRelease({phase,config,accountId:process.env.CLOUDFLARE_ACCOUNT_ID,apiToken:process.env.CLOUDFLARE_API_TOKEN,previousVersion:process.env.PREVIOUS_CLOUDFLARE_VERSION_ID});
    if(!verdict.ok){console.error(verdict.code);process.exitCode=1;}
    else console.log('HISTORICAL_RELEASE_CONTINUITY_OK active='+verdict.active);
  }catch{console.error('HISTORICAL_RELEASE_CHECK_FAILED');process.exitCode=1;}
}
