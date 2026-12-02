// VIA ONE — WebAuthn authentication ceremony. Developed by Adrien Lopez.
// Integrates the SimpleWebAuthn server API through a trusted host port.
// Enrollment, rate limiting, HTTP and credential persistence are host responsibilities.
const check=(v,code)=>{if(!v)throw Object.assign(Error(code),{code});};
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&!/[^A-Za-z0-9._:-]/.test(x)&&/^[A-Za-z0-9]/.test(x);
const b64=x=>typeof x==='string'&&x.length>=1&&x.length<=2048&&!/[^A-Za-z0-9_-]/.test(x);
const counter=x=>Number.isSafeInteger(x)&&x>=0&&x<=4294967295;
const fields=['tenant_id','workspace_id','owner_id','device_id','binding_id'];
function context(x){
 check(x&&fields.every(k=>id(x[k]))&&['founder','commercial'].includes(x.edition)&&typeof x.temporary==='boolean','VIA_PASSKEY_CONTEXT_INVALID');
 return Object.fromEntries([...fields,'edition','temporary'].map(k=>[k,x[k]]));
}
function same(a,b){return JSON.stringify(context(a))===JSON.stringify(context(b));}
export function createPasskeyAuthentication({rpID,origin,webAuthn,challenges,credentials,resolveContext,cryptoProvider=globalThis.crypto,now=()=>Date.now()}={}){
 const u=new URL(origin);
 check(u.protocol==='https:'&&u.origin===origin&&typeof rpID==='string'&&(u.hostname===rpID||u.hostname.endsWith('.'+rpID)),'VIA_PASSKEY_ORIGIN_INVALID');
 check(webAuthn&&['generateAuthenticationOptions','verifyAuthenticationResponse'].every(k=>typeof webAuthn[k]==='function')&&challenges&&['create','consume'].every(k=>typeof challenges[k]==='function')&&credentials&&['find','advance'].every(k=>typeof credentials[k]==='function')&&typeof resolveContext==='function'&&typeof cryptoProvider?.getRandomValues==='function','VIA_PASSKEY_CONFIG_INVALID');
 function clock(){const t=now();check(Number.isSafeInteger(t)&&t>=0&&t<=Number.MAX_SAFE_INTEGER-120000,'VIA_PASSKEY_CLOCK_INVALID');return t;}
 function random(){return Array.from(cryptoProvider.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,'0')).join('');}
 return Object.freeze({
  async begin(request){
   const c=context(await resolveContext(request));
   const options=await webAuthn.generateAuthenticationOptions({rpID,userVerification:'required',timeout:120000});
   check(b64(options?.challenge)&&options.challenge.length>=32&&options.rpId===rpID&&options.userVerification==='required','VIA_PASSKEY_OPTIONS_INVALID');
   const issued=clock(),challenge_id=random();
   check(await challenges.create({challenge_id,challenge:options.challenge,context:c,issued_at:issued,expires_at:issued+120000})===true,'VIA_PASSKEY_CHALLENGE_CONFLICT');
   return {challenge_id,options};
  },
  async verify(request,{challenge_id,response}={}){
   const c=context(await resolveContext(request));
   check(typeof challenge_id==='string'&&challenge_id.length===64&&!/[^a-f0-9]/.test(challenge_id)&&response&&b64(response.id)&&response.rawId===response.id&&response.type==='public-key','VIA_PASSKEY_RESPONSE_INVALID');
   // The store must atomically consume only a matching, unexpired challenge.
   const t=clock(),row=await challenges.consume(challenge_id,c,t);
   check(row&&row.challenge_id===challenge_id&&same(row.context,c)&&b64(row.challenge)&&Number.isSafeInteger(row.issued_at)&&Number.isSafeInteger(row.expires_at)&&row.expires_at-row.issued_at===120000&&row.issued_at<=t&&t<row.expires_at,'VIA_PASSKEY_CHALLENGE_DENIED');
   // A registered credential is bound to the exact account by the host store.
   const k=await credentials.find(c,response.id);
   check(k&&k.id===response.id&&k.owner_id===c.owner_id&&k.tenant_id===c.tenant_id&&k.active===true&&k.publicKey instanceof Uint8Array&&k.publicKey.length>0&&k.publicKey.length<=4096&&counter(k.counter)&&id(k.revision)&&b64(k.userHandle)&&response.response?.userHandle===k.userHandle,'VIA_PASSKEY_CREDENTIAL_DENIED');
   const result=await webAuthn.verifyAuthenticationResponse({response,expectedChallenge:row.challenge,expectedOrigin:origin,expectedRPID:rpID,credential:{id:k.id,publicKey:k.publicKey,counter:k.counter},requireUserVerification:true});
   const info=result?.authenticationInfo;
   check(result?.verified===true&&info?.userVerified===true&&info.credentialID===k.id&&info.origin===origin&&info.rpID===rpID&&counter(info.newCounter)&&(info.newCounter>k.counter||(info.newCounter===0&&k.counter===0)),'VIA_PASSKEY_VERIFICATION_FAILED');
   check(same(c,await resolveContext(request))&&clock()<row.expires_at,'VIA_PASSKEY_CONTEXT_CHANGED');
   // Compare and advance on credential revision, including zero-counter passkeys.
   check(await credentials.advance(c,k.id,k.revision,info.newCounter)===true,'VIA_PASSKEY_CREDENTIAL_CHANGED');
   const verified_at=clock();
   check(verified_at<row.expires_at&&same(c,await resolveContext(request)),'VIA_PASSKEY_CONTEXT_CHANGED');
   return {tenant_id:c.tenant_id,workspace_id:c.workspace_id,owner_id:c.owner_id,device_id:c.device_id,edition:c.edition,temporary:c.temporary,method:'passkey',credential_id:k.id,credential_rp_id:rpID,authentication_id:challenge_id,verified_at};
  }
 });
}
