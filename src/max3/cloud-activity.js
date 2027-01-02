// Read-only projection of the MAX3 Cloud receipt store. These are checks,
// never roadmap acceptance, code delivery, or permission to launch work.
import { cloudEnabled, cloudReady, cloudStopReason } from './cloud.js';

import {claimTTL as CLAIM_TTL,projectQueue} from './cloud-queue.js';
const MAX_RECEIPTS = 256;
const receiptStatuses = new Set(['CLOUD_RUNNING', 'CLOUD_TESTED', 'CLOUD_PROPOSAL_TESTED', 'CLOUD_FAILED']);

export async function readMax3CloudActivity(env, control, now = Date.now(), {full=false}={}) {
  if (!cloudEnabled(env)) return null;
  const sha = typeof MEL_DEPLOYED_GIT_SHA !== 'undefined' ? MEL_DEPLOYED_GIT_SHA : env.MEL_DEPLOYED_GIT_SHA;
  const launchAuthorized = cloudReady(env, control, sha);
  const unavailable = {enabled: true, available: false, launch_authorized: launchAuthorized};
  if (!/^[a-f0-9]{40}$/.test(sha) || !env?.DB?.prepare) return unavailable;
  const prefix = 'max3-cloud:' + sha + ':';
  try {
    const result = await env.DB.prepare(
      'SELECT bridge_id,status,last_seen,metadata_json FROM dev_bridge_state WHERE bridge_id GLOB ? ORDER BY last_seen DESC, bridge_id ASC LIMIT ?'
    ).bind(prefix + '*', MAX_RECEIPTS + 1).all();
    if (!Array.isArray(result?.results) || result.results.length > MAX_RECEIPTS) return unavailable;
    const counts = {claimed: 0, running: 0, tested: 0, proposal_tested: 0, failed: 0, claim_stale: 0};
    const receipts = [], decisions = [];
    for (const row of result.results) {
      const id = typeof row.bridge_id === 'string' && row.bridge_id.startsWith(prefix) ? row.bridge_id.slice(prefix.length) : '';
      const { run, version, attempt } = JSON.parse(row.metadata_json || '{}');
      if (['CLOUD_DEFERRED','CLOUD_REMOVED'].includes(row.status)) {
        if (!/^MEL-[A-Z0-9-]+$/.test(id)||!Number.isSafeInteger(row.last_seen)||row.last_seen<=0||row.last_seen>now) return unavailable;
        decisions.push({id,status:row.status.slice(6),at:row.last_seen,run_id:run||0});
        continue;
      }
      if (!/^MEL-[A-Z0-9-]+$/.test(id) || !receiptStatuses.has(row.status) ||
          !Number.isSafeInteger(row.last_seen) || row.last_seen <= 0 || row.last_seen > now ||
          !Number.isSafeInteger(run) || run <= 0 || !Number.isSafeInteger(version) || version <= 0 ||
          !Number.isSafeInteger(attempt) || attempt < 1 || attempt > 3) return unavailable;
      let status = row.status.slice('CLOUD_'.length);
      // A stale claim or an earlier owner authorization cannot prove ongoing execution.
      if (status === 'RUNNING' && (!launchAuthorized || version !== control?.owner_control_version || now - row.last_seen >= CLAIM_TTL))
        status = 'CLAIM_STALE';
      counts.claimed++;
      counts[status.toLowerCase()]++;
      receipts.push({id, status, at: row.last_seen, run_id: run, attempt});
    }
    const lock=await env.DB.prepare(`SELECT CASE
      WHEN EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id='mel-global-maintenance-fence' AND upper(status)='PAUSED') THEN 'MAINTENANCE'
      WHEN EXISTS(SELECT 1 FROM dev_jobs WHERE status='MAX3_ASSIGNED') THEN 'DEVICE_BUSY'
      WHEN EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id GLOB 'max3-cloud:*' AND status='CLOUD_RUNNING' AND last_seen>?) THEN 'CLOUD_BUSY'
      END AS reason`).bind(now-CLAIM_TTL).first();
    const reason=cloudStopReason(env,control,sha)||lock?.reason||null;
    const approved=control?.launch_approved_sha;
    return {enabled: true, available: true, sha, reason, observed_at:now,
      approved_sha:/^[a-f0-9]{40}$/.test(approved)?approved:null, launch_authorized: launchAuthorized, counts,
      last_receipt_at: receipts.find(row => !['RUNNING','CLAIM_STALE'].includes(row.status))?.at ?? null,
      queue: projectQueue(receipts, decisions, now),
      receipts: full ? receipts : receipts.slice(0, 20)};
  } catch {
    // An unreadable store is unknown, never zero or successful.
    return unavailable;
  }
}
