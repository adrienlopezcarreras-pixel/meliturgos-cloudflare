// VIA ONE — confirmation of a registered device, without a binding or session. Developed by Adrien Lopez.
const fields=['tenant_id','workspace_id','owner_id','device_id','edition'];
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
const valid=(x,n)=>typeof x==='string'&&x.length===n&&!/[^a-f0-9]/.test(x);
const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
const bytes=s=>Uint8Array.from(s.match(/../g),x=>parseInt(x,16));
const scope=k=>k&&fields.slice(0,4).every(f=>id(k[f]))&&['founder','commercial'].includes(k.edition)?Object.fromEntries(fields.map(f=>[f,k[f]])):null;
const member=`EXISTS(SELECT 1 FROM via_login_memberships g JOIN via_identity_accounts a ON a.tenant_id=g.tenant_id AND a.owner_id=g.owner_id AND a.edition=g.edition AND a.disabled_at IS NULL WHERE g.tenant_id=k.tenant_id AND g.workspace_id=k.workspace_id AND g.owner_id=k.owner_id AND g.device_id=k.device_id AND g.edition=k.edition AND g.revoked_at IS NULL AND g.granted_at<=? AND NOT EXISTS(SELECT 1 FROM via_login_temporary_devices d WHERE d.tenant_id=g.tenant_id AND d.workspace_id=g.workspace_id AND d.owner_id=g.owner_id AND d.device_id=g.device_id AND d.edition=g.edition))`;
export function createTrustedDeviceConfirmation({db,origin,reserveAttempt,cryptoProvider=globalThis.crypto,now=()=>Date.now()}={}){
 const u=new URL(origin);if(u.protocol!=='https:'||u.origin!==origin||typeof db?.prepare!=='function'||typeof reserveAttempt!=='function'||!cryptoProvider?.subtle||typeof cryptoProvider.getRandomValues!=='function'||typeof now!=='function')throw Error('VIA_CONFIRM_CONFIG_INVALID');
 let ready;function init(){if(!ready)ready=(async()=>{await db.prepare(`CREATE TABLE IF NOT EXISTS via_device_confirmation_challenges(challenge_id TEXT PRIMARY KEY,key_id TEXT NOT NULL,origin TEXT NOT NULL,issued_at INTEGER NOT NULL,expires_at INTEGER NOT NULL)`).run();await db.prepare('CREATE INDEX IF NOT EXISTS via_confirmation_expiry_idx ON via_device_confirmation_challenges(expires_at,challenge_id)').run();})().catch(e=>{ready=null;throw e;});return ready;}
 const clock=()=>{const t=now();if(!Number.isSafeInteger(t)||t<0||t>Number.MAX_SAFE_INTEGER-120000)throw Error('VIA_CONFIRM_CLOCK_INVALID');return t;};
 const message=r=>JSON.stringify(['via.device.confirmation.v1',origin,...fields.map(f=>r[f]),r.key_id,r.challenge_id,r.expires_at]);
 return Object.freeze({
  async begin(request,key_id){try{
   if(!valid(key_id,64)||await reserveAttempt(request)!==true)return null;await init();const t=clock();await db.prepare('DELETE FROM via_device_confirmation_challenges WHERE challenge_id IN (SELECT challenge_id FROM via_device_confirmation_challenges WHERE expires_at<=? ORDER BY expires_at,challenge_id LIMIT 32)').bind(t).run();const challenge_id=hex(cryptoProvider.getRandomValues(new Uint8Array(32))),expires_at=t+120000;
   const k=await db.prepare(`SELECT k.* FROM via_trusted_device_keys k WHERE k.key_id=? AND k.revoked_at IS NULL AND k.registered_at<=? AND ${member}`).bind(key_id,t,t).first();if(!scope(k))return null;
   const r=await db.prepare(`INSERT INTO via_device_confirmation_challenges SELECT ?,k.key_id,?,?,? FROM via_trusted_device_keys k WHERE k.key_id=? AND k.revoked_at IS NULL AND k.registered_at<=? AND ${member} AND k.tenant_id=? AND k.workspace_id=? AND k.owner_id=? AND k.device_id=? AND k.edition=? ON CONFLICT DO NOTHING`).bind(challenge_id,origin,t,expires_at,key_id,t,t,...fields.map(f=>k[f])).run();
   return r.meta?.changes===1?{challenge_id,expires_at,session_issued:false,execution_authorized:false}:null;
  }catch{return null;}},
  async finish(request,{challenge_id,signature}={}){try{
   if(!valid(challenge_id,64)||!valid(signature,128)||await reserveAttempt(request)!==true)return null;await init();const t=clock();
   const r=await db.prepare(`SELECT c.*,k.tenant_id,k.workspace_id,k.owner_id,k.device_id,k.edition,k.public_key FROM via_device_confirmation_challenges c JOIN via_trusted_device_keys k ON k.key_id=c.key_id AND k.revoked_at IS NULL AND k.registered_at<=? WHERE c.challenge_id=? AND c.origin=? AND c.issued_at<=? AND c.expires_at>? AND ${member}`).bind(t,challenge_id,origin,t,t,t).first();
   if(!scope(r)||!valid(r.key_id,64)||!valid(r.public_key,130)||!r.public_key.startsWith('04'))return null;
   const raw=bytes(r.public_key);if(hex(new Uint8Array(await cryptoProvider.subtle.digest('SHA-256',raw)))!==r.key_id)return null;
   const key=await cryptoProvider.subtle.importKey('raw',raw,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);if(!await cryptoProvider.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,bytes(signature),new TextEncoder().encode(message(r))))return null;
   const end=clock();if(end<t)return null;
   // Consume in one statement, rechecking live membership, key and exact scope. No token is minted.
   const result=await db.prepare(`DELETE FROM via_device_confirmation_challenges WHERE challenge_id=? AND origin=? AND key_id=? AND issued_at=? AND expires_at=? AND expires_at>? AND EXISTS(SELECT 1 FROM via_trusted_device_keys k WHERE k.key_id=? AND k.public_key=? AND k.revoked_at IS NULL AND k.registered_at<=? AND k.tenant_id=? AND k.workspace_id=? AND k.owner_id=? AND k.device_id=? AND k.edition=? AND ${member})`).bind(challenge_id,origin,r.key_id,r.issued_at,r.expires_at,end,r.key_id,r.public_key,end,...fields.map(f=>r[f]),end).run();
   return result.meta?.changes===1?{...scope(r),key_id:r.key_id,confirmed_at:end,session_issued:false,execution_authorized:false}:null;
  }catch{return null;}}
 });
}
