import { pathToFileURL } from 'node:url';
const BASE='https://meliturgos.adrien-lopezcarreras.workers.dev';
const SHA=/^[a-f0-9]{40}$/;
const HEX64=/^[a-f0-9]{64}$/;
const HEX32=/^[a-f0-9]{32}$/;
const fail=code=>({ok:false,code});
const exact=(v,e)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&
 Object.keys(v).length===Object.keys(e).length&&Object.entries(e).every(([k,x])=>Object.hasOwn(v,k)&&v[k]===x);
// Acceptance only. No provisioning, activation, replay or reconciliation.
export async function proveProductionAnchor({sha,objectId,epoch,ownerPassword,fetchImpl=fetch}={}){
 if(typeof sha!=='string'||!SHA.test(sha)||typeof objectId!=='string'||!HEX64.test(objectId)||
    typeof epoch!=='string'||!HEX32.test(epoch))return fail('PRODUCTION_ANCHOR_EXACT_PINS_REQUIRED');
 if(typeof ownerPassword!=='string'||!ownerPassword||/[\r\n]/.test(ownerPassword))
   return fail('PRODUCTION_ANCHOR_AUTH_REQUIRED');
 const expected={ok:true,schema:'via.companion.historical-active-proof.v1',object_id:objectId,epoch,
   anchor_verified:true,runtime_binding_required:true,read_only:true,server_replay_fence_installed:false,
   native_quiescence_proven:false,native_replay_fence_installed:false,persistent_effects_reviewed:false,
   reconciliation_authorized:false};
 async function get(path,noStore=false){
   const res=await fetchImpl(BASE+path,{method:'GET',headers:{authorization:'Bearer '+ownerPassword},
     cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000)});
   if(!res.ok)throw Error('HTTP');
   if(noStore&&!/(?:^|,)\s*no-store\s*(?:,|$)/i.test(res.headers.get('cache-control')||''))throw Error('CACHE');
   return res.json();
 }
 async function exactSha(){
   const v=await get('/api/gen2/shardvault/code-source/expectation');
   return v?.ok===true&&v.status==='EXACT_DEPLOYMENT_EXPECTATION'&&v.deployed_sha===sha;
 }
 try{
   if(!await exactSha())return fail('PRODUCTION_ANCHOR_SHA_MISMATCH');
   const v=await get('/api/computer/v1/historical-registry-active-proof?expected_object_id='+objectId+'&expected_epoch='+epoch,true);
   if(!exact(v,expected))return fail('PRODUCTION_ANCHOR_PROOF_INVALID');
   if(!await exactSha())return fail('PRODUCTION_ANCHOR_SHA_CHANGED');
   return {...expected,deployed_sha:sha};
 }catch{return fail('PRODUCTION_ANCHOR_UNAVAILABLE');}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const report=await proveProductionAnchor({sha:process.env.MEL_PRODUCTION_EXPECTED_SHA,
  objectId:process.env.MEL_PRODUCTION_HISTORICAL_OBJECT,epoch:process.env.MEL_PRODUCTION_HISTORICAL_EPOCH,
  ownerPassword:process.env.MELITURGOS_PASSWORD});
 delete process.env.MELITURGOS_PASSWORD;
 console.log('PRODUCTION_HISTORICAL_ANCHOR='+JSON.stringify(report));
 if(!report.ok)process.exitCode=1;
}
