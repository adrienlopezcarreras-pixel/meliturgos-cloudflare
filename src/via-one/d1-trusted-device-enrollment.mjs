// VIA ONE — host-only enrollment of a pre-authorized permanent device. Developed by Adrien Lopez.
// Bootstrap identity tables, login contexts and live session view before use.
// resolveApproval must verify a fresh, explicit WebAuthn consent bound to the exact enrollment message.
const fields=['tenant_id','workspace_id','owner_id','device_id','edition'];
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
const valid=(x,n)=>typeof x==='string'&&x.length===n&&!/[^a-f0-9]/.test(x);
const hex=x=>Array.from(x,b=>b.toString(16).padStart(2,'0')).join('');
const bytes=x=>Uint8Array.from(x.match(/../g),b=>parseInt(b,16));
const scope=c=>c&&fields.slice(0,4).every(k=>id(c[k]))&&['founder','commercial'].includes(c.edition)?Object.fromEntries(fields.map(k=>[k,c[k]])):null;
const membership=(device)=>`EXISTS(SELECT 1 FROM via_login_memberships g JOIN via_identity_accounts a ON a.tenant_id=g.tenant_id AND a.owner_id=g.owner_id AND a.edition=g.edition AND a.disabled_at IS NULL WHERE g.tenant_id=e.tenant_id AND g.workspace_id=e.workspace_id AND g.owner_id=e.owner_id AND g.device_id=${device} AND g.edition=e.edition AND g.revoked_at IS NULL AND g.granted_at<=? AND NOT EXISTS(SELECT 1 FROM via_login_temporary_devices d WHERE d.tenant_id=g.tenant_id AND d.workspace_id=g.workspace_id AND d.owner_id=g.owner_id AND d.device_id=g.device_id AND d.edition=g.edition))`;
export function createTrustedDeviceEnrollment({db,origin,resolveApproval,reserveAttempt,cryptoProvider=globalThis.crypto,now=()=>Date.now()}={}){
 const u=new URL(origin);if(u.protocol!=='https:'||u.origin!==origin||typeof db?.prepare!=='function'||![resolveApproval,reserveAttempt,now].every(f=>typeof f==='function')||!cryptoProvider?.subtle||typeof cryptoProvider.getRandomValues!=='function')throw Error('VIA_ENROLL_CONFIG_INVALID');
 let ready;function init(){if(!ready)ready=(async()=>{
  await db.prepare(`CREATE TABLE IF NOT EXISTS via_device_enrollment_challenges (challenge_id TEXT PRIMARY KEY,origin TEXT NOT NULL,tenant_id TEXT NOT NULL,workspace_id TEXT NOT NULL,owner_id TEXT NOT NULL,device_id TEXT NOT NULL,edition TEXT NOT NULL,key_id TEXT NOT NULL,public_key TEXT NOT NULL,issued_at INTEGER NOT NULL,expires_at INTEGER NOT NULL)`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS via_device_enrollment_commits (challenge_id TEXT PRIMARY KEY,approval_id TEXT NOT NULL UNIQUE,committed_at INTEGER NOT NULL)`).run();
  await db.prepare(`CREATE TRIGGER IF NOT EXISTS via_device_enrollment_apply AFTER INSERT ON via_device_enrollment_commits BEGIN INSERT INTO via_trusted_device_keys(key_id,tenant_id,workspace_id,owner_id,device_id,edition,public_key,registered_at) SELECT key_id,tenant_id,workspace_id,owner_id,device_id,edition,public_key,NEW.committed_at FROM via_device_enrollment_challenges WHERE challenge_id=NEW.challenge_id; END`).run();
 })().catch(e=>{ready=null;throw e;});return ready;}
 const clock=()=>{const t=now();if(!Number.isSafeInteger(t)||t<0||t>Number.MAX_SAFE_INTEGER-120000)throw Error('VIA_ENROLL_CLOCK_INVALID');return t;};
 const digest=async b=>hex(new Uint8Array(await cryptoProvider.subtle.digest('SHA-256',b)));
 const key=raw=>cryptoProvider.subtle.importKey('raw',raw,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 const message=e=>JSON.stringify(['via.device.enrollment.v1',origin,...fields.map(k=>e[k]),e.key_id,e.challenge_id,e.expires_at]);
 return Object.freeze({
  async begin(request,target,raw){try{
   const c=scope(target);if(!c||!(raw instanceof Uint8Array)||raw.length!==65||raw[0]!==4||await reserveAttempt(request)!==true)return null;
   const copy=new Uint8Array(raw);await key(copy);const key_id=await digest(copy),challenge_id=hex(cryptoProvider.getRandomValues(new Uint8Array(32)));await init();const t=clock(),expires_at=t+120000;
   const r=await db.prepare(`WITH e(challenge_id,origin,tenant_id,workspace_id,owner_id,device_id,edition,key_id,public_key,issued_at,expires_at) AS (VALUES(?,?,?,?,?,?,?,?,?,?,?)) INSERT INTO via_device_enrollment_challenges SELECT e.* FROM e WHERE ${membership('e.device_id')} AND NOT EXISTS(SELECT 1 FROM via_trusted_device_keys k WHERE k.key_id=e.key_id OR (k.tenant_id=e.tenant_id AND k.workspace_id=e.workspace_id AND k.owner_id=e.owner_id AND k.device_id=e.device_id AND k.edition=e.edition)) ON CONFLICT DO NOTHING`).bind(challenge_id,origin,...fields.map(k=>c[k]),key_id,hex(copy),t,expires_at,t).run();
   return r.meta?.changes===1?{challenge_id,key_id,expires_at,message:message({...c,key_id,challenge_id,expires_at}),session_issued:false,execution_authorized:false}:null;
  }catch{return null;}},
  async finish(request,{challenge_id,signature}={}){try{
   if(!valid(challenge_id,64)||!valid(signature,128)||await reserveAttempt(request)!==true)return null;await init();const t=clock();
   const e=await db.prepare('SELECT * FROM via_device_enrollment_challenges WHERE challenge_id=? AND origin=? AND issued_at<=? AND expires_at>?').bind(challenge_id,origin,t,t).first();
   if(!e||!scope(e)||!valid(e.public_key,130)||!valid(e.key_id,64))return null;const raw=bytes(e.public_key),msg=message(e);
   if(await digest(raw)!==e.key_id||!await cryptoProvider.subtle.verify({name:'ECDSA',hash:'SHA-256'},await key(raw),bytes(signature),new TextEncoder().encode(msg)))return null;
   const expected=Object.freeze({...scope(e),key_id:e.key_id,challenge_id,message:msg});const a=await resolveApproval(request,expected),end=clock();
   if(end<t||end>=e.expires_at||!a||a.approved!==true||a.method!=='passkey'||a.action!=='enroll_trusted_device'||a.message!==msg||!id(a.approval_id)||!id(a.session_id)||!id(a.approver_device)||a.approver_device===e.device_id||!Number.isSafeInteger(a.verified_at)||a.verified_at<e.issued_at||a.verified_at>end||end-a.verified_at>=30000)return null;
   const r=await db.prepare(`INSERT INTO via_device_enrollment_commits(challenge_id,approval_id,committed_at) SELECT e.challenge_id,?,? FROM via_device_enrollment_challenges e WHERE e.challenge_id=? AND e.origin=? AND e.key_id=? AND e.public_key=? AND e.issued_at<=? AND e.expires_at>? AND ${membership('e.device_id')} AND EXISTS(SELECT 1 FROM via_identity_live_sessions_v3 s WHERE s.session_id=? AND s.tenant_id=e.tenant_id AND s.workspace_id=e.workspace_id AND s.owner_id=e.owner_id AND s.edition=e.edition AND s.device_id=? AND s.method='passkey' AND s.temporary=0 AND s.issued_at<=? AND s.expires_at>? AND ${membership('s.device_id')}) AND NOT EXISTS(SELECT 1 FROM via_trusted_device_keys k WHERE k.key_id=e.key_id OR (k.tenant_id=e.tenant_id AND k.workspace_id=e.workspace_id AND k.owner_id=e.owner_id AND k.device_id=e.device_id AND k.edition=e.edition)) ON CONFLICT DO NOTHING`).bind(a.approval_id,end,challenge_id,origin,e.key_id,e.public_key,end,end,end,a.session_id,a.approver_device,a.verified_at,end,end).run();
   return r.meta?.changes===1?{key_id:e.key_id,session_issued:false,execution_authorized:false}:null;
  }catch{return null;}}
 });
}
