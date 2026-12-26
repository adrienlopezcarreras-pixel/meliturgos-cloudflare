// Fixed tuples, detached P-256 signatures and independently configured trust.
// Verification does not consume a grant or authorize an effect.
const encoder=new TextEncoder();
const fail=code=>{throw Object.assign(new Error(code),{code,status:409});};
export const receiptBytes=tuple=>encoder.encode(JSON.stringify(tuple));
export const receiptSha256=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
export const sameReceiptKeys=(obj,keys)=>!!obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k));
export async function independentKeyIdentity(jwk) {
  if(!jwk||jwk.kty!=='EC'||jwk.crv!=='P-256'||Object.hasOwn(jwk,'d')||
     !/^[A-Za-z0-9_-]{43}$/.test(jwk.x||'')||!/^[A-Za-z0-9_-]{43}$/.test(jwk.y||''))
    fail('INDEPENDENT_RECEIPT_KEY_INVALID');
  return receiptSha256(receiptBytes(['EC','P-256',jwk.x,jwk.y]));
}
export async function verifyIndependentSignature({jwk,expectedKeySha256,tuple,signature}={}) {
  const identity=await independentKeyIdentity(jwk);
  if(identity!==expectedKeySha256)fail('INDEPENDENT_RECEIPT_KEY_MISMATCH');
  if(typeof signature!=='string'||signature.length!==88||! /^[A-Za-z0-9+/]+={2}$/.test(signature))
    fail('INDEPENDENT_RECEIPT_SIGNATURE_INVALID');
  let raw;
  try{raw=atob(signature);}catch{fail('INDEPENDENT_RECEIPT_SIGNATURE_INVALID');}
  if(raw.length!==64||btoa(raw)!==signature)fail('INDEPENDENT_RECEIPT_SIGNATURE_INVALID');
  const key=await crypto.subtle.importKey('jwk',{kty:'EC',crv:'P-256',x:jwk.x,y:jwk.y},{name:'ECDSA',namedCurve:'P-256'},false,['verify']).catch(()=>fail('INDEPENDENT_RECEIPT_KEY_INVALID'));
  if(!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,Uint8Array.from(raw,c=>c.charCodeAt(0)),receiptBytes(tuple)))
    fail('INDEPENDENT_RECEIPT_SIGNATURE_INVALID');
  return identity;
}
export function checkReceiptLifetime(issued,expires,now,maxMs) {
  if(!Number.isSafeInteger(issued)||!Number.isSafeInteger(expires)||!Number.isSafeInteger(now)||
    issued<=0||issued>now||expires<=now||expires-issued>maxMs||expires<=issued)
    fail('INDEPENDENT_RECEIPT_TIME_INVALID');
}
