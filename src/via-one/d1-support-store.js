// VIA ONE — support ticket event persistence. Développé par Adrien Lopez.
// Internal trusted adapter; never expose to a client. Composite scope keys.
const scopeArgs=s=>[s.tenant_id,s.workspace_id,s.owner_id];
const scoped='tenant_id=? AND workspace_id=? AND owner_id=?';
const ticket=scoped+' AND ticket_id=?';
const decode=row=>row?JSON.parse(row.event_json):null;
export function createD1SupportStore(db){
 if(!db||typeof db.prepare!=='function')throw new Error('VIA_SUPPORT_DB_REQUIRED');
 let ready;
 function initialize(){
  if(!ready)ready=db.prepare(`CREATE TABLE IF NOT EXISTS via_support_events (
   tenant_id TEXT NOT NULL,workspace_id TEXT NOT NULL,owner_id TEXT NOT NULL,
   ticket_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),
   operation_id TEXT NOT NULL,event_at INTEGER NOT NULL,event_json TEXT NOT NULL,
   PRIMARY KEY(tenant_id,workspace_id,owner_id,ticket_id,revision),
   UNIQUE(tenant_id,workspace_id,owner_id,ticket_id,operation_id)
  )`).run().catch(e=>{ready=null;throw e;});
  return ready;
 }
 async function operation(s,id,op){
  await initialize();
  return decode(await db.prepare(`SELECT event_json FROM via_support_events WHERE ${ticket} AND operation_id=?`).bind(...scopeArgs(s),id,op).first());
 }
 async function head(s,id){
  await initialize();
  return decode(await db.prepare(`SELECT event_json FROM via_support_events WHERE ${ticket} ORDER BY revision DESC LIMIT 1`).bind(...scopeArgs(s),id).first());
 }
 return Object.freeze({
  head,operation,
  async history(s,id,after,limit){
   await initialize();
   const r=await db.prepare(`SELECT event_json FROM via_support_events WHERE ${ticket} AND revision>? ORDER BY revision LIMIT ?`).bind(...scopeArgs(s),id,after,limit).all();
   return (r.results||[]).map(decode);
  },
  async list(s,limit){
   await initialize();
   const r=await db.prepare(`SELECT e.event_json FROM via_support_events e WHERE e.tenant_id=? AND e.workspace_id=? AND e.owner_id=?
   AND NOT EXISTS(SELECT 1 FROM via_support_events n WHERE n.tenant_id=e.tenant_id AND n.workspace_id=e.workspace_id AND n.owner_id=e.owner_id AND n.ticket_id=e.ticket_id AND n.revision>e.revision)
   ORDER BY e.event_at DESC,e.ticket_id LIMIT ?`).bind(...scopeArgs(s),limit).all();
   return (r.results||[]).map(decode);
  },
  async append(s,event,expected){
   await initialize();
   const r=await db.prepare(`INSERT INTO via_support_events(tenant_id,workspace_id,owner_id,ticket_id,revision,operation_id,event_at,event_json)
   SELECT ?,?,?,?,?,?,?,? WHERE (SELECT COALESCE(MAX(revision),0) FROM via_support_events WHERE ${ticket})=?
   ON CONFLICT DO NOTHING`).bind(...scopeArgs(s),event.ticket_id,event.revision,event.operation_id,event.at,JSON.stringify(event),...scopeArgs(s),event.ticket_id,expected).run();
   const old=await operation(s,event.ticket_id,event.operation_id);
   if(old)return old.fingerprint!==event.fingerprint?{state:'operation_conflict'}:{state:r.meta?.changes===1?'saved':'replayed',event:old};
   return {state:'revision_conflict'};
  }
 });
}
