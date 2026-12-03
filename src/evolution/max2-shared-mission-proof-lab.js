// Read-only synthetic proof projection over the same shared SQL receipts
// used by the scheduler. No secondary ledger, writes, or production verdict.
import {deriveMax2SharedQuotaLabContext} from './max2-shared-quota-tick-lab.js';
import {verifyMax2SyntheticProofPrefix} from './max2-mission-projection-lab.js';
const wait=code=>({kind:'WAIT',code});
const uint=n=>Number.isSafeInteger(n)&&n>=0;
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
export async function readMax2SharedMissionProofLab(db,s,{plan,proofs,cloudPlan,configuredCap}={}){
 if(!db?.prepare||plan?.jobId!==s?.canonicalJob?.id||plan?.jobRevision!==s?.canonicalJob?.updated_at||plan?.authorizedSha!==s?.runningSha
   ||!Array.isArray(plan?.steps)||plan.steps.length!==4)return wait('MISSION_CONTEXT_INVALID');
 const ctx=await deriveMax2SharedQuotaLabContext(s,{plan:cloudPlan,configuredCap});
 if(ctx.kind!=='SYNTHETIC_CONTEXT')return ctx;
 const reqs=ctx.requests;
 if(reqs.some((r,i)=>plan.steps[i+1]?.phase!==cloudPlan[i].phase||plan.steps[i+1]?.requestDigest!==cloudPlan[i].requestDigest||plan.steps[i+1]?.estimate!==r.estimate))return wait('MISSION_COST_OR_REQUEST_CHANGED');
 try{
  const a=await db.prepare(`SELECT r.id,r.day,r.estimate,r.reserve,r.cap,r.status,r.mission_id,r.predecessor,r.actual,r.evidence,
    EXISTS(SELECT 1 FROM max2_lab_chain_cancellations c WHERE c.mission_id=r.mission_id) AS cancelled
    FROM max2_lab_global_receipts r WHERE r.id IN (?,?)`).bind(...reqs.map(r=>r.id)).all();
  if(!Array.isArray(a?.results)||a.results.length>2)return wait('SHARED_RECEIPTS_UNAVAILABLE');
  const matched=new Map();
  for(const row of a.results){
   const i=reqs.findIndex(r=>r.id===row.id),r=reqs[i],step=plan.steps[i+1];
   if(!r||matched.has(step.phase)||row.day!==r.day||row.estimate!==r.estimate||row.reserve!==r.reserve||row.cap!==r.cap
     ||row.mission_id!==r.missionId||row.predecessor!==r.predecessor||row.cancelled!==0)return wait('SHARED_RECEIPT_CONTEXT_CHANGED');
   if(row.status==='SETTLED'&&(!uint(row.actual)||!digest(row.evidence)))return wait('SHARED_RECEIPT_INVALID');
   matched.set(step.phase,{jobId:plan.jobId,jobRevision:plan.jobRevision,authorizedSha:plan.authorizedSha,phase:step.phase,requestDigest:step.requestDigest,
    estimate:row.estimate,completionReserve:row.reserve,status:row.status,actualCost:row.actual,evidenceDigest:row.evidence});
  }
  const v=verifyMax2SyntheticProofPrefix(plan,proofs,step=>matched.get(step.phase));
  if(v.kind!=='VERIFIED_PREFIX')return v;
  if(proofs.length===4)return {kind:'SYNTHETIC_MISSION_QUALIFIED',jobId:plan.jobId,candidateSha:v.candidateSha,actualNeurons:v.spent,proofCount:4};
  return {kind:'VERIFIED_PREFIX',proofCount:proofs.length,nextPhase:plan.steps[proofs.length].phase,inputDigest:v.previous,actualNeurons:v.spent};
 }catch{return wait('SHARED_RECEIPTS_UNAVAILABLE');}
}
