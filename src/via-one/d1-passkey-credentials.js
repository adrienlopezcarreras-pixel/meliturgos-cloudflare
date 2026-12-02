// VIA ONE — persistent public-key registry. Developed by Adrien Lopez.
// Trusted host only. Registration requires independently verified WebAuthn enrollment.
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
const b64=x=>typeof x==='string'&&x.length>=1&&x.length<=2048&&!/[^A-Za-z0-9_-]/.test(x);
const count=x=>Number.isSafeInteger(x)&&x>=0&&x<=4294967295;
const check=(x,code)=>{if(!x)throw Object.assign(Error(code),{code});};
const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
const unhex=s=>Uint8Array.from(s.match(/../g),x=>parseInt(x,16));
function scope(c){
 check(c&&id(c.tenant_id)&&id(c.owner_id)&&['founder','commercial'].includes(c.edition),'VIA_CREDENTIAL_SCOPE_INVALID');
 return [c.tenant_id,c.owner_id,c.edition];
}
export function createD1PasskeyCredentials(db,{rpID}={}){
 check(db&&typeof db.prepare==='function'&&typeof rpID==='string'&&rpID.length<=253&&/^[a-z0-9.-]+$/.test(rpID)&&!rpID.includes('..'),'VIA_CREDENTIAL_CONFIG_INVALID');
 let ready;
 function init(){
  if(!ready)ready=(async()=>{
   await db.prepare(`CREATE TABLE IF NOT EXISTS via_passkey_credentials (
    rp_id TEXT NOT NULL, credential_id TEXT NOT NULL, tenant_id TEXT NOT NULL,
    owner_id TEXT NOT NULL, edition TEXT NOT NULL, user_handle TEXT NOT NULL,
    public_key_hex TEXT NOT NULL, counter INTEGER NOT NULL CHECK(counter BETWEEN 0 AND 4294967295),
    revision INTEGER NOT NULL CHECK(revision>0), registered_at INTEGER NOT NULL, revoked_at INTEGER,
    PRIMARY KEY(rp_id,credential_id)
   )`).run();
   await db.prepare(`CREATE INDEX IF NOT EXISTS via_passkey_owner ON via_passkey_credentials(rp_id,tenant_id,owner_id,edition)`).run();
  })().catch(e=>{ready=null;throw e;});
  return ready;
 }
 const where='rp_id=? AND tenant_id=? AND owner_id=? AND edition=? AND credential_id=?';
 const key=(c,k)=>{check(b64(k),'VIA_CREDENTIAL_ID_INVALID');return [rpID,...scope(c),k];};
 return Object.freeze({
  async register(c,k,at){
   const args=key(c,k?.id);
   check(b64(k.userHandle)&&k.userHandle.length<=86&&k.publicKey instanceof Uint8Array&&k.publicKey.length>=1&&k.publicKey.length<=4096&&count(k.counter)&&Number.isSafeInteger(at)&&at>=0,'VIA_CREDENTIAL_RECORD_INVALID');
   const pub=hex(k.publicKey),handle=k.userHandle,n=k.counter;
   await init();
   const r=await db.prepare(`INSERT INTO via_passkey_credentials
    (rp_id,tenant_id,owner_id,edition,credential_id,user_handle,public_key_hex,counter,revision,registered_at,revoked_at)
    VALUES (?,?,?,?,?,?,?,?,1,?,NULL) ON CONFLICT DO NOTHING`).bind(...args,handle,pub,n,at).run();
   return r.meta?.changes===1;
  },
  async find(c,k){
   const args=key(c,k);await init();
   const r=await db.prepare('SELECT * FROM via_passkey_credentials WHERE '+where+' AND revoked_at IS NULL').bind(...args).first();
   if(!r)return null;
   check(typeof r.public_key_hex==='string'&&r.public_key_hex.length>=2&&r.public_key_hex.length<=8192&&r.public_key_hex.length%2===0&&!/[^a-f0-9]/.test(r.public_key_hex)&&count(r.counter)&&Number.isSafeInteger(r.revision)&&r.revision>0&&b64(r.user_handle),'VIA_CREDENTIAL_CORRUPT');
   return {id:r.credential_id,tenant_id:r.tenant_id,owner_id:r.owner_id,active:true,userHandle:r.user_handle,publicKey:unhex(r.public_key_hex),counter:r.counter,revision:'r'+r.revision};
  },
  async advance(c,k,revision,next){
   const args=key(c,k);
   check(typeof revision==='string'&&/^r[1-9][0-9]{0,15}$/.test(revision)&&count(next),'VIA_CREDENTIAL_REVISION_INVALID');
   const expected=Number(revision.slice(1));check(Number.isSafeInteger(expected)&&expected<Number.MAX_SAFE_INTEGER,'VIA_CREDENTIAL_REVISION_INVALID');
   await init();
   const r=await db.prepare('UPDATE via_passkey_credentials SET counter=?,revision=revision+1 WHERE '+where+' AND revision=? AND revoked_at IS NULL AND (counter<? OR (counter=0 AND ?=0))').bind(next,...args,expected,next,next).run();
   return r.meta?.changes===1;
  },
  async revoke(c,k,at){
   const args=key(c,k);check(Number.isSafeInteger(at)&&at>=0,'VIA_CREDENTIAL_CLOCK_INVALID');await init();
   const r=await db.prepare('UPDATE via_passkey_credentials SET revoked_at=? WHERE '+where+' AND revoked_at IS NULL AND registered_at<=?').bind(at,...args,at).run();
   return r.meta?.changes===1;
  }
 });
}
