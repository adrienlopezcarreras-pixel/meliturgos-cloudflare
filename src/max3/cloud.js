import {nextCloudTask,claimTTL as ttl} from './cloud-queue.js';
// The cloud runner has no device grant or repository write authority.
export const cloudEnabled = env => env?.MEL_AUTONOMY_ENGINE === 'MAX3_ONLY' &&
  env.MAX3_CLOUD_ENABLED === 'true' && env.MAX3_ASSIGNMENT_ENABLED === 'false';

export function cloudReady(env, control, sha) {
  return cloudEnabled(env) && /^[a-f0-9]{40}$/.test(sha) &&
    control?.paused === false && control.max_autonomy === true &&
    control.status === 'MAX_AUTONOMY' && !control.owner_stopped &&
    ((['owner-ui-launch-gate','verified-release-restore'].includes(control.source) &&
      control.reason === 'owner-max-autonomy') ||
      (control.source === 'owner-release-command' && control.reason === 'owner-start-after-verified-release')) &&
    !control.repair && !control.repair_invalid && !control.max2_cutover &&
    Number.isSafeInteger(control.owner_control_version) && control.owner_control_version > 0 &&
    control.launch_approved_sha === sha && /^[a-f0-9]{64}$/.test(control.launch_gate_digest);
}

// Return only stable, non-sensitive categories to the authenticated runner.
export function cloudStopReason(env, control, sha) {
  if (control?.owner_stopped || control?.reason === 'OWNER_STOP') return 'OWNER_STOP';
  if (!cloudEnabled(env)) return 'CLOUD_DISABLED';
  if (!/^[a-f0-9]{40}$/.test(sha)) return 'DEPLOYMENT_UNKNOWN';
  if (control?.reason === 'NEW_RELEASE_AWAITING_OWNER_LAUNCH') return 'AWAITING_OWNER_LAUNCH';
  if (control?.paused) return 'PAUSED';
  if (control?.launch_approved_sha && control.launch_approved_sha !== sha) return 'APPROVAL_SHA_MISMATCH';
  return cloudReady(env,control,sha) ? null : 'CONTROL_NOT_READY';
}

const prefix = 'max3-cloud:';

const outcomes = ['TESTED', 'PROPOSAL_TESTED', 'FAILED'];
// Single atomic admission, including exact owner snapshot and maintenance fence.
// Expired claims can be retried twice. Old runners cannot finish a newer claim.
export async function cloudStep(db, identity, body, snapshot, ids, now = Date.now(), editable = []) {
  const {sha, run_id:run} = identity;
  const [key, seen, status,, raw] = snapshot;
  const fence = `EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND last_seen=?
    AND status=? AND metadata_json=?) AND NOT EXISTS (SELECT 1 FROM dev_bridge_state
    WHERE bridge_id='mel-global-maintenance-fence' AND upper(status)='PAUSED')
    AND NOT EXISTS (SELECT 1 FROM dev_jobs WHERE status='MAX3_ASSIGNED')`;
  const args = [key, seen, status, raw];
  const base = prefix + sha + ':';
  if (body?.action === 'claim') {
    // One read when the queue is empty, independent of roadmap length.
    const next = await db.prepare(nextCloudTask).bind(JSON.stringify(ids),base,now-ttl).first();
    if (next && ids.includes(next.id)) {
      const id = next.id;
      const row = await db.prepare(`INSERT INTO dev_bridge_state(bridge_id,status,last_seen,metadata_json)
        SELECT ?,'CLOUD_RUNNING',?,json_object('run',?,'attempt',1,'version',?)
        WHERE ${fence} AND ?=(${nextCloudTask}) AND NOT EXISTS (SELECT 1 FROM dev_bridge_state
          WHERE bridge_id GLOB 'max3-cloud:*' AND ((status='CLOUD_RUNNING' AND last_seen>?)
          OR json_extract(metadata_json,'$.run')=?))
        ON CONFLICT(bridge_id) DO UPDATE SET status=excluded.status,last_seen=excluded.last_seen,
          metadata_json=CASE WHEN dev_bridge_state.status='CLOUD_DEFERRED' THEN excluded.metadata_json
          ELSE json_set(excluded.metadata_json,'$.attempt',json_extract(dev_bridge_state.metadata_json,'$.attempt')+1) END
        WHERE dev_bridge_state.status='CLOUD_DEFERRED' OR (dev_bridge_state.status='CLOUD_RUNNING' AND dev_bridge_state.last_seen<=?
          AND json_extract(dev_bridge_state.metadata_json,'$.attempt')<3)
        RETURNING bridge_id`).bind(base+id,now,run,body.version,...args,id,JSON.stringify(ids),base,now-ttl,now-ttl,run,now-ttl).first();
      if (row) return {status:'CLAIMED',id,version:body.version};
    }
    if (!next) return {status:'IDLE',reason:ids.length ? 'NO_ELIGIBLE_TASK' : 'EMPTY_PLAN'};
    // Diagnostic snapshot only. The atomic admission above remains authoritative.
    const block = await db.prepare(`SELECT CASE
      WHEN NOT EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND last_seen=?
        AND status=? AND metadata_json=?) THEN 'CONTROL_CHANGED'
      WHEN EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id='mel-global-maintenance-fence'
        AND upper(status)='PAUSED') THEN 'MAINTENANCE'
      WHEN EXISTS (SELECT 1 FROM dev_jobs WHERE status='MAX3_ASSIGNED') THEN 'DEVICE_BUSY'
      WHEN EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id GLOB 'max3-cloud:*'
        AND status='CLOUD_RUNNING' AND last_seen>?) THEN 'CLOUD_BUSY'
      WHEN EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id GLOB 'max3-cloud:*'
        AND json_extract(metadata_json,'$.run')=?) THEN 'RUN_ALREADY_USED'
      ELSE 'ADMISSION_CHANGED' END AS reason`).bind(...args,now-ttl,run).first();
    return {status:'IDLE',reason:block.reason};
  }
  if(body?.action==='verify-proposal'){
    if(!editable.includes(body.id) || !ids.includes(body.id) || typeof body.digest!=='string' || !/^[a-f0-9]{64}$/.test(body.digest))
      return {status:'DENIED'};
    const receipt=await db.prepare(`SELECT bridge_id FROM dev_bridge_state WHERE bridge_id=?
      AND status='CLOUD_PROPOSAL_TESTED' AND last_seen>? AND json_extract(metadata_json,'$.run')=?
      AND json_extract(metadata_json,'$.version')=? AND json_extract(metadata_json,'$.digest')=?
      AND ${fence}`).bind(base+body.id,now-ttl,run,body.version,body.digest,...args).first();
    return {status:receipt?'VERIFIED':'DENIED'};
  }
  if (body?.action !== 'finish' || !ids.includes(body.id) || !outcomes.includes(body.outcome))
    return {status:'DENIED'};
  const digest=body.digest??null;
  if(digest!==null && (body.outcome!=='PROPOSAL_TESTED'||!editable.includes(body.id)||
      typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest)))return {status:'DENIED'};
  const row = await db.prepare(`UPDATE dev_bridge_state SET status=?,last_seen=?,
    metadata_json=CASE WHEN ? IS NULL THEN metadata_json ELSE json_set(metadata_json,'$.digest',?) END WHERE bridge_id=?
    AND status='CLOUD_RUNNING' AND last_seen>? AND json_extract(metadata_json,'$.run')=?
    AND json_extract(metadata_json,'$.version')=? AND ${fence} RETURNING bridge_id`)
    .bind('CLOUD_'+body.outcome,now,digest,digest,base+body.id,now-ttl,run,body.version,...args).first();
  return {status:row ? 'RECORDED' : 'DENIED'};
}
