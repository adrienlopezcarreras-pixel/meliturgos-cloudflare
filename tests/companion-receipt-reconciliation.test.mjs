import test from 'node:test';
import assert from 'node:assert/strict';
import {assessCompanionReceiptReconciliation as assess} from '../src/devices/companion-receipt-reconciliation.js';
const proposal=(nonce,status='REPORTED_COMPLETED')=>({nonce,status,device_id:'pc-1'});
const receipt=nonce=>({nonce,request_id:nonce,device_id:'pc-1'});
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
 const result=assess({proposals:[proposal('n1')],nativeReceipts:[{...receipt('n1'),device_id:'pc-2'}]});
 assert.ok(result.reasons.includes('DEVICE_MISMATCH'));
 assert.deepEqual(assess().reasons,['SNAPSHOT_MISSING']);
});
test('empty inventories are not evidence of quiescence',()=>{
 const result=assess({proposals:[],nativeReceipts:[]});
 assert.equal(result.canRelease,false);
 assert.deepEqual(result.reasons,['INDEPENDENT_NATIVE_QUIESCENCE_UNVERIFIED']);
});
