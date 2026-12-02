// VIA ONE — transactional passkey enrollment. Developed by Adrien Lopez.
// Trusted host only. approve requires explicit consent and verified account context.
// Bootstrap the existing session, challenge and credential stores before use.
const fields=['tenant_id','workspace_id','owner_id','device_id','session_id','approval_id'];
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
const b64=x=>typeof x==='string'&&x.length>=1&&x.length<=2048&&!/[^A-Za-z0-9_-]/.test(x);
const integer=x=>Number.isSafeInteger(x)&&x>=0;
const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
function context(c){
 if(!c||!fields.every(k=>id(c[k]))||!['founder','commercial'].includes(c.edition)||!['passkey','password_totp'].includes(c.method)||!integer(c.verified_at)||!b64(c.user_handle)||c.user_handle.length!==43||c.purpose!=='passkey_enrollment')throw Error('VIA_ENROLL_CONTEXT_INVALID');
 return Object.fromEntries([...fields,'edition','method','verified_at','user_handle','purpose'].map(k=>[k,c[k]]));
}
const live=`s.session_id=? AND s.tenant_id=? AND s.workspace_id=? AND s.owner_id=? AND s.device_id=? AND s.edition=? AND s.method=? AND s.temporary=0 AND s.revoked_at IS NULL AND s.issued_at>=? AND s.issued_at<=? AND s.expires_at>? AND (s.method='password_totp' OR EXISTS (SELECT 1 FROM via_passkey_credentials k WHERE k.rp_id=s.credential_rp_id AND k.credential_id=s.credential_id AND k.tenant_id=s.tenant_id AND k.owner_id=s.owner_id AND k.edition=s.edition AND k.revoked_at IS NULL))`;
const sessionArgs=(c,t)=>[c.session_id,c.tenant_id,c.workspace_id,c.owner_id,c.device_id,c.edition,c.method,c.verified_at,t,t];
export function createD1EnrollmentCommit(db,{rpID,now=()=>Date.now()}={}){
 if(!db||typeof db.prepare!=='function'||typeof rpID!=='string'||!rpID.length||rpID.length>253||/[^a-z0-9.-]/.test(rpID)||typeof now!=='function')throw Error('VIA_ENROLL_CONFIG_INVALID');
 let ready;
 function init(){
  if(!ready)ready=(async()=>{
   await db.prepare(`CREATE TABLE IF NOT EXISTS via_enrollment_approvals (approval_id TEXT PRIMARY KEY, rp_id TEXT NOT NULL, context_json TEXT NOT NULL, expires_at INTEGER NOT NULL, revoked_at INTEGER)`).run();
   await db.prepare(`CREATE TABLE IF NOT EXISTS via_enrollment_receipts (approval_id TEXT PRIMARY KEY, challenge_id TEXT NOT NULL UNIQUE, rp_id TEXT NOT NULL, tenant_id TEXT NOT NULL, owner_id TEXT NOT NULL, edition TEXT NOT NULL, credential_id TEXT NOT NULL, user_handle TEXT NOT NULL, public_key_hex TEXT NOT NULL, counter INTEGER NOT NULL, committed_at INTEGER NOT NULL)`).run();
   await db.prepare(`CREATE TRIGGER IF NOT EXISTS via_enrollment_register AFTER INSERT ON via_enrollment_receipts BEGIN INSERT INTO via_passkey_credentials (rp_id,credential_id,tenant_id,owner_id,edition,user_handle,public_key_hex,counter,revision,registered_at,revoked_at) VALUES (NEW.rp_id,NEW.credential_id,NEW.tenant_id,NEW.owner_id,NEW.edition,NEW.user_handle,NEW.public_key_hex,NEW.counter,1,NEW.committed_at,NULL); END`).run();
  })().catch(e=>{ready=null;throw e;});return ready;
 }
 function clock(){const t=now();if(!integer(t)||t>Number.MAX_SAFE_INTEGER-300000)throw Error('VIA_ENROLL_CLOCK_INVALID');return t;}
 return Object.freeze({
  async approve(input){
   const c=context(input);await init();const t=clock();
   if(c.verified_at>t||t-c.verified_at>=300000)return false;
   const r=await db.prepare(`INSERT INTO via_enrollment_approvals(approval_id,rp_id,context_json,expires_at) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM via_identity_live_sessions_v3 s WHERE ${live}) ON CONFLICT DO NOTHING`).bind(c.approval_id,rpID,JSON.stringify(c),c.verified_at+300000,...sessionArgs(c,t)).run();
   return r.meta?.changes===1;
  },
  async revoke(input){
   const c=context(input);await init();const t=clock();
   const r=await db.prepare('UPDATE via_enrollment_approvals SET revoked_at=? WHERE approval_id=? AND rp_id=? AND context_json=? AND revoked_at IS NULL').bind(t,c.approval_id,rpID,JSON.stringify(c)).run();return r.meta?.changes===1;
  },
  async commitRegistration(input){
   const c=context(input?.context),k=input.credential;
   if(!k||!b64(k.id)||k.userHandle!==c.user_handle||!(k.publicKey instanceof Uint8Array)||k.publicKey.length<1||k.publicKey.length>4096||!integer(k.counter)||k.counter>4294967295||typeof input.challenge_id!=='string'||input.challenge_id.length!==64||/[^a-f0-9]/.test(input.challenge_id)||!integer(input.expires_at))return false;
   const pub=hex(k.publicKey),key=k.id,n=k.counter,challenge=input.challenge_id,expiry=input.expires_at;await init();const t=clock();
   if(c.verified_at>t||t-c.verified_at>=300000||t>=expiry)return false;
   // One statement and its trigger: a failed key insertion also rolls back the receipt.
   const r=await db.prepare(`INSERT INTO via_enrollment_receipts(approval_id,challenge_id,rp_id,tenant_id,owner_id,edition,credential_id,user_handle,public_key_hex,counter,committed_at)
    SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM via_enrollment_approvals a WHERE a.approval_id=? AND a.rp_id=? AND a.context_json=? AND a.revoked_at IS NULL AND a.expires_at>?)
    AND EXISTS(SELECT 1 FROM via_passkey_challenges h WHERE h.challenge_id=? AND h.context_json=? AND h.consumed_at IS NOT NULL AND h.consumed_at>=h.issued_at AND h.consumed_at<=? AND h.expires_at=? AND h.expires_at>?)
    AND EXISTS(SELECT 1 FROM via_identity_live_sessions_v3 s WHERE ${live})
    AND NOT EXISTS(SELECT 1 FROM via_passkey_credentials k WHERE k.rp_id=? AND k.credential_id=?) ON CONFLICT DO NOTHING`).bind(c.approval_id,challenge,rpID,c.tenant_id,c.owner_id,c.edition,key,c.user_handle,pub,n,t,c.approval_id,rpID,JSON.stringify(c),t,challenge,JSON.stringify(c),t,expiry,t,...sessionArgs(c,t),rpID,key).run();
   return r.meta?.changes===1;
  }
 });
}
