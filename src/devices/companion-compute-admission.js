// Admission policy for OPTIONAL Companion compute. No execution or GPU access here.
// A client must opt in locally; a remote caller cannot elevate resources.
export const COMPANION_COMPUTE_PROFILES=Object.freeze({
 off:Object.freeze({cpu_percent:0,ram_mb:0,gpu_percent:0,max_jobs:0}),
 light:Object.freeze({cpu_percent:15,ram_mb:1024,gpu_percent:20,max_jobs:1}),
 balanced:Object.freeze({cpu_percent:35,ram_mb:3072,gpu_percent:40,max_jobs:1}),
 performance:Object.freeze({cpu_percent:60,ram_mb:6144,gpu_percent:65,max_jobs:2})
});
const PROFILE_ORDER=['light','balanced','performance'];

// Require both the engine version and its explicit advertised CPU guard.
export function supportsMax2ObservedCpuGuard(metadata){
 const match=typeof metadata?.engine_version==='string'&&/^(\d+)\.(\d+)\.(\d+)$/.exec(metadata.engine_version);
 if(!match||!['v1','v2','v3'].includes(metadata.max2_observed_cpu_guard_contract))return false;
 const [major,minor,patch]=match.slice(1).map(Number);
 if(![major,minor,patch].every(Number.isSafeInteger))return false;
 const minimum={v1:45,v2:46,v3:50}[metadata.max2_observed_cpu_guard_contract];
 return major>1||(major===1&&(minor>5||(minor===5&&patch>=minimum)));
}

// A receipt is historical. Its plan digest binds the exact choice at dispatch.
// Current authority also requires the same live owner setting and engine contract.
export const isMax2Profile=profile=>PROFILE_ORDER.includes(profile);
export function supportsMax2OwnerProfiles(metadata){
 return metadata?.max2_observed_cpu_guard_contract==='v3'&&supportsMax2ObservedCpuGuard(metadata);
}
export function matchesMax2Profile(metadata,required){
 return isMax2Profile(required)&&metadata?.local_compute_profile===required&&
  (required==='light'||supportsMax2OwnerProfiles(metadata));
}
export function pinnedMax2Compute(metadata,payload){
 return payload?.local_only===true&&typeof payload.model_digest==='string'&&
  /^[a-f0-9]{64}$/.test(payload.model_digest)&&matchesMax2Profile(metadata,payload.required_compute_profile)&&
  metadata.local_only_model_digest_contract==='v1'&&metadata.local_only_ollama_contract==='v1';
}
export const max2CpuThreshold=metadata=>supportsMax2OwnerProfiles(metadata)?80:70;

function profileFits(profile,freeRamMb){
 const limits=COMPANION_COMPUTE_PROFILES[profile];
 return !!limits&&Number.isFinite(freeRamMb)&&freeRamMb>=limits.ram_mb+1024;
}

// The saved profile is a ceiling. A machine with less free memory uses the
// strongest profile that fits, instead of refusing the fallback outright.
function strongestFittingProfile(requested,freeRamMb){
 const start=PROFILE_ORDER.indexOf(requested);
 if(start<0)return null;
 for(let i=start;i>=0;i-=1){
  if(profileFits(PROFILE_ORDER[i],freeRamMb))return PROFILE_ORDER[i];
 }
 return null;
}

export function evaluateOptionalCompute({enabled=false,profile='off',online=false,halted=false,
  onBattery=false,userBusy=false,freeRamMb=0,gpuAvailable=false,activeJobs=0}={}){
 const limits=COMPANION_COMPUTE_PROFILES[profile];
 if(enabled!==true)return {allowed:false,reason:'LOCAL_COMPUTE_DISABLED'};
 if(!limits||profile==='off')return {allowed:false,reason:'COMPUTE_PROFILE_DISABLED'};
 if(!online||halted)return {allowed:false,reason:'COMPANION_UNAVAILABLE'};
 if(onBattery||userBusy)return {allowed:false,reason:'PC_PRIORITY'};
 if(!Number.isFinite(freeRamMb)||freeRamMb<limits.ram_mb+1024)return {allowed:false,reason:'INSUFFICIENT_FREE_RAM'};
 if(!Number.isSafeInteger(activeJobs)||activeJobs<0||activeJobs>=limits.max_jobs)return {allowed:false,reason:'COMPUTE_BUSY'};
 return {allowed:true,reason:'ADMITTED',limits:{...limits,gpu_percent:gpuAvailable===true?limits.gpu_percent:0}};
}

/**
 * Only real and fresh local Windows measurements may authorize useful compute.
 * Missing telemetry must never be interpreted as an idle machine.
 */
export function evaluateMeasuredOptionalCompute({telemetry,now=Date.now(),max2Device=null,...request}={}){
 if(!telemetry||typeof telemetry!=='object'||!Number.isFinite(now))
  return {allowed:false,reason:'COMPUTE_TELEMETRY_MISSING'};
 const {observed_at,cpu_percent,free_ram_mb,on_battery,user_busy,gpu_available,active_jobs}=telemetry;
 if(!Number.isFinite(observed_at)||observed_at>now||now-observed_at>10000)
  return {allowed:false,reason:'COMPUTE_TELEMETRY_STALE'};
 if(!Number.isFinite(cpu_percent)||cpu_percent<0||cpu_percent>100||
    typeof on_battery!=='boolean'||typeof user_busy!=='boolean'||
    typeof gpu_available!=='boolean')
  return {allowed:false,reason:'COMPUTE_TELEMETRY_INVALID'};
 if(cpu_percent>=max2CpuThreshold(max2Device))return {allowed:false,reason:'PC_CPU_BUSY'};
 // Recent keyboard use is not a load. CPU, battery and free memory remain
 // the refusals. Otherwise the fallback can never answer while the owner
 // is the one asking.
 const requested=['light','balanced','performance'].includes(request.profile)?request.profile:null;
 let profile=request.profile;
 if(requested){
  // A signed MAX2 command must use the exact profile the engine will run.
  // Never authorize it with the RAM allowance of a smaller profile.
  profile=strongestFittingProfile(requested,free_ram_mb);
  if(supportsMax2OwnerProfiles(max2Device)&&profile!==requested)profile=null;
  if(!profile)return {allowed:false,reason:'INSUFFICIENT_FREE_RAM',profile:requested,effective_profile:null};
 }
 const decision=evaluateOptionalCompute({...request,profile,onBattery:on_battery,userBusy:false,
   freeRamMb:free_ram_mb,gpuAvailable:gpu_available,activeJobs:active_jobs});
 return {...decision,profile:requested||request.profile||'off',effective_profile:decision.allowed?profile:null};
}

/**
 * Companion has TWO authenticated heartbeat senders. The native Windows
 * supervisor (version field) owns resource samples; PowerShell (engine_version)
 * reports engine health but has no resource probe. Missing PowerShell telemetry
 * must not destroy a valid native CPU/RAM sample, while native failures,
 * explicit invalid telemetry or revoked opt-in must always fail closed.
 */
export function shouldInvalidateOptionalComputeTelemetryOnHeartbeat({
 enabled=false,body={}
}={}){
 if(enabled!==true)return true;
 if(!body||typeof body!=='object')return true;
 return Object.prototype.hasOwnProperty.call(body,'version')
   || Object.prototype.hasOwnProperty.call(body,'local_compute_telemetry');
}

/**
 * Re-check live consent, telemetry and deadline when Windows CLAIMS a queued
 * Ollama action, not only when the server first puts it in the queue.
 * Other command types keep their existing security policies unchanged.
 */
export function evaluateQueuedOptionalComputeClaim({plan,device,now=Date.now()}={}){
 const steps=Array.isArray(plan?.steps)?plan.steps:[];
 const hasAiInvoke=steps.some(step=>step?.action==='sovereignty.ai.invoke');
 if(!hasAiInvoke)return {ok:true,reason:'NOT_OPTIONAL_AI'};
 if(plan?.schema!=='mel.sovereignty.local-command/v1'||steps.length!==1)
   return {ok:false,code:'LOCAL_AI_PLAN_INVALID'};
 const deadline=steps[0]?.payload?.owner_inference_deadline_ms;
 if(typeof deadline!=='number'||!Number.isSafeInteger(deadline)||
   deadline<=now||deadline>now+120000)
   return {ok:false,code:'LOCAL_AI_REQUEST_EXPIRED'};
 if(!device||Number(device.halted)===1)
   return {ok:false,code:'LOCAL_AI_OWNER_HALT'};
 let metadata={};
 try{metadata=typeof device.metadata==='string'?JSON.parse(device.metadata):device.metadata||{}}catch{}
 const engineHeartbeat=Number(metadata.engine_heartbeat_at);
 if(!Number.isFinite(engineHeartbeat)||engineHeartbeat>now||now-engineHeartbeat>=35000)
   return {ok:false,code:'LOCAL_AI_ENGINE_OFFLINE'};
 if(steps[0]?.payload?.local_only===true&&metadata.local_only_ollama_contract!=='v1')
   return {ok:false,code:'LOCAL_AI_STRICT_ENGINE_REQUIRED'};
 const pinnedDigest=steps[0]?.payload?.model_digest;
 if(pinnedDigest!==undefined&&(steps[0]?.payload?.local_only!==true||
   typeof pinnedDigest!=='string'||!/^[a-f0-9]{64}$/.test(pinnedDigest)||
   metadata.local_only_model_digest_contract!=='v1'))
   return {ok:false,code:'LOCAL_AI_MODEL_DIGEST_CONTRACT_REQUIRED'};
 const requiredProfile=steps[0]?.payload?.required_compute_profile;
 const pinned=pinnedMax2Compute(metadata,steps[0]?.payload);
 if(requiredProfile!==undefined&&!supportsMax2ObservedCpuGuard(metadata))
  return {ok:false,code:'LOCAL_AI_CPU_GUARD_ENGINE_REQUIRED'};
 if(requiredProfile!==undefined&&(
   !matchesMax2Profile(metadata,requiredProfile)||(requiredProfile!=='light'&&!pinned)||
   !Number.isFinite(metadata.local_compute_telemetry?.cpu_percent)||
   (metadata.max2_observed_cpu_guard_contract==='v1'&&metadata.local_compute_telemetry.cpu_percent>=15)||
   metadata.local_compute_telemetry.active_jobs!==0))
  return {ok:false,code:'LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE'};
 const admission=evaluateMeasuredOptionalCompute({
   max2Device:pinned?metadata:null,enabled:metadata.local_compute_enabled===true,
   profile:metadata.local_compute_profile||'off',online:true,
   halted:false,now,telemetry:metadata.local_compute_telemetry
 });
 return admission.allowed===true
   ?{ok:true,reason:'LOCAL_AI_ADMITTED'}
   :{ok:false,code:'LOCAL_AI_'+admission.reason};
}

// A temporary CPU/RAM/heartbeat fluctuation is not proof that an already
// authorized, unclaimed local-model command has failed. Keep its exact PENDING
// row for a later native poll, bounded by its original signed deadline.
// This must never defer STOP, local compute opt-out, invalid signatures,
// mismatched models, authority, permission or expired commands.
const transientPinnedClaimCodes=new Set([
 'LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE',
 'LOCAL_AI_COMPUTE_TELEMETRY_STALE','LOCAL_AI_COMPUTE_TELEMETRY_MISSING',
 'LOCAL_AI_COMPUTE_TELEMETRY_INVALID','LOCAL_AI_COMPUTE_BUSY',
 'LOCAL_AI_PC_CPU_BUSY','LOCAL_AI_PC_PRIORITY',
 'LOCAL_AI_INSUFFICIENT_FREE_RAM','LOCAL_AI_ENGINE_OFFLINE',
 'MAX2_LOCAL_TEACHER_COMPUTE_WAIT','MAX2_LOCAL_COMMAND_COMPUTE_WAIT'
]);
export function isTransientPinnedLocalAiClaimDelay({plan,device,code,now=Date.now()}={}){
 const steps=plan?.steps,p=steps?.[0]?.payload;
 if(!transientPinnedClaimCodes.has(code)||plan?.schema!=='mel.sovereignty.local-command/v1'||
    plan.internal_executor!==true||plan.owner_authorized!==true||
    !Array.isArray(steps)||steps.length!==1||steps[0].action!=='sovereignty.ai.invoke'||
    p?.local_only!==true||typeof p.model_digest!=='string'||
    !/^[a-f0-9]{64}$/.test(p.model_digest)||!isMax2Profile(p.required_compute_profile)||
    !Number.isSafeInteger(now)||!Number.isSafeInteger(p.owner_inference_deadline_ms)||
    p.owner_inference_deadline_ms<=now||p.owner_inference_deadline_ms>now+120000||
    Number(device?.halted)!==0)return false;
 let metadata;try{
  metadata=typeof device.metadata==='string'?JSON.parse(device.metadata):device.metadata;
 }catch{return false;}
 return metadata?.local_compute_enabled===true&&metadata.remote_access_enabled===true&&
  matchesMax2Profile(metadata,p.required_compute_profile)&&metadata.local_only_ollama_contract==='v1'&&
  metadata.local_only_model_digest_contract==='v1'&&supportsMax2ObservedCpuGuard(metadata);
}

/**
 * Successful Ollama reports must arrive before the deadline stamped by MEL.
 * This avoids claiming a response was usable after the native chat request
 * had already timed out and taken its independent fallback.
 */
export function evaluateOptionalAiResultDeadline({plan,now=Date.now()}={}){
 const steps=Array.isArray(plan?.steps)?plan.steps:[];
 if(!steps.some(step=>step?.action==='sovereignty.ai.invoke'))
  return {ok:true,reason:'NOT_OPTIONAL_AI'};
 if(plan?.schema!=='mel.sovereignty.local-command/v1'||steps.length!==1)
  return {ok:false,code:'LOCAL_AI_RESULT_PLAN_INVALID'};
 const deadline=steps[0]?.payload?.owner_inference_deadline_ms;
 if(!Number.isSafeInteger(deadline)||deadline<=now||deadline>now+120000)
  return {ok:false,code:'LOCAL_AI_RESULT_EXPIRED'};
 return {ok:true,reason:'LOCAL_AI_RESULT_ON_TIME'};
}

/**
 * Owner-facing, read-only truth about OPTIONAL PC compute readiness.
 * Neither presence of a GPU toggle nor an online shell is a test of actual
 * inference; this reports the narrow pre-admission decision and its cause.
 */
export function getOwnerCompanionComputeReadiness(device,{now=Date.now(),max2=false}={}){
 const m=device?.metadata&&typeof device.metadata==='object'?device.metadata:{};
 const lastSeen=Number(device?.last_seen_at);
 const engineSeen=Number(m.engine_heartbeat_at);
 const nativeOnline=Number.isFinite(lastSeen)&&lastSeen>0&&lastSeen<=now&&now-lastSeen<35000;
 const engineOnline=Number.isFinite(engineSeen)&&engineSeen>0&&engineSeen<=now&&now-engineSeen<35000;
 const decision=evaluateMeasuredOptionalCompute({
   max2Device:max2?m:null,enabled:m.local_compute_enabled===true,
   profile:m.local_compute_profile||'off',
   online:nativeOnline&&engineOnline,
   halted:device?.halted===true||Number(device?.halted)===1,
   telemetry:m.local_compute_telemetry,
   now
 });
 const telemetry=m.local_compute_telemetry&&typeof m.local_compute_telemetry==='object'?m.local_compute_telemetry:null;
 const observedAt=Number(telemetry?.observed_at);
 const freeRamRaw=telemetry?.free_ram_mb;
 const freeRamMb=Number.isFinite(freeRamRaw)&&freeRamRaw>=0
   ?Math.floor(freeRamRaw):null;
 const cpuRaw=telemetry?.cpu_percent;
 const cpuPercent=Number.isFinite(cpuRaw)&&cpuRaw>=0&&cpuRaw<=100
   ?Math.round(cpuRaw*10)/10:null;
 const requestedProfile=['light','balanced','performance'].includes(m.local_compute_profile)?m.local_compute_profile:'off';
 const profileLimits=COMPANION_COMPUTE_PROFILES[requestedProfile];
 const requiredRamMb=profileLimits?profileLimits.ram_mb+1024:null;
 const resource_detail=decision.reason==='INSUFFICIENT_FREE_RAM'&&freeRamMb!==null&&
   Number.isSafeInteger(freeRamMb)&&Number.isSafeInteger(requiredRamMb)
   ?{free_ram_mb:freeRamMb,required_ram_mb:requiredRamMb}
   :decision.reason==='PC_CPU_BUSY'&&cpuPercent!==null
     ?{cpu_percent:cpuPercent,threshold_percent:max2CpuThreshold(max2?m:null)}:null;
 return{
   allowed:decision.allowed===true,
   reason:decision.reason,
   profile:requestedProfile,
   effective_profile:decision.effective_profile||null,
   gpu_consent:m.local_compute_enabled===true&&m.local_compute_gpu_enabled===true,
   gpu_compute_proven:false, // Actual Ollama VRAM evidence is per completed request.
   telemetry_at:Number.isFinite(observedAt)&&observedAt>0?observedAt:null,
   resource_detail
 };
}

/**
 * The local engine's ok:true alone does not prove it generated an answer.
 * For owner-approved Ollama only, require one result for the one authorized
 * step, with usable bounded text and a matching action. Other PC workflows
 * retain their existing proof policies.
 */
export function evaluateOptionalAiResultProof({plan,result}={}){
 const steps=Array.isArray(plan?.steps)?plan.steps:[];
 if(!steps.some(s=>s?.action==='sovereignty.ai.invoke'))
  return {ok:true,reason:'NOT_OPTIONAL_AI'};
 if(plan?.schema!=='mel.sovereignty.local-command/v1'||steps.length!==1)
  return {ok:false,code:'LOCAL_AI_RESULT_PLAN_INVALID'};
 const outputs=result?.outputs;
 if(!Array.isArray(outputs)||outputs.length!==1)
  return {ok:false,code:'LOCAL_AI_RESULT_OUTPUTS_INVALID'};
 const output=outputs[0];
 if(!output||output.action!=='sovereignty.ai.invoke'||
    output.backend!=='ollama-localhost'||
    typeof output.text!=='string'||!output.text.trim()||
    output.text.length>32000||
    typeof output.model!=='string'||!output.model.trim()||
    output.model.length>240)
  return {ok:false,code:'LOCAL_AI_RESULT_PROOF_INVALID'};
 if(steps[0]?.payload?.local_only===true&&
    (output.ollama_cloud_disabled!==true||output.network_scope!=='localhost-only'||/cloud/i.test(output.model)||
     Boolean(output.remote_host)||Boolean(output.remote_model)))
  return {ok:false,code:'LOCAL_AI_CLOUD_DISABLED_UNVERIFIED'};
 const pinnedDigest=steps[0]?.payload?.model_digest;
 if(pinnedDigest!==undefined&&(steps[0]?.payload?.local_only!==true||
   typeof pinnedDigest!=='string'||!/^[a-f0-9]{64}$/.test(pinnedDigest)||output.model_digest!==pinnedDigest))
  return {ok:false,code:'LOCAL_AI_RESULT_MODEL_DIGEST_MISMATCH'};
 const selected=steps[0]?.payload?.model;
 if(typeof selected==='string'&&selected.trim()&&selected.trim()!==output.model)
  return {ok:false,code:'LOCAL_AI_RESULT_MODEL_MISMATCH'};
 return {ok:true,reason:'LOCAL_AI_RESULT_VALID'};
}
