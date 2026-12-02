// VIA ONE — D1 session storage v2. Only token digests, never bearer tokens.
// A v1 row is intentionally not accepted; new authentication is required.
export function createD1IdentityStore(db){
 if(!db||typeof db.prepare!=='function')throw Error('VIA_SESSION_DB_REQUIRED');
 let ready;
 function init(){
  if(!ready)ready=(async()=>{
   await db.prepare(`CREATE TABLE IF NOT EXISTS via_identity_sessions_v2 (
    token_hash TEXT PRIMARY KEY, session_id TEXT NOT NULL UNIQUE,
    authentication_id TEXT NOT NULL UNIQUE, tenant_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL, owner_id TEXT NOT NULL, device_id TEXT NOT NULL,
    edition TEXT NOT NULL CHECK(edition IN ('founder','commercial')),
    method TEXT NOT NULL CHECK(method IN ('passkey','password_totp')),
    issued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL CHECK(expires_at>issued_at),
    temporary INTEGER NOT NULL CHECK(temporary IN (0,1)), revoked_at INTEGER,
    credential_id TEXT, credential_rp_id TEXT,
    CHECK((method='passkey' AND credential_id IS NOT NULL AND credential_rp_id IS NOT NULL)
       OR (method='password_totp' AND credential_id IS NULL AND credential_rp_id IS NULL))
   )`).run();
  })().catch(e=>{ready=null;throw e;});
  return ready;
 }
 const columns='token_hash,session_id,authentication_id,tenant_id,workspace_id,owner_id,device_id,edition,method,issued_at,expires_at,temporary,revoked_at,credential_id,credential_rp_id';
 const values='?,?,?,?,?,?,?,?,?,?,?,?,NULL,?,?';
 const active='rp_id=? AND tenant_id=? AND owner_id=? AND edition=? AND credential_id=? AND revoked_at IS NULL';
 const unpack=r=>r?{...r,temporary:r.temporary===1}:null;
 return Object.freeze({
  async issue(r){
   await init();
   const args=[r.token_hash,r.session_id,r.authentication_id,r.tenant_id,r.workspace_id,r.owner_id,r.device_id,r.edition,r.method,r.issued_at,r.expires_at,r.temporary?1:0,r.credential_id,r.credential_rp_id];
   // Passkey registry must reside in the same D1 database. Check active key
   // inside the INSERT, not in an earlier, race-prone application lookup.
   const sql=r.method==='passkey'?'SELECT '+values+' WHERE EXISTS (SELECT 1 FROM via_passkey_credentials WHERE '+active+')':'VALUES ('+values+')';
   if(r.method==='passkey')args.push(r.credential_rp_id,r.tenant_id,r.owner_id,r.edition,r.credential_id);
   const result=await db.prepare('INSERT INTO via_identity_sessions_v2 ('+columns+') '+sql+' ON CONFLICT DO NOTHING').bind(...args).run();
   return result.meta?.changes===1;
  },
  async find(digest){
   await init();
   const r=await db.prepare('SELECT * FROM via_identity_sessions_v2 WHERE token_hash=?').bind(digest).first();
   if(!r||r.method!=='passkey')return unpack(r);
   // Re-read the session AND its still-active credential in one statement.
   const joined=await db.prepare(`SELECT s.* FROM via_identity_sessions_v2 s JOIN via_passkey_credentials c
     ON c.rp_id=s.credential_rp_id AND c.credential_id=s.credential_id AND c.tenant_id=s.tenant_id
     AND c.owner_id=s.owner_id AND c.edition=s.edition AND c.revoked_at IS NULL
     WHERE s.token_hash=? AND s.method='passkey'`).bind(digest).first();
   return unpack(joined);
  },
  async revoke(digest,at){
   await init();
   const r=await db.prepare('UPDATE via_identity_sessions_v2 SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL').bind(at,digest).run();
   return r.meta?.changes===1;
  }
 });
}
