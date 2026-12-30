import {normalizeMax2OwnerCutover} from './max2-owner-cutover.js';

// Read-only projection of the canonical owner STOP row. No migrate(), no
// writer, no repair/automatic resume and no public endpoint.
const CONTROL_ID='mel-autonomy-control';
const SELECT='SELECT status,last_seen,metadata_json FROM dev_bridge_state WHERE bridge_id=?';
const POSITIVE=n=>Number.isSafeInteger(n)&&n>0;
const denied=()=>({schema:'mel.teacher.global-stop/v1',allowed:false});
const enc=new TextEncoder();
const digest=async v=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(JSON.stringify(v)))),b=>b.toString(16).padStart(2,'0')).join('');

export async function readTeacherGlobalStop(db) {
  try {
    if(typeof db?.withSession!=='function')return denied();
    const session=db.withSession('first-primary');
    const row=await session.prepare(SELECT).bind(CONTROL_ID).first();
    if(!row||!['RUNNING','MAX_AUTONOMY','PAUSED'].includes(row.status)||
      !POSITIVE(row.last_seen)||typeof row.metadata_json!=='string')return denied();
    const m=JSON.parse(row.metadata_json);
    if(!m||typeof m!=='object'||Array.isArray(m)||!POSITIVE(m.owner_control_version)||
      !POSITIVE(m.updated_at)||typeof m.paused!=='boolean'||typeof m.max_autonomy!=='boolean'||
      typeof m.source!=='string'||!m.source||
      ['owner_stopped','repair_invalid','max_remembered','max2_release_reauthorization_required'].some(k=>Object.hasOwn(m,k)&&typeof m[k]!=='boolean'))return denied();
    if(row.status==='PAUSED'||m.paused||m.owner_stopped===true||m.repair!=null||m.repair_invalid===true||
      // autonomyControlFromRow derives reauthorization from malformed stored
      // cutover records even if the raw flag is absent or false. Reuse its
      // canonical normalizer rather than treat the raw flag as authoritative.
      m.max2_release_reauthorization_required===true||
      (m.max2_cutover!=null&&!normalizeMax2OwnerCutover(m.max2_cutover))||
      ['owner-emergency-stop','owner-stop','owner-pause'].includes(m.reason)||
      (m.source==='owner-ui'&&!m.max_autonomy&&m.max_remembered!==true))return denied();
    // Bind the exact canonical row, not just its timestamp. A STOP/rearm or
    // other control mutation cannot transfer an earlier Preview admission.
    const revision=await digest([row.status,row.last_seen,row.metadata_json]);
    return {schema:'mel.teacher.global-stop/v1',allowed:true,owner_control_version:m.owner_control_version,revision};
  }catch{return denied();}
}
