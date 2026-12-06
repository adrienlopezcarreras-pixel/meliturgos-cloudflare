import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {canonicalNativeQuiescencePayload} from '../src/devices/companion-native-quiescence-mac.js';
import {stageNativeQuiescenceNonce} from '../src/devices/companion-native-quiescence-stage.js';
const NOW=1800000000000;
const key=new Uint8Array(32).fill(17);
const report=()=>({schema:'vi.companion.native-quiescence.v1',device_id:'pc-1',lease_id:'lease-000000000001',nonce:'a'.repeat(32),stopped_at_ms:NOW-1000,active_commands:0,last_receipt_digest:'b'.repeat(64),signature:'0'.repeat(64)});
async function signed(r){
 const k=await webcrypto.subtle.importKey('raw',key,{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const bytes=new Uint8Array(await webcrypto.subtle.sign('HMAC',k,new TextEncoder().encode(canonicalNativeQuiescencePayload(r))));
 return {...r,signature:Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('')};
}
function storage(changes=1){
 const calls=[];
 return {calls,prepare(sql){calls.push(['prepare',sql]);return {bind(...args){calls.push(['bind',...args]);return {async run(){return {success:true,meta:{changes}};}};}};}};
}
function options(r,db){return {report:r,deviceId:'pc-1',leaseId:'lease-000000000001',ownerStoppedAtMs:NOW-2000,nowMs:NOW,deviceKey:key,db,insertSql:'INSERT GUARD SQL'};}
test('verified report stages nonce only, never grants lease release',async()=>{
 const db=storage(),result=await stageNativeQuiescenceNonce(options(await signed(report()),db));
 assert.deepEqual(result,{staged:true,reason:'NONCE_STAGED_ONLY',canRelease:false});
 assert.equal(db.calls.filter(c=>c[0]==='bind').length,1);
});
test('bad signature is rejected without any database write',async()=>{
 const db=storage(),r=await signed(report());
 r.last_receipt_digest='c'.repeat(64);
 const result=await stageNativeQuiescenceNonce(options(r,db));
 assert.equal(result.staged,false);
 assert.equal(db.calls.length,0);
});
test('duplicate nonce is not accepted',async()=>{
 const db=storage(0),result=await stageNativeQuiescenceNonce(options(await signed(report()),db));
 assert.deepEqual(result,{staged:false,reason:'NONCE_REPLAY_OR_LEASE_NOT_QUARANTINED'});
});
test('missing owner STOP timestamp and storage fail closed',async()=>{
 const r=await signed(report()),db=storage();
 assert.equal((await stageNativeQuiescenceNonce({...options(r,db),ownerStoppedAtMs:null})).reason,'OWNER_STOP_NOT_CONFIRMED');
 assert.equal((await stageNativeQuiescenceNonce({...options(r,db),db:null})).reason,'STORAGE_UNAVAILABLE');
 assert.equal(db.calls.length,0);
});
