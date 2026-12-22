// Explicit owner delegation for one clean local pilot. No cloud, repair,
 // publication or release authority. Configuration is deployment-owned.
import {isMax2LocalModelSpec} from './max2-owner-cutover.js';
const SHA=/^[a-f0-9]{40}$/;
const DIGEST=/^[a-f0-9]{64}$/;
const positive=v=>Number.isSafeInteger(v)&&v>0;
const WAIT_MS=24*60*60*1000;
const policySchema='mel.max2.one-click-policy/v1';
const intentSchema='mel.max2.one-click-intent/v1';
export function normalizeMax2OneClickPolicy(v){
 if(v?.schema!==policySchema||v.executionPolicy!=='LOCAL_ONLY'||v.localPublication!==false||
   v.reviewPolicy!=='CANONICAL_LAUNCH_GATE_AND_LOCAL_TEACHER_V1'||v.ttlMinutes!==120||
   !Array.isArray(v.modelSpecs)||v.modelSpecs.length!==2||
   ![...v.modelSpecs,v.implementationSpec].every(isMax2LocalModelSpec))return null;
 if(v.missionDecomposition!==undefined&&typeof v.missionDecomposition!=='boolean')return null;
 if(v.adaptiveImplementation!==undefined&&typeof v.adaptiveImplementation!=='boolean')return null;
 const [a,b]=v.modelSpecs,c=v.implementationSpec;
 if(a.model.toLowerCase()===b.model.toLowerCase()||a.modelDigest===b.modelDigest||
   a.deviceId!==b.deviceId||a.deviceId!==c.deviceId||[a,b,c].some(s=>s.outputLimit!==256)||
   c.model!==b.model||c.modelDigest!==b.modelDigest)return null;
 const spec=s=>({model:s.model,modelDigest:s.modelDigest,deviceId:s.deviceId,outputLimit:s.outputLimit});
 return {schema:policySchema,executionPolicy:'LOCAL_ONLY',localPublication:false,
  reviewPolicy:v.reviewPolicy,ttlMinutes:120,...(v.adaptiveImplementation===true?{adaptiveImplementation:true}:{}),...(v.missionDecomposition===true?{missionDecomposition:true}:{}),modelSpecs:[spec(a),spec(b)],implementationSpec:spec(c)};
}
export function readMax2OneClickPolicy(env){
 if(env?.MEL_AUTONOMY_ENGINE!=='MAX2_ONLY'||env.MEL_MAX2_RUNTIME_ENABLED!=='true'||
   env.MEL_MAX2_LOCAL_RUNTIME_ENABLED!=='true')return null;
 try{
  const c=JSON.parse(env.MEL_MAX2_ONE_CLICK_LOCAL_MODELS||'null');
  if(!c||!Array.isArray(c.models)||c.models.length!==2)return null;
  // A private binding is explicit and fixed. Never resolve arbitrary env keys,
  // use a browser value, or silently supersede an existing inline pin.
  if(c.missionDecomposition!==undefined&&typeof c.missionDecomposition!=='boolean')return null;
  if(c.adaptiveImplementation!==undefined&&typeof c.adaptiveImplementation!=='boolean')return null;
  const bound=Object.hasOwn(c,'deviceBinding');
  if(bound&&(c.deviceBinding!=='MEL_MAX2_ONE_CLICK_DEVICE_ID'||Object.hasOwn(c,'deviceId')))return null;
  const deviceId=bound?env.MEL_MAX2_ONE_CLICK_DEVICE_ID:c.deviceId;
  const specs=c.models.map(m=>({model:m?.model,modelDigest:m?.modelDigest,deviceId,outputLimit:256}));
  return normalizeMax2OneClickPolicy({schema:policySchema,executionPolicy:'LOCAL_ONLY',localPublication:false,
   reviewPolicy:'CANONICAL_LAUNCH_GATE_AND_LOCAL_TEACHER_V1',ttlMinutes:120,adaptiveImplementation:c.adaptiveImplementation,missionDecomposition:c.missionDecomposition,modelSpecs:specs,implementationSpec:specs[1]});
 }catch{return null;}
}
export function normalizeMax2OneClickIntent(v){
 const policy=normalizeMax2OneClickPolicy(v?.policy);
 if(v?.schema!==intentSchema||!policy||typeof v.workerSha!=='string'||!SHA.test(v.workerSha)||typeof v.launchGateDigest!=='string'||!DIGEST.test(v.launchGateDigest)||
   !positive(v.ownerControlVersion)||!positive(v.issuedAt)||v.expiresAt!==v.issuedAt+WAIT_MS)return null;
 return {schema:intentSchema,policy,workerSha:v.workerSha,launchGateDigest:v.launchGateDigest,
  ownerControlVersion:v.ownerControlVersion,issuedAt:v.issuedAt,expiresAt:v.expiresAt};
}
export function makeMax2OneClickIntent(policy,control,now=Date.now()){
 if(control?.paused!==false||control.max_autonomy!==true||control.owner_stopped===true||
   control.repair||control.repair_invalid||control.max2_cutover)return null;
 return normalizeMax2OneClickIntent({schema:intentSchema,policy,workerSha:control.launch_approved_sha,
  launchGateDigest:control.launch_gate_digest,ownerControlVersion:control.owner_control_version,
  issuedAt:now,expiresAt:now+WAIT_MS});
}
export function max2OneClickIntentMatches(intent,control,policy,now=Date.now()){
 const i=normalizeMax2OneClickIntent(intent),p=normalizeMax2OneClickPolicy(policy);
 return Boolean(i&&p&&JSON.stringify(i.policy)===JSON.stringify(p)&&now>=i.issuedAt&&now<i.expiresAt&&
  control?.paused===false&&control.max_autonomy===true&&control.owner_stopped!==true&&
  !control.repair&&!control.repair_invalid&&!control.max2_cutover&&!control.max2_release_reauthorization_required&&
  i.workerSha===control.launch_approved_sha&&i.launchGateDigest===control.launch_gate_digest&&
  i.ownerControlVersion===control.owner_control_version);
}
