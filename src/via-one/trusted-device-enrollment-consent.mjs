// VIA ONE — explicit passkey consent for device enrollment. Developed by Adrien Lopez.
import {createPasskeyAuthentication} from './passkey-authentication.js';
import {createTrustedDeviceEnrollment} from './d1-trusted-device-enrollment.mjs';
const fields=['tenant_id','workspace_id','owner_id','device_id','edition'];
const ref=x=>typeof x==='string'&&x.length===64&&!/[^a-f0-9]/.test(x);
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
// Host-only composition. The browser must show the exact descriptor before beginApproval.
// resolveSession is a trusted session resolver, never a client-provided principal.
export function createTrustedDeviceEnrollmentWithConsent({db,origin,rpID,resolveSession,reserveAttempt,cryptoProvider=globalThis.crypto,now=()=>Date.now(),...ports}={}){
 if(typeof resolveSession!=='function'||typeof reserveAttempt!=='function')throw Error('VIA_DEVICE_CONSENT_CONFIG_INVALID');
 function descriptor(message){
  if(typeof message!=='string'||message.length>1024)throw Error('VIA_DEVICE_DESCRIPTOR_INVALID');
  const a=JSON.parse(message),t=now();
  if(!Array.isArray(a)||a.length!==10||JSON.stringify(a)!==message||a[0]!=='via.device.enrollment.v1'||a[1]!==origin||!a.slice(2,6).every(id)||!['founder','commercial'].includes(a[6])||!ref(a[7])||!ref(a[8])||!Number.isSafeInteger(t)||!Number.isSafeInteger(a[9])||a[9]<=t||a[9]-t>120000)throw Error('VIA_DEVICE_DESCRIPTOR_INVALID');
  return Object.freeze({...Object.fromEntries(fields.map((k,i)=>[k,a[i+2]])),key_id:a[7],challenge_id:a[8],message});
 }
 async function parent(request,d){
  const s=await resolveSession(request),t=now();
  if(!s||!id(s.session_id)||!fields.slice(0,4).every(k=>id(s[k]))||s.method!=='passkey'||s.temporary!==false||s.device_id===d.device_id||!fields.filter(k=>k!=='device_id').every(k=>s[k]===d[k])||!Number.isSafeInteger(t)||!Number.isSafeInteger(s.issued_at)||!Number.isSafeInteger(s.expires_at)||s.issued_at>t||s.expires_at<=t)throw Error('VIA_DEVICE_APPROVER_DENIED');
  const row=await db.prepare('SELECT credential_id,credential_rp_id FROM via_identity_live_sessions_v3 WHERE session_id=? AND tenant_id=? AND workspace_id=? AND owner_id=? AND device_id=? AND edition=? AND method=\'passkey\' AND temporary=0 AND issued_at=? AND expires_at=?').bind(s.session_id,...fields.map(k=>s[k]),s.issued_at,s.expires_at).first();
  if(!row||typeof row.credential_id!=='string'||!row.credential_id||row.credential_rp_id!==rpID)throw Error('VIA_DEVICE_APPROVER_DENIED');
  return Object.freeze({...Object.fromEntries(fields.map(k=>[k,s[k]])),session_id:s.session_id,issued_at:s.issued_at,expires_at:s.expires_at,credential_id:row.credential_id,credential_rp_id:row.credential_rp_id});
 }
 async function context({request,message}){
  const d=descriptor(message),s=await parent(request,d);
  const binding_id=hex(new Uint8Array(await cryptoProvider.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['via.device.enrollment.consent.v1',s,message])))));
  return {...Object.fromEntries(fields.map(k=>[k,s[k]])),binding_id,temporary:false};
 }
 const passkeys=createPasskeyAuthentication({...ports,origin,rpID,cryptoProvider,now,resolveContext:context});
 const enrollment=createTrustedDeviceEnrollment({db,origin,cryptoProvider,now,reserveAttempt:envelope=>reserveAttempt(envelope.request),resolveApproval:async(envelope,expected)=>{
  const d=descriptor(expected.message),s=await parent(envelope.request,d),args={request:envelope.request,message:d.message};
  const proof=await passkeys.verify(args,envelope.consent),after=await parent(envelope.request,d);
  // Use the same credential as the parent session: its revocation is rechecked by the enrollment SQL transaction.
  if(JSON.stringify(s)!==JSON.stringify(after)||proof.credential_id!==s.credential_id||proof.credential_rp_id!==s.credential_rp_id)return null;
  return {approved:true,method:'passkey',action:'enroll_trusted_device',message:d.message,approval_id:proof.authentication_id,session_id:s.session_id,approver_device:s.device_id,verified_at:proof.verified_at};
 }});
 return Object.freeze({
  async reserveProfile(request){try{return await enrollment.reserveProfile({request},await resolveSession(request));}catch{return null;}},
  begin:(request,target,raw)=>enrollment.begin({request},target,raw),
  async beginApproval(request,message){try{descriptor(message);if(await reserveAttempt(request)!==true)return null;return await passkeys.begin({request,message});}catch{return null;}},
  finish:(request,deviceProof,consent)=>enrollment.finish({request,consent},deviceProof)
 });
}
