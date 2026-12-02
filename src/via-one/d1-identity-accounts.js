// VIA ONE — account/password registry. Developed by Adrien Lopez.
// Trusted host only. Membership, enrollment consent and recovery are separate.
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
const hex=(x,n)=>typeof x==='string'&&x.length===n&&!/[^a-f0-9]/.test(x);
const integer=x=>Number.isSafeInteger(x)&&x>=0;
function scope(c){if(!c||!id(c.tenant_id)||!id(c.owner_id)||!['founder','commercial'].includes(c.edition))throw Error('VIA_ACCOUNT_SCOPE_INVALID');return [c.tenant_id,c.owner_id,c.edition];}
function password(r){if(r?.scheme!=='scrypt-v1-n131072-r8-p1'||!hex(r.salt,32)||!hex(r.digest,64))throw Error('VIA_ACCOUNT_PASSWORD_INVALID');return [r.scheme,r.salt,r.digest];}
export function createD1IdentityAccounts(db){
 if(typeof db?.prepare!=='function')throw Error('VIA_ACCOUNT_DB_REQUIRED');
 let ready;
 function init(){if(!ready)ready=db.prepare(`CREATE TABLE IF NOT EXISTS via_identity_accounts (
  tenant_id TEXT NOT NULL, owner_id TEXT NOT NULL, edition TEXT NOT NULL,
  user_handle TEXT NOT NULL UNIQUE, scheme TEXT NOT NULL, salt TEXT NOT NULL, digest TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision>0), created_at INTEGER NOT NULL, changed_at INTEGER NOT NULL, disabled_at INTEGER,
  PRIMARY KEY(tenant_id,owner_id,edition)
 )`).run().catch(e=>{ready=null;throw e;});return ready;}
 const where='tenant_id=? AND owner_id=? AND edition=?';
 return Object.freeze({
  async provision(c,{user_handle,record}={},at){const a=scope(c),p=password(record);if(typeof user_handle!=='string'||user_handle.length!==43||/[^A-Za-z0-9_-]/.test(user_handle)||!/[AEIMQUYcgkosw048]$/.test(user_handle)||!integer(at))throw Error('VIA_ACCOUNT_RECORD_INVALID');await init();const r=await db.prepare('INSERT INTO via_identity_accounts(tenant_id,owner_id,edition,user_handle,scheme,salt,digest,revision,created_at,changed_at) VALUES (?,?,?,?,?,?,?,1,?,?) ON CONFLICT DO NOTHING').bind(...a,user_handle,...p,at,at).run();return r.meta?.changes===1;},
  async find(c){const a=scope(c);await init();const r=await db.prepare('SELECT * FROM via_identity_accounts WHERE '+where+' AND disabled_at IS NULL').bind(...a).first();if(!r)return null;password(r);if(!integer(r.revision)||r.revision<1)return null;return Object.freeze({user_handle:r.user_handle,revision:r.revision,record:Object.freeze({scheme:r.scheme,salt:r.salt,digest:r.digest})});},
  async replacePassword(c,expected,record,at){const a=scope(c),p=password(record);if(!integer(expected)||expected<1||expected>=Number.MAX_SAFE_INTEGER||!integer(at))return false;await init();const r=await db.prepare('UPDATE via_identity_accounts SET scheme=?,salt=?,digest=?,revision=revision+1,changed_at=? WHERE '+where+' AND revision=? AND disabled_at IS NULL AND changed_at<=?').bind(...p,at,...a,expected,at).run();return r.meta?.changes===1;},
  async disable(c,at){const a=scope(c);if(!integer(at))return false;await init();const r=await db.prepare('UPDATE via_identity_accounts SET disabled_at=? WHERE '+where+' AND disabled_at IS NULL AND changed_at<=?').bind(at,...a,at).run();return r.meta?.changes===1;}
 });
}
