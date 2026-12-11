import { readCompanionStatusFromD1 } from '../devices/companion-mcp-d1-status.js';

// Reuse canonical device presence semantics. Never treat connectivity as
// authorization, nor claim that the separate VIA application is running.
export async function readCompanionSupervision(env, { now = Date.now() } = {}) {
  const unknown = reason => ({ observed: false, state: 'UNKNOWN', reason, via: { state: 'UNVERIFIED' } });
  try {
    const { devices, truncated } = await readCompanionStatusFromD1(env, now);
    const counts = { windows: 0, engine_online: 0, supervisor_only: 0,
      engine_unconfirmed: 0, offline: 0, halted: 0, archived: 0, other: 0 };
    const blockedQueueStates = new Set(['receipt_pending','execution_intent_pending','local_slot_quarantined',
      'journal_read_failed','journal_delivery_failed','journal_cleanup_failed','execution_cycle_unavailable']);
    let blockedQueues = 0;
    for (const device of devices) {
      if (device.archived === true) { counts.archived++; continue; }
      if (device.platform !== 'windows') { counts.other++; continue; }
      counts.windows++;
      if (device.halted === true) { counts.halted++; continue; }
      const state = device.windows_presence;
      if (state === 'engine_online' && blockedQueueStates.has(device.command_queue_state)) blockedQueues++;
      if (['engine_online','supervisor_only','engine_unconfirmed','offline'].includes(state)) counts[state]++;
      else counts.engine_unconfirmed++;
    }
    const state = truncated ? 'PARTIAL' : !counts.windows ? 'UNVERIFIED'
      : counts.engine_online === counts.windows && blockedQueues === 0 ? 'ONLINE'
      : counts.halted === counts.windows ? 'HALTED'
      : counts.offline === counts.windows ? 'OFFLINE'
      : 'DEGRADED';
    return { observed: true, state, truncated: truncated === true, counts, ...(blockedQueues ? { blocked_queues: blockedQueues } : {}), via: { state: 'UNVERIFIED' } };
  } catch { return unknown('COMPANION_STATE_UNAVAILABLE'); }
}
