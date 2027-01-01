// Read-only projection of the MAX3 Cloud receipt store. These are checks,
// never roadmap acceptance, code delivery, or permission to launch work.
import { cloudEnabled, cloudReady } from './cloud.js';

const CLAIM_TTL = 30 * 60 * 1000;
const MAX_RECEIPTS = 256;
const receiptStatuses = new Set(['CLOUD_RUNNING', 'CLOUD_TESTED', 'CLOUD_PROPOSAL_TESTED', 'CLOUD_FAILED']);

export async function readMax3CloudActivity(env, control, now = Date.now()) {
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
    const receipts = [];
    for (const row of result.results) {
      const id = typeof row.bridge_id === 'string' && row.bridge_id.startsWith(prefix) ? row.bridge_id.slice(prefix.length) : '';
      const { run, version, attempt } = JSON.parse(row.metadata_json || '{}');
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
    return {enabled: true, available: true, sha, launch_authorized: launchAuthorized, counts,
      last_receipt_at: receipts.find(row => !['RUNNING','CLAIM_STALE'].includes(row.status))?.at ?? null,
      receipts: receipts.slice(0, 20)};
  } catch {
    // An unreadable store is unknown, never zero or successful.
    return unavailable;
  }
}
