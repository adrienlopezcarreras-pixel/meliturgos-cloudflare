// VIA ONE — single-use recovery codes. Developed by Adrien Lopez.
// Trusted host only. Receipt is restricted to future account recovery, never a session.
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
const int=x=>Number.isSafeInteger(x)&&x>=0;
const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
const check=(x,code)=>{if(!x)throw Object.assign(Error(code),{code});};
const fields=['tenant_id','workspace_id','owner_id','device_id'];
function principal(c){check(c&&fields.every(k=>id(c[k]))&&['founder','commercial'].includes(c.edition),'VIA_RECOVERY_SCOPE_DENIED');return Object.fromEntries([...fields,'edition'].map(k=>[k,c[k]]));}
const account=c=>[c.tenant_id,c.owner_id,c.edition];
const accountWhere='tenant_id=? AND owner_id=? AND edition=?';
const live=`EXISTS(SELECT 1 FROM via_identity_live_sessions_v3 s WHERE s.session_id=? AND s.tenant_id=? AND s.workspace_id=? AND s.owner_id=? AND s.device_id=? AND s.edition=? AND s.method='passkey' AND s.temporary=0 AND s.issued_at>=? AND s.issued_at<=? AND s.expires_at>?)`;
export function createRecoveryCodes({db,resolveEnrollment,verifyPassword,reserveAttempt,cryptoProvider=globalThis.crypto,now=()=>Date.now()}={}){
 check(typeof db?.prepare==='function'&&[resolveEnrollment,verifyPassword,reserveAttempt,now].every(f=>typeof f==='function')&&cryptoProvider?.subtle&&typeof cryptoProvider.getRandomValues==='function','VIA_RECOVERY_CONFIG_INVALID');
 let ready;
 function init(){if(!ready)ready=(async()=>{
  await db.prepare(`CREATE TABLE IF NOT EXISTS via_recovery_batches (
   approval_id TEXT PRIMARY KEY,batch_id TEXT NOT NULL UNIQUE,tenant_id TEXT NOT NULL,owner_id TEXT NOT NULL,edition TEXT NOT NULL,
   codes_json TEXT NOT NULL,created_at INTEGER NOT NULL,revoked_at INTEGER
  )`).run();
  await db.prepare(`CREATE INDEX IF NOT EXISTS via_recovery_active ON via_recovery_batches(tenant_id,owner_id,edition,revoked_at)`).run();
  await db.prepare(`CREATE TRIGGER IF NOT EXISTS via_recovery_rotate AFTER INSERT ON via_recovery_batches BEGIN
   UPDATE via_recovery_batches SET revoked_at=NEW.created_at WHERE tenant_id=NEW.tenant_id AND owner_id=NEW.owner_id AND edition=NEW.edition AND batch_id<>NEW.batch_id AND revoked_at IS NULL;
  END`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS via_recovery_receipts (
   receipt_id TEXT PRIMARY KEY,authentication_id TEXT NOT NULL UNIQUE,batch_id TEXT NOT NULL,code_digest TEXT NOT NULL,
   tenant_id TEXT NOT NULL,workspace_id TEXT NOT NULL,owner_id TEXT NOT NULL,device_id TEXT NOT NULL,edition TEXT NOT NULL,
   password_revision INTEGER NOT NULL,issued_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,used_at INTEGER,
   UNIQUE(batch_id,code_digest)
  )`).run();
  await db.prepare(`CREATE TRIGGER IF NOT EXISTS via_recovery_consume AFTER INSERT ON via_recovery_receipts BEGIN
   UPDATE via_recovery_batches SET codes_json=json_remove(codes_json,'$.'||NEW.code_digest) WHERE batch_id=NEW.batch_id;
  END`).run();
 })().catch(e=>{ready=null;throw e;});return ready;}
 function clock(){const t=now();check(int(t)&&t<=Number.MAX_SAFE_INTEGER-300000,'VIA_RECOVERY_CLOCK_INVALID');return t;}
 function random(n){return hex(cryptoProvider.getRandomValues(new Uint8Array(n)));}
 async function digest(c,code){return hex(new Uint8Array(await cryptoProvider.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['via.recovery.code.v1',...account(c),code])))));}
 async function enrollment(request){const c=await resolveEnrollment(request),p=principal(c),t=clock();check(id(c.session_id)&&id(c.approval_id)&&c.approved===true&&c.temporary===false&&c.method==='passkey'&&int(c.verified_at)&&c.verified_at<=t&&t-c.verified_at<300000,'VIA_RECOVERY_ENROLL_DENIED');return {...p,session_id:c.session_id,approval_id:c.approval_id,verified_at:c.verified_at};}
 return Object.freeze({
  async generate(request){
   check(await reserveAttempt(request)===true,'VIA_RECOVERY_RATE_DENIED');await init();const c=await enrollment(request),codes=[],hashes={};
   for(let i=0;i<8;i++){const raw=random(16),h=await digest(c,raw);check(!Object.hasOwn(hashes,h),'VIA_RECOVERY_RANDOM_COLLISION');hashes[h]=1;codes.push(raw.toUpperCase().match(/.{4}/g).join('-'));}
   check(JSON.stringify(c)===JSON.stringify(await enrollment(request)),'VIA_RECOVERY_ENROLL_DENIED');const t=clock(),batch_id=random(32);
   const r=await db.prepare(`INSERT INTO via_recovery_batches(approval_id,batch_id,tenant_id,owner_id,edition,codes_json,created_at)
    SELECT ?,?,?,?,?,?,? WHERE ${live} AND NOT EXISTS(SELECT 1 FROM via_recovery_batches WHERE ${accountWhere} AND created_at>?) ON CONFLICT DO NOTHING`).bind(c.approval_id,batch_id,...account(c),JSON.stringify(hashes),t,c.session_id,c.tenant_id,c.workspace_id,c.owner_id,c.device_id,c.edition,Math.max(c.verified_at,t-300000),t,t,...account(c),t).run();
   check(r.meta?.changes===1,'VIA_RECOVERY_ENROLL_DENIED');return {batch_id,codes,execution_authorized:false};
  },
  async consume(request,{password,code}={}){
   check(await reserveAttempt(request)===true,'VIA_RECOVERY_RATE_DENIED');
   check(typeof password==='string'&&password.length>=1&&password.length<=1024&&typeof code==='string'&&code.length===39&&/^[a-fA-F0-9]{4}(?:-[a-fA-F0-9]{4}){7}$/.test(code),'VIA_RECOVERY_INPUT_INVALID');
   await init();const proof=await verifyPassword(request,password),c=principal(proof),t=clock();
   check(id(proof.authentication_id)&&int(proof.password_revision)&&proof.password_revision>0&&int(proof.verified_at)&&proof.verified_at<=t&&t-proof.verified_at<=60000,'VIA_RECOVERY_PASSWORD_DENIED');
   const h=await digest(c,code.replace(/-/g,'').toLowerCase()),receipt_id=random(32),end=clock();
   check(end>=t&&end-proof.verified_at<=60000,'VIA_RECOVERY_PASSWORD_DENIED');
   // One statement consumes the code and records a scoped, short-lived receipt.
   const r=await db.prepare(`INSERT INTO via_recovery_receipts(receipt_id,authentication_id,batch_id,code_digest,tenant_id,workspace_id,owner_id,device_id,edition,password_revision,issued_at,expires_at)
    SELECT ?,?,b.batch_id,?,?,?,?,?,?,?,?,? FROM via_recovery_batches b JOIN via_identity_accounts a ON a.tenant_id=b.tenant_id AND a.owner_id=b.owner_id AND a.edition=b.edition
    WHERE b.tenant_id=? AND b.owner_id=? AND b.edition=? AND b.revoked_at IS NULL AND b.created_at<=? AND json_type(b.codes_json,?)='integer' AND a.disabled_at IS NULL AND a.revision=? ON CONFLICT DO NOTHING`).bind(receipt_id,proof.authentication_id,h,c.tenant_id,c.workspace_id,c.owner_id,c.device_id,c.edition,proof.password_revision,end,end+300000,...account(c),end,'$.'+h,proof.password_revision).run();
   check(r.meta?.changes===1,'VIA_RECOVERY_CODE_DENIED');return {receipt_id,expires_at:end+300000,state:'recovery_code_consumed',execution_authorized:false,session_issued:false};
  }
 });
}
