// Internal deny-only registry. Its storage must be outside D1 restore scope.
// This module does not authorize native execution, disposal, or restoration.
const SCHEMA = 'via.companion.historical-fence-registry.v1';
const ANCHOR = 'registry-anchor';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const HEX = /^[a-f0-9]{64}$/;
const EPOCH = /^[a-f0-9]{32}$/;
const ID = /^[A-Za-z0-9._:@%-]{1,180}$/;
const fields = ['command_id','device_id','owner_id','plan_sha256','archive_sha256','archive_length','finished_at'];
const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === keys.length && keys.every(k=>Object.hasOwn(v,k));
const matches = (pattern,value) => typeof value === 'string' && pattern.test(value);
const valid = r => exact(r,fields) && matches(UUID,r.command_id) && matches(ID,r.device_id) && matches(ID,r.owner_id) && matches(HEX,r.plan_sha256) && matches(HEX,r.archive_sha256) && Number.isSafeInteger(r.archive_length) && r.archive_length>0 && r.archive_length<=1048576 && Number.isSafeInteger(r.finished_at) && r.finished_at>0;
const same = (a,b) => fields.every(k=>a?.[k]===b?.[k]);
const answer = (status, data) => Response.json({schema:SCHEMA,...data},{status,headers:{'cache-control':'no-store'}});
const deny = (status,code) => answer(status,{ok:false,code});
const key = id => 'deny:'+id;
const validSaved = (r,id) => exact(r,[...fields,'recorded_at']) && r.command_id===id && valid(Object.fromEntries(fields.map(k=>[k,r[k]]))) && Number.isSafeInteger(r.recorded_at) && r.recorded_at>=r.finished_at;

export class CompanionHistoricalFenceRegistry {
  constructor(ctx) { this.storage=ctx.storage; }
  async fetch(request) {
    if(request.method!=='POST')return deny(405,'HISTORICAL_REGISTRY_METHOD');
    const path=new URL(request.url).pathname;
    if(!['/provision','/anchor','/lookup','/record'].includes(path))return deny(404,'HISTORICAL_REGISTRY_ROUTE');
    let body;try{body=await request.json();}catch{return deny(400,'HISTORICAL_REGISTRY_INPUT');}
    if(!matches(EPOCH,body?.epoch))return deny(400,'HISTORICAL_REGISTRY_EPOCH');
    if(path==='/provision' && (!exact(body,['epoch','decision'])||body.decision!=='INITIALIZE_NEW_EMPTY_REGISTRY'))return deny(400,'HISTORICAL_REGISTRY_INPUT');
    if(path==='/anchor' && !exact(body,['epoch']))return deny(400,'HISTORICAL_REGISTRY_INPUT');
    if(path==='/lookup' && (!exact(body,['epoch','command_id'])||!matches(UUID,body.command_id)))return deny(400,'HISTORICAL_REGISTRY_INPUT');
    if(path==='/record' && (!exact(body,['epoch','decision','record'])||body.decision!=='NEVER_REPLAY_TERMINAL_COMMAND_ID'||!valid(body.record)))return deny(400,'HISTORICAL_REGISTRY_INPUT');
    try{
      const out=await this.storage.transaction(async tx=>{
        const anchor=await tx.get(ANCHOR);
        if(path==='/provision'){
          // Provision is deliberately separate from lookup/record. Never call it
          // automatically to recover a missing registry in an existing deployment.
          if(anchor===undefined){
            if((await tx.list({limit:1})).size!==0)return [503,{ok:false,code:'HISTORICAL_REGISTRY_UNANCHORED'}];
            await tx.put(ANCHOR,{schema:SCHEMA,epoch:body.epoch});
          }else if(!exact(anchor,['schema','epoch'])||anchor.schema!==SCHEMA||anchor.epoch!==body.epoch)return [409,{ok:false,code:'HISTORICAL_REGISTRY_EPOCH_CONFLICT'}];
          return [200,{ok:true,epoch:body.epoch,provisioned:true}];
        }
        if(!exact(anchor,['schema','epoch'])||anchor.schema!==SCHEMA||anchor.epoch!==body.epoch)return [503,{ok:false,code:'HISTORICAL_REGISTRY_UNAVAILABLE'}];
        // Read-only preflight: neither a missing anchor nor an epoch conflict
        // may trigger provisioning or imply any command is safe to replay.
        if(path==='/anchor')return [200,{ok:true,epoch:body.epoch,anchor_present:true}];
        const id=path==='/lookup'?body.command_id:body.record.command_id;
        const old=await tx.get(key(id));
        if(old!==undefined&&!validSaved(old,id))return [503,{ok:false,code:'HISTORICAL_REGISTRY_CORRUPT'}];
        if(path==='/lookup')return [200,{ok:true,epoch:body.epoch,denied:old!==undefined,record:old??null}];
        if(old!==undefined&&!same(old,body.record))return [409,{ok:false,code:'HISTORICAL_REGISTRY_CONFLICT'}];
        const record=old??{...body.record,recorded_at:Date.now()};
        if(!validSaved(record,id))return [409,{ok:false,code:'HISTORICAL_REGISTRY_TIME_INVALID'}];
        if(old===undefined)await tx.put(key(id),record);
        return [200,{ok:true,epoch:body.epoch,denied:true,record}];
      });
      return answer(...out);
    }catch{return deny(503,'HISTORICAL_REGISTRY_UNAVAILABLE');}
  }
}

// Resolve the exact Durable Object identity without creating or changing an anchor.
export function historicalFenceBootstrapObjectId(namespace){
  try{
    if(!namespace?.idFromName||!namespace?.get)return null;
    const id=namespace.idFromName('historical-command-fences-v1');
    const value=id.toString();
    return matches(HEX,value)?value:null;
  }catch{return null;}
}

// Explicit initial provisioning only. The caller must enforce a separately
// pinned epoch/object ID and deny this operation after runtime activation.
// Never use this helper as a recovery path for an already active registry.
export async function provisionHistoricalFenceAnchor(namespace,epoch,objectId){
  const unavailable={ok:false,code:'HISTORICAL_REGISTRY_UNAVAILABLE'};
  if(!matches(EPOCH,epoch)||!matches(HEX,objectId)||historicalFenceBootstrapObjectId(namespace)!==objectId)return unavailable;
  try{
    const id=namespace.idFromName('historical-command-fences-v1');
    if(id.toString()!==objectId)return unavailable;
    const response=await namespace.get(id).fetch('https://historical-fence.internal/provision',{
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({epoch,decision:'INITIALIZE_NEW_EMPTY_REGISTRY'})
    });
    if(!response.ok)return unavailable;
    const r=await response.json();
    if(!exact(r,['schema','ok','epoch','provisioned'])||r.schema!==SCHEMA||r.ok!==true||r.epoch!==epoch||r.provisioned!==true)return unavailable;
    return await inspectHistoricalFenceAnchor(namespace,epoch);
  }catch{return unavailable;}
}

// Inspect an existing singleton anchor through the internal binding only.
// This does not provision, authorize claims or certify every stored record.
export async function inspectHistoricalFenceAnchor(namespace,epoch){
  const unavailable={ok:false,code:'HISTORICAL_REGISTRY_UNAVAILABLE'};
  if(!matches(EPOCH,epoch)||!namespace?.idFromName||!namespace?.get)return unavailable;
  try{
    const stub=namespace.get(namespace.idFromName('historical-command-fences-v1'));
    const response=await stub.fetch('https://historical-fence.internal/anchor',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({epoch})});
    if(!response.ok)return unavailable;
    const r=await response.json();
    if(!exact(r,['schema','ok','epoch','anchor_present'])||r.schema!==SCHEMA||r.ok!==true||r.epoch!==epoch||r.anchor_present!==true)return unavailable;
    return {ok:true,anchor_present:true};
  }catch{return unavailable;}
}

// Read through a singleton binding with an independently pinned epoch.
// Failure or ambiguity is never a negative (clear-to-claim) decision.
export async function readHistoricalFenceRegistry(namespace,epoch,commandId){
  const unavailable={ok:false,denied:true,code:'HISTORICAL_REGISTRY_UNAVAILABLE'};
  if(!matches(EPOCH,epoch)||!matches(UUID,commandId)||!namespace?.idFromName||!namespace?.get)return unavailable;
  try{
    const stub=namespace.get(namespace.idFromName('historical-command-fences-v1'));
    const response=await stub.fetch('https://historical-fence.internal/lookup',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({epoch,command_id:commandId})});
    if(!response.ok)return unavailable;
    const r=await response.json();
    if(!exact(r,['schema','ok','epoch','denied','record'])||r.schema!==SCHEMA||r.ok!==true||r.epoch!==epoch||typeof r.denied!=='boolean'||(r.denied?!validSaved(r.record,commandId):r.record!==null))return unavailable;
    return {ok:true,denied:r.denied,record:r.record};
  }catch{return unavailable;}
}

// A durable negative decision is installed before the D1 mirror. Never
// report success on a write acknowledgement without independent readback.
export async function recordHistoricalFenceRegistry(namespace,epoch,record){
  const unavailable={ok:false,denied:true,code:'HISTORICAL_REGISTRY_UNAVAILABLE'};
  if(!matches(EPOCH,epoch)||!valid(record)||!namespace?.idFromName||!namespace?.get)return unavailable;
  try{
    const stub=namespace.get(namespace.idFromName('historical-command-fences-v1'));
    const response=await stub.fetch('https://historical-fence.internal/record',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({epoch,decision:'NEVER_REPLAY_TERMINAL_COMMAND_ID',record})});
    if(response.status===409){
      const conflict=await response.json();
      return conflict?.schema===SCHEMA&&conflict.ok===false&&conflict.code==='HISTORICAL_REGISTRY_CONFLICT'
        ?{ok:false,denied:true,code:'HISTORICAL_REGISTRY_CONFLICT'}:unavailable;
    }
    if(!response.ok)return unavailable;
    const r=await response.json();
    if(!exact(r,['schema','ok','epoch','denied','record'])||r.schema!==SCHEMA||r.ok!==true||r.epoch!==epoch||r.denied!==true||!validSaved(r.record,record.command_id)||!same(r.record,record))return unavailable;
    const verified=await readHistoricalFenceRegistry(namespace,epoch,record.command_id);
    if(!verified.ok||!verified.denied||!same(verified.record,record)||verified.record.recorded_at!==r.record.recorded_at)return unavailable;
    return verified;
  }catch{return unavailable;}
}

// Migration mode is explicitly unconfigured. Once required, absent bindings,
// an invalid epoch or any unreadable decision are fail-closed. The required
// switch must be pinned in release configuration before any real fence.
export function historicalFenceRegistryRequired(env){
  return env?.COMPANION_HISTORICAL_FENCE_REQUIRED==='true'||env?.COMPANION_HISTORICAL_FENCE_REGISTRY!=null||env?.COMPANION_HISTORICAL_FENCE_EPOCH!=null;
}
export async function historicalFenceClaimGuard(env,id){
  if(!historicalFenceRegistryRequired(env))return {ok:true,configured:false};
  if(typeof id!=='string')return {ok:false,code:'HISTORICAL_REGISTRY_UNAVAILABLE'};
  const verdict=await readHistoricalFenceRegistry(env.COMPANION_HISTORICAL_FENCE_REGISTRY,env.COMPANION_HISTORICAL_FENCE_EPOCH,id.toLowerCase());
  if(!verdict.ok)return {ok:false,code:verdict.code};
  if(verdict.denied)return {ok:false,code:'HISTORICAL_COMMAND_NEVER_REPLAY'};
  return {ok:true,configured:true};
}
