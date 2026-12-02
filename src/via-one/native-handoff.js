// VIA ONE — read-only native identity handoff. Developed by Adrien Lopez.
// Host-only ports; not an OAuth server or an execution grant.
const ref=x=>typeof x==='string'&&x.length===64&&!/[^a-f0-9]/.test(x);
const id=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(x);
const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
const fields=['tenant_id','workspace_id','owner_id','device_id','edition'];
const scope=fields.map(k=>`g.${k}=s.${k}`).join(' AND ');
const live=`EXISTS(SELECT 1 FROM via_login_memberships g WHERE ${scope} AND g.revoked_at IS NULL AND g.granted_at<=? AND NOT EXISTS(SELECT 1 FROM via_login_temporary_devices d WHERE ${fields.map(k=>`d.${k}=s.${k}`).join(' AND ')} AND d.expires_at<=?))`;
export function createNativeHandoff({db,resolveSession,authorizeHandoff,reserveAttempt,cryptoProvider=globalThis.crypto,now=()=>Date.now()}={}){
 if(typeof db?.prepare!=='function'||![resolveSession,authorizeHandoff,reserveAttempt,now].every(f=>typeof f==='function')||!cryptoProvider?.subtle||typeof cryptoProvider.getRandomValues!=='function')throw Error('VIA_HANDOFF_CONFIG_INVALID');
 let ready;
 function init(){if(!ready)ready=(async()=>{
  await db.prepare(`CREATE TABLE IF NOT EXISTS via_native_handoffs(code_hash TEXT PRIMARY KEY,challenge TEXT NOT NULL,parent_session TEXT NOT NULL,issued_at INTEGER NOT NULL,expires_at INTEGER NOT NULL)`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS via_native_receipts(token_hash TEXT PRIMARY KEY,code_hash TEXT NOT NULL UNIQUE,parent_session TEXT NOT NULL,issued_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,revoked_at INTEGER)`).run();
 })().catch(e=>{ready=null;throw e;});return ready;}
 const clock=()=>{const t=now();if(!Number.isSafeInteger(t)||t<0||t>Number.MAX_SAFE_INTEGER-300000)throw Error('VIA_HANDOFF_CLOCK_INVALID');return t;};
 const random=()=>hex(cryptoProvider.getRandomValues(new Uint8Array(32)));
 const hash=async v=>hex(new Uint8Array(await cryptoProvider.subtle.digest('SHA-256',new TextEncoder().encode(v))));
 function snapshot(s,t){return s&&fields.slice(0,4).every(k=>id(s[k]))&&['founder','commercial'].includes(s.edition)&&['passkey','password_totp'].includes(s.method)&&typeof s.temporary==='boolean'&&id(s.session_id)&&Number.isSafeInteger(s.issued_at)&&s.issued_at>=0&&s.issued_at<=t&&Number.isSafeInteger(s.expires_at)&&s.expires_at>t?Object.freeze(Object.fromEntries([...fields,'session_id','issued_at','expires_at','method','temporary'].map(k=>[k,s[k]]))):null;}
 return Object.freeze({
  async issue(request,webToken,{challenge}={}){if(!ref(webToken)||!ref(challenge)||await reserveAttempt(request)!==true)return null;await init();const start=clock(),s=snapshot(await resolveSession(webToken),start);if(!s)return null;
   if(await authorizeHandoff(request,Object.freeze({action:'native_identity_readonly',...s,challenge}))!==true)return null;
   const code=random(),digest=await hash(code),latest=await resolveSession(webToken),t=clock();if(t<start||JSON.stringify(snapshot(latest,t))!==JSON.stringify(s))return null;
   const expiry=Math.min(t+120000,s.expires_at);
   const r=await db.prepare(`INSERT INTO via_native_handoffs(code_hash,challenge,parent_session,issued_at,expires_at) SELECT ?,?,s.session_id,?,? FROM via_identity_live_sessions_v3 s WHERE s.session_id=? AND s.token_hash=? AND s.issued_at<=? AND s.expires_at>? AND ${live} ON CONFLICT DO NOTHING`).bind(digest,challenge,t,expiry,s.session_id,await hash(webToken),t,t,t,t).run();
   return r.meta?.changes===1?{code,expires_at:expiry,execution_authorized:false}:null;
  },
  async exchange(request,{code,verifier}={}){if(!ref(code)||!ref(verifier)||await reserveAttempt(request)!==true)return null;await init();const digest=await hash(code),challenge=await hash(verifier),token=random(),tokenHash=await hash(token),t=clock();
   const r=await db.prepare(`INSERT INTO via_native_receipts(token_hash,code_hash,parent_session,issued_at,expires_at) SELECT ?,h.code_hash,s.session_id,?,MIN(s.expires_at,?) FROM via_native_handoffs h JOIN via_identity_live_sessions_v3 s ON s.session_id=h.parent_session WHERE h.code_hash=? AND h.challenge=? AND h.issued_at<=? AND h.expires_at>? AND s.issued_at<=? AND s.expires_at>? AND ${live} ON CONFLICT DO NOTHING`).bind(tokenHash,t,t+300000,digest,challenge,t,t,t,t,t,t).run();
   return r.meta?.changes===1?{token,identity_only:true,execution_authorized:false}:null;
  },
  async resolve(token){if(!ref(token))return null;try{await init();const digest=await hash(token),t=clock();const r=await db.prepare(`SELECT n.expires_at,s.edition,s.method FROM via_native_receipts n JOIN via_identity_live_sessions_v3 s ON s.session_id=n.parent_session WHERE n.token_hash=? AND n.revoked_at IS NULL AND n.issued_at<=? AND n.expires_at>? AND s.issued_at<=? AND s.expires_at>? AND ${live}`).bind(digest,t,t,t,t,t,t).first();return r?Object.freeze({...r,temporary:true,identity_only:true,execution_authorized:false}):null;}catch{return null;}},
  async revoke(token){if(!ref(token))return false;await init();const digest=await hash(token),t=clock();const r=await db.prepare('UPDATE via_native_receipts SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL AND issued_at<=?').bind(t,digest,t).run();return r.meta?.changes===1;}
 });
}
