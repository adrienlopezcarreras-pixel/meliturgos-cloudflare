// Pure admission policy for future Worker integration. No runtime side effects.
// Caller MUST supply a trusted server-authenticated mission identity/capability;
// this function does not authenticate any user or authorize Windows input.
export function assessMissionProposalAdmission({lease,binding,proposal,device,missionId,deviceId,leaseId,capabilityHash,nowMs}={}){
 const reasons=[];
 if(!Number.isSafeInteger(nowMs)||nowMs<=0)reasons.push('INVALID_SERVER_TIME');
 if(!['00','01','02','03','04','05'].includes(missionId))reasons.push('INVALID_MISSION');
 // Owner STOP, remote-access opt-in and interactive Windows session are mandatory.
 // This is a conservative snapshot only; the atomic Worker update must recheck them.
 if(!device||device.halted!==0||device.remote_access_enabled!==true||device.windows_interactive!==true||!Number.isSafeInteger(device.windows_session_id)||device.windows_session_id<=0)reasons.push('OWNER_OR_WINDOWS_GATE_CLOSED');
 if(!lease||lease.state!=='ACTIVE')reasons.push('LEASE_NOT_ACTIVE');
 if(!lease||lease.lease_id!==leaseId||lease.device_id!==deviceId||lease.mission_id!==missionId||lease.capability_hash!==capabilityHash)reasons.push('LEASE_IDENTITY_MISMATCH');
 if(!binding||binding.lease_id!==leaseId||binding.device_id!==deviceId||binding.mission_id!==missionId||binding.proposal_nonce!==proposal?.nonce)reasons.push('BINDING_MISMATCH');
 if(!proposal||proposal.device_id!==deviceId||proposal.status!=='CLAIMED')reasons.push('PROPOSAL_NOT_CLAIMED');
 if(Number.isSafeInteger(nowMs)){
  if(!Number.isSafeInteger(device?.last_seen_at)||device.last_seen_at>nowMs||nowMs-device.last_seen_at>35000)reasons.push('DEVICE_HEARTBEAT_STALE');
  if(!Number.isSafeInteger(lease?.issued_at)||!Number.isSafeInteger(lease?.heartbeat_at)||!Number.isSafeInteger(lease?.expires_at)||nowMs<lease.issued_at||lease.heartbeat_at<lease.issued_at||nowMs<lease.heartbeat_at||nowMs-lease.heartbeat_at>35000||lease.expires_at<=lease.issued_at||lease.expires_at-lease.issued_at>3600000||nowMs>=lease.expires_at)reasons.push('LEASE_TIME_INVALID');
  // Existing proposals use Unix SECONDS, while mission leases use milliseconds.
  const nowSeconds=Math.floor(nowMs/1000);
  if(!Number.isSafeInteger(proposal?.issued_at)||!Number.isSafeInteger(proposal?.expires_at)||nowSeconds<proposal.issued_at||nowSeconds>=proposal.expires_at)reasons.push('PROPOSAL_TIME_INVALID');
  if(!Number.isSafeInteger(binding?.bound_at)||binding.bound_at>nowMs||binding.bound_at<lease?.issued_at)reasons.push('BINDING_TIME_INVALID');
 }
 return Object.freeze({eligibleForTrustedAuthorization:reasons.length===0,reasons:Object.freeze(reasons)});
}
