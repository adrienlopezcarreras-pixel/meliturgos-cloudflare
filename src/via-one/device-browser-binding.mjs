// VIA ONE — one-use native-to-browser binding exchange. Developed by Adrien Lopez.
// This transfers device context only, never a user session or execution grant.
const ref=x=>typeof x==='string'&&x.length===64&&!/[^a-f0-9]/.test(x);
const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
export function createDeviceBrowserBinding({db,origin,cryptoProvider=globalThis.crypto,now=()=>Date.now(),reserveAttempt}={}){
 const u=new URL(origin);if(u.protocol!=='https:'||u.origin!==origin||typeof db?.prepare!=='function'||typeof reserveAttempt!=='function'||typeof now!=='function'||!cryptoProvider?.subtle||typeof cryptoProvider.getRandomValues!=='function')throw Error('VIA_BINDING_CONFIG_INVALID');
 let ready;function init(){if(!ready)ready=(async()=>{
  await db.prepare(`CREATE TABLE IF NOT EXISTS via_device_browser_transfers(source_hash TEXT PRIMARY KEY,browser_hash TEXT NOT NULL UNIQUE,transferred_at INTEGER NOT NULL)`).run();
  await db.prepare(`CREATE TRIGGER IF NOT EXISTS via_device_browser_transfer_apply AFTER INSERT ON via_device_browser_transfers BEGIN
   INSERT INTO via_login_bindings(token_hash,tenant_id,workspace_id,owner_id,device_id,edition,issued_at,expires_at) SELECT NEW.browser_hash,tenant_id,workspace_id,owner_id,device_id,edition,NEW.transferred_at,expires_at FROM via_login_bindings WHERE token_hash=NEW.source_hash;
   INSERT INTO via_trusted_device_bindings(token_hash,key_id) SELECT NEW.browser_hash,key_id FROM via_trusted_device_bindings WHERE token_hash=NEW.source_hash;
   UPDATE via_login_bindings SET revoked_at=NEW.transferred_at WHERE token_hash=NEW.source_hash AND revoked_at IS NULL;
  END`).run();
 })().catch(e=>{ready=null;throw e;});return ready;}
 const digest=async token=>hex(new Uint8Array(await cryptoProvider.subtle.digest('SHA-256',new TextEncoder().encode(token))));
 return Object.freeze({async exchange(request,token){try{
  if(!ref(token)||await reserveAttempt(request,token)!==true)return null;
  const source=await digest(token),browser=hex(cryptoProvider.getRandomValues(new Uint8Array(32))),target=await digest(browser);if(source===target)return null;
  await init();const t=now();if(!Number.isSafeInteger(t)||t<0||t>Number.MAX_SAFE_INTEGER-300000)return null;
  // Only original native proof bindings qualify, not host-issued temporary or previously exchanged browser bindings.
  const r=await db.prepare(`INSERT INTO via_device_browser_transfers(source_hash,browser_hash,transferred_at)
   SELECT b.token_hash,?,? FROM via_login_bindings b
   JOIN via_trusted_device_bindings tb ON tb.token_hash=b.token_hash
   JOIN via_trusted_device_proofs p ON p.token_hash=b.token_hash AND p.key_id=tb.key_id
   JOIN via_trusted_device_keys k ON k.key_id=tb.key_id AND k.tenant_id=b.tenant_id AND k.workspace_id=b.workspace_id AND k.owner_id=b.owner_id AND k.device_id=b.device_id AND k.edition=b.edition AND k.revoked_at IS NULL AND k.registered_at<=?
   JOIN via_login_memberships g ON g.tenant_id=b.tenant_id AND g.workspace_id=b.workspace_id AND g.owner_id=b.owner_id AND g.device_id=b.device_id AND g.edition=b.edition AND g.revoked_at IS NULL AND g.granted_at<=?
   JOIN via_identity_accounts a ON a.tenant_id=b.tenant_id AND a.owner_id=b.owner_id AND a.edition=b.edition AND a.disabled_at IS NULL
   WHERE b.token_hash=? AND b.revoked_at IS NULL AND b.issued_at<=? AND b.expires_at>? AND b.expires_at=b.issued_at+300000 AND p.committed_at=b.issued_at
   AND NOT EXISTS(SELECT 1 FROM via_login_temporary_devices d WHERE d.tenant_id=b.tenant_id AND d.workspace_id=b.workspace_id AND d.owner_id=b.owner_id AND d.device_id=b.device_id AND d.edition=b.edition)
   ON CONFLICT DO NOTHING`).bind(target,t,t,t,source,t,t).run();
  return r.meta?.changes===1?{token:browser,session_issued:false,execution_authorized:false}:null;
 }catch{return null;}}});
}
