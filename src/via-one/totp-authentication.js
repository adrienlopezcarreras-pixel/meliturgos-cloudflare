// VIA ONE — RFC 4226/6238 TOTP verification. Developed by Adrien Lopez.
// Password verification, attempt admission and protected key loading are trusted host ports.
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
const int=x=>Number.isSafeInteger(x)&&x>=0;
const check=(x,code)=>{if(!x)throw Object.assign(Error(code),{code});};
const fields=['tenant_id','workspace_id','owner_id','device_id'];
function context(p){
 check(p&&fields.every(k=>id(p[k]))&&['founder','commercial'].includes(p.edition)&&typeof p.temporary==='boolean'&&id(p.authentication_id)&&int(p.verified_at)&&int(p.password_revision)&&p.password_revision>0,'VIA_TOTP_PASSWORD_DENIED');
 return Object.fromEntries([...fields,'edition','temporary','authentication_id','verified_at','password_revision'].map(k=>[k,p[k]]));
}
export async function hotp(key,step,{digits=6,cryptoProvider=globalThis.crypto}={}){
 check(int(step)&&[6,8].includes(digits)&&key?.type==='secret'&&key.extractable===false&&key.algorithm?.name==='HMAC'&&key.algorithm?.hash?.name==='SHA-1'&&key.algorithm.length>=160&&key.usages.includes('sign'),'VIA_TOTP_KEY_INVALID');
 const msg=new Uint8Array(8);new DataView(msg.buffer).setBigUint64(0,BigInt(step));
 const mac=new Uint8Array(await cryptoProvider.subtle.sign('HMAC',key,msg));
 const offset=mac[mac.length-1]&15;
 const n=new DataView(mac.buffer,mac.byteOffset,mac.byteLength).getUint32(offset)&0x7fffffff;
 return String(n%10**digits).padStart(digits,'0');
}
function equalCode(a,b){let diff=0;for(let i=0;i<6;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);return diff===0;}
export function createPasswordTotpAuthentication({reserveAttempt,verifyPassword,loadFactor,consumeStep,cryptoProvider=globalThis.crypto,now=()=>Date.now()}={}){
 check([reserveAttempt,verifyPassword,loadFactor,consumeStep,now].every(f=>typeof f==='function')&&cryptoProvider?.subtle,'VIA_TOTP_CONFIG_INVALID');
 function clock(){const t=now();check(int(t),'VIA_TOTP_CLOCK_INVALID');return t;}
 return Object.freeze({async verify(request,{password,code}={}){
  // The host must enforce a durable rate limit on both account and source.
  check(await reserveAttempt(request)===true,'VIA_TOTP_ATTEMPT_DENIED');
  check(typeof password==='string'&&password.length>=1&&password.length<=1024&&typeof code==='string'&&code.length===6&&!/[^0-9]/.test(code),'VIA_TOTP_INPUT_INVALID');
  const p=context(await verifyPassword(request,password)),t=clock();
  check(p.verified_at<=t&&t-p.verified_at<=60000,'VIA_TOTP_PASSWORD_DENIED');
  const f=await loadFactor(Object.freeze({...p}));
  check(f&&id(f.factor_id)&&f.active===true,'VIA_TOTP_FACTOR_DENIED');
  const center=Math.floor(t/30000);let match=-1;
  // Evaluate the whole allowed window, selecting the newest matching step.
  for(const step of [Math.max(0,center-1),center,center+1]){
   if(equalCode(await hotp(f.key,step,{cryptoProvider}),code))match=Math.max(match,step);
  }
  const end=clock();
  check(match>=0&&end>=t&&end-p.verified_at<=60000&&Math.abs(match-Math.floor(end/30000))<=1,'VIA_TOTP_CODE_DENIED');
  check(await consumeStep(Object.freeze({...p}),f.factor_id,match)===true,'VIA_TOTP_REPLAY_OR_REVOKED');
  const verified_at=clock();check(verified_at>=end&&verified_at-p.verified_at<=60000,'VIA_TOTP_PASSWORD_DENIED');
  return {...p,method:'password_totp',totp_factor_id:f.factor_id,verified_at};
 }});
}
