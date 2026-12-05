import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {readCompanionSixMissionInventory} from '../src/devices/companion-six-mission-inventory.js';
test('read-only six-mission inventory never asserts native control or free reassignment',async()=>{
 const raw=new DatabaseSync(':memory:');
 try{
  raw.exec(readFileSync(new URL('../migrations/0021_companion_mission_leases.sql',import.meta.url),'utf8'));
  const db={prepare:sql=>({bind:(...args)=>({all:()=>({success:true,results:raw.prepare(sql).all(...args)})})})};
  const nowMs=1800000000000;
  let result=await readCompanionSixMissionInventory({db,deviceId:'pc-1',nowMs});
  assert.equal(result.ok,true);
  for(const ownerHalted of [null,undefined,0,1,'false','true']){
   const unknownStop=await readCompanionSixMissionInventory({db,deviceId:'pc-1',nowMs,ownerHalted});
   assert.equal(unknownStop.ok,false,'unknown owner STOP state must not be reported as a healthy inventory');
   assert.equal(unknownStop.reason,'INVALID_INVENTORY_CONTEXT');
   assert.ok(unknownStop.missions.every(x=>x.status==='UNKNOWN'&&!x.canReassign));
  }

  assert.equal((await readCompanionSixMissionInventory({db:{prepare:sql=>({bind:(...args)=>({all:()=>raw.prepare(sql).all(...args)})})},deviceId:'pc-1',nowMs})).ok,true,'plain array test adapter remains supported');
  assert.equal((await readCompanionSixMissionInventory({db:{prepare:()=>({bind:()=>({all:()=>({success:true,results:null})})})},deviceId:'pc-1',nowMs})).ok,false,'malformed D1 results fail closed');
  assert.equal((await readCompanionSixMissionInventory({db:{prepare:sql=>({bind:(...args)=>({all:()=>({success:false,results:raw.prepare(sql).all(...args)})})})},deviceId:'pc-1',nowMs})).reason,'D1_INVENTORY_QUERY_FAILED','unsuccessful D1 result must fail closed even with six plausible rows');
  assert.deepEqual(result.missions.map(x=>x.missionId),['00','01','02','03','04','05']);

  const stoppedWithoutLease=await readCompanionSixMissionInventory({db,deviceId:'pc-1',nowMs,ownerHalted:true});
  assert.equal(stoppedWithoutLease.ok,true);
  assert.ok(stoppedWithoutLease.missions.every(x=>x.status==='OWNER_STOP_NO_ACTIVE_LEASE_NOT_PROOF_OF_IDLE'&&!x.canReassign));

  const nullCountDb={prepare:sql=>({bind:(...args)=>({all:()=>({success:true,results:raw.prepare(sql).all(...args).map(row=>({...row,lockedLeaseCount:null}))})})})};
  const nullCount=await readCompanionSixMissionInventory({db:nullCountDb,deviceId:'pc-1',nowMs});
  assert.equal(nullCount.ok,false);
  assert.equal(nullCount.reason,'INCONSISTENT_GLOBAL_LEASE_STATE');
  assert.ok(nullCount.missions.every(x=>!x.canReassign));

  const inconsistentDb={prepare:sql=>({bind:(...args)=>({all:()=>({success:true,results:raw.prepare(sql).all(...args).map((row,i)=>i===0?{...row,leaseState:'ACTIVE',leaseId:'phantom',lockedLeaseCount:0}:row)})})})};
  const inconsistent=await readCompanionSixMissionInventory({db:inconsistentDb,deviceId:'pc-1',nowMs});
  assert.equal(inconsistent.ok,false);
  assert.equal(inconsistent.reason,'INCONSISTENT_GLOBAL_LEASE_STATE');
  assert.equal(inconsistent.missions[0].canReassign,false);
  const malformedIdentityDb={prepare:sql=>({bind:(...args)=>({all:()=>({success:true,results:raw.prepare(sql).all(...args).map((row,i)=>i===0?{...row,leaseState:'EXPIRED',leaseId:'orphan'}:row)})})})};
  const malformedIdentity=await readCompanionSixMissionInventory({db:malformedIdentityDb,deviceId:'pc-1',nowMs});
  assert.equal(malformedIdentity.ok,false,'unrecognized state and orphan identity must fail the entire inventory');
  assert.equal(malformedIdentity.reason,'INCONSISTENT_GLOBAL_LEASE_STATE');
  assert.ok(malformedIdentity.missions.every(x=>x.status==='UNKNOWN'&&!x.canReassign));

  const splitCountsDb={prepare:sql=>({bind:(...args)=>({all:()=>({success:true,results:raw.prepare(sql).all(...args).map((row,i)=>({...row,lockedLeaseCount:i===0?1:0}))})})})};
  const splitCounts=await readCompanionSixMissionInventory({db:splitCountsDb,deviceId:'pc-1',nowMs});
  assert.equal(splitCounts.ok,false);
  assert.equal(splitCounts.reason,'INCONSISTENT_GLOBAL_LEASE_STATE');

  // A locked slot not attributed to any of the six canonical missions must
  // remain visibly unavailable, never be treated as an idle device.
  const unlistedDb={prepare:sql=>({bind:(...args)=>({all:()=>({success:true,results:raw.prepare(sql).all(...args).map(row=>({...row,lockedLeaseCount:1}))})})})};
  const unlisted=await readCompanionSixMissionInventory({db:unlistedDb,deviceId:'pc-1',nowMs});
  assert.equal(unlisted.ok,true);
  assert.ok(unlisted.missions.every(x=>x.status==='UNLISTED_MISSION_HOLDS_DEVICE'&&!x.canReassign));




  assert.ok(result.missions.every(x=>x.canReassign===false&&!x.nativeControlVerified&&!x.conversationAliveVerified));
  raw.prepare('INSERT INTO companion_mission_leases(lease_id,device_id,mission_id,capability_hash,state,issued_at,expires_at,heartbeat_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run('lease-000000000001','pc-1','03','a'.repeat(64),'ACTIVE',nowMs-1000,nowMs+30000,nowMs-500,nowMs,nowMs);
  result=await readCompanionSixMissionInventory({db,deviceId:'pc-1',nowMs});
  assert.equal(result.missions[3].status,'RESERVED_NOT_NATIVE_VERIFIED');
  const overlongDb={prepare:sql=>({bind:(...args)=>({all:()=>({success:true,results:raw.prepare(sql).all(...args).map(row=>row.missionId==='03'?{...row,expiresAtMs:row.issuedAtMs+3600001}:row)})})})};
  const overlong=await readCompanionSixMissionInventory({db:overlongDb,deviceId:'pc-1',nowMs});
  assert.equal(overlong.missions[3].status,'INVALID_LEASE_TIMESTAMPS_BUT_LOCKED','leases longer than one hour must never look healthy');
  assert.equal(overlong.missions[3].canReassign,false);

  // D1 responses must not describe a lease as reserved if chronology is impossible.
  for(const field of ['heartbeatAtMs','expiresAtMs']){
   const chronologyDb={prepare:sql=>({bind:(...args)=>({all:()=>({success:true,results:raw.prepare(sql).all(...args).map(row=>row.missionId==='03'?{...row,[field]:field==='heartbeatAtMs'?nowMs-2000:nowMs-1001}:row)})})})};
   const chronology=await readCompanionSixMissionInventory({db:chronologyDb,deviceId:'pc-1',nowMs});
   assert.equal(chronology.ok,true);
   assert.equal(chronology.missions[3].status,'INVALID_LEASE_TIMESTAMPS_BUT_LOCKED');
   assert.equal(chronology.missions[3].canReassign,false);
  }

  const stopped=await readCompanionSixMissionInventory({db,deviceId:'pc-1',nowMs,ownerHalted:true});
  assert.equal(stopped.missions[3].status,'OWNER_STOP_ACTIVE_LEASE_BUT_LOCKED');
  assert.equal(stopped.missions[3].canReassign,false);
  assert.equal(result.missions[2].status,'OTHER_MISSION_HOLDS_DEVICE');
  result=await readCompanionSixMissionInventory({db,deviceId:'pc-1',nowMs:nowMs-2000});
  assert.equal(result.missions[3].status,'CLOCK_BEFORE_ISSUE_BUT_LOCKED');
  assert.equal(result.missions[3].canReassign,false);
  result=await readCompanionSixMissionInventory({db,deviceId:'pc-1',nowMs:nowMs+31000});
  assert.equal(result.missions[3].status,'EXPIRED_BUT_LOCKED');
  assert.equal(result.missions[3].canReassign,false);
  raw.prepare("UPDATE companion_mission_leases SET state='RELEASING'").run();
  result=await readCompanionSixMissionInventory({db,deviceId:'pc-1',nowMs});
  assert.equal(result.missions[3].status,'QUARANTINED');
  assert.equal(result.missions[3].canReassign,false);
  assert.equal((await readCompanionSixMissionInventory({db:{prepare(){throw Error('offline')}},deviceId:'pc-1',nowMs})).ok,false);
 }finally{raw.close();}
});
