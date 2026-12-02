// VIA ONE — opaque sessions shared by MEL and VIA. Developed by Adrien Lopez.
// Trusted authentication/membership ports only. No HTTP route or password handling.
const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const HEX=/^[a-f0-9]{64}$/;
const methods=new Set(['passkey','password_totp']);
const validId=x=>typeof x==='string'&&ID.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
const check=(v,code)=>{if(!v)throw Object.assign(Error(code),{code});};
const integer=x=>Number.isSafeInteger(x)&&x>=0;
const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
const scopeKeys=['tenant_id','workspace_id','owner_id','device_id'];
function principal(p){
 check(p&&scopeKeys.every(k=>validId(p[k]))&&['founder','commercial'].includes(p.edition)&&methods.has(p.method),'VIA_SESSION_PRINCIPAL_INVALID');
 return Object.fromEntries([...scopeKeys,'edition','method'].map(k=>[k,p[k]]));
}
function factor(r){
 if(r.method==='password_totp')return r.credential_id==null&&r.credential_rp_id==null&&validId(r.totp_factor_id)&&integer(r.password_revision)&&r.password_revision>0?{credential_id:null,credential_rp_id:null,totp_factor_id:r.totp_factor_id,password_revision:r.password_revision}:null;
 return r.totp_factor_id==null&&r.password_revision==null&&typeof r.credential_id==='string'&&r.credential_id.length>=1&&r.credential_id.length<=2048&&!/[^A-Za-z0-9_-]/.test(r.credential_id)&&typeof r.credential_rp_id==='string'&&r.credential_rp_id.length>=1&&r.credential_rp_id.length<=253&&!/[^a-z0-9.-]/.test(r.credential_rp_id)?{credential_id:r.credential_id,credential_rp_id:r.credential_rp_id,totp_factor_id:null,password_revision:null}:null;
}
function projection(r){return Object.freeze({...principal(r),session_id:r.session_id,issued_at:r.issued_at,expires_at:r.expires_at,temporary:r.temporary});}
export function createIdentitySessions({store,verifyAuthentication,checkMembership,cryptoProvider=globalThis.crypto,now=()=>Date.now()}={}){
 check(store&&['issue','find','revoke'].every(k=>typeof store[k]==='function')&&typeof verifyAuthentication==='function'&&typeof checkMembership==='function'&&cryptoProvider?.subtle&&typeof cryptoProvider.getRandomValues==='function','VIA_SESSION_CONFIG_INVALID');
 function clock(){const t=now();check(integer(t),'VIA_SESSION_CLOCK_INVALID');return t;}
 function random(){return hex(cryptoProvider.getRandomValues(new Uint8Array(32)));}
 async function hash(token){return hex(new Uint8Array(await cryptoProvider.subtle.digest('SHA-256',new TextEncoder().encode(token))));}
 async function allowed(p){return await checkMembership(Object.freeze({...p}))===true;}
 return Object.freeze({
  async issue(evidence){
   // The verifier must consume a genuine passkey or password+TOTP assertion
   // and bind it to a server-resolved tenant, workspace, owner and device.
   const verified=await verifyAuthentication(evidence);
   const proof=verified&&{...verified};
   const p=principal(proof),t=clock();
   check(validId(proof.authentication_id)&&integer(proof.verified_at)&&proof.verified_at<=t&&t-proof.verified_at<=60000&&typeof proof.temporary==='boolean','VIA_SESSION_PROOF_INVALID');
   const f=factor(proof);check(f,'VIA_SESSION_FACTOR_INVALID');
   check(await allowed(p),'VIA_SESSION_MEMBERSHIP_DENIED');
   const issued=clock();
   check(issued>=t&&issued-proof.verified_at<=60000,'VIA_SESSION_PROOF_EXPIRED');
   const expires=issued+(proof.temporary?15:60)*60000;
   check(integer(expires),'VIA_SESSION_CLOCK_INVALID');
   const token=random(),r={...p,...f,session_id:random(),authentication_id:proof.authentication_id,token_hash:await hash(token),issued_at:issued,expires_at:expires,temporary:proof.temporary};
   check(await store.issue(r)===true,'VIA_SESSION_ISSUE_DENIED');
   return {token,session:projection(r)};
  },
  async resolve(token){
   if(typeof token!=='string'||token.length!==64||!HEX.test(token))return null;
   const digest=await hash(token),r=await store.find(digest),t=clock();
   if(!r||r.revoked_at!==null||r.token_hash!==digest||!integer(r.issued_at)||!integer(r.expires_at)||r.issued_at>t||r.expires_at<=t||!validId(r.session_id)||typeof r.temporary!=='boolean')return null;
   const p=principal(r),f=factor(r);
   if(!f||!await allowed(p))return null;
   // Check revocation again after the external membership lookup.
   const latest=await store.find(digest),end=clock();
   if(!latest||latest.revoked_at!==null||latest.expires_at!==r.expires_at||latest.issued_at!==r.issued_at||latest.session_id!==r.session_id||latest.token_hash!==digest||end<t||end>=r.expires_at||JSON.stringify(principal(latest))!==JSON.stringify(p)||JSON.stringify(factor(latest))!==JSON.stringify(f)||latest.temporary!==r.temporary)return null;
   return projection(r);
  },
  async revoke(token){
   if(typeof token!=='string'||token.length!==64||!HEX.test(token))return false;
   return await store.revoke(await hash(token),clock())===true;
  }
 });
}
