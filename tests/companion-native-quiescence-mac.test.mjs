import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {canonicalNativeQuiescencePayload,verifyNativeQuiescenceMac} from '../src/devices/companion-native-quiescence-mac.js';
const NOW=1800000000000;
const opts={deviceId:'pc-1',leaseId:'lease-000000000001',minStoppedAt:NOW-2000,nowMs:NOW};
const key=new Uint8Array(32).fill(7);
const report=()=>({schema:'vi.companion.native-quiescence.v1',device_id:'pc-1',lease_id:'lease-000000000001',nonce:'a'.repeat(32),stopped_at_ms:NOW-1000,active_commands:0,last_receipt_digest:'b'.repeat(64),signature:'0'.repeat(64)});
async function signed(r,k=key){
 const cryptoKey=await webcrypto.subtle.importKey('raw',k,{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const bytes=new Uint8Array(await webcrypto.subtle.sign('HMAC',cryptoKey,new TextEncoder().encode(canonicalNativeQuiescencePayload(r))));
 return {...r,signature:Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('')};
}
test('device-bound HMAC authenticates canonical report but does not authorize release',async()=>{
 const r=await signed(report());
 assert.deepEqual(await verifyNativeQuiescenceMac(r,opts,key),{verified:true,reason:'MAC_VERIFIED_ONLY'});
});
test('tampering with device, lease, nonce or receipt digest invalidates MAC',async()=>{
 const r=await signed(report());
 for(const patch of [{nonce:'f'.repeat(32)},{last_receipt_digest:'c'.repeat(64)},{stopped_at_ms:NOW-500}]){
  const v=await verifyNativeQuiescenceMac({...r,...patch},opts,key);
  assert.equal(v.verified,false);
 }
 for(const patch of [{device_id:'pc-2'},{lease_id:'lease-000000000002'}]){
  assert.equal((await verifyNativeQuiescenceMac({...r,...patch},opts,key)).reason,'INVALID_SHAPE');
 }
});
test('wrong key and missing key fail closed',async()=>{
 const r=await signed(report());
 assert.equal((await verifyNativeQuiescenceMac(r,opts,new Uint8Array(32).fill(9))).verified,false);
 assert.equal((await verifyNativeQuiescenceMac(r,opts,null)).reason,'DEVICE_KEY_UNAVAILABLE');
});
test('active commands and stale attestations fail before MAC check',async()=>{
 const r=await signed({...report(),active_commands:1});
 assert.equal((await verifyNativeQuiescenceMac(r,opts,key)).reason,'INVALID_SHAPE');
 const old=await signed({...report(),stopped_at_ms:NOW-50000});
 assert.equal((await verifyNativeQuiescenceMac(old,{...opts,minStoppedAt:NOW-60000},key)).reason,'INVALID_SHAPE');
});
