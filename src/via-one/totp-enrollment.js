// VIA ONE — Authenticator enrollment. Developed by Adrien Lopez.
// Trusted host only. Bootstrap existing session, credential, vault and replay tables.
import {createTotpSecretVault} from './totp-secret-vault.js';
import {hotp} from './totp-authentication.js';
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
const int=x=>Number.isSafeInteger(x)&&x>=0;
const check=(x,code)=>{if(!x)throw Object.assign(Error(code),{code});};
const fields=['tenant_id','workspace_id','owner_id','device_id','session_id','approval_id'];
const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
function base32(raw){let bits=0,n=0,out='';for(const b of raw){n=(n<<8)|b;bits+=8;while(bits>=5){bits-=5;out+='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[(n>>>bits)&31];}}return out;}
const live=`EXISTS(SELECT 1 FROM via_identity_live_sessions_v3 s JOIN via_passkey_credentials k ON k.rp_id=s.credential_rp_id AND k.credential_id=s.credential_id AND k.tenant_id=s.tenant_id AND k.owner_id=s.owner_id AND k.edition=s.edition AND k.revoked_at IS NULL WHERE s.session_id=? AND s.tenant_id=? AND s.workspace_id=? AND s.owner_id=? AND s.device_id=? AND s.edition=? AND s.method='passkey' AND s.temporary=0 AND s.revoked_at IS NULL AND s.issued_at>=? AND s.issued_at<=? AND s.expires_at>?)`;
const sessionArgs=(c,t)=>[c.session_id,c.tenant_id,c.workspace_id,c.owner_id,c.device_id,c.edition,c.verified_at,t,t];
const account=c=>[c.tenant_id,c.owner_id,c.edition];
const noActive=`NOT EXISTS(SELECT 1 FROM via_totp_replay WHERE tenant_id=? AND owner_id=? AND edition=? AND revoked=0)`;
const pending=`p.tenant_id=? AND p.owner_id=? AND p.edition=? AND p.factor_id=? AND p.context_json=? AND p.issued_at<=? AND p.expires_at>? AND NOT EXISTS(SELECT 1 FROM via_totp_replay r WHERE r.tenant_id=p.tenant_id AND r.owner_id=p.owner_id AND r.edition=p.edition AND r.factor_id=p.factor_id)`;
export function createTotpEnrollment({db,resolveEnrollment,reserveAttempt,activeKeyId,resolveKey,cryptoProvider=globalThis.crypto,now=()=>Date.now()}={}){
 check(db&&typeof db.prepare==='function'&&[resolveEnrollment,reserveAttempt,resolveKey,now].every(f=>typeof f==='function')&&cryptoProvider?.subtle&&id(activeKeyId),'VIA_TOTP_ENROLL_CONFIG_INVALID');
 let ready;
 function init(){if(!ready)ready=(async()=>{
  await db.prepare(`CREATE TABLE IF NOT EXISTS via_totp_pending (approval_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, owner_id TEXT NOT NULL, edition TEXT NOT NULL, factor_id TEXT NOT NULL, context_json TEXT NOT NULL, issued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, key_id TEXT NOT NULL, iv TEXT NOT NULL, ciphertext TEXT NOT NULL, UNIQUE(tenant_id,owner_id,edition,factor_id))`).run();
  await db.prepare(`CREATE TRIGGER IF NOT EXISTS via_totp_pending_seal AFTER INSERT ON via_totp_pending BEGIN INSERT INTO via_totp_secrets(tenant_id,owner_id,edition,factor_id,key_id,iv,ciphertext) VALUES(NEW.tenant_id,NEW.owner_id,NEW.edition,NEW.factor_id,NEW.key_id,NEW.iv,NEW.ciphertext); END`).run();
 })().catch(e=>{ready=null;throw e;});return ready;}
 function clock(){const t=now();check(int(t)&&t<=Number.MAX_SAFE_INTEGER-300000,'VIA_TOTP_ENROLL_CLOCK_INVALID');return t;}
 async function scope(request){const c=await resolveEnrollment(request),t=clock();check(c&&fields.every(k=>id(c[k]))&&['founder','commercial'].includes(c.edition)&&c.method==='passkey'&&c.temporary===false&&c.approved===true&&int(c.verified_at)&&c.verified_at<=t&&t-c.verified_at<300000,'VIA_TOTP_ENROLL_DENIED');return Object.fromEntries([...fields,'edition','verified_at'].map(k=>[k,c[k]]));}
 async function same(request,c){return JSON.stringify(await scope(request))===JSON.stringify(c);}
 function vault(request,c,f){return createTotpSecretVault({activeKeyId,resolveKey,cryptoProvider,store:{
  async insert(s,r){if(!await same(request,c))return false;const t=clock(),expiry=c.verified_at+300000;if(t>=expiry)return false;
   const result=await db.prepare(`INSERT INTO via_totp_pending(approval_id,tenant_id,owner_id,edition,factor_id,context_json,issued_at,expires_at,key_id,iv,ciphertext) SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE ${live} AND ${noActive} ON CONFLICT DO NOTHING`).bind(c.approval_id,...s,JSON.stringify(c),t,expiry,r.key_id,r.iv,r.ciphertext,...sessionArgs(c,t),...account(c)).run();return result.meta?.changes===1;},
  async read(s){if(!await same(request,c))return null;const t=clock();return await db.prepare(`SELECT v.key_id,v.iv,v.ciphertext FROM via_totp_pending p JOIN via_totp_secrets v ON v.tenant_id=p.tenant_id AND v.owner_id=p.owner_id AND v.edition=p.edition AND v.factor_id=p.factor_id AND v.key_id=p.key_id AND v.iv=p.iv AND v.ciphertext=p.ciphertext WHERE ${pending} AND ${live} AND ${noActive}`).bind(...s,JSON.stringify(c),t,t,...sessionArgs(c,t),...account(c)).first()??null;}
 }});}
 return Object.freeze({
  async begin(request){await init();check(await reserveAttempt(request)===true,'VIA_TOTP_ENROLL_RATE_DENIED');const c=await scope(request),f=hex(cryptoProvider.getRandomValues(new Uint8Array(32))),raw=cryptoProvider.getRandomValues(new Uint8Array(20));
   try{check(await vault(request,c,f).seal(c,f,raw),'VIA_TOTP_ENROLL_CREATE_DENIED');check(await same(request,c),'VIA_TOTP_ENROLL_DENIED');return {factor_id:f,expires_at:c.verified_at+300000,provisioning_uri:'otpauth://totp/VIA%20ONE:'+encodeURIComponent(c.owner_id)+'?secret='+base32(raw)+'&issuer=VIA%20ONE&algorithm=SHA1&digits=6&period=30'};}finally{raw.fill(0);}
  },
  async confirm(request,{factor_id:f,code}={}){await init();check(await reserveAttempt(request)===true,'VIA_TOTP_ENROLL_RATE_DENIED');const c=await scope(request);check(typeof f==='string'&&f.length===64&&!/[^a-f0-9]/.test(f)&&typeof code==='string'&&code.length===6&&!/[^0-9]/.test(code),'VIA_TOTP_ENROLL_INPUT_INVALID');
   const loaded=await vault(request,c,f).load(c,f);check(loaded,'VIA_TOTP_ENROLL_PENDING_DENIED');const t=clock(),step=Math.floor(t/30000);let match=-1;
   for(const n of [Math.max(0,step-1),step,step+1]){const expected=await hotp(loaded.key,n,{cryptoProvider});let diff=0;for(let i=0;i<6;i++)diff|=expected.charCodeAt(i)^code.charCodeAt(i);if(diff===0)match=Math.max(n,match);}
   check(await same(request,c),'VIA_TOTP_ENROLL_DENIED');const end=clock();check(match>=0&&end>=t&&Math.abs(match-Math.floor(end/30000))<=1,'VIA_TOTP_ENROLL_CODE_DENIED');
   const r=await db.prepare(`INSERT INTO via_totp_replay(tenant_id,owner_id,edition,factor_id,last_step) SELECT p.tenant_id,p.owner_id,p.edition,p.factor_id,? FROM via_totp_pending p JOIN via_totp_secrets v ON v.tenant_id=p.tenant_id AND v.owner_id=p.owner_id AND v.edition=p.edition AND v.factor_id=p.factor_id AND v.key_id=p.key_id AND v.iv=p.iv AND v.ciphertext=p.ciphertext WHERE ${pending} AND ${live} AND ${noActive} ON CONFLICT DO NOTHING`).bind(match,...account(c),f,JSON.stringify(c),end,end,...sessionArgs(c,end),...account(c)).run();
   check(r.meta?.changes===1,'VIA_TOTP_ENROLL_ACTIVATE_DENIED');return {factor_id:f,state:'activated',execution_authorized:false};
  }
 });
}
