// VIA ONE — encrypted TOTP secret vault. Developed by Adrien Lopez.
// Host owns enrollment, key custody and factor activation; this port grants no rights.
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
const validHex=(s,n)=>typeof s==='string'&&s.length===n&&!/[^a-f0-9]/.test(s);
const bytes=s=>Uint8Array.from(s.match(/../g),x=>parseInt(x,16));
function scope(c,f){
 if(!c||!id(c.tenant_id)||!id(c.owner_id)||!['founder','commercial'].includes(c.edition)||!id(f))throw Error('VIA_TOTP_VAULT_SCOPE_INVALID');
 return [c.tenant_id,c.owner_id,c.edition,f];
}
const aad=(s,k)=>new TextEncoder().encode(JSON.stringify(['via.totp.vault.v1','HMAC-SHA1',...s,k]));
function keyOK(k,usage){return k?.type==='secret'&&k.extractable===false&&k.algorithm?.name==='AES-GCM'&&k.algorithm.length===256&&k.usages.includes(usage);}
export function createTotpSecretVault({store,activeKeyId,resolveKey,cryptoProvider=globalThis.crypto}={}){
 if(!store||!['insert','read'].every(k=>typeof store[k]==='function')||!id(activeKeyId)||typeof resolveKey!=='function'||!cryptoProvider?.subtle||typeof cryptoProvider.getRandomValues!=='function')throw Error('VIA_TOTP_VAULT_CONFIG_INVALID');
 return Object.freeze({
  async seal(c,f,secret){
   const s=scope(c,f);
   if(!(secret instanceof Uint8Array)||secret.length!==20)throw Error('VIA_TOTP_SECRET_INVALID');
   const raw=new Uint8Array(secret);
   try{
    const k=await resolveKey(activeKeyId);
    if(!keyOK(k,'encrypt'))throw Error('VIA_TOTP_VAULT_KEY_INVALID');
    const iv=cryptoProvider.getRandomValues(new Uint8Array(12));
    const encrypted=await cryptoProvider.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(s,activeKeyId),tagLength:128},k,raw);
    return await store.insert(s,{key_id:activeKeyId,iv:hex(iv),ciphertext:hex(new Uint8Array(encrypted))})===true;
   }finally{raw.fill(0);}
  },
  async load(c,f){
   try{
    const s=scope(c,f),r=await store.read(s);
    if(!r||!id(r.key_id)||!validHex(r.iv,24)||!validHex(r.ciphertext,72))return null;
    const k=await resolveKey(r.key_id);
    if(!keyOK(k,'decrypt'))return null;
    const raw=new Uint8Array(await cryptoProvider.subtle.decrypt({name:'AES-GCM',iv:bytes(r.iv),additionalData:aad(s,r.key_id),tagLength:128},k,bytes(r.ciphertext)));
    try{
     if(raw.length!==20)return null;
     const key=await cryptoProvider.subtle.importKey('raw',raw,{name:'HMAC',hash:'SHA-1'},false,['sign']);
     const latest=await store.read(s);
     if(!latest||latest.key_id!==r.key_id||latest.iv!==r.iv||latest.ciphertext!==r.ciphertext)return null;
     return Object.freeze({factor_id:f,active:true,key});
    }finally{raw.fill(0);}
   }catch{return null;}
  }
 });
}
export function createD1TotpSecretStore(db){
 if(!db||typeof db.prepare!=='function')throw Error('VIA_TOTP_VAULT_DB_REQUIRED');
 let ready;
 function init(){if(!ready)ready=db.prepare(`CREATE TABLE IF NOT EXISTS via_totp_secrets (
  tenant_id TEXT NOT NULL, owner_id TEXT NOT NULL, edition TEXT NOT NULL, factor_id TEXT NOT NULL,
  key_id TEXT NOT NULL, iv TEXT NOT NULL, ciphertext TEXT NOT NULL,
  PRIMARY KEY(tenant_id,owner_id,edition,factor_id), UNIQUE(key_id,iv)
 )`).run().catch(e=>{ready=null;throw e;});return ready;}
 return Object.freeze({
  async insert(s,r){await init();const result=await db.prepare('INSERT INTO via_totp_secrets(tenant_id,owner_id,edition,factor_id,key_id,iv,ciphertext) VALUES (?,?,?,?,?,?,?) ON CONFLICT DO NOTHING').bind(...s,r.key_id,r.iv,r.ciphertext).run();return result.meta?.changes===1;},
  async read(s){await init();return await db.prepare(`SELECT v.key_id,v.iv,v.ciphertext FROM via_totp_secrets v JOIN via_totp_replay r ON r.tenant_id=v.tenant_id AND r.owner_id=v.owner_id AND r.edition=v.edition AND r.factor_id=v.factor_id AND r.revoked=0 WHERE v.tenant_id=? AND v.owner_id=? AND v.edition=? AND v.factor_id=?`).bind(...s).first()??null;}
 });
}
