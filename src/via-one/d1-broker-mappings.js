// VIA ONE — persistent founder-to-legacy Broker mapping. Developed by Adrien Lopez.
// Host configuration pins one founder namespace. Mapping never creates a Broker grant.
const id=x=>typeof x==='string'&&x.length>=1&&x.length<=128&&/^[A-Za-z0-9]/.test(x)&&!/[^A-Za-z0-9._:-]/.test(x);
const fields=['tenant_id','workspace_id','owner_id'];
const scopes=new Set(['companion:powershell','mel:execute']);
const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
const member=`EXISTS(SELECT 1 FROM via_login_memberships g JOIN via_identity_accounts a ON a.tenant_id=g.tenant_id AND a.owner_id=g.owner_id AND a.edition=g.edition AND a.disabled_at IS NULL JOIN via_trusted_device_keys k ON k.tenant_id=g.tenant_id AND k.workspace_id=g.workspace_id AND k.owner_id=g.owner_id AND k.device_id=g.device_id AND k.edition=g.edition AND k.revoked_at IS NULL AND k.registered_at<=? WHERE g.tenant_id=m.tenant_id AND g.workspace_id=m.workspace_id AND g.owner_id=m.owner_id AND g.device_id=m.device_id AND g.edition=m.edition AND g.revoked_at IS NULL AND g.granted_at<=? AND NOT EXISTS(SELECT 1 FROM via_login_temporary_devices d WHERE d.tenant_id=g.tenant_id AND d.workspace_id=g.workspace_id AND d.owner_id=g.owner_id AND d.device_id=g.device_id AND d.edition=g.edition))`;
export function createD1BrokerMappings(db,{founder,authorizeChange,cryptoProvider=globalThis.crypto,now=()=>Date.now()}={}){
 if(typeof db?.prepare!=='function'||!founder||![...fields,'broker_owner'].every(k=>id(founder[k]))||typeof authorizeChange!=='function'||typeof cryptoProvider?.getRandomValues!=='function'||typeof now!=='function')throw Error('VIA_MAPPING_CONFIG_INVALID');
 const config=Object.freeze(Object.fromEntries([...fields,'broker_owner'].map(k=>[k,founder[k]])));
 let ready;
 function init(){if(!ready)ready=db.prepare(`CREATE TABLE IF NOT EXISTS via_broker_mappings (mapping_id TEXT PRIMARY KEY,approval_id TEXT NOT NULL UNIQUE,tenant_id TEXT NOT NULL,workspace_id TEXT NOT NULL,owner_id TEXT NOT NULL,device_id TEXT NOT NULL,edition TEXT NOT NULL CHECK(edition='founder'),target_device_id TEXT NOT NULL,scope TEXT NOT NULL,broker_owner TEXT NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,revoked_at INTEGER)`).run().catch(e=>{ready=null;throw e;});return ready;}
 const clock=()=>{const t=now();if(!Number.isSafeInteger(t)||t<0||t>Number.MAX_SAFE_INTEGER-2592000000)throw Error('VIA_MAPPING_CLOCK_INVALID');return t;};
 function valid(s,q){return s&&fields.every(k=>s[k]===config[k])&&s.edition==='founder'&&id(s.device_id)&&q&&scopes.has(q.scope)&&id(q.target_device_id);}
 function values(s,q){return [...fields.map(k=>s[k]),s.device_id,s.edition,q.target_device_id,q.scope,config.broker_owner];}
 const where='m.tenant_id=? AND m.workspace_id=? AND m.owner_id=? AND m.device_id=? AND m.edition=? AND m.target_device_id=? AND m.scope=? AND m.broker_owner=?';
 return Object.freeze({
  async create(request,s,q,{approval_id,ttl_seconds}={}){if(!valid(s,q)||!id(approval_id)||!Number.isSafeInteger(ttl_seconds)||ttl_seconds<60||ttl_seconds>2592000)return null;
   const v=values(s,q),spec=Object.freeze({action:'create_broker_mapping',approval_id,ttl_seconds,...Object.fromEntries([...fields,'device_id','edition','target_device_id','scope','broker_owner'].map((k,i)=>[k,v[i]]))});
   if(await authorizeChange(request,spec)!==true)return null;await init();const t=clock(),mapping_id=hex(cryptoProvider.getRandomValues(new Uint8Array(32)));
   const r=await db.prepare(`WITH m(mapping_id,approval_id,tenant_id,workspace_id,owner_id,device_id,edition,target_device_id,scope,broker_owner,created_at,expires_at) AS (VALUES(?,?,?,?,?,?,?,?,?,?,?,?)) INSERT INTO via_broker_mappings(mapping_id,approval_id,tenant_id,workspace_id,owner_id,device_id,edition,target_device_id,scope,broker_owner,created_at,expires_at) SELECT m.* FROM m WHERE ${member} AND NOT EXISTS(SELECT 1 FROM via_broker_mappings old WHERE old.tenant_id=m.tenant_id AND old.workspace_id=m.workspace_id AND old.owner_id=m.owner_id AND old.device_id=m.device_id AND old.edition=m.edition AND old.target_device_id=m.target_device_id AND old.scope=m.scope AND old.revoked_at IS NULL AND old.expires_at>?) ON CONFLICT DO NOTHING`).bind(mapping_id,approval_id,...v,t,t+ttl_seconds*1000,t,t,t).run();
   return r.meta?.changes===1?{mapping_id,expires_at:t+ttl_seconds*1000,execution_authorized:false}:null;
  },
  // A browser creation must bind approval and commit to the same recent session.
  async createFromSession(request,s,q,{approval_id,ttl_seconds}={}){
   if(!valid(s,q)||s.method!=='passkey'||s.temporary!==false||!id(s.session_id)||!Number.isSafeInteger(s.issued_at)||!Number.isSafeInteger(s.expires_at)||!id(approval_id)||!Number.isSafeInteger(ttl_seconds)||ttl_seconds<60||ttl_seconds>2592000)return null;
   const start=clock();if(s.issued_at<0||s.issued_at>start||start-s.issued_at>=300000||s.expires_at<=start)return null;
   const v=values(s,q),spec=Object.freeze({action:'create_broker_mapping_from_session',approval_id,session_id:s.session_id,ttl_seconds,...Object.fromEntries([...fields,'device_id','edition','target_device_id','scope','broker_owner'].map((k,i)=>[k,v[i]]))});
   if(await authorizeChange(request,spec)!==true)return null;
   await init();const t=clock();if(t<start||t-s.issued_at>=300000||t>=s.expires_at)return null;
   const mapping_id=hex(cryptoProvider.getRandomValues(new Uint8Array(32)));
   const r=await db.prepare(`WITH m(mapping_id,approval_id,tenant_id,workspace_id,owner_id,device_id,edition,target_device_id,scope,broker_owner,created_at,expires_at) AS (VALUES(?,?,?,?,?,?,?,?,?,?,?,?)) INSERT INTO via_broker_mappings(mapping_id,approval_id,tenant_id,workspace_id,owner_id,device_id,edition,target_device_id,scope,broker_owner,created_at,expires_at) SELECT m.* FROM m WHERE ${member} AND EXISTS(SELECT 1 FROM via_identity_live_sessions_v3 x WHERE x.session_id=? AND x.tenant_id=m.tenant_id AND x.workspace_id=m.workspace_id AND x.owner_id=m.owner_id AND x.device_id=m.device_id AND x.edition=m.edition AND x.method='passkey' AND x.temporary=0 AND x.issued_at=? AND x.expires_at=? AND x.issued_at<=? AND x.expires_at>?) AND NOT EXISTS(SELECT 1 FROM via_broker_mappings old WHERE old.tenant_id=m.tenant_id AND old.workspace_id=m.workspace_id AND old.owner_id=m.owner_id AND old.device_id=m.device_id AND old.edition=m.edition AND old.target_device_id=m.target_device_id AND old.scope=m.scope AND old.revoked_at IS NULL AND old.expires_at>?) ON CONFLICT DO NOTHING`).bind(mapping_id,approval_id,...v,t,t+ttl_seconds*1000,t,t,s.session_id,s.issued_at,s.expires_at,t,t,t).run();
   return r.meta?.changes===1?{mapping_id,expires_at:t+ttl_seconds*1000,execution_authorized:false}:null;
  },
  async resolve(s,q){if(!valid(s,q))return null;try{await init();const t=clock();const r=await db.prepare(`SELECT m.mapping_id,m.tenant_id,m.workspace_id,m.owner_id,m.device_id,m.edition,m.target_device_id,m.scope,m.broker_owner FROM via_broker_mappings m WHERE ${where} AND m.revoked_at IS NULL AND m.created_at<=? AND m.expires_at>? AND ${member} LIMIT 2`).bind(...values(s,q),t,t,t,t).all();return r.results?.length===1?Object.freeze({...r.results[0]}):null;}catch{return null;}},
  async list(s,{includeReferences=false}={}){if(!s||!fields.every(k=>s[k]===config[k])||s.edition!=='founder'||s.method!=='passkey'||s.temporary!==false||!id(s.device_id))return null;
   await init();const t=clock();const r=await db.prepare(`SELECT m.mapping_id,m.target_device_id,m.scope,m.expires_at,CASE WHEN m.revoked_at IS NOT NULL THEN 'revoked' WHEN m.expires_at<=? THEN 'expired' ELSE 'configured' END AS state FROM via_broker_mappings m WHERE m.tenant_id=? AND m.workspace_id=? AND m.owner_id=? AND m.device_id=? AND m.edition=? AND m.broker_owner=? AND m.created_at<=? AND ${member} ORDER BY m.created_at DESC,m.mapping_id LIMIT 21`).bind(t,...fields.map(k=>s[k]),s.device_id,s.edition,config.broker_owner,t,t,t).all();
   if(!Array.isArray(r.results))throw Error('VIA_MAPPING_LIST_INVALID');return {items:r.results.slice(0,20).map(({mapping_id,...item})=>includeReferences===true?{...item,mapping_id}:item),truncated:r.results.length>20};
  },
  // Browser self-revocation is separate from the trusted administrative port.
  // The host approval is bound to the exact mapping and session, never a new grant.
  async revokeFromSession(request,s,q,mapping_id){
   if(!valid(s,q)||s.method!=='passkey'||s.temporary!==false||!id(s.session_id)||!Number.isSafeInteger(s.issued_at)||!Number.isSafeInteger(s.expires_at)||typeof mapping_id!=='string'||mapping_id.length!==64||/[^a-f0-9]/.test(mapping_id))return false;
   const start=clock();if(s.issued_at>start||start-s.issued_at>=300000||s.expires_at<=start)return false;
   const v=values(s,q),spec=Object.freeze({action:'revoke_broker_mapping_from_session',mapping_id,session_id:s.session_id,...Object.fromEntries([...fields,'device_id','edition','target_device_id','scope','broker_owner'].map((k,i)=>[k,v[i]]))});
   if(await authorizeChange(request,spec)!==true)return false;
   await init();const t=clock();if(t<start||t-s.issued_at>=300000||t>=s.expires_at)return false;
   // Recheck identity, membership and exact mapping in the same SQL statement.
   const r=await db.prepare(`UPDATE via_broker_mappings AS m SET revoked_at=? WHERE ${where} AND m.mapping_id=? AND m.revoked_at IS NULL AND m.created_at<=? AND m.expires_at>? AND ${member} AND EXISTS(SELECT 1 FROM via_identity_live_sessions_v3 x WHERE x.session_id=? AND x.tenant_id=m.tenant_id AND x.workspace_id=m.workspace_id AND x.owner_id=m.owner_id AND x.device_id=m.device_id AND x.edition=m.edition AND x.method='passkey' AND x.temporary=0 AND x.issued_at=? AND x.expires_at=? AND x.issued_at<=? AND x.expires_at>?)`).bind(t,...v,mapping_id,t,t,t,t,s.session_id,s.issued_at,s.expires_at,t,t).run();
   return r.meta?.changes===1;
  },
  async revoke(request,s,q,mapping_id){if(!valid(s,q)||!id(mapping_id))return false;const v=values(s,q),spec=Object.freeze({action:'revoke_broker_mapping',mapping_id,...Object.fromEntries([...fields,'device_id','edition','target_device_id','scope','broker_owner'].map((k,i)=>[k,v[i]]))});if(await authorizeChange(request,spec)!==true)return false;await init();const t=clock();const r=await db.prepare(`UPDATE via_broker_mappings AS m SET revoked_at=? WHERE ${where} AND m.mapping_id=? AND m.revoked_at IS NULL AND m.created_at<=?`).bind(t,...v,mapping_id,t).run();return r.meta?.changes===1;}
 });
}
