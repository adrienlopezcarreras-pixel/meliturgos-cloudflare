// VIA ONE — single-use admission of a temporary device. Developed by Adrien Lopez.
// Trusted host only. An invitation is not an authentication or execution grant.
import {createD1LoginContext} from './d1-login-context.js';
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
const tokenOK=x=>typeof x==='string'&&x.length===64&&!/[^a-f0-9]/.test(x);
const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
const check=(x,code)=>{if(!x)throw Object.assign(Error(code),{code});};
const fields=['tenant_id','workspace_id','owner_id','device_id','session_id','approval_id'];
// A permanent approving device must still be a member, with a live recent passkey session.
const live=`EXISTS(SELECT 1 FROM via_identity_live_sessions_v3 s JOIN via_login_memberships g ON g.tenant_id=s.tenant_id AND g.workspace_id=s.workspace_id AND g.owner_id=s.owner_id AND g.device_id=s.device_id AND g.edition=s.edition AND g.revoked_at IS NULL WHERE s.session_id=i.session_id AND s.tenant_id=i.tenant_id AND s.workspace_id=i.workspace_id AND s.owner_id=i.owner_id AND s.device_id=i.approver_device AND s.edition=i.edition AND s.method='passkey' AND s.temporary=0 AND s.issued_at>=i.verified_at AND s.issued_at<=? AND s.expires_at>? AND g.granted_at<=? AND NOT EXISTS(SELECT 1 FROM via_login_temporary_devices d WHERE d.tenant_id=g.tenant_id AND d.workspace_id=g.workspace_id AND d.owner_id=g.owner_id AND d.device_id=g.device_id AND d.edition=g.edition))`;
export function createDeviceAdmission({db,resolveApproval,reserveAttempt,cryptoProvider=globalThis.crypto,now=()=>Date.now()}={}){
 check(typeof db?.prepare==='function'&&[resolveApproval,reserveAttempt,now].every(f=>typeof f==='function')&&cryptoProvider?.subtle&&typeof cryptoProvider.getRandomValues==='function','VIA_ADMISSION_CONFIG_INVALID');
 const contexts=createD1LoginContext(db,{cryptoProvider,now});let ready;
 function init(){if(!ready)ready=(async()=>{
  await contexts.initialize();
  await db.prepare(`CREATE TABLE IF NOT EXISTS via_device_invites (token_hash TEXT PRIMARY KEY,approval_id TEXT NOT NULL UNIQUE,tenant_id TEXT NOT NULL,workspace_id TEXT NOT NULL,owner_id TEXT NOT NULL,approver_device TEXT NOT NULL,edition TEXT NOT NULL,session_id TEXT NOT NULL,verified_at INTEGER NOT NULL,issued_at INTEGER NOT NULL,expires_at INTEGER NOT NULL)`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS via_device_claims (invite_hash TEXT PRIMARY KEY,binding_hash TEXT NOT NULL UNIQUE,tenant_id TEXT NOT NULL,workspace_id TEXT NOT NULL,owner_id TEXT NOT NULL,device_id TEXT NOT NULL UNIQUE,edition TEXT NOT NULL,claimed_at INTEGER NOT NULL)`).run();
  await db.prepare(`CREATE TRIGGER IF NOT EXISTS via_device_claim_apply AFTER INSERT ON via_device_claims BEGIN
   INSERT INTO via_login_memberships(tenant_id,workspace_id,owner_id,device_id,edition,granted_at) VALUES(NEW.tenant_id,NEW.workspace_id,NEW.owner_id,NEW.device_id,NEW.edition,NEW.claimed_at);
   INSERT INTO via_login_temporary_devices(tenant_id,workspace_id,owner_id,device_id,edition,expires_at) VALUES(NEW.tenant_id,NEW.workspace_id,NEW.owner_id,NEW.device_id,NEW.edition,NEW.claimed_at+1200000);
   INSERT INTO via_login_bindings(token_hash,tenant_id,workspace_id,owner_id,device_id,edition,issued_at,expires_at) VALUES(NEW.binding_hash,NEW.tenant_id,NEW.workspace_id,NEW.owner_id,NEW.device_id,NEW.edition,NEW.claimed_at,NEW.claimed_at+300000);
  END`).run();
 })().catch(e=>{ready=null;throw e;});return ready;}
 function clock(){const t=now();check(Number.isSafeInteger(t)&&t>=0&&t<=Number.MAX_SAFE_INTEGER-1200000,'VIA_ADMISSION_CLOCK_INVALID');return t;}
 const random=()=>hex(cryptoProvider.getRandomValues(new Uint8Array(32)));
 const digest=async token=>hex(new Uint8Array(await cryptoProvider.subtle.digest('SHA-256',new TextEncoder().encode(token))));
 async function approval(request){const c=await resolveApproval(request),t=clock();check(c&&fields.every(k=>id(c[k]))&&['founder','commercial'].includes(c.edition)&&c.method==='passkey'&&c.temporary===false&&c.approved===true&&c.action==='admit_temporary_device'&&Number.isSafeInteger(c.verified_at)&&c.verified_at>=0&&c.verified_at<=t&&t-c.verified_at<300000,'VIA_ADMISSION_APPROVAL_DENIED');return Object.fromEntries([...fields,'edition','verified_at'].map(k=>[k,c[k]]));}
 return Object.freeze({
  async invite(request){check(await reserveAttempt(request)===true,'VIA_ADMISSION_RATE_DENIED');await init();const c=await approval(request),token=random(),hash=await digest(token);check(JSON.stringify(c)===JSON.stringify(await approval(request)),'VIA_ADMISSION_APPROVAL_DENIED');const t=clock(),expiry=Math.min(t+120000,c.verified_at+300000);
   const r=await db.prepare(`WITH i(token_hash,approval_id,tenant_id,workspace_id,owner_id,approver_device,edition,session_id,verified_at,issued_at,expires_at) AS (VALUES(?,?,?,?,?,?,?,?,?,?,?)) INSERT INTO via_device_invites SELECT i.* FROM i WHERE i.expires_at>? AND ${live} ON CONFLICT DO NOTHING`).bind(hash,c.approval_id,c.tenant_id,c.workspace_id,c.owner_id,c.device_id,c.edition,c.session_id,c.verified_at,t,expiry,t,t,t,t).run();
   check(r.meta?.changes===1,'VIA_ADMISSION_INVITE_DENIED');return {token,expires_at:expiry,execution_authorized:false};
  },
  async claim(request,{token}={}){check(await reserveAttempt(request)===true,'VIA_ADMISSION_RATE_DENIED');check(tokenOK(token),'VIA_ADMISSION_INPUT_INVALID');await init();const hash=await digest(token),binding=random(),bindingHash=await digest(binding),device='temporary-'+random(),t=clock();
   const r=await db.prepare(`INSERT INTO via_device_claims(invite_hash,binding_hash,tenant_id,workspace_id,owner_id,device_id,edition,claimed_at) SELECT i.token_hash,?,i.tenant_id,i.workspace_id,i.owner_id,?,i.edition,? FROM via_device_invites i WHERE i.token_hash=? AND i.issued_at<=? AND i.expires_at>? AND ${live} ON CONFLICT DO NOTHING`).bind(bindingHash,device,t,hash,t,t,t,t,t).run();
   check(r.meta?.changes===1,'VIA_ADMISSION_CLAIM_DENIED');return {binding,device_id:device,expires_at:t+300000,membership_expires_at:t+1200000,session_issued:false,execution_authorized:false};
  }
 });
}
