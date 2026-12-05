import {verifyNativeQuiescenceMac} from './companion-native-quiescence-mac.js';

// Internal staging only; never export as an HTTP/MCP endpoint.
// Caller must authenticate the native device session, resolve its device key
// from trusted storage, and supply persisted owner STOP timestamp.
// A staged nonce is NOT receipt reconciliation or lease release.
export async function stageNativeQuiescenceNonce({
 report, deviceId, leaseId, ownerStoppedAtMs, nowMs, deviceKey, db, insertSql
}={}) {
 if (!db?.prepare || typeof insertSql!=='string' || !insertSql.trim())
  return {staged:false,reason:'STORAGE_UNAVAILABLE'};
 if (!Number.isSafeInteger(ownerStoppedAtMs))
  return {staged:false,reason:'OWNER_STOP_NOT_CONFIRMED'};
 const result=await verifyNativeQuiescenceMac(report,{
  deviceId,leaseId,minStoppedAt:ownerStoppedAtMs,nowMs
 },deviceKey);
 if(!result.verified)return {staged:false,reason:result.reason};
 try {
  const write=await db.prepare(insertSql).bind(
   report.device_id,report.nonce,report.lease_id,
   report.stopped_at_ms,report.last_receipt_digest,nowMs
  ).run();
  if(write?.success===false || Number(write?.meta?.changes)!==1)
   return {staged:false,reason:'NONCE_REPLAY_OR_LEASE_NOT_QUARANTINED'};
  return {staged:true,reason:'NONCE_STAGED_ONLY',canRelease:false};
 } catch {
  return {staged:false,reason:'NONCE_STORAGE_FAILED'};
 }
}
