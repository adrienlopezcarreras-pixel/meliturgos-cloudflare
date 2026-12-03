// Disposable SQL lab: account for a mocked Workers AI response using actual
// usage fields, never an estimated fallback. Does NOT dispatch any provider.
// A real trusted invocation boundary must replace this fixture input.
import {estimateNeurons} from '../augmentio/neuron-budget.js';
import {extractWorkersAIText} from '../augmentio/workers-ai-adapter.js';
import {deriveMax2SharedQuotaLabContext} from './max2-shared-quota-tick-lab.js';
import {transitionGlobalQuotaLab} from './max2-global-quota-lab.js';
const wait=code=>({kind:'WAIT',code});
const uint=n=>Number.isSafeInteger(n)&&n>=0;
async function hash(value){
 const b=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)));
 return Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
}
// Exact normalized request identity, including model and both synthetic bounds.
// Not a tokenizer or a provider-enforced limit.
export async function max2MeasuredFixtureRequestDigest(step,messages){
 if(!step?.bound||!['PLAN','IMPLEMENT'].includes(step.phase)||typeof step.model!=='string'||!uint(step.bound.inputTokens)||!step.bound.inputTokens||!uint(step.bound.outputTokens)||!step.bound.outputTokens||!Array.isArray(messages)||!messages.length||messages.length>64)return null;
 if(!messages.every(m=>m&&Object.keys(m).length===2&&['system','user','assistant'].includes(m.role)&&typeof m.content==='string'&&m.content.length<=65536))return null;
 const normalized=messages.map(m=>[m.role,m.content]);
 if(JSON.stringify(normalized).length>262144)return null;
 return hash(['max2-lab-measured-request-v1',step.phase,step.model,step.bound.inputTokens,step.bound.outputTokens,normalized]);
}
export async function reconcileMax2MeasuredFixtureLab(db,s,{cloudPlan,configuredCap,stepIndex,messages,fixture,now,observeOnly=false}={}){
 if(![0,1].includes(stepIndex)||!uint(now)||!db?.prepare)return wait('LAB_MEASURED_CONTEXT_INVALID');
 try{
  // Copy before asynchronous work: digest, cost and settlement use one input.
  const snapshot=structuredClone(s),plan=structuredClone(cloudPlan),input=structuredClone(messages),sample=structuredClone(fixture);
  const step=plan?.[stepIndex],requestDigest=await max2MeasuredFixtureRequestDigest(step,input);
  if(!requestDigest||requestDigest!==step.requestDigest||sample?.schema!=='mel.max2.mock-workers-result/v1'||sample.model!==step.model||sample.requestDigest!==requestDigest)return wait('LAB_MEASURED_REQUEST_MISMATCH');
  const result=sample.result;
  if(!result||typeof result!=='object'||Array.isArray(result)||result.local===true||result.provider==='local-pc'||String(result.model||'').startsWith('pc:')||(result.model!==undefined&&result.model!==step.model))return wait('LAB_MEASURED_PROVIDER_MISMATCH');
  const raw=JSON.stringify(result);
  if(typeof raw!=='string'||raw.length>262144)return wait('LAB_MEASURED_RESULT_INVALID');
  const u=result.usage;
  if(!uint(u?.prompt_tokens)||u.prompt_tokens===0||!uint(u?.completion_tokens)||!uint(u.prompt_tokens+u.completion_tokens)||(u.total_tokens!==undefined&&u.total_tokens!==u.prompt_tokens+u.completion_tokens))return wait('LAB_MEASURED_USAGE_UNKNOWN');
  // Force the canonical rate function to use reported counts. For a genuine
  // zero completion count its legacy fallback sees an empty response (0).
  const actual=Math.ceil(estimateNeurons(step.model,{}, {usage:{prompt_tokens:u.prompt_tokens,completion_tokens:u.completion_tokens},response:''}));
  if(!uint(actual)||actual===0)return wait('LAB_MEASURED_COST_UNKNOWN');
  const ctx=await deriveMax2SharedQuotaLabContext(snapshot,{plan,configuredCap});
  if(ctx.kind!=='SYNTHETIC_CONTEXT')return ctx;
  const req=ctx.requests[stepIndex];
  const row=await db.prepare('SELECT id,day,estimate,reserve,cap,status,mission_id,predecessor,actual,evidence FROM max2_lab_global_receipts WHERE id=?').bind(req.id).first();
  if(!row||row.day!==req.day||row.estimate!==req.estimate||row.reserve!==req.reserve||row.cap!==req.cap||row.mission_id!==req.missionId||row.predecessor!==req.predecessor)return wait('LAB_MEASURED_RECEIPT_MISMATCH');
  const text=extractWorkersAIText(result),withinBounds=u.prompt_tokens<=step.bound.inputTokens&&u.completion_tokens<=step.bound.outputTokens;
  const outputDigest=await hash(['max2-lab-measured-output-v1',raw]);
  const evidence=await hash(['max2-lab-measured-evidence-v1',req.id,req.missionId,requestDigest,step.model,u.prompt_tokens,u.completion_tokens,actual,outputDigest]);
  const payload={id:req.id,actualNeurons:actual,evidenceDigest:evidence,outputDigest,withinBounds,usableOutput:withinBounds&&typeof text==='string'&&text.trim().length>0};
  if(row.status==='SETTLED')return row.actual===actual&&row.evidence===evidence?{kind:'OBSERVED_SETTLED',...payload}:wait('LAB_MEASURED_RESULT_CONFLICT');
  if(row.status!=='STARTED')return wait('LAB_MEASURED_NOT_STARTED');
  if(observeOnly===true)return wait('LAB_MEASURED_NOT_SETTLED');
  // Account even if the answer is unusable or the bound was breached; never
  // hide consumption. No authorization required to settle already sent work.
  const x=await transitionGlobalQuotaLab(db,{id:req.id,day:req.day,now,type:'SETTLE',actual,evidence});
  return x.kind==='COMMITTED'?{kind:'MEASURED_FIXTURE_SETTLED',...payload}:x;
 }catch{return wait('LAB_MEASURED_RESULT_UNAVAILABLE');}
}
