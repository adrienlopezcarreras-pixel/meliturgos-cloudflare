// VIA ONE — passkey enrollment orchestration. Developed by Adrien Lopez.
// Trusted host must enforce recent authentication and explicit enrollment consent,
// including atomic admission at commitRegistration. No public routes here.
const check=(v,code)=>{if(!v)throw Object.assign(Error(code),{code});};
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
const b64=x=>typeof x==='string'&&x.length>=1&&x.length<=2048&&!/[^A-Za-z0-9_-]/.test(x);
const fields=['tenant_id','workspace_id','owner_id','device_id','session_id','approval_id'];
const encode=b=>btoa(String.fromCharCode(...b)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
function handleBytes(s){
 check(b64(s)&&s.length===43,'VIA_ENROLL_HANDLE_INVALID');
 const b=Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')+'='),c=>c.charCodeAt(0));
 check(b.length===32&&encode(b)===s,'VIA_ENROLL_HANDLE_INVALID');return b;
}
export function createPasskeyEnrollment({rpID,origin,webAuthn,challenges,resolveEnrollment,commitRegistration,cryptoProvider=globalThis.crypto,now=()=>Date.now()}={}){
 const u=new URL(origin);
 check(u.protocol==='https:'&&u.origin===origin&&typeof rpID==='string'&&u.hostname===rpID,'VIA_ENROLL_ORIGIN_INVALID');
 check(webAuthn&&['generateRegistrationOptions','verifyRegistrationResponse'].every(k=>typeof webAuthn[k]==='function')&&challenges&&['create','consume'].every(k=>typeof challenges[k]==='function')&&typeof resolveEnrollment==='function'&&typeof commitRegistration==='function'&&typeof cryptoProvider?.getRandomValues==='function','VIA_ENROLL_CONFIG_INVALID');
 function clock(){const t=now();check(Number.isSafeInteger(t)&&t>=0&&t<=Number.MAX_SAFE_INTEGER-120000,'VIA_ENROLL_CLOCK_INVALID');return t;}
 async function scope(request){
  const c=await resolveEnrollment(request),t=clock();
  check(c&&fields.every(k=>id(c[k]))&&['founder','commercial'].includes(c.edition)&&c.temporary===false&&c.approved===true&&['passkey','password_totp'].includes(c.method)&&Number.isSafeInteger(c.verified_at)&&c.verified_at<=t&&t-c.verified_at<=300000,'VIA_ENROLL_ADMISSION_DENIED');
  handleBytes(c.user_handle);
  return Object.fromEntries([...fields,'edition','method','verified_at','user_handle'].map(k=>[k,c[k]]).concat([['purpose','passkey_enrollment']]));
 }
 const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 return Object.freeze({
  async begin(request){
   const c=await scope(request);
   const options=await webAuthn.generateRegistrationOptions({rpName:'VIA ONE',rpID,userName:c.owner_id,userID:handleBytes(c.user_handle),attestationType:'none',timeout:120000,authenticatorSelection:{residentKey:'required',userVerification:'required'}});
   check(b64(options?.challenge)&&options.challenge.length>=32&&options.rp?.id===rpID&&options.user?.id===c.user_handle&&options.authenticatorSelection?.residentKey==='required'&&options.authenticatorSelection?.userVerification==='required','VIA_ENROLL_OPTIONS_INVALID');
   check(same(c,await scope(request)),'VIA_ENROLL_CONTEXT_CHANGED');
   const t=clock(),challenge_id=Array.from(cryptoProvider.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,'0')).join('');
   check(await challenges.create({challenge_id,challenge:options.challenge,context:c,issued_at:t,expires_at:t+120000})===true,'VIA_ENROLL_CHALLENGE_CONFLICT');
   return {challenge_id,options};
  },
  async finish(request,{challenge_id,response}={}){
   const c=await scope(request),t=clock();
   check(typeof challenge_id==='string'&&challenge_id.length===64&&!/[^a-f0-9]/.test(challenge_id)&&response&&b64(response.id)&&response.rawId===response.id&&response.type==='public-key','VIA_ENROLL_RESPONSE_INVALID');
   const row=await challenges.consume(challenge_id,c,t);
   check(row&&row.challenge_id===challenge_id&&same(row.context,c)&&b64(row.challenge)&&Number.isSafeInteger(row.issued_at)&&Number.isSafeInteger(row.expires_at)&&row.expires_at-row.issued_at===120000&&row.issued_at<=t&&t<row.expires_at,'VIA_ENROLL_CHALLENGE_DENIED');
   const result=await webAuthn.verifyRegistrationResponse({response,expectedChallenge:row.challenge,expectedOrigin:origin,expectedRPID:rpID,requireUserVerification:true});
   const info=result?.registrationInfo,k=info?.credential;
   check(result?.verified===true&&info?.userVerified===true&&info.origin===origin&&info.rpID===rpID&&k?.id===response.id&&k.publicKey instanceof Uint8Array&&k.publicKey.length>=1&&k.publicKey.length<=4096&&Number.isSafeInteger(k.counter)&&k.counter>=0&&k.counter<=4294967295,'VIA_ENROLL_VERIFICATION_FAILED');
   const credential={id:k.id,userHandle:c.user_handle,publicKey:new Uint8Array(k.publicKey),counter:k.counter};
   check(same(c,await scope(request))&&clock()<row.expires_at,'VIA_ENROLL_CONTEXT_CHANGED');
   // This port must atomically recheck current session, fresh approval, expiry
   // and consume approval_id while registering. Raw registry.register is NOT sufficient.
   check(await commitRegistration({context:Object.freeze({...c}),credential,challenge_id,expires_at:row.expires_at,at:clock()})===true,'VIA_ENROLL_COMMIT_DENIED');
   return {state:'registered',credential_id:k.id,execution_authorized:false};
  }
 });
}
