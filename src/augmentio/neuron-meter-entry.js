// One admission entrypoint for HTTP and scheduled Workers AI consumers.
// The production default remains the historical meter. Explicit tracked
// mode accepts only the build identity injected by the release pipeline;
// configuration cannot select an arbitrary SHA or authorize shared execution.
import {withNeuronBudget} from './neuron-budget.js';
import { requiresLocalInference } from './inference-policy.js';
import {observeUntrackedMeterAdmission} from './neuron-cutover.js';
const isSha=value=>typeof value==='string'&&/^[a-f0-9]{40}$/.test(value);
function blockedBinding(env){
 const ai=env?.AI;
 if(!ai)return env;
 return {...env,AI:new Proxy(ai,{get(target,prop){
  if(prop==='run')return async()=>{throw Object.assign(Error('WORKERS_AI_METER_MODE_INVALID'),{code:'WORKERS_AI_METER_MODE_INVALID',status:429});};
  if(prop==='runMax2Tracked')return undefined;
  if(prop==='__melNeuronBudget'||prop==='__melTrackedCutover')return false;
  const value=Reflect.get(target,prop);
  return typeof value==='function'?value.bind(target):value;
 }})};
}
export function withRuntimeNeuronMeter(env,{background=false,buildSha=(typeof MEL_DEPLOYED_GIT_SHA==='string'?MEL_DEPLOYED_GIT_SHA:null),now=()=>Date.now(),localRun}={}){
 const mode=env?.MEL_NEURON_METER_MODE;
 const options={background,now,...(localRun===undefined?{}:{localRun})};
 if(requiresLocalInference(env))return withNeuronBudget(env,options);
 if(mode===undefined||mode==='LEGACY')return withNeuronBudget(env,{...options,untrackedAdmission:observeUntrackedMeterAdmission});
 if(mode!=='TRACKED_LEGACY'||!isSha(buildSha)||!env?.DB?.prepare||env?.AI?.__melNeuronBudget)return blockedBinding(env);
 return withNeuronBudget(env,{...options,trackedCutoverSha:buildSha});
}
