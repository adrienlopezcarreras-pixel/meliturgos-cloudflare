// VIA ONE — D1 session storage. Only token digests, never bearer tokens.
export function createD1IdentityStore(db){
 if(!db||typeof db.prepare!=='function')throw Error('VIA_SESSION_DB_REQUIRED');
 let ready;
 function init(){
  if(!ready)ready=(async()=>{
   await db.prepare(`CREATE TABLE IF NOT EXISTS via_identity_sessions (
    token_hash TEXT PRIMARY KEY, session_id TEXT NOT NULL UNIQUE,
    authentication_id TEXT NOT NULL UNIQUE, tenant_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL, owner_id TEXT NOT NULL, device_id TEXT NOT NULL,
    edition TEXT NOT NULL CHECK(edition IN ('founder','commercial')),
    method TEXT NOT NULL CHECK(method IN ('passkey','password_totp')),
    issued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL CHECK(expires_at>issued_at),
    temporary INTEGER NOT NULL CHECK(temporary IN (0,1)), revoked_at INTEGER
   )`).run();
  })().catch(e=>{ready=null;throw e;});
  return ready;
 }
 return Object.freeze({
  async issue(r){
   await init();
   const result=await db.prepare(`INSERT INTO via_identity_sessions
    (token_hash,session_id,authentication_id,tenant_id,workspace_id,owner_id,device_id,edition,method,issued_at,expires_at,temporary,revoked_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,NULL) ON CONFLICT DO NOTHING`)
    .bind(r.token_hash,r.session_id,r.authentication_id,r.tenant_id,r.workspace_id,r.owner_id,r.device_id,r.edition,r.method,r.issued_at,r.expires_at,r.temporary?1:0).run();
   return result.meta?.changes===1;
  },
  async find(digest){
   await init();
   const r=await db.prepare('SELECT * FROM via_identity_sessions WHERE token_hash=?').bind(digest).first();
   return r?{...r,temporary:r.temporary===1}:null;
  },
  async revoke(digest,at){
   await init();
   const r=await db.prepare('UPDATE via_identity_sessions SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL').bind(at,digest).run();
   return r.meta?.changes===1;
  }
 });
}
