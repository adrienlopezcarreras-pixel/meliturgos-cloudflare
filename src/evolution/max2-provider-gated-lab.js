// Disposable database lab. Stored canonical proof only; no environment fallback,
// provider calls, proof refresh, or authorization grant. Availability is not proven.
import {ZERO_COST_PROOF_STORE_KEY} from '../augmentio/zero-cost-proof-store.js';
import {workersAiRuntimeZeroCostProvenance} from '../augmentio/workers-ai-zero-cost-proof.js';
import {ZeroEuroGovernor} from '../augmentio/zero-euro-governor.js';
import {standardRegistry,topModelIds} from '../models/ModelRegistry.js';
import {tickMax2MissionGatedLab} from './max2-mission-gated-lab.js';
const wait=code=>({kind:'WAIT',code});
const uint=n=>Number.isSafeInteger(n)&&n>=0;
export async function observeMax2ProviderProofLab(db,cloudPlan){
 if(!db?.prepare||!Array.isArray(cloudPlan)||cloudPlan.length!==2)return wait('LAB_PROVIDER_CONTEXT_INVALID');
 try{
  const row=await db.prepare("SELECT last_seen,status,metadata_json,(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER)) AS now_ms FROM dev_bridge_state WHERE bridge_id=?").bind(ZERO_COST_PROOF_STORE_KEY).first();
  if(!row||row.status!=='VERIFIED'||!uint(row.last_seen)||!uint(row.now_ms)||typeof row.metadata_json!=='string'||row.metadata_json.length>32768)return wait('LAB_PROVIDER_PROOF_MISSING');
  const stored=JSON.parse(row.metadata_json),proof=stored?.workers_ai;
  const governor=new ZeroEuroGovernor();
  // Require authorization for the entire remaining synthetic plan. Default
  // top-model policy only; never inherit caller-supplied env or Node test proof.
  for(const step of cloudPlan){
   const model=standardRegistry.get(step?.model);
   if(!model||model.enabled!==true||model.health==='UNAVAILABLE'||model.provider!=='workers-ai'||model.model_id!==step.model||!model.capabilities.includes('CODE')||!topModelIds().includes(model.id))return wait('LAB_PROVIDER_MODEL_INELIGIBLE');
   const id='workers-ai:'+model.id;
   const costProvenance=workersAiRuntimeZeroCostProvenance({MEL_WORKERS_AI_ZERO_COST_PROOF_JSON:proof},{adapterId:id,modelId:model.model_id,now:row.now_ms});
   if(!governor.allows({id,providerId:model.provider,modelId:model.model_id,estimatedCost:model.cost,costProvenance}))return wait('LAB_PROVIDER_PROOF_DENIED');
  }
  const expiresAt=Date.parse(proof.expires_at);
  if(!uint(expiresAt)||expiresAt<=row.now_ms)return wait('LAB_PROVIDER_PROOF_DENIED');
  return {kind:'OBSERVED_PROVIDER_PROOF',fence:{lastSeen:row.last_seen,raw:row.metadata_json,expiresAt}};
 }catch{return wait('LAB_PROVIDER_PROOF_UNAVAILABLE');}
}
export async function tickMax2ProviderGatedLab(db,s,{cloudPlan,...opts}={}){
 // Isolate plan data across asynchronous reads. Existing checkpoint and
 // receipt identities verify the same plan, not a mutable caller reference.
 let plan;
 try{plan=structuredClone(cloudPlan);}catch{return wait('LAB_PROVIDER_CONTEXT_INVALID');}
 const x=await observeMax2ProviderProofLab(db,plan);
 if(x.kind!=='OBSERVED_PROVIDER_PROOF')return x;
 return tickMax2MissionGatedLab(db,{...s,cloudAuthorized:true},{...opts,cloudPlan:plan,providerProof:x.fence});
}
