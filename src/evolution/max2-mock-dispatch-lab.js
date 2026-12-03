// Disposable SQL lab only. No runtime import, no real provider binding.
// START CAS grants the sole attempt; ambiguous calls never retry automatically.
import {tickMax2ProviderGatedLab} from './max2-provider-gated-lab.js';
import {deriveMax2SharedQuotaLabContext} from './max2-shared-quota-tick-lab.js';
import {max2MeasuredFixtureRequestDigest,reconcileMax2MeasuredFixtureLab} from './max2-measured-result-lab.js';
const wait=code=>({kind:'WAIT',code});
const key=id=>'max2-lab:mock-result:'+id;
const status='MAX2_LAB_MOCK_RESULT';
async function context(s,o){
 if(![0,1].includes(o.stepIndex)||!Number.isSafeInteger(o.now)||o.now<0)return null;
 const step=o.cloudPlan?.[o.stepIndex];
 const digest=await max2MeasuredFixtureRequestDigest(step,o.messages);
 if(!digest||digest!==step.requestDigest)return null;
 const ctx=await deriveMax2SharedQuotaLabContext(s,{plan:o.cloudPlan,configuredCap:o.configuredCap});
 if(ctx.kind!=='SYNTHETIC_CONTEXT')return null;
 return {req:ctx.requests[o.stepIndex],step,digest};
}
async function recover(db,s,o,c,observeOnly=false){
 const r=await db.prepare('SELECT status,metadata_json FROM dev_bridge_state WHERE bridge_id=?').bind(key(c.req.id)).first();
 if(!r)return null;
 if(r.status!==status||typeof r.metadata_json!=='string'||r.metadata_json.length>262144)return wait('LAB_DISPATCH_JOURNAL_INVALID');
 const j=JSON.parse(r.metadata_json);
 if(j?.schema!=='mel.max2.mock-journal/v1'||j.id!==c.req.id||j.missionId!==c.req.missionId||j.day!==c.req.day||j.fixture?.requestDigest!==c.digest)return wait('LAB_DISPATCH_JOURNAL_INVALID');
 const result=await reconcileMax2MeasuredFixtureLab(db,s,{...o,fixture:j.fixture,observeOnly});
 return observeOnly&&result.kind==='OBSERVED_SETTLED'?{...result,journalFence:{id:c.req.id,raw:r.metadata_json}}:result;
}
export async function recoverMax2MockDispatchLab(db,s,opts={}){
 try{
  const snapshot=structuredClone(s),o=structuredClone(opts),c=await context(snapshot,o);
  if(!c)return wait('LAB_DISPATCH_CONTEXT_INVALID');
  return await recover(db,snapshot,o,c)||wait('LAB_DISPATCH_RESULT_UNKNOWN');
 }catch{return wait('LAB_DISPATCH_RECOVERY_UNAVAILABLE');}
}
export async function tickMax2MockDispatchLab(db,s,{mockInvoke,...opts}={}){
 try{
  const snapshot=structuredClone(s),o=structuredClone(opts),c=await context(snapshot,o);
  if(!c)return wait('LAB_DISPATCH_CONTEXT_INVALID');
  // Passive recovery precedes authority checks; no new work is dispatched.
  const recovered=await recover(db,snapshot,o,c);
  if(recovered)return recovered;
  if(typeof mockInvoke!=='function')return wait('LAB_MOCK_BINDING_UNAVAILABLE');
  const messagesByStep=o.messagesByStep??(o.stepIndex===0?[o.messages,null]:null);
  if(!Array.isArray(messagesByStep)||messagesByStep.length!==2)return wait('LAB_MEASURED_PROOF_CONTEXT_INVALID');
  const a=await tickMax2ProviderGatedLab(db,snapshot,{...o,messagesByStep});
  if(a.kind!=='COMMITTED'||a.status!=='STARTED')return a;
  if(a.id!==c.req.id||a.missionId!==c.req.missionId)return wait('LAB_DISPATCH_RECEIPT_MISMATCH');
  // Only the winner of the irreversible START transition enters this block.
  // An exception, lost acknowledgement or crash leaves STARTED unresolved.
  let result;
  try{result=await mockInvoke(c.step.model,{messages:o.messages,max_tokens:c.step.bound.outputTokens});}
  catch{return wait('LAB_DISPATCH_OUTCOME_UNKNOWN');}
  const fixture={schema:'mel.max2.mock-workers-result/v1',model:c.step.model,requestDigest:c.digest,result};
  const raw=JSON.stringify({schema:'mel.max2.mock-journal/v1',id:c.req.id,missionId:c.req.missionId,day:c.req.day,fixture});
  if(typeof raw!=='string'||raw.length>262144)return wait('LAB_DISPATCH_JOURNAL_INVALID');
  const x=await db.prepare("INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM max2_lab_global_receipts WHERE id=? AND mission_id=? AND day=? AND status='STARTED') ON CONFLICT(bridge_id) DO NOTHING").bind(key(c.req.id),o.now,status,raw,c.req.id,c.req.missionId,c.req.day).run();
  if(x?.success!==true||x?.meta?.changes!==1)return wait('LAB_DISPATCH_JOURNAL_UNCONFIRMED');
  return await recover(db,snapshot,o,c)||wait('LAB_DISPATCH_RESULT_UNKNOWN');
 }catch{return wait('LAB_DISPATCH_UNCONFIRMED');}
}

 // Strictly passive evidence lookup: never settles a STARTED receipt.
export async function readMax2MockDispatchEvidenceLab(db,s,opts={}){
 try{
  const snapshot=structuredClone(s),o=structuredClone(opts),c=await context(snapshot,o);
  if(!c)return wait('LAB_DISPATCH_CONTEXT_INVALID');
  return await recover(db,snapshot,o,c,true)||wait('LAB_DISPATCH_RESULT_UNKNOWN');
 }catch{return wait('LAB_DISPATCH_RECOVERY_UNAVAILABLE');}
}
