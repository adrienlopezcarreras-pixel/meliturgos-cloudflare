// VIA ONE — proof of possession for trusted devices. Developed by Adrien Lopez.
// Trusted host provisions membership and approves registration; no public grant.
import {createD1LoginContext} from './d1-login-context.js';
const fields=['tenant_id','workspace_id','owner_id','device_id','edition'];
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
const valid=(s,n)=>typeof s==='string'&&s.length===n&&!/[^a-f0-9]/.test(s);
const bytes=s=>Uint8Array.from(s.match(/../g),x=>parseInt(x,16));
function scope(c){if(!c||!fields.slice(0,4).every(k=>id(c[k]))||!['founder','commercial'].includes(c.edition))throw Error('VIA_TRUST_SCOPE_INVALID');return fields.map(k=>c[k]);}
const member=`EXISTS(SELECT 1 FROM via_login_memberships g JOIN via_identity_accounts a ON a.tenant_id=g.tenant_id AND a.owner_id=g.owner_id AND a.edition=g.edition AND a.disabled_at IS NULL WHERE g.tenant_id=k.tenant_id AND g.workspace_id=k.workspace_id AND g.owner_id=k.owner_id AND g.device_id=k.device_id AND g.edition=k.edition AND g.revoked_at IS NULL AND g.granted_at<=? AND NOT EXISTS(SELECT 1 FROM via_login_temporary_devices d WHERE d.tenant_id=g.tenant_id AND d.workspace_id=g.workspace_id AND d.owner_id=g.owner_id AND d.device_id=g.device_id AND d.edition=g.edition))`;
export function createTrustedDevices({db,origin,authorizeRegistration,reserveAttempt,cryptoProvider=globalThis.crypto,now=()=>Date.now()}={}){
 const u=new URL(origin);if(u.protocol!=='https:'||u.origin!==origin||typeof authorizeRegistration!=='function'||typeof reserveAttempt!=='function'||!cryptoProvider?.subtle||typeof now!=='function')throw Error('VIA_TRUST_CONFIG_INVALID');
 const contexts=createD1LoginContext(db,{cryptoProvider,now});let ready;
 function init(){if(!ready)ready=(async()=>{
  await contexts.initialize();
  await db.prepare(`CREATE TABLE IF NOT EXISTS via_trusted_device_challenges (challenge_id TEXT PRIMARY KEY,key_id TEXT NOT NULL,origin TEXT NOT NULL,issued_at INTEGER NOT NULL,expires_at INTEGER NOT NULL)`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS via_trusted_device_proofs (challenge_id TEXT PRIMARY KEY,key_id TEXT NOT NULL,token_hash TEXT NOT NULL UNIQUE,committed_at INTEGER NOT NULL)`).run();
  await db.prepare(`CREATE TRIGGER IF NOT EXISTS via_trusted_device_proof_apply AFTER INSERT ON via_trusted_device_proofs BEGIN
   INSERT INTO via_login_bindings(token_hash,tenant_id,workspace_id,owner_id,device_id,edition,issued_at,expires_at) SELECT NEW.token_hash,tenant_id,workspace_id,owner_id,device_id,edition,NEW.committed_at,NEW.committed_at+300000 FROM via_trusted_device_keys WHERE key_id=NEW.key_id;
   INSERT INTO via_trusted_device_bindings(token_hash,key_id) VALUES(NEW.token_hash,NEW.key_id);
  END`).run();
  await db.prepare(`CREATE TRIGGER IF NOT EXISTS via_trusted_device_revoke AFTER UPDATE OF revoked_at ON via_trusted_device_keys WHEN OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL BEGIN
   UPDATE via_login_memberships SET revoked_at=NEW.revoked_at WHERE tenant_id=NEW.tenant_id AND workspace_id=NEW.workspace_id AND owner_id=NEW.owner_id AND device_id=NEW.device_id AND edition=NEW.edition AND revoked_at IS NULL;
   UPDATE via_identity_sessions_v3 SET revoked_at=NEW.revoked_at WHERE tenant_id=NEW.tenant_id AND workspace_id=NEW.workspace_id AND owner_id=NEW.owner_id AND device_id=NEW.device_id AND edition=NEW.edition AND revoked_at IS NULL;
  END`).run();
 })().catch(e=>{ready=null;throw e;});return ready;}
 function clock(){const t=now();if(!Number.isSafeInteger(t)||t<0||t>Number.MAX_SAFE_INTEGER-300000)throw Error('VIA_TRUST_CLOCK_INVALID');return t;}
 const random=()=>hex(cryptoProvider.getRandomValues(new Uint8Array(32)));
 const digest=async data=>hex(new Uint8Array(await cryptoProvider.subtle.digest('SHA-256',data)));
 const publicKey=raw=>cryptoProvider.subtle.importKey('raw',raw,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 const message=r=>JSON.stringify(['via.device.proof.v1',origin,r.key_id,r.challenge_id,r.expires_at]);
 return Object.freeze({
  async register(request,c,raw){const s=scope(c);if(!(raw instanceof Uint8Array)||raw.length!==65||raw[0]!==4)return false;const copy=new Uint8Array(raw);try{await publicKey(copy);}catch{return false;}const key_id=await digest(copy),p=Object.freeze(Object.fromEntries(fields.map((k,i)=>[k,s[i]])));
   if(await authorizeRegistration(request,p,key_id)!==true)return false;await init();const t=clock();const r=await db.prepare(`WITH k(key_id,tenant_id,workspace_id,owner_id,device_id,edition,public_key,registered_at) AS (VALUES(?,?,?,?,?,?,?,?)) INSERT INTO via_trusted_device_keys(key_id,tenant_id,workspace_id,owner_id,device_id,edition,public_key,registered_at) SELECT k.* FROM k WHERE ${member} ON CONFLICT DO NOTHING`).bind(key_id,...s,hex(copy),t,t).run();return r.meta?.changes===1?{key_id}:false;},
  async begin(request,key_id){if(!valid(key_id,64)||await reserveAttempt(request)!==true)return null;await init();const t=clock(),challenge_id=random(),expires_at=t+120000;const r=await db.prepare(`INSERT INTO via_trusted_device_challenges SELECT ?,k.key_id,?,?,? FROM via_trusted_device_keys k WHERE k.key_id=? AND k.revoked_at IS NULL AND k.registered_at<=? AND ${member} ON CONFLICT DO NOTHING`).bind(challenge_id,origin,t,expires_at,key_id,t,t).run();return r.meta?.changes===1?{challenge_id,expires_at,message:message({key_id,challenge_id,expires_at})}:null;},
  async finish(request,{challenge_id,signature}={}){if(!valid(challenge_id,64)||!valid(signature,128)||await reserveAttempt(request)!==true)return null;await init();const t=clock();const r=await db.prepare(`SELECT c.*,k.public_key FROM via_trusted_device_challenges c JOIN via_trusted_device_keys k ON k.key_id=c.key_id AND k.revoked_at IS NULL WHERE c.challenge_id=? AND c.origin=? AND c.issued_at<=? AND c.expires_at>? AND ${member}`).bind(challenge_id,origin,t,t,t).first();if(!r||!valid(r.public_key,130))return null;
   const raw=bytes(r.public_key);if(await digest(raw)!==r.key_id)return null;let verified=false;try{verified=await cryptoProvider.subtle.verify({name:'ECDSA',hash:'SHA-256'},await publicKey(raw),bytes(signature),new TextEncoder().encode(message(r)));}catch{return null;}if(!verified)return null;
   const token=random(),hash=await digest(new TextEncoder().encode(token)),end=clock();if(end<t)return null;
   const result=await db.prepare(`INSERT INTO via_trusted_device_proofs(challenge_id,key_id,token_hash,committed_at) SELECT c.challenge_id,c.key_id,?,? FROM via_trusted_device_challenges c JOIN via_trusted_device_keys k ON k.key_id=c.key_id AND k.revoked_at IS NULL WHERE c.challenge_id=? AND c.origin=? AND c.key_id=? AND k.public_key=? AND c.issued_at<=? AND c.expires_at>? AND ${member} ON CONFLICT DO NOTHING`).bind(hash,end,challenge_id,origin,r.key_id,r.public_key,end,end,end).run();return result.meta?.changes===1?{token,expires_at:end+300000,session_issued:false,execution_authorized:false}:null;},
  // Only an already-authorized host may invoke this operation.
  async revoke(c,key_id){const s=scope(c);if(!valid(key_id,64))return false;await init();const t=clock();const r=await db.prepare('UPDATE via_trusted_device_keys SET revoked_at=? WHERE key_id=? AND tenant_id=? AND workspace_id=? AND owner_id=? AND device_id=? AND edition=? AND revoked_at IS NULL AND registered_at<=?').bind(t,key_id,...s,t).run();return r.meta?.changes===1;}
 });
}
