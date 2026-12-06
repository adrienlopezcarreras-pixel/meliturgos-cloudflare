// Read-only reconciliation of persisted Companion proposals against a
// native receipt inventory. No receipt status, even COMPLETED, proves the
// native input thread is quiescent. Never grant lease release here.
const OPEN=new Set(['PENDING','CLAIMED','AUTHORIZED_ONCE']);
const UNCERTAIN=new Set(['CLAIMED','AUTHORIZED_ONCE','REVOKED_AFTER_AUTHORIZATION']);
const TERMINAL=new Set(['REVOKED']);
const NATIVE_STATUSES=new Set(['queued','owner_declined','blocked','failed','completed','unverified']);
// Mirrors deviceProposalReceipt's persisted terminal status construction.
// A queued ACK never produces a REPORTED_ status.
const REPORTED=/^REPORTED_(?:(?:OWNER_DECLINED|UNVERIFIED)|(?:BLOCKED|FAILED)(?::[^:\r\n]+)?|COMPLETED(?:_WINDOW_(?:MATCHED|UNCONFIRMED))?)$/;
function reportedNativeStatus(status){
 const match=REPORTED.exec(status);
 if(!match)return null;
 const name=/^REPORTED_(OWNER_DECLINED|BLOCKED|FAILED|COMPLETED|UNVERIFIED)/.exec(status);
 return name?.[1]?.toLowerCase()??null;
}
function reportedWindowVerification(status){
 const match=/_WINDOW_(MATCHED|UNCONFIRMED)(?::[^\r\n]+)?$/.exec(status);
 return match?.[1]?.toLowerCase()??null;
}
function reportedReason(status){
 const index=status.indexOf(':');
 return index<0?null:status.slice(index+1);
}
function recognized(status) {
 return typeof status==='string' && (OPEN.has(status)||UNCERTAIN.has(status)||TERMINAL.has(status)||REPORTED.test(status));
}
export function assessCompanionReceiptReconciliation({proposals, nativeReceipts}={}) {
 const reasons=[];
 if(!Array.isArray(proposals)||!Array.isArray(nativeReceipts))
  return Object.freeze({reconciled:false,canRelease:false,reasons:Object.freeze(['SNAPSHOT_MISSING'])});
 // Native Companion receipt v1 uses request_id and computer_id, not nonce/device_id.
 const byNonce=new Map();
 for(const receipt of nativeReceipts){
  if(!receipt||typeof receipt.request_id!=='string'||!receipt.request_id) {reasons.push('INVALID_NATIVE_RECEIPT');continue;}
  if(receipt.schema!=='vi.companion.receipt.v1'||typeof receipt.computer_id!=='string'||!receipt.computer_id||!NATIVE_STATUSES.has(receipt.status)) reasons.push('INVALID_NATIVE_RECEIPT');
  // Match the Worker's receipt v1 execution invariants: only completed
  // may assert execution or execution verification. 
  if(NATIVE_STATUSES.has(receipt.status) &&
    (receipt.executed!==(receipt.status==='completed') ||
     receipt.execution_verified!==(receipt.status==='completed')))
   reasons.push('INCONSISTENT_NATIVE_RECEIPT');
  // Mirror the Worker's optional local_verification field contract.
  // A window match is permitted only on a completed native receipt.
  if(Object.hasOwn(receipt,'local_verification') &&
    (receipt.status!=='completed' ||
     !['matched','unconfirmed'].includes(receipt.local_verification)))
   reasons.push('INVALID_WINDOW_VERIFICATION');
  if(Object.hasOwn(receipt,'reason') &&
    (!['blocked','failed'].includes(receipt.status) ||
     typeof receipt.reason!=='string' || !receipt.reason))
   reasons.push('INVALID_NATIVE_REASON');
  if(byNonce.has(receipt.request_id))reasons.push('DUPLICATE_NATIVE_RECEIPT');
  byNonce.set(receipt.request_id,receipt);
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
  if(typeof status==='string' && status.startsWith('REPORTED_'))reasons.push('REPORTED_STATUS_IS_DEVICE_CLAIM');
  if(!byNonce.has(proposal.nonce)){
   if(status!=='REVOKED')reasons.push('NATIVE_RECEIPT_MISSING');
  } else {
   const receipt=byNonce.get(proposal.nonce);
   if(receipt.computer_id!==proposal.device_id)reasons.push('DEVICE_MISMATCH');
   if(receipt.request_id!==proposal.nonce)reasons.push('REQUEST_MISMATCH');
   if(typeof status==='string' && status.startsWith('REPORTED_')){
    if(reportedNativeStatus(status)!==receipt.status) reasons.push('RECEIPT_STATUS_MISMATCH');
    if(reportedReason(status)!==(receipt.reason??null))
     reasons.push('RECEIPT_REASON_MISMATCH');
    const persistedWindow=reportedWindowVerification(status);
    if(persistedWindow!== (receipt.local_verification??null))
     reasons.push('WINDOW_VERIFICATION_MISMATCH');
   }
   if(receipt.status==='queued') reasons.push('QUEUED_ACK_NOT_TERMINAL');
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
