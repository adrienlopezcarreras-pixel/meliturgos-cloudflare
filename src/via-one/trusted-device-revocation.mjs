// VIA ONE — explicit, scoped device revocation. Developed by Adrien Lopez.
import {createPasskeyAuthentication} from './passkey-authentication.js';
const fields=['tenant_id','workspace_id','owner_id','device_id','edition'];
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
const ref=x=>typeof x==='string'&&x.length===64&&!/[^a-f0-9]/.test(x);
const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
const equalScope=(a,b)=>fields.filter(k=>k!=='device_id').every(k=>a[k]===b[k]);
const sameScope=(a,b)=>fields.map(k=>`${a}.${k}=${b}.${k}`).join(' AND ');
const member=(a,at)=>`EXISTS(SELECT 1 FROM via_login_memberships g JOIN via_identity_accounts ac ON ac.tenant_id=g.tenant_id AND ac.owner_id=g.owner_id AND ac.edition=g.edition AND ac.disabled_at IS NULL WHERE ${sameScope('g',a)} AND g.revoked_at IS NULL AND g.granted_at<=${at} AND NOT EXISTS(SELECT 1 FROM via_login_temporary_devices d WHERE ${sameScope('d','g')}))`;
export function createTrustedDeviceRevocation({db,origin,rpID,resolveSession,reserveAttempt,cryptoProvider=globalThis.crypto,now=()=>Date.now(),...ports}={}){
 if(typeof db?.prepare!=='function'||![resolveSession,reserveAttempt,now].every(f=>typeof f==='function')||!cryptoProvider?.subtle)throw Error('VIA_REVOCATION_CONFIG_INVALID');
 let ready;function init(){if(!ready)ready=(async()=>{
  await db.prepare(`CREATE TABLE IF NOT EXISTS via_device_revocation_receipts(approval_id TEXT PRIMARY KEY,key_id TEXT NOT NULL UNIQUE,tenant_id TEXT NOT NULL,workspace_id TEXT NOT NULL,owner_id TEXT NOT NULL,device_id TEXT NOT NULL,edition TEXT NOT NULL,approver_session TEXT NOT NULL,approver_device TEXT NOT NULL,revoked_at INTEGER NOT NULL)`).run();
  // Install independently of the lazy native proof service. Existing native revocation trigger is compatible.
  await db.prepare(`CREATE TRIGGER IF NOT EXISTS via_device_revocation_receipt_apply AFTER INSERT ON via_device_revocation_receipts BEGIN
   UPDATE via_trusted_device_keys SET revoked_at=NEW.revoked_at WHERE key_id=NEW.key_id AND revoked_at IS NULL;
   UPDATE via_login_memberships SET revoked_at=NEW.revoked_at WHERE ${sameScope('via_login_memberships','NEW')} AND revoked_at IS NULL;
   UPDATE via_identity_sessions_v3 SET revoked_at=NEW.revoked_at WHERE ${sameScope('via_identity_sessions_v3','NEW')} AND revoked_at IS NULL;
   UPDATE via_login_bindings SET revoked_at=NEW.revoked_at WHERE ${sameScope('via_login_bindings','NEW')} AND revoked_at IS NULL;
  END`).run();
 })().catch(e=>{ready=null;throw e;});return ready;}
 const clock=()=>{const t=now();if(!Number.isSafeInteger(t)||t<0||t>Number.MAX_SAFE_INTEGER-120000)throw Error('VIA_REVOCATION_CLOCK_INVALID');return t;};
 async function approver(request){
  const s=await resolveSession(request),t=clock();if(!s||!id(s.session_id)||!fields.slice(0,4).every(k=>id(s[k]))||!['founder','commercial'].includes(s.edition)||s.method!=='passkey'||s.temporary!==false||!Number.isSafeInteger(s.issued_at)||s.issued_at>t||!Number.isSafeInteger(s.expires_at)||s.expires_at<=t)throw Error('VIA_REVOCATION_DENIED');
  const live=await db.prepare(`SELECT s.credential_id,s.credential_rp_id FROM via_identity_live_sessions_v3 s WHERE s.session_id=? AND s.tenant_id=? AND s.workspace_id=? AND s.owner_id=? AND s.device_id=? AND s.edition=? AND s.method='passkey' AND s.temporary=0 AND s.issued_at=? AND s.expires_at=? AND ${member('s','?')} AND EXISTS(SELECT 1 FROM via_trusted_device_keys k WHERE ${sameScope('k','s')} AND k.revoked_at IS NULL AND k.registered_at<=?)`).bind(s.session_id,...fields.map(k=>s[k]),s.issued_at,s.expires_at,t,t).first();
  if(!live||!live.credential_id||live.credential_rp_id!==rpID)throw Error('VIA_REVOCATION_DENIED');
  return {...Object.fromEntries(fields.map(k=>[k,s[k]])),session_id:s.session_id,issued_at:s.issued_at,expires_at:s.expires_at,credential_id:live.credential_id,credential_rp_id:live.credential_rp_id};
 }
 async function parent(request,target){
  const s=await approver(request),t=clock();if(!id(target?.device_id)||!ref(target?.key_id)||s.device_id===target.device_id)throw Error('VIA_REVOCATION_DENIED');
  const key=await db.prepare('SELECT * FROM via_trusted_device_keys WHERE key_id=? AND tenant_id=? AND workspace_id=? AND owner_id=? AND device_id=? AND edition=? AND revoked_at IS NULL AND registered_at<=?').bind(target.key_id,s.tenant_id,s.workspace_id,s.owner_id,target.device_id,s.edition,t).first();
  if(!key||!equalScope(s,key))throw Error('VIA_REVOCATION_DENIED');
  return {...s,target_device_id:target.device_id,key_id:target.key_id};
 }
 async function context({request,target}){
  const s=await parent(request,target);const binding_id=hex(new Uint8Array(await cryptoProvider.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['via.device.revocation.v1',origin,s])))));
  return {...Object.fromEntries(fields.map(k=>[k,s[k]])),binding_id,temporary:false};
 }
 const passkeys=createPasskeyAuthentication({...ports,origin,rpID,cryptoProvider,now,resolveContext:context});
 return Object.freeze({
  async list(request,cursor=null){try{
   if((cursor!==null&&!ref(cursor))||await reserveAttempt(request)!==true)return null;
   const s=await approver(request),t=clock();
   const rows=await db.prepare(`WITH clock(t) AS (VALUES(?)) SELECT k.device_id,k.key_id,k.registered_at,k.revoked_at,CASE WHEN ${member('k','clock.t')} THEN 1 ELSE 0 END AS member_active FROM via_trusted_device_keys k,clock WHERE k.tenant_id=? AND k.workspace_id=? AND k.owner_id=? AND k.edition=? AND k.key_id>? AND k.registered_at<=clock.t AND EXISTS(SELECT 1 FROM via_identity_live_sessions_v3 s WHERE s.session_id=? AND s.tenant_id=k.tenant_id AND s.workspace_id=k.workspace_id AND s.owner_id=k.owner_id AND s.edition=k.edition AND s.device_id=? AND s.method='passkey' AND s.temporary=0 AND s.issued_at=? AND s.expires_at=? AND s.expires_at>clock.t AND s.credential_id=? AND s.credential_rp_id=? AND ${member('s','clock.t')} AND EXISTS(SELECT 1 FROM via_trusted_device_keys a WHERE ${sameScope('a','s')} AND a.revoked_at IS NULL AND a.registered_at<=clock.t)) ORDER BY k.key_id LIMIT 51`).bind(t,s.tenant_id,s.workspace_id,s.owner_id,s.edition,cursor??'',s.session_id,s.device_id,s.issued_at,s.expires_at,s.credential_id,rpID).all();
   if(JSON.stringify(s)!==JSON.stringify(await approver(request))||!Array.isArray(rows?.results)||rows.results.length>51)return null;
   const devices=rows.results.slice(0,50).map(k=>{if(!id(k.device_id)||!ref(k.key_id)||!Number.isSafeInteger(k.registered_at)||!(k.revoked_at===null||Number.isSafeInteger(k.revoked_at))||![0,1].includes(k.member_active))throw Error('VIA_DEVICE_LIST_INVALID');return {device_id:k.device_id,key_id:k.key_id,registered_at:k.registered_at,revoked_at:k.revoked_at,state:k.revoked_at!==null?'revoked':k.member_active===1?'active':'inactive',current:k.device_id===s.device_id,can_revoke:k.revoked_at===null&&k.device_id!==s.device_id};});
   return {devices,next_cursor:rows.results.length===51?devices[49].key_id:null,session_issued:false,execution_authorized:false};
  }catch{return null;}},
  async begin(request,target){try{if(await reserveAttempt(request)!==true)return null;return await passkeys.begin({request,target});}catch{return null;}},
  async finish(request,target,evidence){try{
   if(await reserveAttempt(request)!==true)return null;await init();const before=await parent(request,target),proof=await passkeys.verify({request,target},evidence),after=await parent(request,target),t=clock();
   if(JSON.stringify(before)!==JSON.stringify(after)||proof.credential_id!==before.credential_id||proof.credential_rp_id!==before.credential_rp_id||!ref(proof.authentication_id)||!Number.isSafeInteger(proof.verified_at)||proof.verified_at>t||t-proof.verified_at>=30000)return null;
   const r=await db.prepare(`WITH clock(t) AS (VALUES(?)) INSERT INTO via_device_revocation_receipts(approval_id,key_id,tenant_id,workspace_id,owner_id,device_id,edition,approver_session,approver_device,revoked_at)
    SELECT ?,k.key_id,k.tenant_id,k.workspace_id,k.owner_id,k.device_id,k.edition,?,?,clock.t FROM via_trusted_device_keys k,clock
    WHERE k.key_id=? AND k.tenant_id=? AND k.workspace_id=? AND k.owner_id=? AND k.device_id=? AND k.edition=? AND k.revoked_at IS NULL AND k.registered_at<=clock.t
    AND EXISTS(SELECT 1 FROM via_identity_live_sessions_v3 s WHERE s.session_id=? AND s.tenant_id=k.tenant_id AND s.workspace_id=k.workspace_id AND s.owner_id=k.owner_id AND s.edition=k.edition AND s.device_id=? AND s.device_id<>k.device_id AND s.method='passkey' AND s.temporary=0 AND s.issued_at=? AND s.expires_at=? AND s.issued_at<=clock.t AND s.expires_at>clock.t AND s.credential_id=? AND s.credential_rp_id=? AND ${member('s','clock.t')} AND EXISTS(SELECT 1 FROM via_trusted_device_keys approver WHERE ${sameScope('approver','s')} AND approver.revoked_at IS NULL AND approver.registered_at<=clock.t)) ON CONFLICT DO NOTHING`).bind(t,proof.authentication_id,before.session_id,before.device_id,target.key_id,before.tenant_id,before.workspace_id,before.owner_id,target.device_id,before.edition,before.session_id,before.device_id,before.issued_at,before.expires_at,before.credential_id,rpID).run();
   return r.meta?.changes===1?{device_id:target.device_id,key_id:target.key_id,revoked_at:t,session_issued:false,execution_authorized:false}:null;
  }catch{return null;}}
 });
}
