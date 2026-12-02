// VIA ONE — bounded autonomous enrollment retention. Developed by Adrien Lopez.
// Host-only, opt-in. Never use the legacy MEL database as a fallback.
const BATCH=32;
const specs=Object.freeze([
 {table:'via_device_enrollment_challenges',id:'challenge_id',index:'via_enrollment_expiry_idx',preserve:true},
 {table:'via_device_profile_reservations',id:'device_id',index:'via_profile_reservation_expiry_idx'},
 {table:'via_device_confirmation_challenges',id:'challenge_id',index:'via_confirmation_expiry_idx'}
]);
function httpsOrigin(value){try{const u=new URL(value);return u.protocol==='https:'&&u.origin===value?u:null;}catch{return null;}}
export async function runViaEnrollmentMaintenance(env={}, {now=Date.now()}={}){
 if(env.VIA_DEVICE_MAINTENANCE_ENABLED!=='true')return {status:'DISABLED',changed:{}};
 const origin=httpsOrigin(env.VIA_IDENTITY_ORIGIN),legacy=httpsOrigin(env.MEL_PUBLIC_ORIGIN),db=env.VIA_IDENTITY_MAINTENANCE_DB;
 if(!origin||!legacy||origin.hostname===legacy.hostname||typeof db?.prepare!=='function'||db===env.DB||env.VIA_IDENTITY_ENABLED!=='true')return {status:'UNCONFIGURED',changed:{}};
 if(!Number.isSafeInteger(now)||now<0)return {status:'INVALID_CLOCK',changed:{}};
 const changed={},skipped=[];
 for(const spec of specs){
  const {table,id,index,preserve}=spec;
  try{
   // Do not bootstrap a schema or scan an unindexed table on a cron tick.
   const ready=await db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE (type='table' AND name=?) OR (type='index' AND name=? AND tbl_name=?)").bind(table,index,table).first();
   if(ready?.n!==2){skipped.push(table);continue;}
   if(preserve){const audit=await db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='via_device_enrollment_commits'").first();if(audit?.present!==1){skipped.push(table);continue;}}
   const guard=preserve?' AND NOT EXISTS(SELECT 1 FROM via_device_enrollment_commits a WHERE a.challenge_id=c.challenge_id)':'';
   // SQL names come exclusively from the closed list above. Expiry and receipt
   // checks are evaluated in the delete statement, not in an earlier snapshot.
   const result=await db.prepare(`DELETE FROM ${table} WHERE ${id} IN (SELECT c.${id} FROM ${table} c INDEXED BY ${index} WHERE c.expires_at<=?${guard} ORDER BY c.expires_at,c.${id} LIMIT ${BATCH})`).bind(now).run();
   const n=result?.meta?.changes;if(!Number.isSafeInteger(n)||n<0||n>BATCH){skipped.push(table);continue;}
   changed[table]=n;
  }catch{skipped.push(table);}
 }
 return {status:skipped.length?'DEGRADED':'COMPLETE',changed,skipped};
}
