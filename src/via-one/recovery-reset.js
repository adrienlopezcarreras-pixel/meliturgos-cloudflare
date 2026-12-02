// VIA ONE — transactional reset of a lost TOTP factor. Developed by Adrien Lopez.
// Trusted host only. Requires fresh password verification and explicit reset consent.
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
const int=x=>Number.isSafeInteger(x)&&x>=0;
const check=(x,code)=>{if(!x)throw Object.assign(Error(code),{code});};
const fields=['tenant_id','workspace_id','owner_id','device_id'];
function scope(c){check(c&&fields.every(k=>id(c[k]))&&['founder','commercial'].includes(c.edition),'VIA_RESET_SCOPE_DENIED');return Object.fromEntries([...fields,'edition'].map(k=>[k,c[k]]));}
export function createRecoveryReset({db,verifyPassword,reserveAttempt,resolveConsent,now=()=>Date.now()}={}){
 check(typeof db?.prepare==='function'&&[verifyPassword,reserveAttempt,resolveConsent,now].every(f=>typeof f==='function'),'VIA_RESET_CONFIG_INVALID');
 let ready;
 function init(){if(!ready)ready=(async()=>{
  await db.prepare(`CREATE TABLE IF NOT EXISTS via_totp_reset_events (
   receipt_id TEXT PRIMARY KEY, authentication_id TEXT NOT NULL UNIQUE,
   tenant_id TEXT NOT NULL, owner_id TEXT NOT NULL, edition TEXT NOT NULL,
   committed_at INTEGER NOT NULL
  )`).run();
  await db.prepare(`CREATE TRIGGER IF NOT EXISTS via_totp_reset_apply AFTER INSERT ON via_totp_reset_events BEGIN
   UPDATE via_recovery_receipts SET used_at=NEW.committed_at WHERE receipt_id=NEW.receipt_id AND used_at IS NULL;
   UPDATE via_totp_replay SET revoked=1 WHERE tenant_id=NEW.tenant_id AND owner_id=NEW.owner_id AND edition=NEW.edition AND revoked=0;
   UPDATE via_identity_sessions_v3 SET revoked_at=NEW.committed_at WHERE tenant_id=NEW.tenant_id AND owner_id=NEW.owner_id AND edition=NEW.edition AND revoked_at IS NULL;
   UPDATE via_recovery_batches SET revoked_at=NEW.committed_at WHERE tenant_id=NEW.tenant_id AND owner_id=NEW.owner_id AND edition=NEW.edition AND revoked_at IS NULL;
  END`).run();
 })().catch(e=>{ready=null;throw e;});return ready;}
 function clock(){const t=now();check(int(t),'VIA_RESET_CLOCK_INVALID');return t;}
 async function consent(request,receipt){const c=await resolveConsent(request);check(c?.approved===true&&c.action==='reset_totp'&&c.receipt_id===receipt,'VIA_RESET_CONSENT_DENIED');return scope(c);}
 return Object.freeze({async reset(request,{receipt_id,password}={}){
  check(await reserveAttempt(request)===true,'VIA_RESET_RATE_DENIED');
  check(typeof receipt_id==='string'&&receipt_id.length===64&&!/[^a-f0-9]/.test(receipt_id)&&typeof password==='string'&&password.length>=1&&password.length<=1024,'VIA_RESET_INPUT_INVALID');
  await init();const c=await consent(request,receipt_id),proof=await verifyPassword(request,password),p=scope(proof);
  check(JSON.stringify(c)===JSON.stringify(p)&&id(proof.authentication_id)&&int(proof.password_revision)&&proof.password_revision>0&&int(proof.verified_at),'VIA_RESET_PASSWORD_DENIED');
  check(JSON.stringify(c)===JSON.stringify(await consent(request,receipt_id)),'VIA_RESET_CONSENT_DENIED');
  const t=clock();check(proof.verified_at<=t&&t-proof.verified_at<=60000,'VIA_RESET_PASSWORD_DENIED');
  // Retain a registered passkey so this reset does not knowingly strand the account.
  // The host must still qualify ownership and availability of that passkey separately.
  const r=await db.prepare(`INSERT INTO via_totp_reset_events(receipt_id,authentication_id,tenant_id,owner_id,edition,committed_at)
   SELECT r.receipt_id,?,r.tenant_id,r.owner_id,r.edition,? FROM via_recovery_receipts r
   JOIN via_recovery_batches b ON b.batch_id=r.batch_id AND b.tenant_id=r.tenant_id AND b.owner_id=r.owner_id AND b.edition=r.edition AND b.revoked_at IS NULL
   JOIN via_identity_accounts a ON a.tenant_id=r.tenant_id AND a.owner_id=r.owner_id AND a.edition=r.edition AND a.disabled_at IS NULL AND a.revision=r.password_revision
   WHERE r.receipt_id=? AND r.tenant_id=? AND r.workspace_id=? AND r.owner_id=? AND r.device_id=? AND r.edition=?
   AND r.used_at IS NULL AND r.issued_at<=? AND r.expires_at>? AND r.password_revision=? AND r.authentication_id<>?
   AND EXISTS(SELECT 1 FROM via_passkey_credentials k WHERE k.tenant_id=r.tenant_id AND k.owner_id=r.owner_id AND k.edition=r.edition AND k.revoked_at IS NULL)
   AND EXISTS(SELECT 1 FROM via_totp_replay f WHERE f.tenant_id=r.tenant_id AND f.owner_id=r.owner_id AND f.edition=r.edition AND f.revoked=0)
   ON CONFLICT DO NOTHING`).bind(proof.authentication_id,t,receipt_id,c.tenant_id,c.workspace_id,c.owner_id,c.device_id,c.edition,t,t,proof.password_revision,proof.authentication_id).run();
  check(r.meta?.changes===1,'VIA_RESET_DENIED');
  return {state:'totp_reset',reauthentication_required:true,session_issued:false,execution_authorized:false};
 }});
}
