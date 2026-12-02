// VIA ONE — server-issued login context and device membership. Developed by Adrien Lopez.
// Trusted host must authorize grant/bind/revoke; there is no public provisioning route.
const fields=['tenant_id','workspace_id','owner_id','device_id'];
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
const tokenOK=x=>typeof x==='string'&&x.length===64&&!/[^a-f0-9]/.test(x);
const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
function scope(c){if(!c||!fields.every(k=>id(c[k]))||!['founder','commercial'].includes(c.edition))throw Error('VIA_LOGIN_SCOPE_INVALID');return [...fields,'edition'].map(k=>c[k]);}
const match='tenant_id=? AND workspace_id=? AND owner_id=? AND device_id=? AND edition=?';
const join='a.tenant_id=g.tenant_id AND a.owner_id=g.owner_id AND a.edition=g.edition AND a.disabled_at IS NULL';
const activeTemporary='NOT EXISTS(SELECT 1 FROM via_login_temporary_devices d WHERE d.tenant_id=g.tenant_id AND d.workspace_id=g.workspace_id AND d.owner_id=g.owner_id AND d.device_id=g.device_id AND d.edition=g.edition AND d.expires_at<=?)';
export function createD1LoginContext(db,{cryptoProvider=globalThis.crypto,now=()=>Date.now()}={}){
 if(typeof db?.prepare!=='function'||typeof now!=='function'||!cryptoProvider?.subtle||typeof cryptoProvider.getRandomValues!=='function')throw Error('VIA_LOGIN_CONFIG_INVALID');
 let ready;
 function init(){if(!ready)ready=(async()=>{
  await db.prepare(`CREATE TABLE IF NOT EXISTS via_login_memberships (tenant_id TEXT NOT NULL,workspace_id TEXT NOT NULL,owner_id TEXT NOT NULL,device_id TEXT NOT NULL,edition TEXT NOT NULL,granted_at INTEGER NOT NULL,revoked_at INTEGER,PRIMARY KEY(tenant_id,workspace_id,owner_id,device_id,edition))`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS via_login_temporary_devices (tenant_id TEXT NOT NULL,workspace_id TEXT NOT NULL,owner_id TEXT NOT NULL,device_id TEXT NOT NULL,edition TEXT NOT NULL,expires_at INTEGER NOT NULL,PRIMARY KEY(tenant_id,workspace_id,owner_id,device_id,edition))`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS via_login_bindings (token_hash TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,workspace_id TEXT NOT NULL,owner_id TEXT NOT NULL,device_id TEXT NOT NULL,edition TEXT NOT NULL,issued_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,revoked_at INTEGER)`).run();
 })().catch(e=>{ready=null;throw e;});return ready;}
 function clock(){const t=now();if(!Number.isSafeInteger(t)||t<0||t>Number.MAX_SAFE_INTEGER-300000)throw Error('VIA_LOGIN_CLOCK_INVALID');return t;}
 const digest=async token=>hex(new Uint8Array(await cryptoProvider.subtle.digest('SHA-256',new TextEncoder().encode(token))));
 return Object.freeze({
  initialize:init,
  async grant(c){const s=scope(c);await init();const t=clock();const r=await db.prepare(`INSERT INTO via_login_memberships(tenant_id,workspace_id,owner_id,device_id,edition,granted_at) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM via_identity_accounts WHERE tenant_id=? AND owner_id=? AND edition=? AND disabled_at IS NULL) ON CONFLICT DO NOTHING`).bind(...s,t,c.tenant_id,c.owner_id,c.edition).run();return r.meta?.changes===1;},
  async checkMembership(c){try{const s=scope(c);await init();const t=clock();return !!await db.prepare(`SELECT 1 FROM via_login_memberships g JOIN via_identity_accounts a ON ${join} WHERE g.tenant_id=? AND g.workspace_id=? AND g.owner_id=? AND g.device_id=? AND g.edition=? AND g.revoked_at IS NULL AND g.granted_at<=? AND ${activeTemporary}`).bind(...s,t,t).first();}catch{return false;}},
  async bind(c){const s=scope(c);await init();const token=hex(cryptoProvider.getRandomValues(new Uint8Array(32))),hash=await digest(token),t=clock();const r=await db.prepare(`INSERT INTO via_login_bindings(token_hash,tenant_id,workspace_id,owner_id,device_id,edition,issued_at,expires_at) SELECT ?,g.tenant_id,g.workspace_id,g.owner_id,g.device_id,g.edition,?,? FROM via_login_memberships g JOIN via_identity_accounts a ON ${join} WHERE g.tenant_id=? AND g.workspace_id=? AND g.owner_id=? AND g.device_id=? AND g.edition=? AND g.revoked_at IS NULL AND g.granted_at<=? AND ${activeTemporary} ON CONFLICT DO NOTHING`).bind(hash,t,t+300000,...s,t,t).run();return r.meta?.changes===1?{token,expires_at:t+300000}:null;},
  async resolve(token){if(!tokenOK(token))return null;try{await init();const hash=await digest(token),t=clock();const r=await db.prepare(`SELECT b.tenant_id,b.workspace_id,b.owner_id,b.device_id,b.edition FROM via_login_bindings b JOIN via_login_memberships g ON g.tenant_id=b.tenant_id AND g.workspace_id=b.workspace_id AND g.owner_id=b.owner_id AND g.device_id=b.device_id AND g.edition=b.edition JOIN via_identity_accounts a ON ${join} WHERE b.token_hash=? AND b.revoked_at IS NULL AND b.issued_at<=? AND b.expires_at>? AND g.revoked_at IS NULL AND g.granted_at<=? AND ${activeTemporary}`).bind(hash,t,t,t,t).first();return r?Object.freeze({...r,binding_id:hash,temporary:true}):null;}catch{return null;}},
  async revokeMembership(c){const s=scope(c);await init();const t=clock();const r=await db.prepare('UPDATE via_login_memberships SET revoked_at=? WHERE '+match+' AND revoked_at IS NULL AND granted_at<=?').bind(t,...s,t).run();return r.meta?.changes===1;},
  async revokeBinding(token){if(!tokenOK(token))return false;await init();const hash=await digest(token),t=clock();const r=await db.prepare('UPDATE via_login_bindings SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL AND issued_at<=?').bind(t,hash,t).run();return r.meta?.changes===1;}
 });
}
