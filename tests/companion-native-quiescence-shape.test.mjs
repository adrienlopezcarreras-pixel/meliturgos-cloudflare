import test from 'node:test';
import assert from 'node:assert/strict';
import {validateNativeQuiescenceShape} from '../src/devices/companion-native-quiescence-shape.js';
const NOW=1800000000000;
const report=()=>({
 schema:'vi.companion.native-quiescence.v1',device_id:'pc-1',lease_id:'lease-000000000001',
 nonce:'a'.repeat(32),stopped_at_ms:NOW-1000,active_commands:0,
 last_receipt_digest:'b'.repeat(64),signature:'c'.repeat(64)
});
const options={deviceId:'pc-1',leaseId:'lease-000000000001',minStoppedAt:NOW-2000,nowMs:NOW};
test('shape check accepts structurally valid but untrusted report',()=>{
 assert.deepEqual(validateNativeQuiescenceShape(report(),options),{valid:true,errors:[]});
});
test('rejects wrong device and lease binding',()=>{
 const r=report();r.device_id='pc-2';r.lease_id='lease-000000000002';
 const x=validateNativeQuiescenceShape(r,options);
 assert.ok(x.errors.includes('DEVICE_MISMATCH'));
 assert.ok(x.errors.includes('LEASE_MISMATCH'));
});
test('rejects active native commands and stale stop time',()=>{
 const r=report();r.active_commands=1;r.stopped_at_ms=NOW-31000;
 const x=validateNativeQuiescenceShape(r,{...options,minStoppedAt:NOW-40000});
 assert.ok(x.errors.includes('ACTIVE_COMMANDS_NOT_ZERO'));
 assert.ok(x.errors.includes('STALE_OR_INVALID_STOP_TIME'));
});
test('rejects extra fields and malformed digest or signature',()=>{
 const r=report();r.untrusted=true;r.last_receipt_digest='bad';r.signature='bad';
 const x=validateNativeQuiescenceShape(r,options);
 assert.ok(x.errors.includes('UNEXPECTED_FIELDS'));
 assert.ok(x.errors.includes('INVALID_RECEIPT_DIGEST'));
 assert.ok(x.errors.includes('INVALID_SIGNATURE_SHAPE'));
});
test('missing report or trusted clock fails closed',()=>{
 assert.equal(validateNativeQuiescenceShape(null,options).valid,false);
 assert.equal(validateNativeQuiescenceShape(report(),{deviceId:'pc-1',leaseId:'lease-000000000001'}).valid,false);
});
