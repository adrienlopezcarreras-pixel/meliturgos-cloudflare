// VIA ONE — D1 session storage v3. Only token digests, never bearer tokens.
// v1/v2 sessions require fresh authentication. Bootstrap account and factor tables first.
const account='a.tenant_id=s.tenant_id AND a.owner_id=s.owner_id AND a.edition=s.edition AND a.disabled_at IS NULL';
const passkey='k.rp_id=s.credential_rp_id AND k.credential_id=s.credential_id AND k.tenant_id=s.tenant_id AND k.owner_id=s.owner_id AND k.edition=s.edition AND k.revoked_at IS NULL';
const totp='r.tenant_id=s.tenant_id AND r.owner_id=s.owner_id AND r.edition=s.edition AND r.factor_id=s.totp_factor_id AND r.revoked=0';
const live=`EXISTS(SELECT 1 FROM via_identity_accounts a WHERE ${account} AND (s.method='passkey' OR a.revision=s.password_revision)) AND ((s.method='passkey' AND EXISTS(SELECT 1 FROM via_passkey_credentials k WHERE ${passkey})) OR (s.method='password_totp' AND EXISTS(SELECT 1 FROM via_totp_replay r WHERE ${totp})))`;
export function createD1IdentityStore(db){
 if(!db||typeof db.prepare!=='function')throw Error('VIA_SESSION_DB_REQUIRED');
 let ready;
 function init(){
  if(!ready)ready=(async()=>{
   await db.prepare(`CREATE TABLE IF NOT EXISTS via_identity_sessions_v3 (
    token_hash TEXT PRIMARY KEY, session_id TEXT NOT NULL UNIQUE,
    authentication_id TEXT NOT NULL UNIQUE, tenant_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL, owner_id TEXT NOT NULL, device_id TEXT NOT NULL,
    edition TEXT NOT NULL CHECK(edition IN ('founder','commercial')),
    method TEXT NOT NULL CHECK(method IN ('passkey','password_totp')),
    issued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL CHECK(expires_at>issued_at),
    temporary INTEGER NOT NULL CHECK(temporary IN (0,1)), revoked_at INTEGER,
    credential_id TEXT, credential_rp_id TEXT, totp_factor_id TEXT, password_revision INTEGER,
    CHECK((method='passkey' AND credential_id IS NOT NULL AND credential_rp_id IS NOT NULL AND totp_factor_id IS NULL AND password_revision IS NULL)
       OR (method='password_totp' AND credential_id IS NULL AND credential_rp_id IS NULL AND totp_factor_id IS NOT NULL AND password_revision IS NOT NULL AND password_revision>0))
   )`).run();
   await db.prepare(`CREATE VIEW IF NOT EXISTS via_identity_live_sessions_v3 AS SELECT s.* FROM via_identity_sessions_v3 s WHERE s.revoked_at IS NULL AND ${live}`).run();
  })().catch(e=>{ready=null;throw e;});
  return ready;
 }
 const columns='token_hash,session_id,authentication_id,tenant_id,workspace_id,owner_id,device_id,edition,method,issued_at,expires_at,temporary,revoked_at,credential_id,credential_rp_id,totp_factor_id,password_revision';
 const placeholders=columns.split(',').map(()=>'?').join(',');
 return Object.freeze({
  async issue(r){
   await init();
   const args=[r.token_hash,r.session_id,r.authentication_id,r.tenant_id,r.workspace_id,r.owner_id,r.device_id,r.edition,r.method,r.issued_at,r.expires_at,r.temporary?1:0,null,r.credential_id??null,r.credential_rp_id??null,r.totp_factor_id??null,r.password_revision??null];
   // Recheck account and factor within the insertion statement.
   const result=await db.prepare(`WITH s(${columns}) AS (VALUES (${placeholders})) INSERT INTO via_identity_sessions_v3 (${columns}) SELECT ${columns} FROM s WHERE ${live} ON CONFLICT DO NOTHING`).bind(...args).run();
   return result.meta?.changes===1;
  },
  async find(digest){
   await init();
   const r=await db.prepare('SELECT * FROM via_identity_live_sessions_v3 WHERE token_hash=?').bind(digest).first();
   return r?{...r,temporary:r.temporary===1}:null;
  },
  async revoke(digest,at){
   await init();
   const r=await db.prepare('UPDATE via_identity_sessions_v3 SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL').bind(at,digest).run();
   return r.meta?.changes===1;
  }
 });
}
