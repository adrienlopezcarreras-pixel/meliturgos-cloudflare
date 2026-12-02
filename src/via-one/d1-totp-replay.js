// VIA ONE — persistent TOTP replay barrier. No TOTP secret is stored here.
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
function scope(c,f){if(!c||!id(c.tenant_id)||!id(c.owner_id)||!['founder','commercial'].includes(c.edition)||!id(f))throw Error('VIA_TOTP_SCOPE_INVALID');return [c.tenant_id,c.owner_id,c.edition,f];}
export function createD1TotpReplay(db){
 if(!db||typeof db.prepare!=='function')throw Error('VIA_TOTP_DB_REQUIRED');
 let ready;
 function init(){if(!ready)ready=db.prepare(`CREATE TABLE IF NOT EXISTS via_totp_replay (
  tenant_id TEXT NOT NULL, owner_id TEXT NOT NULL, edition TEXT NOT NULL,
  factor_id TEXT NOT NULL, last_step INTEGER NOT NULL DEFAULT -1,
  revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0,1)), PRIMARY KEY(tenant_id,owner_id,edition,factor_id)
 )`).run().catch(e=>{ready=null;throw e;});return ready;}
 const where='tenant_id=? AND owner_id=? AND edition=? AND factor_id=?';
 return Object.freeze({
  // Enrollment host must verify the new factor and establish a fresh unique factor ID.
  async activate(c,f){const a=scope(c,f);await init();const r=await db.prepare('INSERT INTO via_totp_replay(tenant_id,owner_id,edition,factor_id) VALUES (?,?,?,?) ON CONFLICT DO NOTHING').bind(...a).run();return r.meta?.changes===1;},
  async consume(c,f,step){const a=scope(c,f);if(!Number.isSafeInteger(step)||step<0)return false;await init();const r=await db.prepare('UPDATE via_totp_replay SET last_step=? WHERE '+where+' AND revoked=0 AND last_step<?').bind(step,...a,step).run();return r.meta?.changes===1;},
  async revoke(c,f){const a=scope(c,f);await init();const r=await db.prepare('UPDATE via_totp_replay SET revoked=1 WHERE '+where+' AND revoked=0').bind(...a).run();return r.meta?.changes===1;}
 });
}
