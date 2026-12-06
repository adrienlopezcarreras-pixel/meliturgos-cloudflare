import test from 'node:test';
import assert from 'node:assert/strict';
import {assessCompanionReceiptReconciliation as assess} from '../src/devices/companion-receipt-reconciliation.js';
const proposal=(nonce,status='REPORTED_COMPLETED')=>({nonce,status,device_id:'pc-1'});
const receipt=nonce=>({schema:'vi.companion.receipt.v1',request_id:nonce,computer_id:'pc-1',status:'completed',executed:true,execution_verified:true});
test('even a matching receipt inventory cannot release Windows control',()=>{
 const result=assess({proposals:[proposal('n1')],nativeReceipts:[receipt('n1')]});
 assert.equal(result.canRelease,false);
 assert.equal(result.reconciled,false);
 assert.ok(result.reasons.includes('INDEPENDENT_NATIVE_QUIESCENCE_UNVERIFIED'));
});
test('authorization revoked during STOP is an uncertain execution',()=>{
 const result=assess({proposals:[proposal('n1','REVOKED_AFTER_AUTHORIZATION')],nativeReceipts:[]});
 assert.ok(result.reasons.includes('POSSIBLE_NATIVE_EXECUTION'));
 assert.ok(result.reasons.includes('NATIVE_RECEIPT_MISSING'));
});
test('missing, duplicate and orphan receipts fail closed',()=>{
 const result=assess({proposals:[proposal('n1')],nativeReceipts:[receipt('n2'),receipt('n2')]});
 assert.ok(result.reasons.includes('DUPLICATE_NATIVE_RECEIPT'));
 assert.ok(result.reasons.includes('NATIVE_RECEIPT_MISSING'));
 assert.ok(result.reasons.includes('ORPHAN_NATIVE_RECEIPT'));
});
test('device mismatch and missing snapshots fail closed',()=>{
 const result=assess({proposals:[proposal('n1')],nativeReceipts:[{...receipt('n1'),computer_id:'pc-2'}]});
 assert.ok(result.reasons.includes('DEVICE_MISMATCH'));
 assert.deepEqual(assess().reasons,['SNAPSHOT_MISSING']);
});
test('empty inventories are not evidence of quiescence',()=>{
 const result=assess({proposals:[],nativeReceipts:[]});
 assert.equal(result.canRelease,false);
 assert.deepEqual(result.reasons,['INDEPENDENT_NATIVE_QUIESCENCE_UNVERIFIED']);
});

test('native v1 receipts use request_id and computer_id, not invented nonce/device_id',()=>{
 const result=assess({proposals:[proposal('n1')],nativeReceipts:[receipt('n1')]});
 assert.ok(!result.reasons.includes('INVALID_NATIVE_RECEIPT'));
 assert.ok(!result.reasons.includes('DEVICE_MISMATCH'));
 assert.ok(!result.reasons.includes('NATIVE_RECEIPT_MISSING'));
 assert.equal(result.canRelease,false);
});
test('receipt with only a nonce is invalid and cannot reconcile',()=>{
 const result=assess({proposals:[proposal('n1')],nativeReceipts:[{nonce:'n1',device_id:'pc-1'}]});
 assert.ok(result.reasons.includes('INVALID_NATIVE_RECEIPT'));
 assert.ok(result.reasons.includes('NATIVE_RECEIPT_MISSING'));
});

test('forged completed receipt without execution verification is inconsistent',()=>{
 const bad={...receipt('n1'),execution_verified:false};
 const result=assess({proposals:[proposal('n1')],nativeReceipts:[bad]});
 assert.ok(result.reasons.includes('INCONSISTENT_NATIVE_RECEIPT'),JSON.stringify(result.reasons));
 assert.equal(result.canRelease,false);
});
test('native status must match persisted REPORTED status',()=>{
 const result=assess({proposals:[proposal('n1','REPORTED_COMPLETED')],nativeReceipts:[{...receipt('n1'),status:'failed',executed:false,execution_verified:false}]});
 assert.ok(result.reasons.includes('RECEIPT_STATUS_MISMATCH'));
});
test('queued acknowledgement is not a terminal execution receipt',()=>{
 const result=assess({proposals:[proposal('n1','PENDING')],nativeReceipts:[{...receipt('n1'),status:'queued',executed:false,execution_verified:false}]});
 assert.ok(result.reasons.includes('QUEUED_ACK_NOT_TERMINAL'));
 assert.equal(result.canRelease,false);
});
test('unknown native status and invalid schema are rejected',()=>{
 const result=assess({proposals:[proposal('n1')],nativeReceipts:[{...receipt('n1'),schema:'other',status:'success'}]});
 assert.ok(result.reasons.includes('INVALID_NATIVE_RECEIPT'));
});

test('reported statuses reject fabricated prefixes and partial status matches',()=>{
 const fake=assess({proposals:[proposal('n1','REPORTED_COMPLETED_FAKE')],nativeReceipts:[receipt('n1')]});
 assert.ok(fake.reasons.includes('UNKNOWN_PROPOSAL_STATUS'));
 const partial=assess({proposals:[proposal('n1','REPORTED_COMPLETED_WINDOW_MATCHED')],nativeReceipts:[{...receipt('n1'),status:'failed',executed:false,execution_verified:false}]});
 assert.ok(partial.reasons.includes('RECEIPT_STATUS_MISMATCH'));
});
test('native reported status accepts legitimate window suffix',()=>{
 const result=assess({proposals:[proposal('n1','REPORTED_COMPLETED_WINDOW_MATCHED')],nativeReceipts:[{...receipt('n1'),local_verification:'matched'}]});
 assert.ok(!result.reasons.includes('UNKNOWN_PROPOSAL_STATUS'));
 assert.ok(!result.reasons.includes('RECEIPT_STATUS_MISMATCH'));
 assert.equal(result.canRelease,false);
});

test('noncompleted receipts cannot claim executed or execution_verified',()=>{
 for(const status of ['queued','owner_declined','blocked','failed','unverified']){
  const forged={...receipt('n1'),status,executed:true,execution_verified:true};
  const result=assess({proposals:[proposal('n1')],nativeReceipts:[forged]});
  assert.ok(result.reasons.includes('INCONSISTENT_NATIVE_RECEIPT'),status+': '+JSON.stringify(result.reasons));
  assert.equal(result.canRelease,false);
 }
});
test('noncompleted receipts with false execution flags retain their native status',()=>{
 const result=assess({proposals:[proposal('n1','REPORTED_FAILED')],nativeReceipts:[{...receipt('n1'),status:'failed',executed:false,execution_verified:false}]});
 assert.ok(!result.reasons.includes('INCONSISTENT_NATIVE_RECEIPT'));
 assert.ok(!result.reasons.includes('RECEIPT_STATUS_MISMATCH'));
 assert.equal(result.canRelease,false);
});

test('persisted Windows verification must match native receipt evidence',()=>{
 const proposalWithWindow=proposal('n1','REPORTED_COMPLETED_WINDOW_MATCHED');
 const mismatch=assess({proposals:[proposalWithWindow],nativeReceipts:[{...receipt('n1'),local_verification:'unconfirmed'}]});
 assert.ok(mismatch.reasons.includes('WINDOW_VERIFICATION_MISMATCH'));
 const missing=assess({proposals:[proposalWithWindow],nativeReceipts:[receipt('n1')]});
 assert.ok(missing.reasons.includes('WINDOW_VERIFICATION_MISMATCH'));
 const matching=assess({proposals:[proposalWithWindow],nativeReceipts:[{...receipt('n1'),local_verification:'matched'}]});
 assert.ok(!matching.reasons.includes('WINDOW_VERIFICATION_MISMATCH'));
 assert.equal(matching.canRelease,false);
});

test('native window verification is only permitted for completed receipts',()=>{
 const bad=assess({proposals:[proposal('n1','REPORTED_FAILED')],nativeReceipts:[{...receipt('n1'),status:'failed',executed:false,execution_verified:false,local_verification:'matched'}]});
 assert.ok(bad.reasons.includes('INVALID_WINDOW_VERIFICATION'));
 const unknown=assess({proposals:[proposal('n1')],nativeReceipts:[{...receipt('n1'),local_verification:'invented'}]});
 assert.ok(unknown.reasons.includes('INVALID_WINDOW_VERIFICATION'));
 const valid=assess({proposals:[proposal('n1','REPORTED_COMPLETED_WINDOW_UNCONFIRMED')],nativeReceipts:[{...receipt('n1'),local_verification:'unconfirmed'}]});
 assert.ok(!valid.reasons.includes('INVALID_WINDOW_VERIFICATION'));
 assert.ok(!valid.reasons.includes('WINDOW_VERIFICATION_MISMATCH'));
 assert.equal(valid.canRelease,false);
});

test('native window evidence absent from persisted status is a mismatch',()=>{
 const result=assess({proposals:[proposal('n1','REPORTED_COMPLETED')],nativeReceipts:[{...receipt('n1'),local_verification:'matched'}]});
 assert.ok(result.reasons.includes('WINDOW_VERIFICATION_MISMATCH'));
 assert.equal(result.canRelease,false);
});
test('both sides without optional window verification remain consistent',()=>{
 const result=assess({proposals:[proposal('n1','REPORTED_COMPLETED')],nativeReceipts:[receipt('n1')]});
 assert.ok(!result.reasons.includes('WINDOW_VERIFICATION_MISMATCH'));
 assert.equal(result.canRelease,false);
});

test('native failure reason must match persisted report exactly',()=>{
 const p=proposal('n1','REPORTED_FAILED:window_unavailable');
 const matching=assess({proposals:[p],nativeReceipts:[{...receipt('n1'),status:'failed',executed:false,execution_verified:false,reason:'window_unavailable'}]});
 assert.ok(!matching.reasons.includes('RECEIPT_REASON_MISMATCH'));
 const missing=assess({proposals:[p],nativeReceipts:[{...receipt('n1'),status:'failed',executed:false,execution_verified:false}]});
 assert.ok(missing.reasons.includes('RECEIPT_REASON_MISMATCH'));
 const extra=assess({proposals:[proposal('n1','REPORTED_FAILED')],nativeReceipts:[{...receipt('n1'),status:'failed',executed:false,execution_verified:false,reason:'window_unavailable'}]});
 assert.ok(extra.reasons.includes('RECEIPT_REASON_MISMATCH'));
});
test('only blocked and failed native receipts may carry failure reasons',()=>{
 const bad=assess({proposals:[proposal('n1')],nativeReceipts:[{...receipt('n1'),reason:'unexpected'}]});
 assert.ok(bad.reasons.includes('INVALID_NATIVE_REASON'));
 const valid=assess({proposals:[proposal('n1','REPORTED_BLOCKED:owner_stop')],nativeReceipts:[{...receipt('n1'),status:'blocked',executed:false,execution_verified:false,reason:'owner_stop'}]});
 assert.ok(!valid.reasons.includes('INVALID_NATIVE_REASON'));
 assert.ok(!valid.reasons.includes('RECEIPT_REASON_MISMATCH'));
 assert.equal(valid.canRelease,false);
});

test('persisted receipt grammar rejects impossible reason and window combinations',()=>{
 const impossible=[
  'REPORTED_FAILED_WINDOW_MATCHED',
  'REPORTED_BLOCKED_WINDOW_UNCONFIRMED',
  'REPORTED_COMPLETED:unexpected',
  'REPORTED_OWNER_DECLINED:unexpected',
  'REPORTED_UNVERIFIED_WINDOW_MATCHED',
  'REPORTED_FAILED:reason:extra',
  'REPORTED_COMPLETED_WINDOW_MATCHED:reason'
 ];
 for(const status of impossible){
  const result=assess({proposals:[proposal('n1',status)],nativeReceipts:[receipt('n1')]});
  assert.ok(result.reasons.includes('UNKNOWN_PROPOSAL_STATUS'),status);
  assert.equal(result.canRelease,false,status);
 }
});
