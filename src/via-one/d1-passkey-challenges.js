// VIA ONE — single-use WebAuthn challenges in D1.
export function createD1PasskeyChallenges(db){
 if(!db||typeof db.prepare!=='function')throw Error('VIA_PASSKEY_DB_REQUIRED');
 let ready;
 function init(){
  if(!ready)ready=db.prepare(`CREATE TABLE IF NOT EXISTS via_passkey_challenges (
   challenge_id TEXT PRIMARY KEY, challenge TEXT NOT NULL UNIQUE,
   context_json TEXT NOT NULL, issued_at INTEGER NOT NULL,
   expires_at INTEGER NOT NULL CHECK(expires_at>issued_at), consumed_at INTEGER
  )`).run().catch(e=>{ready=null;throw e;});
  return ready;
 }
 return Object.freeze({
  async create(row){
   await init();
   const r=await db.prepare(`INSERT INTO via_passkey_challenges
    (challenge_id,challenge,context_json,issued_at,expires_at,consumed_at)
    VALUES (?,?,?,?,?,NULL) ON CONFLICT DO NOTHING`).bind(row.challenge_id,row.challenge,JSON.stringify(row.context),row.issued_at,row.expires_at).run();
   return r.meta?.changes===1;
  },
  async consume(id,context,at){
   await init();
   // Atomic claim; a wrong context cannot burn another client's challenge.
   const row=await db.prepare(`UPDATE via_passkey_challenges SET consumed_at=?
    WHERE challenge_id=? AND context_json=? AND consumed_at IS NULL
      AND issued_at<=? AND expires_at>?
    RETURNING challenge_id,challenge,context_json,issued_at,expires_at`).bind(at,id,JSON.stringify(context),at,at).first();
   return row?{challenge_id:row.challenge_id,challenge:row.challenge,context:JSON.parse(row.context_json),issued_at:row.issued_at,expires_at:row.expires_at}:null;
  }
 });
}
