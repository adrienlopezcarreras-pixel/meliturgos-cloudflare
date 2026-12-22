import {matchesMax2Profile,supportsMax2ObservedCpuGuard} from '../devices/companion-compute-admission.js';

export const MAX2_DEVICE_NOW_SQL="(CAST(strftime('%s','now') AS INTEGER)*1000 + CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";
const freshnessMs=35_000;

// A new heartbeat can commit while the earlier grant/lease queries are running.
// Timestamp the device snapshot in its own SELECT. Keep the original request
// time as an additional expiry bound, never as proof of a later heartbeat.
export function pinnedDeviceQuery(db,deviceId){
 return db.prepare('SELECT id,platform,halted,metadata,'+MAX2_DEVICE_NOW_SQL+
  ' AS observed_at FROM computer_devices WHERE id=? LIMIT 1').bind(deviceId);
}

export function readMax2PinnedDevice(db,deviceId){
 return pinnedDeviceQuery(db,deviceId).first();
}

// A renewal extends only last_seen. Keep both the original live deadline
// and the exact owner + acquisition metadata. A claim still needs byte-for-
// byte equality, even if a renewal occurred just before its UPDATE.
export function commandLeaseSql(mode){
 const now=MAX2_DEVICE_NOW_SQL;
 const expiry=mode==='running'
  ?"typeof(last_seen)='integer' AND last_seen>=? AND metadata_json=? AND ?>"+now
  :'last_seen=? AND metadata_json=? AND last_seen>'+now;
 return ' AND EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND status=? AND '+expiry+')';
}

export function runningHeartbeatValid(metadata,observedAt,startedAt,requiredProfile='light'){
 const beat=metadata.engine_heartbeat_at;
 return metadata.local_compute_enabled===true&&matchesMax2Profile(metadata,requiredProfile)&&
  metadata.local_only_ollama_contract==='v1'&&metadata.local_only_model_digest_contract==='v1'&&
  supportsMax2ObservedCpuGuard(metadata)&&Number.isSafeInteger(beat)&&beat>0&&
  Number.isSafeInteger(observedAt)&&Number.isSafeInteger(startedAt)&&startedAt>0&&
  beat<=observedAt&&Math.max(observedAt,startedAt)-beat<freshnessMs;
}

// Match the complete metadata in the caller, then check the age again at
// the final SQL decision. Never accept a stale or future sample in transit.
export const MAX2_RUNNING_BEAT_SQL=' AND ('+MAX2_DEVICE_NOW_SQL+' - ?) BETWEEN 0 AND '+(freshnessMs-1);

// A heartbeat may commit between the device SELECT and the final control
// SELECT. Keep the whole authorization snapshot. Only the timestamps and
// observations below can change. New or unknown settings fail closed.
function stableSettings(metadata){
 const copy={...metadata};
 for(const key of ['engine_heartbeat_at','engine_direct_heartbeat_at','local_compute_telemetry',
     'heartbeat_diag','command_queue_diag','ui_event_history','dev_executor_heartbeat_at'])
  delete copy[key];
 return JSON.stringify(copy);
}

// Shared by Teacher and the pinned MAX2 executor. Never claim, renew a
// lease, reopen a stopped command or rerun inference from this function.
export async function runningCommandPermitted(db,row,plan,fence){
 if(!fence?.ok||fence.required!==true||row?.status!=='RUNNING'||
    !fence.sql?.includes(MAX2_RUNNING_BEAT_SQL)||!Array.isArray(fence.bindings))return false;
 const read=bindings=>db.prepare("SELECT id FROM computer_commands WHERE id=? AND device_id=? AND status='RUNNING'"+fence.sql)
  .bind(row.id,row.device_id,...bindings).first();
 if((await read(fence.bindings))?.id===row.id)return true;
 // Both running fences start with these five bindings. Never substitute
 // anything else, including the control revision, deadline and lease.
 const [raw,session,id,old,beat,...rest]=fence.bindings;
 if(raw!==row.plan_json||session!==row.session_id||id!==row.device_id||!Number.isSafeInteger(beat))return false;
 const device=await readMax2PinnedDevice(db,id);
 if(!device||device.id!==id||device.platform!=='windows'||Number(device.halted)!==0)return false;
 const before=JSON.parse(old),next=JSON.parse(device.metadata);
 if(beat!==before.engine_heartbeat_at||next.engine_heartbeat_at<=beat||device.observed_at-beat>=freshnessMs||
    next.remote_access_enabled!==true||stableSettings(before)!==stableSettings(next)||
    !runningHeartbeatValid(next,device.observed_at,Date.now(),plan.steps[0].payload.required_compute_profile))return false;
 // Bind the new bytes and recheck all predicates atomically, once. A
 // concurrent second change or expired authorization still denies access.
 return (await read([raw,session,id,device.metadata,next.engine_heartbeat_at,...rest]))?.id===row.id;
}

// Maintenance can archive evidence without dispatching a new inference.
// Bind its final CAS to the live setting, including the versioned opt-in
// for non-light profiles. A different historical setting is never replayed.
export async function readMax2ArchiveProfile(db,deviceId){
 const row=await db.prepare('SELECT metadata FROM computer_devices WHERE id=? LIMIT 1').bind(deviceId).first();
 const metadata=JSON.parse(row?.metadata||'{}');
 const profile=metadata.local_compute_profile;
 if(!matchesMax2Profile(metadata,profile))return null;
 return [profile,profile==='light'?null:metadata.engine_version];
}
export const MAX2_ARCHIVE_PROFILE_SQL=`json_extract(metadata,'$.local_compute_profile')=?
 AND (json_extract(metadata,'$.local_compute_profile')='light' OR
  (json_extract(metadata,'$.max2_observed_cpu_guard_contract')='v3' AND json_extract(metadata,'$.engine_version')=?))`;
