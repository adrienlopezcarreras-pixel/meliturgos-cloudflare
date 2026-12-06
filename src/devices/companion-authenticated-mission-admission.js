import {verifyDraftMissionCapability} from './companion-mission-capability.js';
import {assessMissionProposalAdmission} from './companion-mission-proposal-admission.js';

// Server-side *preflight only*: never grants Windows input. The live Worker
// must recheck all conditions in the same atomic D1 authorization update.
export async function assessAuthenticatedMissionAdmission({serverSecret,token,lease,binding,proposal,device,nowMs,capabilityHash}={}){
 const fail=reason=>Object.freeze({eligibleForTrustedAuthorization:false,reasons:Object.freeze([reason])});
 if(!token||!lease||!Number.isSafeInteger(nowMs))return fail('MISSING_AUTHENTICATED_CONTEXT');
 let authenticated=false;
 try{
  authenticated=await verifyDraftMissionCapability({
   secret:serverSecret,token,deviceId:lease.device_id,leaseId:lease.lease_id,
   missionId:lease.mission_id,nowMs
  });
 }catch{return fail('CAPABILITY_VERIFICATION_FAILED');}
 if(!authenticated)return fail('CAPABILITY_VERIFICATION_FAILED');
 // The capability hash is still an independently provisioned D1 lease secret.
 // A valid signed token alone must never replace that separate binding.
 if(typeof capabilityHash!=='string'||capabilityHash.length===0)return fail('MISSING_LEASE_CAPABILITY_BINDING');
 return assessMissionProposalAdmission({
  lease,binding,proposal,device,missionId:token.missionId,
  deviceId:token.deviceId,leaseId:token.leaseId,capabilityHash,nowMs
 });
}
