// VIA ONE — action-bound consent using the existing WebAuthn ceremony.
// Developed by Adrien Lopez. Trusted host constructs spec and resolves session.
import {createPasskeyAuthentication} from './passkey-authentication.js';
const ids=['tenant_id','workspace_id','owner_id','device_id','session_id','broker_owner','target_device_id'];
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
const ref=x=>typeof x==='string'&&x.length===64&&!/[^a-f0-9]/.test(x);
const identity=['tenant_id','workspace_id','owner_id','device_id','session_id','edition'];
const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
function canonical(s){
 if(!s||!ids.every(k=>id(s[k]))||s.edition!=='founder'||!['companion:powershell','mel:execute'].includes(s.scope))throw Error('VIA_CONSENT_SPEC_INVALID');
 const create=s.action==='create_broker_mapping_from_session';
 if(!create&&s.action!=='revoke_broker_mapping_from_session')throw Error('VIA_CONSENT_SPEC_INVALID');
 const keys=['action',...ids,'edition','scope',...(create?['approval_id','ttl_seconds']:['mapping_id'])];
 if(Object.keys(s).length!==keys.length||!keys.every(k=>Object.hasOwn(s,k))||(create?(!ref(s.approval_id)||!Number.isSafeInteger(s.ttl_seconds)||s.ttl_seconds<60||s.ttl_seconds>2592000):!ref(s.mapping_id)))throw Error('VIA_CONSENT_SPEC_INVALID');
 return Object.freeze(Object.fromEntries(keys.map(k=>[k,s[k]])));
}
export function createMappingConsent({resolveSession,reserveAttempt,cryptoProvider=globalThis.crypto,now=()=>Date.now(),...ports}={}){
 if(typeof resolveSession!=='function'||typeof reserveAttempt!=='function'||!cryptoProvider?.subtle||typeof now!=='function')throw Error('VIA_CONSENT_CONFIG_INVALID');
 const tickets=new WeakMap();
 async function context({request,spec}){
  const s=await resolveSession(request),t=now();
  if(!s||!identity.every(k=>s[k]===spec[k])||s.method!=='passkey'||s.temporary!==false||!Number.isSafeInteger(t)||t<0||!Number.isSafeInteger(s.issued_at)||s.issued_at<0||s.issued_at>t||t-s.issued_at>=300000||!Number.isSafeInteger(s.expires_at)||s.expires_at<=t)throw Error('VIA_CONSENT_SESSION_DENIED');
  const binding_id=hex(new Uint8Array(await cryptoProvider.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['via.mapping.consent.v1',spec,s.issued_at,s.expires_at])))));
  return {...Object.fromEntries(identity.filter(k=>k!=='session_id').map(k=>[k,s[k]])),binding_id,temporary:false};
 }
 const passkeys=createPasskeyAuthentication({...ports,cryptoProvider,now,resolveContext:context});
 return Object.freeze({
  async begin(request,input){const spec=canonical(input);if(await reserveAttempt(request)!==true)throw Error('VIA_CONSENT_RATE_DENIED');return passkeys.begin({request,spec});},
  async verify(request,input,evidence){
   if(!(request instanceof Request))return false;tickets.delete(request);
   try{const spec=canonical(input);if(await reserveAttempt(request)!==true)return false;const before=await context({request,spec});const proof=await passkeys.verify({request,spec},evidence);const after=await context({request,spec});
    if(before.binding_id!==after.binding_id||proof.method!=='passkey'||proof.temporary!==false)return false;
    tickets.set(request,{spec,binding_id:after.binding_id,verified_at:proof.verified_at});return true;
   }catch{return false;}
  },
  async authorizeChange(request,input){
   if(!(request instanceof Request))return false;const ticket=tickets.get(request);tickets.delete(request);if(!ticket)return false;
   try{const spec=canonical(input);if(JSON.stringify(ticket.spec)!==JSON.stringify(spec))return false;const current=await context({request,spec}),t=now();return current.binding_id===ticket.binding_id&&Number.isSafeInteger(t)&&t>=ticket.verified_at&&t-ticket.verified_at<30000;}catch{return false;}
  }
 });
}
