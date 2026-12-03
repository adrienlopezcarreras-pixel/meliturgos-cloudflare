// Lab-only bridge to the existing rate table. Never calls a provider.
// Supplied token bounds are synthetic fixtures, not a proven real tokenizer
// or a verified provider-enforced ceiling.
import {DEFAULT_DAILY_NEURON_CAP,BACKGROUND_NEURON_SHARE,measureTextNeurons} from '../augmentio/neuron-budget.js';
const MODELS=new Set([
 '@cf/openai/gpt-oss-120b','@cf/openai/gpt-oss-20b',
 '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
 '@cf/qwen/qwen2.5-coder-32b-instruct',
 '@cf/meta/llama-3.1-8b-instruct-fast','@cf/meta/llama-3.1-8b-instruct-fp8',
 '@cf/zai-org/glm-4.7-flash','@cf/google/gemma-4-26b-a4b-it',
 '@cf/nvidia/nemotron-3-120b-a12b'
]);
const uint=n=>Number.isSafeInteger(n)&&n>=0;
const wait=code=>({kind:'WAIT',code});
function cost(model,bound){
 if(!MODELS.has(model)||bound?.schema!=='mel.max2.synthetic-token-bound/v1'
  ||!uint(bound.inputTokens)||bound.inputTokens===0||!uint(bound.outputTokens)||bound.outputTokens===0)return null;
 const measured=measureTextNeurons(model,{prompt_tokens:bound.inputTokens,completion_tokens:bound.outputTokens});
 if(measured===null)return null;
 const n=Math.ceil(measured);
 return uint(n)&&n>0?n:null;
}
// Derive cap from the same constants as deployed meter, never from an
// operation's requested cap. No bonus or paid fallback in MAX2 laboratory.
export function planMax2QuotaLab({lane,configuredCap,operation,remaining=[]}={}){
 if(!['background','owner'].includes(lane))return wait('LAB_LANE_UNKNOWN');
 const dayCap=configuredCap===undefined?DEFAULT_DAILY_NEURON_CAP:configuredCap;
 if(!uint(dayCap)||dayCap===0||dayCap>DEFAULT_DAILY_NEURON_CAP)return wait('LAB_CAP_INVALID');
 const cap=lane==='background'?Math.floor(dayCap*BACKGROUND_NEURON_SHARE):dayCap;
 if(!cap||!Array.isArray(remaining)||remaining.length>16)return wait('LAB_PLAN_INVALID');
 const estimate=cost(operation?.model,operation?.bound);
 if(estimate===null)return wait('LAB_TOKEN_BOUND_UNKNOWN');
 let reserve=0;
 for(const step of remaining){
  const n=cost(step?.model,step?.bound);
  if(n===null||!uint(reserve+n))return wait('LAB_TOKEN_BOUND_UNKNOWN');
  reserve+=n;
 }
 if(!uint(estimate+reserve)||estimate+reserve>cap)return wait('LAB_COMPLETION_COST_EXCEEDS_CAP');
 return {kind:'SYNTHETIC_QUOTA_PLAN',cap,estimate,reserve};
}
