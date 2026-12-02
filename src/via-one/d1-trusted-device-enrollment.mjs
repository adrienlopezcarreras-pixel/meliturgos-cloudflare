// VIA ONE — host-only enrollment of a pre-authorized or reserved permanent device. Developed by Adrien Lopez.
// Bootstrap identity tables, login contexts and live session view before use.
// resolveApproval must verify a fresh, explicit WebAuthn consent bound to the exact enrollment message.
const fields=['tenant_id','workspace_id','owner_id','device_id','edition'];
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
const valid=(x,n)=>typeof x==='string'&&x.length===n&&!/[^a-f0-9]/.test(x);
const hex=x=>Array.from(x,b=>b.toString(16).padStart(2,'0')).join('');
const bytes=x=>Uint8Array.from(x.match(/../g),b=>parseInt(b,16));
const scope=c=>c&&fields.slice(0,4).every(k=>id(c[k]))&&['founder','commercial'].includes(c.edition)?Object.fromEntries(fields.map(k=>[k,c[k]])):null;
const membership=(device,time="?")=>`EXISTS(SELECT 1 FROM via_login_memberships g JOIN via_identity_accounts a ON a.tenant_id=g.tenant_id AND a.owner_id=g.owner_id AND a.edition=g.edition AND a.disabled_at IS NULL WHERE g.tenant_id=e.tenant_id AND g.workspace_id=e.workspace_id AND g.owner_id=e.owner_id AND g.device_id=${device} AND g.edition=e.edition AND g.revoked_at IS NULL AND g.granted_at<=${time} AND NOT EXISTS(SELECT 1 FROM via_login_temporary_devices d WHERE d.tenant_id=g.tenant_id AND d.workspace_id=g.workspace_id AND d.owner_id=g.owner_id AND d.device_id=g.device_id AND d.edition=g.edition))`;
// Reservation confers no membership; its issuing session must remain live until enrollment commits.
const sameScope=(alias)=>`${alias}.tenant_id=e.tenant_id AND ${alias}.workspace_id=e.workspace_id AND ${alias}.owner_id=e.owner_id AND ${alias}.edition=e.edition`;
const issuingSession=(time)=>`EXISTS(SELECT 1 FROM via_identity_live_sessions_v3 s WHERE s.session_id=r.session_id AND ${sameScope('s')} AND s.device_id=r.approver_device AND s.method='passkey' AND s.temporary=0 AND s.issued_at<=${time} AND s.expires_at>${time} AND ${membership('s.device_id',time)})`;
const reservation=(time)=>`EXISTS(SELECT 1 FROM via_device_profile_reservations r WHERE ${sameScope('r')} AND r.device_id=e.device_id AND r.issued_at<=${time} AND r.expires_at>${time} AND ${issuingSession(time)}) AND NOT EXISTS(SELECT 1 FROM via_login_memberships g WHERE ${sameScope('g')} AND g.device_id=e.device_id) AND NOT EXISTS(SELECT 1 FROM via_login_temporary_devices d WHERE ${sameScope('d')} AND d.device_id=e.device_id)`;
const eligible=(time)=>`(${membership('e.device_id',time)} OR (${reservation(time)}))`;
export function createTrustedDeviceEnrollment({db,origin,resolveApproval,reserveAttempt,cryptoProvider=globalThis.crypto,now=()=>Date.now()}={}){
 const u=new URL(origin);if(u.protocol!=='https:'||u.origin!==origin||typeof db?.prepare!=='function'||![resolveApproval,reserveAttempt,now].every(f=>typeof f==='function')||!cryptoProvider?.subtle||typeof cryptoProvider.getRandomValues!=='function')throw Error('VIA_ENROLL_CONFIG_INVALID');
 let ready;function init(){if(!ready)ready=(async()=>{
  await db.prepare(`CREATE TABLE IF NOT EXISTS via_device_enrollment_challenges (challenge_id TEXT PRIMARY KEY,origin TEXT NOT NULL,tenant_id TEXT NOT NULL,workspace_id TEXT NOT NULL,owner_id TEXT NOT NULL,device_id TEXT NOT NULL,edition TEXT NOT NULL,key_id TEXT NOT NULL,public_key TEXT NOT NULL,issued_at INTEGER NOT NULL,expires_at INTEGER NOT NULL)`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS via_device_enrollment_commits (challenge_id TEXT PRIMARY KEY,approval_id TEXT NOT NULL UNIQUE,committed_at INTEGER NOT NULL)`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS via_device_profile_reservations (device_id TEXT PRIMARY KEY,profile_id TEXT NOT NULL UNIQUE,tenant_id TEXT NOT NULL,workspace_id TEXT NOT NULL,owner_id TEXT NOT NULL,edition TEXT NOT NULL,approver_device TEXT NOT NULL,session_id TEXT NOT NULL,issued_at INTEGER NOT NULL,expires_at INTEGER NOT NULL)`).run();
  await db.prepare('CREATE INDEX IF NOT EXISTS via_enrollment_expiry_idx ON via_device_enrollment_challenges(expires_at,challenge_id)').run();
  await db.prepare('CREATE INDEX IF NOT EXISTS via_profile_reservation_expiry_idx ON via_device_profile_reservations(expires_at,device_id)').run();
  // Runs in the same statement as the existing key insertion. Any failure rolls both back.
  await db.prepare(`CREATE TRIGGER IF NOT EXISTS via_device_enrollment_membership_v1 AFTER INSERT ON via_device_enrollment_commits BEGIN
   INSERT INTO via_login_memberships(tenant_id,workspace_id,owner_id,device_id,edition,granted_at)
   SELECT e.tenant_id,e.workspace_id,e.owner_id,e.device_id,e.edition,NEW.committed_at FROM via_device_enrollment_challenges e WHERE e.challenge_id=NEW.challenge_id AND ${reservation('NEW.committed_at')};
  END`).run();
  await db.prepare(`CREATE TRIGGER IF NOT EXISTS via_device_enrollment_apply AFTER INSERT ON via_device_enrollment_commits BEGIN INSERT INTO via_trusted_device_keys(key_id,tenant_id,workspace_id,owner_id,device_id,edition,public_key,registered_at) SELECT key_id,tenant_id,workspace_id,owner_id,device_id,edition,public_key,NEW.committed_at FROM via_device_enrollment_challenges WHERE challenge_id=NEW.challenge_id; END`).run();
 })().catch(e=>{ready=null;throw e;});return ready;}
 const clock=()=>{const t=now();if(!Number.isSafeInteger(t)||t<0||t>Number.MAX_SAFE_INTEGER-600000)throw Error('VIA_ENROLL_CLOCK_INVALID');return t;};
 // Bounded opportunistic maintenance; retain committed challenge evidence and all audit receipts.
 async function prune(t){
  await db.prepare('DELETE FROM via_device_enrollment_challenges WHERE challenge_id IN (SELECT c.challenge_id FROM via_device_enrollment_challenges c WHERE c.expires_at<=? AND NOT EXISTS(SELECT 1 FROM via_device_enrollment_commits a WHERE a.challenge_id=c.challenge_id) ORDER BY c.expires_at,c.challenge_id LIMIT 32)').bind(t).run();
  await db.prepare('DELETE FROM via_device_profile_reservations WHERE device_id IN (SELECT r.device_id FROM via_device_profile_reservations r WHERE r.expires_at<=? ORDER BY r.expires_at,r.device_id LIMIT 32)').bind(t).run();
 }
 const digest=async b=>hex(new Uint8Array(await cryptoProvider.subtle.digest('SHA-256',b)));
 const key=raw=>cryptoProvider.subtle.importKey('raw',raw,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 const message=e=>JSON.stringify(['via.device.enrollment.v1',origin,...fields.map(k=>e[k]),e.key_id,e.challenge_id,e.expires_at]);
 return Object.freeze({
  // Host-only: approver is resolved from the official session, not a client body.
  async reserveProfile(request,approver){try{
   const c=scope(approver);if(!c||!id(approver.session_id)||approver.method!=='passkey'||approver.temporary!==false||await reserveAttempt(request)!==true)return null;
   await init();const t=clock();await prune(t);const profile_id=hex(cryptoProvider.getRandomValues(new Uint8Array(32))),device_id='pc-'+profile_id,expires_at=t+600000;
   const r=await db.prepare(`WITH e(device_id,profile_id,tenant_id,workspace_id,owner_id,edition,approver_device,session_id,issued_at,expires_at) AS (VALUES(?,?,?,?,?,?,?,?,?,?)) INSERT INTO via_device_profile_reservations SELECT e.* FROM e WHERE ${membership('e.approver_device','e.issued_at')} AND EXISTS(SELECT 1 FROM via_identity_live_sessions_v3 s WHERE s.session_id=e.session_id AND ${sameScope('s')} AND s.device_id=e.approver_device AND s.method='passkey' AND s.temporary=0 AND s.issued_at<=e.issued_at AND s.expires_at>e.issued_at) AND NOT EXISTS(SELECT 1 FROM via_login_memberships g WHERE ${sameScope('g')} AND g.device_id=e.device_id) AND NOT EXISTS(SELECT 1 FROM via_trusted_device_keys k WHERE ${sameScope('k')} AND k.device_id=e.device_id) ON CONFLICT DO NOTHING`).bind(device_id,profile_id,c.tenant_id,c.workspace_id,c.owner_id,c.edition,c.device_id,approver.session_id,t,expires_at).run();
   return r.meta?.changes===1?{...c,device_id,profile_id,expires_at,session_issued:false,execution_authorized:false}:null;
  }catch{return null;}},
  async begin(request,target,raw){try{
   const c=scope(target);if(!c||!(raw instanceof Uint8Array)||raw.length!==65||raw[0]!==4||await reserveAttempt(request)!==true)return null;
   const copy=new Uint8Array(raw);await key(copy);const key_id=await digest(copy),challenge_id=hex(cryptoProvider.getRandomValues(new Uint8Array(32)));await init();const t=clock();await prune(t);const expires_at=t+120000;
   const r=await db.prepare(`WITH e(challenge_id,origin,tenant_id,workspace_id,owner_id,device_id,edition,key_id,public_key,issued_at,expires_at) AS (VALUES(?,?,?,?,?,?,?,?,?,?,?)) INSERT INTO via_device_enrollment_challenges SELECT e.* FROM e WHERE ${eligible('e.issued_at')} AND NOT EXISTS(SELECT 1 FROM via_trusted_device_keys k WHERE k.key_id=e.key_id OR (k.tenant_id=e.tenant_id AND k.workspace_id=e.workspace_id AND k.owner_id=e.owner_id AND k.device_id=e.device_id AND k.edition=e.edition)) ON CONFLICT DO NOTHING`).bind(challenge_id,origin,...fields.map(k=>c[k]),key_id,hex(copy),t,expires_at).run();
   return r.meta?.changes===1?{challenge_id,key_id,expires_at,message:message({...c,key_id,challenge_id,expires_at}),session_issued:false,execution_authorized:false}:null;
  }catch{return null;}},
  async finish(request,{challenge_id,signature}={}){try{
   if(!valid(challenge_id,64)||!valid(signature,128)||await reserveAttempt(request)!==true)return null;await init();const t=clock();
   const e=await db.prepare('SELECT * FROM via_device_enrollment_challenges WHERE challenge_id=? AND origin=? AND issued_at<=? AND expires_at>?').bind(challenge_id,origin,t,t).first();
   if(!e||!scope(e)||!valid(e.public_key,130)||!valid(e.key_id,64))return null;const raw=bytes(e.public_key),msg=message(e);
   if(await digest(raw)!==e.key_id||!await cryptoProvider.subtle.verify({name:'ECDSA',hash:'SHA-256'},await key(raw),bytes(signature),new TextEncoder().encode(msg)))return null;
   const expected=Object.freeze({...scope(e),key_id:e.key_id,challenge_id,message:msg});const a=await resolveApproval(request,expected),end=clock();
   if(end<t||end>=e.expires_at||!a||a.approved!==true||a.method!=='passkey'||a.action!=='enroll_trusted_device'||a.message!==msg||!id(a.approval_id)||!id(a.session_id)||!id(a.approver_device)||a.approver_device===e.device_id||!Number.isSafeInteger(a.verified_at)||a.verified_at<e.issued_at||a.verified_at>end||end-a.verified_at>=30000)return null;
   const r=await db.prepare(`WITH clock(t) AS (VALUES(?)) INSERT INTO via_device_enrollment_commits(challenge_id,approval_id,committed_at) SELECT e.challenge_id,?,? FROM via_device_enrollment_challenges e WHERE e.challenge_id=? AND e.origin=? AND e.key_id=? AND e.public_key=? AND e.issued_at<=? AND e.expires_at>? AND ${eligible('(SELECT t FROM clock)')} AND EXISTS(SELECT 1 FROM via_identity_live_sessions_v3 s WHERE s.session_id=? AND s.tenant_id=e.tenant_id AND s.workspace_id=e.workspace_id AND s.owner_id=e.owner_id AND s.edition=e.edition AND s.device_id=? AND s.method='passkey' AND s.temporary=0 AND s.issued_at<=? AND s.expires_at>? AND ${membership('s.device_id')}) AND NOT EXISTS(SELECT 1 FROM via_trusted_device_keys k WHERE k.key_id=e.key_id OR (k.tenant_id=e.tenant_id AND k.workspace_id=e.workspace_id AND k.owner_id=e.owner_id AND k.device_id=e.device_id AND k.edition=e.edition)) ON CONFLICT DO NOTHING`).bind(end,a.approval_id,end,challenge_id,origin,e.key_id,e.public_key,end,end,a.session_id,a.approver_device,a.verified_at,end,end).run();
   return r.meta?.changes===1?{key_id:e.key_id,session_issued:false,execution_authorized:false}:null;
  }catch{return null;}}
 });
}
