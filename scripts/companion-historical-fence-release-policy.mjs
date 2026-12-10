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
  if(bindings==null)return {...fail('HISTORICAL_RELEASE_VERSION_UNVERIFIED'),detail:'BINDINGS_MISSING'};
  if(!Array.isArray(bindings))return {...fail('HISTORICAL_RELEASE_VERSION_UNVERIFIED'),detail:'BINDINGS_NOT_ARRAY'};
  if(bindings.some(b=>!record(b)||typeof b.name!=='string'||typeof b.type!=='string'))
    return {...fail('HISTORICAL_RELEASE_VERSION_UNVERIFIED'),detail:'BINDING_ENTRY_INVALID'};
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

export async function inspectHistoricalFenceRelease({phase,accountId,apiToken,previousVersion,config,allowModernVersionRead=false,fetchImpl=fetch,delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))}){
  if(!['predeploy','verify','rollback'].includes(phase)||!HEX32.test(accountId||'')||
    !VERSION.test(previousVersion||'')||typeof apiToken!=='string'||!apiToken)
    return fail('HISTORICAL_RELEASE_INPUT_INVALID');
  const base='https://api.cloudflare.com/client/v4/accounts/'+accountId+'/workers/scripts/meliturgos';
  const unavailable=(detail,retryable=false)=>({value:null,detail,retryable});
  const rejected=(code,detail)=>({...fail(code),detail});
  async function get(suffix,endpoint=base){
    try{
      const response=await fetchImpl(endpoint+suffix,{method:'GET',headers:{authorization:'Bearer '+apiToken},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(20000)});
      if(!response.ok){
        const status=response.status;
        return unavailable('HTTP_'+(Number.isInteger(status)&&status>=100&&status<=599?status:'UNKNOWN'),
          status===404||status===429||(status>=500&&status<=599));
      }
      let body;
      try{body=await response.json();}catch{return unavailable('INVALID_JSON');}
      return body?.success===true&&body.result!=null?{value:body.result}:unavailable('API_RESULT_UNVERIFIED');
    }catch{return unavailable('TRANSPORT_UNAVAILABLE',true);}
  }
  async function stable(){
    const read=await get('/deployments');
    if(!read.value)return read;
    const rows=Array.isArray(read.value)?read.value:read.value?.deployments;
    const versions=rows?.[0]?.versions;
    return Array.isArray(versions)&&versions.length===1&&Number(versions[0]?.percentage)===100&&VERSION.test(versions[0]?.version_id||'')
      ?{value:versions[0].version_id}:unavailable('DEPLOYMENT_NOT_SINGLE_STABLE_VERSION');
  }
  async function version(id){
    const read=await get('/versions/'+id);
    if(!read.value)return read;
    return read.value.id===id?read:unavailable('VERSION_ID_MISMATCH');
  }
  // The documented current Workers API returns bindings and env at the
  // top level. Only read-only recovery can explicitly opt into this adapter.
  const modernBase='https://api.cloudflare.com/client/v4/accounts/'+accountId+'/workers/workers/meliturgos';
  let modernUsed=false;
  function equivalent(a,b){
    if(a===b)return true;
    if(Array.isArray(a)||Array.isArray(b))
      return Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((x,i)=>equivalent(x,b[i]));
    if(!record(a)||!record(b))return false;
    const keys=Object.keys(a);
    return keys.length===Object.keys(b).length&&keys.every(k=>Object.hasOwn(b,k)&&equivalent(a[k],b[k]));
  }
  async function modernVersion(id){
    const read=await get('/versions/'+id,modernBase);
    if(!read.value)return unavailable('MODERN_'+read.detail);
    const v=read.value;
    if(v.id!==id)return unavailable('MODERN_VERSION_ID_MISMATCH');
    if(!Array.isArray(v.bindings)||!record(v.env)||Object.hasOwn(v,'resources')||
       v.bindings.some(b=>!record(b)||typeof b.name!=='string'||!b.name||typeof b.type!=='string'||!b.type||b.type==='inherit')||
       new Set(v.bindings.map(b=>b.name)).size!==v.bindings.length||
       Object.keys(v.env).length!==v.bindings.length)
      return unavailable('MODERN_BINDINGS_UNVERIFIED');
    // Both documented representations must describe exactly the same inventory.
    for(const {name,...binding} of v.bindings){
      if(!Object.hasOwn(v.env,name)||!equivalent(v.env[name],binding))
        return unavailable('MODERN_BINDINGS_UNVERIFIED');
    }
    modernUsed=true;
    return {value:{id,resources:{bindings:v.bindings}}};
  }
  const first=await stable(),currentId=first.value;
  if(!currentId||(phase==='predeploy'&&currentId!==previousVersion))
    return rejected('HISTORICAL_RELEASE_CURRENT_VERSION_UNVERIFIED',first.detail||'PREDEPLOY_VERSION_MISMATCH');
  // Forward verification may encounter transient version metadata propagation.
  // Never retry authorization errors, invalid identity or rollback. The
  // original 100% deployment ID must remain pinned throughout the attempt.
  async function pinnedVersion(id,label){
    let read=await version(id);
    for(let n=0;phase==='verify'&&!read.value&&read.retryable&&n<2;n++){
      await delay(500*(n+1));
      const pin=await stable();
      if(pin.value!==currentId)return unavailable(label+'_DEPLOYMENT_PIN_LOST');
      read=await version(id);
    }
    // Never use another endpoint to mask a 401/403, invalid identity,
    // contradictory/malformed inventory, or an active-registry denial.
    if(phase==='verify'&&allowModernVersionRead===true&&
       ((!read.value&&read.detail==='HTTP_404')||
        (read.value&&readHistoricalFenceVersion(read.value).detail==='BINDINGS_MISSING'))){
      const pin=await stable();
      if(pin.value!==currentId)return unavailable(label+'_DEPLOYMENT_PIN_LOST');
      read=await modernVersion(id);
    }
    return read.value?read:unavailable(label+'_'+read.detail);
  }
  const current=await pinnedVersion(currentId,'CURRENT');
  if(!current.value)return rejected('HISTORICAL_RELEASE_VERSION_UNVERIFIED',current.detail);
  const previous=currentId===previousVersion?current:await pinnedVersion(previousVersion,'PREVIOUS');
  if(!previous.value)return rejected('HISTORICAL_RELEASE_VERSION_UNVERIFIED',previous.detail);
  const last=await stable();
  if(last.value!==currentId)return rejected('HISTORICAL_RELEASE_VERSION_UNVERIFIED',last.detail||'DEPLOYMENT_PIN_CHANGED');
  // Identify which exact version lacks a valid binding inventory without
  // emitting raw binding names, values, secrets or provider response bodies.
  for(const [label,entry] of [['CURRENT',current.value],['PREVIOUS',previous.value]]){
    const checked=readHistoricalFenceVersion(entry);
    if(!checked.ok&&checked.detail)return rejected(checked.code,label+'_'+checked.detail);
    if(!checked.ok)return checked;
  }
  if(phase==='predeploy')return compareHistoricalFenceReleaseConfig(current.value,config);
  if(phase==='verify'){
    const verdict=compareHistoricalFenceReleaseVersions(previous.value,current.value);
    return verdict.ok&&modernUsed?{...verdict,version_inventory_source:'modern-exact-version'}:verdict;
  }
  return allowAutomaticHistoricalFenceRollback(current.value,previous.value);
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const phase=process.argv[2];
    const config=phase==='predeploy'?JSON.parse(await readFile('wrangler.jsonc','utf8')):undefined;
    const verdict=await inspectHistoricalFenceRelease({phase,config,accountId:process.env.CLOUDFLARE_ACCOUNT_ID,apiToken:process.env.CLOUDFLARE_API_TOKEN,previousVersion:process.env.PREVIOUS_CLOUDFLARE_VERSION_ID});
    if(!verdict.ok){console.error(verdict.code+(verdict.detail?' detail='+verdict.detail:''));process.exitCode=1;}
    else console.log('HISTORICAL_RELEASE_CONTINUITY_OK active='+verdict.active);
  }catch{console.error('HISTORICAL_RELEASE_CHECK_FAILED');process.exitCode=1;}
}
