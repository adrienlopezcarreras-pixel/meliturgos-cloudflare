import { validateNativeQuiescenceShape } from './companion-native-quiescence-shape.js';

// Canonical order is part of the future native/Worker protocol. This verifier
// authenticates a device report only when the caller supplies the device-bound
// secret from a trusted server store. It does NOT prove native quiescence,
// receipt reconciliation, nonce uniqueness or permission to release a lease.
export function canonicalNativeQuiescencePayload(report) {
 const {device_id,lease_id,nonce,schema,stopped_at_ms,active_commands,last_receipt_digest}=report;
 return JSON.stringify({device_id,lease_id,nonce,schema,stopped_at_ms,active_commands,last_receipt_digest});
}
export async function verifyNativeQuiescenceMac(report,options,rawKey) {
 const shape=validateNativeQuiescenceShape(report,options);
 if(!shape.valid)return {verified:false,reason:'INVALID_SHAPE',errors:shape.errors};
 if(!(rawKey instanceof Uint8Array)||rawKey.length<32)
  return {verified:false,reason:'DEVICE_KEY_UNAVAILABLE'};
 if(!globalThis.crypto?.subtle)return {verified:false,reason:'CRYPTO_UNAVAILABLE'};
 try {
  const key=await globalThis.crypto.subtle.importKey('raw',rawKey,{name:'HMAC',hash:'SHA-256'},false,['verify']);
  const sig=Uint8Array.from(report.signature.match(/../g),v=>parseInt(v,16));
  const ok=await globalThis.crypto.subtle.verify('HMAC',key,sig,new TextEncoder().encode(canonicalNativeQuiescencePayload(report)));
  return {verified:ok,reason:ok?'MAC_VERIFIED_ONLY':'BAD_SIGNATURE'};
 } catch {
  return {verified:false,reason:'VERIFICATION_FAILED'};
 }
}
