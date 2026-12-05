// Read-only reconciliation of persisted Companion proposals against a
// native receipt inventory. No receipt status, even COMPLETED, proves the
// native input thread is quiescent. Never grant lease release here.
const OPEN=new Set(['PENDING','CLAIMED','AUTHORIZED_ONCE']);
const UNCERTAIN=new Set(['CLAIMED','AUTHORIZED_ONCE','REVOKED_AFTER_AUTHORIZATION']);
const TERMINAL=new Set(['REVOKED']);
function recognized(status) {
 return typeof status==='string' && (OPEN.has(status)||UNCERTAIN.has(status)||TERMINAL.has(status)||status.startsWith('REPORTED_'));
}
export function assessCompanionReceiptReconciliation({proposals, nativeReceipts}={}) {
 const reasons=[];
 if(!Array.isArray(proposals)||!Array.isArray(nativeReceipts))
  return Object.freeze({reconciled:false,canRelease:false,reasons:Object.freeze(['SNAPSHOT_MISSING'])});
 const byNonce=new Map();
 for(const receipt of nativeReceipts){
  if(!receipt||typeof receipt.nonce!=='string'||!receipt.nonce) {reasons.push('INVALID_NATIVE_RECEIPT');continue;}
  if(byNonce.has(receipt.nonce))reasons.push('DUPLICATE_NATIVE_RECEIPT');
  byNonce.set(receipt.nonce,receipt);
 }
 const seen=new Set();
 for(const proposal of proposals){
  if(!proposal||typeof proposal.nonce!=='string'||!proposal.nonce||seen.has(proposal.nonce)){
   reasons.push('INVALID_OR_DUPLICATE_PROPOSAL');continue;
  }
  seen.add(proposal.nonce);
  const status=proposal.status;
  if(!recognized(status))reasons.push('UNKNOWN_PROPOSAL_STATUS');
  if(UNCERTAIN.has(status))reasons.push('POSSIBLE_NATIVE_EXECUTION');
  else if(OPEN.has(status))reasons.push('OUTSTANDING_PROPOSAL');
  if(status?.startsWith?.('REPORTED_'))reasons.push('REPORTED_STATUS_IS_DEVICE_CLAIM');
  if(!byNonce.has(proposal.nonce)){
   if(status!=='REVOKED')reasons.push('NATIVE_RECEIPT_MISSING');
  } else {
   const receipt=byNonce.get(proposal.nonce);
   if(receipt.device_id!==proposal.device_id)reasons.push('DEVICE_MISMATCH');
   if(receipt.request_id!==proposal.nonce)reasons.push('REQUEST_MISMATCH');
  }
 }
 for(const nonce of byNonce.keys())if(!seen.has(nonce))reasons.push('ORPHAN_NATIVE_RECEIPT');
 // An empty snapshot or perfect inventory still cannot establish native
 // quiescence. It also cannot prove that the snapshot was atomic/fresh.
 reasons.push('INDEPENDENT_NATIVE_QUIESCENCE_UNVERIFIED');
 return Object.freeze({
  reconciled:false,canRelease:false,reasons:Object.freeze([...new Set(reasons)])
 });
}
