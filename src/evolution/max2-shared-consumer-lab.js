// Shared-counter integration experiment. Isolated SQL database only.
// A bounded non-MAX consumer (owner chat/background) competes with MAX
// through the same admission, outstanding holds and settlement triggers.
// No actual binding, bonus, schema auto-install or production authorization.
import {planMax2QuotaLab} from './max2-neuron-contract-lab.js';
import {reserveGlobalQuotaLab,transitionGlobalQuotaLab} from './max2-global-quota-lab.js';
import {measureTextNeurons} from '../augmentio/neuron-budget.js';
const wait=code=>({kind:'WAIT',code});
const dg=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
async function hash(x){
 const b=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(x)));
 return Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
}
export async function planMax2SharedConsumerLab({lane,configuredCap,operation,now,requestId}={}){
 if(!dg(requestId)||!Number.isSafeInteger(now)||now<0||now>8640000000000000)return wait('LAB_CONSUMER_CONTEXT_INVALID');
 const p=planMax2QuotaLab({lane,configuredCap,operation});
 if(p.kind!=='SYNTHETIC_QUOTA_PLAN')return p;
 try{
  const id=await hash(['max2-lab-shared-consumer-v1',requestId]);
  const consumerContext=await hash(['max2-lab-shared-consumer-context-v1',lane,requestId,operation.model,operation.bound.inputTokens,operation.bound.outputTokens,p.cap]);
  return {kind:'SYNTHETIC_CONSUMER_REQUEST',id,consumerContext,day:new Date(now).toISOString().slice(0,10),now,cap:p.cap,estimate:p.estimate,reserve:0};
 }catch{return wait('LAB_CONSUMER_DIGEST_UNAVAILABLE');}
}
export async function tickMax2SharedConsumerLab(db,options={}){
 try{
  const o=structuredClone(options),req=await planMax2SharedConsumerLab(o);
  if(req.kind!=='SYNTHETIC_CONSUMER_REQUEST')return req;
  const row=await db.prepare('SELECT day,estimate,reserve,cap,status,mission_id,predecessor,consumer_context FROM max2_lab_global_receipts WHERE id=?').bind(req.id).first();
  if(row&&(row.day!==req.day||row.estimate!==req.estimate||row.reserve!==0||row.cap!==req.cap||row.mission_id!==null||row.predecessor!==null||row.consumer_context!==req.consumerContext))return wait('LAB_CONSUMER_RECEIPT_MISMATCH');
  if(row&&row.status!=='RESERVED')return wait('LAB_CONSUMER_ALREADY_HANDLED');
  const x=row?await transitionGlobalQuotaLab(db,{id:req.id,day:req.day,now:req.now,type:'START'}):await reserveGlobalQuotaLab(db,req);
  return x.kind==='COMMITTED'?{...x,id:req.id}:x;
 }catch{return wait('LAB_CONSUMER_STORAGE_UNAVAILABLE');}
}
export async function settleMax2SharedConsumerLab(db,options={},fixture={},now){
 try{
  const o=structuredClone(options),f=structuredClone(fixture),req=await planMax2SharedConsumerLab(o);
  if(req.kind!=='SYNTHETIC_CONSUMER_REQUEST')return req;
  if(f.schema!=='mel.max2.mock-shared-consumer-result/v1'||f.requestId!==o.requestId||f.model!==o.operation.model)return wait('LAB_CONSUMER_RESULT_MISMATCH');
  const measured=measureTextNeurons(f.model,f.usage);
  if(measured===null)return wait('LAB_CONSUMER_USAGE_UNKNOWN');
  const actual=Math.ceil(measured),evidence=await hash(['max2-lab-consumer-evidence-v1',req.id,req.consumerContext,f.usage.prompt_tokens,f.usage.completion_tokens,actual]);
  const r=await db.prepare('SELECT day,estimate,reserve,cap,status,mission_id,predecessor,consumer_context,actual,evidence FROM max2_lab_global_receipts WHERE id=?').bind(req.id).first();
  if(!r||r.day!==req.day||r.estimate!==req.estimate||r.reserve!==0||r.cap!==req.cap||r.mission_id!==null||r.predecessor!==null||r.consumer_context!==req.consumerContext)return wait('LAB_CONSUMER_RECEIPT_MISMATCH');
  if(r.status==='SETTLED')return r.actual===actual&&r.evidence===evidence?{kind:'OBSERVED_SETTLED',actualNeurons:actual}:wait('LAB_CONSUMER_RESULT_CONFLICT');
  if(r.status!=='STARTED')return wait('LAB_CONSUMER_NOT_STARTED');
  const x=await transitionGlobalQuotaLab(db,{id:req.id,day:req.day,now,type:'SETTLE',actual,evidence});
  return x.kind==='COMMITTED'?{...x,actualNeurons:actual}:x;
 }catch{return wait('LAB_CONSUMER_STORAGE_UNAVAILABLE');}
}
