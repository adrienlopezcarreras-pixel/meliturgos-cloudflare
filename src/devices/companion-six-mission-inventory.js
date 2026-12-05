// Read-only D1 observation for six VIA missions. This never grants input,
// releases a lease, or infers whether a ChatGPT conversation is alive.
const MISSIONS=Object.freeze(['00','01','02','03','04','05']);
export async function readCompanionSixMissionInventory({db,deviceId,nowMs,ownerHalted=false}={}){
 const unavailable=reason=>Object.freeze({ok:false,reason,deviceId:typeof deviceId==='string'?deviceId:null,
  missions:MISSIONS.map(missionId=>Object.freeze({missionId,status:'UNKNOWN',nativeControlVerified:false,conversationAliveVerified:false,canReassign:false}))});
 if(!db||typeof db.prepare!=='function'||typeof deviceId!=='string'||deviceId.length<1||deviceId.length>128||
  !Number.isSafeInteger(nowMs)||nowMs<=0||typeof ownerHalted!=='boolean')return unavailable('INVALID_INVENTORY_CONTEXT');
 try{
  // SQL intentionally lists all six canonical missions and keeps quarantine
  // visible. The D1 query must not mutate lease state or infer native idleness.
  const sql=`WITH missions(mission_id) AS (VALUES ('00'),('01'),('02'),('03'),('04'),('05'))
 SELECT missions.mission_id AS missionId, l.lease_id AS leaseId, l.state AS leaseState,
 l.issued_at AS issuedAtMs, l.expires_at AS expiresAtMs, l.heartbeat_at AS heartbeatAtMs,
 (SELECT COUNT(*) FROM companion_mission_leases x
  WHERE x.device_id=?1 AND x.state IN ('ACTIVE','RELEASING')) AS lockedLeaseCount
 FROM missions LEFT JOIN companion_mission_leases l
 ON l.device_id=?1 AND l.mission_id=missions.mission_id AND l.state IN ('ACTIVE','RELEASING')
 ORDER BY missions.mission_id`;
  const result=await db.prepare(sql).bind(deviceId).all();
  // Cloudflare D1 .all() returns {results:[...]}; node:sqlite test adapters may return rows directly.
  if(!Array.isArray(result)&&result?.success===false)return unavailable('D1_INVENTORY_QUERY_FAILED');
  const rows=Array.isArray(result)?result:result?.results;
  if(!Array.isArray(rows)||rows.length!==6||rows.some((row,i)=>row?.missionId!==MISSIONS[i]))return unavailable('INVALID_INVENTORY_ROWS');
  // The aggregate lock count must agree across all six rows. A single locked
  // lease cannot simultaneously belong to multiple canonical missions.
  const counts=rows.map(row=>row.lockedLeaseCount);
  const count=counts[0];
  const visibleLeases=rows.filter(row=>row.leaseState==='ACTIVE'||row.leaseState==='RELEASING').length;
  if(counts.some(value=>value!==count)||!Number.isSafeInteger(count)||count<0||count>1||
   visibleLeases>count||rows.some(row=>{
    const hasLease=row.leaseState==='ACTIVE'||row.leaseState==='RELEASING';
    return hasLease?typeof row.leaseId!=='string'||row.leaseId.length===0||count!==1:
     row.leaseState!==null||row.leaseId!==null;
   }))return unavailable('INCONSISTENT_GLOBAL_LEASE_STATE');
  const missions=rows.map(row=>{
   // Null/missing D1 counts must never coerce to zero (apparently unlocked).
   const locked=row.lockedLeaseCount;
   const hasLease=row.leaseState==='ACTIVE'||row.leaseState==='RELEASING';
   const identityConsistent=hasLease
    ? typeof row.leaseId==='string'&&row.leaseId.length>0&&locked===1
    : row.leaseState===null&&row.leaseId===null;
   const status=typeof locked!=='number'||!Number.isSafeInteger(locked)||locked<0||locked>1||!identityConsistent?'INCONSISTENT_LOCK_STATE':
    row.leaseState==='RELEASING'?'QUARANTINED':
    row.leaseState==='ACTIVE'&&ownerHalted===true?'OWNER_STOP_ACTIVE_LEASE_BUT_LOCKED':
    row.leaseState==='ACTIVE'&&(!Number.isSafeInteger(row.issuedAtMs)||!Number.isSafeInteger(row.expiresAtMs)||!Number.isSafeInteger(row.heartbeatAtMs)||row.issuedAtMs<=0||row.expiresAtMs<=row.issuedAtMs||row.heartbeatAtMs<row.issuedAtMs||row.heartbeatAtMs>row.expiresAtMs||row.expiresAtMs-row.issuedAtMs>3600000)?'INVALID_LEASE_TIMESTAMPS_BUT_LOCKED':
    row.leaseState==='ACTIVE'&&nowMs<row.issuedAtMs?'CLOCK_BEFORE_ISSUE_BUT_LOCKED':
    row.leaseState==='ACTIVE'&&Number(row.expiresAtMs)<=nowMs?'EXPIRED_BUT_LOCKED':
    row.leaseState==='ACTIVE'&&(Number(row.heartbeatAtMs)>nowMs||nowMs-Number(row.heartbeatAtMs)>35000)?'HEARTBEAT_INVALID_BUT_LOCKED':
    row.leaseState==='ACTIVE'?'RESERVED_NOT_NATIVE_VERIFIED':
    locked===1&&visibleLeases===0?'UNLISTED_MISSION_HOLDS_DEVICE':
    locked===1?'OTHER_MISSION_HOLDS_DEVICE':
    ownerHalted===true?'OWNER_STOP_NO_ACTIVE_LEASE_NOT_PROOF_OF_IDLE':'NO_ACTIVE_LEASE_NOT_PROOF_OF_IDLE';
   return Object.freeze({missionId:row.missionId,status,leaseId:row.leaseId??null,
    nativeControlVerified:false,conversationAliveVerified:false,canReassign:false});
  });
  return Object.freeze({ok:true,deviceId,observedAtMs:nowMs,missions:Object.freeze(missions)});
 }catch{return unavailable('D1_INVENTORY_UNAVAILABLE');}
}
