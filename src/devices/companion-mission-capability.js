// Draft trusted-server mission capability. No Worker endpoint or Windows authority.
// Issue only after the server has authenticated the orchestration principal and
// checked owner consent. Never accept caller-supplied missionId as authentication.
const enc=new TextEncoder();
const canonical=x=>[x.version,x.deviceId,x.leaseId,x.missionId,x.issuedAtMs,x.expiresAtMs,x.nonce].join('\n');
const hex=a=>Array.from(new Uint8Array(a),b=>b.toString(16).padStart(2,'0')).join('');
const valid=x=>x&&x.version===1&&typeof x.deviceId==='string'&&x.deviceId.length>0&&x.deviceId.length<=128&&
 typeof x.leaseId==='string'&&x.leaseId.length>=16&&x.leaseId.length<=128&&
 ['00','01','02','03','04','05'].includes(x.missionId)&&
 Number.isSafeInteger(x.issuedAtMs)&&Number.isSafeInteger(x.expiresAtMs)&&
 x.issuedAtMs>0&&x.expiresAtMs>x.issuedAtMs&&x.expiresAtMs-x.issuedAtMs<=3600000&&
 typeof x.nonce==='string'&&/^[a-f0-9]{32}$/.test(x.nonce);
async function mac(secret,payload){
 if(!(secret instanceof Uint8Array)||secret.byteLength<32)throw Error('INVALID_SERVER_SECRET');
 const key=await crypto.subtle.importKey('raw',secret,{name:'HMAC',hash:'SHA-256'},false,['sign']);
 return hex(await crypto.subtle.sign('HMAC',key,enc.encode(canonical(payload))));
}
export async function issueDraftMissionCapability({secret,payload,trustedOrchestrator=false}={}){
 if(!trustedOrchestrator||!valid(payload))return null;
 return Object.freeze({...payload,signature:await mac(secret,payload)});
}
export async function verifyDraftMissionCapability({secret,token,deviceId,leaseId,missionId,nowMs}={}){
 if(!valid(token)||!Number.isSafeInteger(nowMs)||nowMs<token.issuedAtMs||nowMs>=token.expiresAtMs||
 token.deviceId!==deviceId||token.leaseId!==leaseId||token.missionId!==missionId||
 typeof token.signature!=='string'||!/^[a-f0-9]{64}$/.test(token.signature))return false;
 // Verification uses WebCrypto's constant-time HMAC verification rather than a JS string comparison.
 if(!(secret instanceof Uint8Array)||secret.byteLength<32)return false;
 const key=await crypto.subtle.importKey('raw',secret,{name:'HMAC',hash:'SHA-256'},false,['verify']);
 const bytes=Uint8Array.from(token.signature.match(/../g),h=>parseInt(h,16));
 return crypto.subtle.verify('HMAC',key,bytes,enc.encode(canonical(token)));
}
