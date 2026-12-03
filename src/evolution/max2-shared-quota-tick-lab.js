// Synthetic adapter only. No provider, job write, lease acquisition or
// permission grant. One durable quota transition per tick. The SQL meter
// rechecks the budget atomically; the authority snapshot is still a fixture.
import {planMax2QuotaLab} from './max2-neuron-contract-lab.js';
import {proposeFromObservedMax2State} from './max2-snapshot.js';
import {readGlobalQuotaLab,reserveGlobalQuotaLab,transitionGlobalQuotaLab} from './max2-global-quota-lab.js';
const wait=code=>({kind:'WAIT',code});
const dg=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
const uint=x=>Number.isSafeInteger(x)&&x>=0;
const dayOf=n=>uint(n)&&n<=8640000000000000?new Date(n).toISOString().slice(0,10):null;
const phases=['PLAN','IMPLEMENT'];
async function hash(x){
 const b=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(x)));
 return Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
}
const row=(db,id)=>db.prepare('SELECT id,day,estimate,reserve,cap,status,mission_id,predecessor,actual,evidence FROM max2_lab_global_receipts WHERE id=?').bind(id).first();
const same=(r,x)=>r&&r.id===x.id&&r.day===x.day&&r.estimate===x.estimate&&r.reserve===x.reserve&&r.cap===x.cap&&r.mission_id===x.missionId&&r.predecessor===x.predecessor;

// Single identity derivation for scheduling and proof verification. No I/O.
export async function deriveMax2SharedQuotaLabContext(s,{plan,configuredCap}={}){
 const j=s?.canonicalJob,day=dayOf(s?.now);
 if(!day||typeof j?.id!=='string'||!/^[A-Za-z0-9_.:-]{1,180}$/.test(j.id)||!uint(j.updated_at)||!j.updated_at||!sha(s.runningSha)
   ||!Array.isArray(plan)||plan.length!==2
   ||!plan.every((p,i)=>p?.phase===phases[i]&&dg(p.requestDigest))||plan[0].requestDigest===plan[1].requestDigest)return wait('LAB_PLAN_CONTEXT_INVALID');
 const costs=plan.map((operation,i)=>planMax2QuotaLab({lane:'background',configuredCap,operation,remaining:plan.slice(i+1)}));
 if(costs.some(c=>c.kind!=='SYNTHETIC_QUOTA_PLAN'))return wait('LAB_COST_UNKNOWN_OR_UNFUNDED');
 try{
  const missionId=await hash(['max2-lab-mission-v1',j.id,j.updated_at,s.runningSha,plan.map((p,i)=>[p.phase,p.requestDigest,p.model,p.bound.inputTokens,p.bound.outputTokens,costs[i].cap])]);
  const ids=await Promise.all(plan.map(p=>hash(['max2-lab-operation-v1',j.id,s.runningSha,p.phase,p.requestDigest])));
  const requests=plan.map((_,i)=>({id:ids[i],day,now:s.now,estimate:costs[i].estimate,reserve:costs[i].reserve,cap:costs[i].cap,missionId,predecessor:i?ids[i-1]:null}));
  return {kind:'SYNTHETIC_CONTEXT',missionId,requests};
 }catch{return wait('LAB_DIGEST_UNAVAILABLE');}
}

export async function tickMax2SharedQuotaLab(db,s,{plan,stepIndex,configuredCap,checkpointFence}={}){
 const op=s?.operation;
 if(!uint(stepIndex)||stepIndex>1||op?.phase!==phases[stepIndex]||op.requestDigest!==plan?.[stepIndex]?.requestDigest||op.execution!=='cloud')return wait('LAB_PLAN_CONTEXT_INVALID');
 const ctx=await deriveMax2SharedQuotaLabContext(s,{plan,configuredCap});
 if(ctx.kind!=='SYNTHETIC_CONTEXT')return ctx;
 const {missionId,requests}=ctx,request=i=>requests[i],ids=requests.map(r=>r.id),day=requests[0].day;
 try{
  const req=request(stepIndex),cur=await row(db,req.id);
  if(checkpointFence!==undefined&&(!checkpointFence||checkpointFence.id!==req.id||checkpointFence.missionId!==missionId||checkpointFence.day!==day))return wait('LAB_CHECKPOINT_FENCE_INVALID');
  if(cur!==null&&!same(cur,req))return wait('LAB_RECEIPT_CONTEXT_CHANGED');
  let previous=null;
  if(stepIndex>0){
   previous=await row(db,ids[stepIndex-1]);
   if(!same(previous,request(stepIndex-1))||previous.status!=='SETTLED'||!uint(previous.actual)||!dg(previous.evidence))return wait('LAB_PREDECESSOR_NOT_SETTLED');
  }
  if(cur?.status==='STARTED')return {kind:'WAIT',code:'LAB_AWAITING_SYNTHETIC_RESULT',id:req.id};
  if(cur?.status==='SETTLED')return uint(cur.actual)&&dg(cur.evidence)?{kind:'OBSERVED_SETTLED',id:req.id,actualNeurons:cur.actual,evidenceDigest:cur.evidence}:wait('LAB_RECEIPT_INVALID');
  if(cur&&cur.status!=='RESERVED')return wait('LAB_RECEIPT_NOT_ACTIONABLE');
  const q=await readGlobalQuotaLab(db,{day,cap:req.cap});
  if(q.kind!=='OBSERVED')return wait('LAB_QUOTA_UNKNOWN');
  // Count every other consumer and margin; credit only this receipt's
  // already held resources or its exact settled predecessor's margin.
  const credit=cur?req.estimate+req.reserve:previous?previous.reserve:0;
  const charged=q.actualNeurons+q.heldNeurons+q.completionMargin-credit;
  if(!Number.isFinite(charged)||charged<0)return wait('LAB_QUOTA_INCONSISTENT');
  const proposal=proposeFromObservedMax2State({...s,backgroundCap:req.cap,budget:{day,cap:req.cap,neurons:charged},
   operation:{...op,stepEstimate:req.estimate,completionReserve:req.reserve}});
  if(proposal.kind!=='PROPOSE_CLOUD_STEP')return wait(proposal.reason||'LAB_CLOUD_NOT_PROPOSED');
  const result=cur?await transitionGlobalQuotaLab(db,{id:req.id,day,now:s.now,type:'START',checkpointFence}):await reserveGlobalQuotaLab(db,{...req,checkpointFence});
  // COMMITTED STARTED is only a synthetic receipt, never an actual send.
  return result.kind==='COMMITTED'?{...result,id:req.id,missionId}:result;
 }catch{return wait('LAB_STORAGE_OR_DIGEST_UNAVAILABLE');}
}
