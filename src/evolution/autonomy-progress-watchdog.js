import {autonomyTickAdvanced} from './autonomy-progress-events.js';
import {recordError} from '../diagnostics/error-ledger.js';
import {max2Decision,max2RepairDetail} from './max2-coordination.js';
const WATCHDOG_KEY = 'runtime-watchdog:max-progress';
const STALL_LIMIT = 3;

function parseMetadata(value) {
  if (!value) return {};
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return {}; }
}

function baseState() {
  return {
    status: 'UNKNOWN',
    tripped: false,
    consecutive_stalls: 0,
    stall_limit: STALL_LIMIT,
    last_tick_at: null,
    last_advanced_at: null,
    last_delivered_at: null,
    last_block_reason: null,
    last_job_id: null,
    last_job_status: null,
    work_remaining: null,
    waiting_external: false,
    counters: {
      ticks: 0,
      advanced_ticks: 0,
      jobs_created: 0,
      jobs_completed: 0,
      blocked_ticks: 0,
      lease_busy_skips: 0,
    },
  };
}

import {rememberLesson} from '../diagnostics/core-learning.js';

function safeCount(value) {
  const count = Number(value);
  return Number.isFinite(count) ? Math.min(Number.MAX_SAFE_INTEGER - 1, Math.max(0, Math.floor(count))) : 0;
}

function normalize(raw = {}) {
  const initial = baseState();
  const counters = raw?.counters && typeof raw.counters === 'object' ? raw.counters : {};
  return {
    ...initial,
    ...raw,
    tripped: raw?.tripped === true,
    consecutive_stalls: safeCount(raw?.consecutive_stalls),
    stall_limit: STALL_LIMIT,
    waiting_external: raw?.waiting_external === true,
    counters: {
      ...initial.counters,
      ...Object.fromEntries(Object.entries(counters).map(([key, value]) => [key, safeCount(value)])),
    },
  };
}

export async function readAutonomyProgressWatchdog(db = null) {
  if (!db || typeof db.prepare !== 'function') return baseState();
  try {
    const row = await db.prepare('SELECT status,metadata_json,last_seen FROM dev_bridge_state WHERE bridge_id=?')
      .bind(WATCHDOG_KEY)
      .first();
    if (!row) return baseState();
    const state = normalize(parseMetadata(row.metadata_json));
    state.status = String(row.status || state.status || 'UNKNOWN');
    state.last_seen = Number(row.last_seen || 0) || null;
    return state;
  } catch {
    return baseState();
  }
}

export async function resetAutonomyProgressWatchdog(db = null, {
  status = 'DISABLED',
  now = Date.now(),
} = {}) {
  const state = {
    ...baseState(),
    status,
    last_tick_at: new Date(now).toISOString(),
  };
  if (!db || typeof db.prepare !== 'function') return state;
  await db.prepare(`
    INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json)
    VALUES(?,?,?,?)
    ON CONFLICT(bridge_id) DO UPDATE SET
      last_seen=excluded.last_seen,
      status=excluded.status,
      metadata_json=json_set(excluded.metadata_json,
        '$.last_delivered_at', json_extract(CASE WHEN json_valid(dev_bridge_state.metadata_json)
          THEN dev_bridge_state.metadata_json ELSE '{}' END, '$.last_delivered_at'),
        '$.last_delivery_id', json_extract(CASE WHEN json_valid(dev_bridge_state.metadata_json)
          THEN dev_bridge_state.metadata_json ELSE '{}' END, '$.last_delivery_id'))
    WHERE dev_bridge_state.last_seen IS NULL OR dev_bridge_state.last_seen <= excluded.last_seen
  `).bind(WATCHDOG_KEY, now, status, JSON.stringify(state)).run();
  const saved = await db.prepare('SELECT status,metadata_json,last_seen FROM dev_bridge_state WHERE bridge_id=?')
    .bind(WATCHDOG_KEY).first();
  if (!saved) throw new Error('MAX_WATCHDOG_RESET_UNVERIFIED');
  return { ...normalize(parseMetadata(saved.metadata_json)),
    status: String(saved.status), last_seen: Number(saved.last_seen || 0) || null };
}

export async function recordAutonomyProgressWatchdog(db = null, tick = {}, {
  maxAutonomy = false,
  now = Date.now(),
} = {}) {
  if (!maxAutonomy) return resetAutonomyProgressWatchdog(db, { status: 'DISABLED', now });

  const previous = await readAutonomyProgressWatchdog(db);
  if(previous.last_seen!=null&&previous.last_seen>now)return previous;
  const progress = tick?.progress && typeof tick.progress === 'object' ? tick.progress : {};
  const workRemaining = progress.work_remaining === true;
  const waitingExternal = progress.waiting_external === true;
  const leaseBusy = String(tick?.status || '').toUpperCase() === 'SKIPPED_LEASE_BUSY';
  // The heartbeat may carry a cached flag or mirror-only events. Keep the
  // same progress contract as the scheduler, even for direct callers.
  const events = !leaseBusy && Array.isArray(progress.events) ? progress.events : [];
  const advanced = (tick?.advanced === true || progress.advanced === true) &&
    tick.advanced!==false && progress.advanced!==false && autonomyTickAdvanced(events);
  const delivered = advanced && (events.includes('JOB_COMPLETED') || events.includes('ROADMAP_COMPLETION_ADVANCED'));
  const deliveryId=delivered && typeof progress.job_id==='string' && progress.job_id
    ? progress.job_id : null;
  if(previous.last_seen===now&&(['PAUSED','DISABLED'].includes(previous.status)||
     (deliveryId&&previous.last_delivery_id===deliveryId&&previous.last_delivered_at===new Date(now).toISOString())))return previous;
  const explicitBlock = String(progress.block_reason || tick?.reason || tick?.status || '').slice(0, 180) || null;
  // A live lease means another heartbeat owns the runtime. Do not call that
  // a MAX stall yet: the Actions runner retries the lease explicitly and fails
  // closed if it never clears.
  // A terminal receipt blocks its mission. Never trip a generic automatic
  // requeue or create a second inference for an already claimed command.
  const coordination = waitingExternal && !advanced && workRemaining && !leaseBusy &&
    tick.max2?.code === explicitBlock && progress.job_id ? max2Decision(explicitBlock) : null;
  const blocked = coordination?.blocked === true;
  // A heartbeat which did not acquire the lease has no fresh observation.
  // Keep the episode without presenting the old job as the current holder.
  const prior=previous.incident;
  const sameMission=Boolean(progress.job_id&&progress.job_id===(previous.status==='LEASE_BUSY'?prior?.job_id:previous.last_job_id));
  const repeated=blocked&&sameMission&&prior?.state==='BLOCKED'&&prior.job_id===progress.job_id&&prior.reason===explicitBlock&&
    prior.job_status===progress.job_status&&Number.isSafeInteger(prior.since)&&prior.since>0&&
    Number.isSafeInteger(prior.at)&&prior.at>=prior.since&&prior.at<=now;
  // A repeated observation at the same instant is not another data point.
  const observations=repeated?safeCount(prior.observations)+(prior.at===now?0:1):1;
  const since=repeated?prior.since:now;
  const isolated=explicitBlock==='MAX2_LOCAL_INFERENCE_ISOLATED'&&tick.status===explicitBlock&&
    tick.max2?.code===explicitBlock&&tick.max2.kind==='WAIT'&&tick.max2.replayAllowed===false&&
    !advanced&&waitingExternal&&workRemaining&&!progress.job_id;
  const isolatedAt=isolated?now:previous.last_isolation_at;
  // On the first mismatch the scheduler tries the receipt-specific recovery.
  // A second identical refusal switches to an isolated regression investigation.
  // A transient wait is not a failed command. Three distinct observations
  // over at least a minute can open a separate investigation, never a replay.
  const persistentWait = ['MAX2_CONTENTION_RETRY_EXHAUSTED','MAX2_LOCAL_PLAN_COMMAND_UNRESOLVED',
    'MAX2_LOCAL_PLAN_TRANSPORT_UNAVAILABLE'].includes(explicitBlock);
  const detail = blocked && (explicitBlock!=='MAX2_LOCAL_TEACHER_RECEIPT_REQUIRED'||repeated) &&
    (!persistentWait || (observations>=3 && now-since>=60_000)) && max2RepairDetail(explicitBlock);
  if(!repeated&&!advanced&&workRemaining&&progress.job_id&&!leaseBusy&&
     (previous.last_job_id!==progress.job_id||previous.last_block_reason!==explicitBlock)){
    const kind=detail?explicitBlock:coordination?.decision==='WAIT_FOR_PC'?'LOCAL_WAIT':
      ['CHECK_TEACHER','REINSPECT','REVIEW'].includes(coordination?.decision)?'PLAN_REVIEW':
      blocked||!waitingExternal?'BLOCKED':null;
    if(kind)await rememberLesson(db,kind,{now});
  }
  if (detail && (progress.job_status === 'TEACHER_APPROVED' || (persistentWait && progress.job_status === 'WAITING_TEACHER'))) {
    const seen = repeated && prior.repair_recorded===true;
    coordination.repair_recorded = seen || Boolean(await recordError(db, {
      source:'max2/local',code:explicitBlock,detail,now,episodeSince:since,
    }).catch(()=>null));
  }
  // A busy lease is a missing sample. A contradictory receipt is a break
  // in the series and must not validate the previous diagnosis.
  const contradiction=waitingExternal&&explicitBlock&&tick.max2?.code&&tick.max2.code!==explicitBlock;
  const incident=blocked&&progress.job_id?{
    state:'BLOCKED',at:now,since,observations,
    job_id:progress.job_id,job_status:progress.job_status,reason:explicitBlock,
    repair_recorded:coordination.repair_recorded===true,
  }:(leaseBusy||(sameMission&&!contradiction))&&prior?prior:null;
  let feedback=incident;
  if(incident&&advanced&&sameMission&&now>=incident.at){
    const step=events.includes('JOB_COMPLETED')?'COMPLETED':
      events.includes('BRIDGE_PACKAGE_PREPARED')?'PACKAGE':
      events.includes('MAX2_LOCAL_TEACHER_REVIEW_RECORDED')?'REVIEWED':
      events.includes('MAX2_LOCAL_TEACHER_STALE_ARCHIVED')?'REINSPECTING':
      events.includes('MAX2_RECEIPT_STEP_PERSISTED')?'CHECKPOINT':null;
    if(step)feedback={state:step,at:now};
  }
  const shouldStall = workRemaining && !advanced && !leaseBusy && !waitingExternal;

  const counters = {
    ...previous.counters,
    ticks: safeCount(previous.counters?.ticks) + 1,
    ...(blocked&&!repeated?{max2_incidents:safeCount(previous.counters?.max2_incidents)+1}:{}),
    advanced_ticks: safeCount(previous.counters?.advanced_ticks) + (advanced ? 1 : 0),
    jobs_created: safeCount(previous.counters?.jobs_created) + (events.includes('JOB_CREATED') ? 1 : 0),
    jobs_completed: safeCount(previous.counters?.jobs_completed) + (delivered && events.includes('JOB_COMPLETED') ? 1 : 0),
    blocked_ticks: safeCount(previous.counters?.blocked_ticks) + (shouldStall || blocked ? 1 : 0),
    lease_busy_skips: safeCount(previous.counters?.lease_busy_skips) + (leaseBusy ? 1 : 0),
  };

  const consecutiveStalls = shouldStall ? safeCount(previous.consecutive_stalls) + 1 : 0;
  const tripped = workRemaining && consecutiveStalls >= STALL_LIMIT;
  const status = tripped
    ? 'STALLED'
    : advanced
      ? 'ADVANCING'
      : leaseBusy
        ? 'LEASE_BUSY'
        : workRemaining
          ? blocked ? 'BLOCKED' : (waitingExternal ? 'WAITING_EXTERNAL' : 'NO_PROGRESS')
          : 'IDLE';

  const state = {
    status,
    tripped,
    consecutive_stalls: consecutiveStalls,
    stall_limit: STALL_LIMIT,
    last_tick_at: new Date(now).toISOString(),
    last_advanced_at: advanced ? new Date(now).toISOString() : previous.last_advanced_at || null,
    // Planning, Teacher and package events keep MAX from being called stalled,
    // but only a completed job or roadmap item is a delivery.
    last_delivered_at: delivered ? new Date(now).toISOString() : previous.last_delivered_at || null,
    last_delivery_id: delivered ? deliveryId : previous.last_delivery_id || null,
    last_block_reason: advanced ? null : (explicitBlock || (shouldStall ? 'MAX_STALL_REASON_UNREPORTED' : null)),
    last_job_id: progress.job_id || null,
    last_job_status: progress.job_status || null,
    work_remaining: workRemaining,
    waiting_external: waitingExternal && !blocked,
    ...(coordination ? {coordination} : {}),
    ...(feedback ? {incident:feedback} : {}),
    ...(Number.isSafeInteger(isolatedAt)&&isolatedAt>0&&isolatedAt<=now&&now-isolatedAt<900000
      ?{last_isolation_at:isolatedAt}:{}),
    counters,
  };

  if (db && typeof db.prepare === 'function') {
    const saved=await db.prepare(`
      INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json)
      VALUES(?,?,?,?)
      ON CONFLICT(bridge_id) DO UPDATE SET
        last_seen=excluded.last_seen,
        status=excluded.status,
        metadata_json=excluded.metadata_json
      WHERE dev_bridge_state.last_seen IS NULL OR dev_bridge_state.last_seen < excluded.last_seen
        OR (dev_bridge_state.last_seen=excluded.last_seen AND dev_bridge_state.status NOT IN ('PAUSED','DISABLED')
          AND (? IS NULL OR json_extract(dev_bridge_state.metadata_json,'$.last_delivery_id') IS NOT ?
            OR json_extract(dev_bridge_state.metadata_json,'$.last_delivered_at') IS NOT ?))
    `).bind(WATCHDOG_KEY, now, status, JSON.stringify(state),deliveryId,deliveryId,state.last_delivered_at).run();
    if(saved?.meta?.changes===0)return readAutonomyProgressWatchdog(db);
  }
  return state;
}

export { WATCHDOG_KEY as AUTONOMY_PROGRESS_WATCHDOG_KEY, STALL_LIMIT as AUTONOMY_PROGRESS_STALL_LIMIT };
