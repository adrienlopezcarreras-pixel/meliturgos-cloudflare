import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {webcrypto} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {canonicalNativeQuiescencePayload} from '../src/devices/companion-native-quiescence-mac.js';
import {stageNativeQuiescenceNonce} from '../src/devices/companion-native-quiescence-stage.js';

const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const NOW=1800000000000;
const KEY=new Uint8Array(32).fill(17);
const LEASE='lease-000000000001';
async function signed(nonce='a'.repeat(32)){
 const r={schema:'vi.companion.native-quiescence.v1',device_id:'pc-1',lease_id:LEASE,
  nonce,stopped_at_ms:NOW-1000,active_commands:0,last_receipt_digest:'b'.repeat(64),signature:'0'.repeat(64)};
 const key=await webcrypto.subtle.importKey('raw',KEY,{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const bytes=new Uint8Array(await webcrypto.subtle.sign('HMAC',key,new TextEncoder().encode(canonicalNativeQuiescencePayload(r))));
 r.signature=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
 return r;
}
function fixture(){
 const db=new DatabaseSync(':memory:');
 db.exec('PRAGMA foreign_keys=ON;');
 db.exec(read('migrations/0021_companion_mission_leases.sql'));
 db.exec(read('migrations/0022_companion_native_quiescence_nonces.sql'));
 db.prepare(read('sql/companion-mission-lease-acquire.sql')).run(LEASE,'pc-1','01','a'.repeat(64),NOW-2000,NOW+30000,60000);
 const adapter={prepare(sql){const stmt=db.prepare(sql);return {bind(...args){return {async run(){
  const result=stmt.run(...args);return {success:true,meta:{changes:result.changes}};
 }};}};}};
 const stage=report=>stageNativeQuiescenceNonce({report,deviceId:'pc-1',leaseId:LEASE,
  ownerStoppedAtMs:NOW-2000,nowMs:NOW,deviceKey:KEY,db:adapter,
  insertSql:read('sql/companion-native-quiescence-record-nonce.sql')});
 return {db,stage};
}
test('real D1-shaped SQLite adapter rejects staging until lease quarantined',async()=>{
 const {db,stage}=fixture();
 try{
  const report=await signed();
  assert.equal((await stage(report)).reason,'NONCE_REPLAY_OR_LEASE_NOT_QUARANTINED');
  assert.equal(db.prepare('SELECT count(*) AS n FROM companion_native_quiescence_nonces').get().n,0);
  db.prepare("UPDATE companion_mission_leases SET state='RELEASING'").run();
  assert.deepEqual(await stage(report),{staged:true,reason:'NONCE_STAGED_ONLY',canRelease:false});
  assert.equal((await stage(report)).reason,'NONCE_REPLAY_OR_LEASE_NOT_QUARANTINED');
  assert.equal(db.prepare('SELECT count(*) AS n FROM companion_native_quiescence_nonces').get().n,1);
  assert.equal(db.prepare('SELECT state FROM companion_mission_leases').get().state,'RELEASING');
 }finally{db.close();}
});
test('tampered native MAC cannot write a replay nonce even in quarantine',async()=>{
 const {db,stage}=fixture();
 try{
  db.prepare("UPDATE companion_mission_leases SET state='RELEASING'").run();
  const report=await signed('c'.repeat(32));
  report.last_receipt_digest='d'.repeat(64);
  assert.equal((await stage(report)).staged,false);
  assert.equal(db.prepare('SELECT count(*) AS n FROM companion_native_quiescence_nonces').get().n,0);
 }finally{db.close();}
});
