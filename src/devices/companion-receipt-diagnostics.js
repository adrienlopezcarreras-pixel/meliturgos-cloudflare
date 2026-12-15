export function isCompanionReceiptReason(reason) {
  return typeof reason === "string" &&
    /^(SIGNED_PROPOSAL_[A-Z_]{1,64}|APP_OUTSIDE_LOCAL_ALLOWLIST|APP_NOT_MAPPED|REMOTE_ACCESS_DISABLED_LOCALLY|NATIVE_ACTION_ERROR)$/.test(reason);
}

// One bounded vocabulary for engine heartbeat ingestion and owner status.
// These values are diagnostic assertions, never permission to clear a journal.
const COMMAND_QUEUE_STATES = new Set([
  "starting","supervision_failed","proposal_poll_failed","journal_read_failed",
  "journal_delivery_failed","journal_cleanup_failed","claim_failed","halted",
  "executing","processing_failed","completed","idle","execution_cycle_unavailable","execution_cycle_contention_retry_exhausted",
  "receipt_pending","execution_intent_pending","local_slot_quarantined"
]);
const RECEIPT_DELIVERY_STATES = new Set([
  "acknowledged","retry_pending","expired_or_device_changed","quarantined",
  "journal_unavailable"
]);
export const isCompanionQueueState = state => COMMAND_QUEUE_STATES.has(state);
export const isCompanionReceiptDeliveryState = state => RECEIPT_DELIVERY_STATES.has(state);

// Shared observation and supervision classification; no authorization effect.
const OBSERVATION_BLOCKED_QUEUE_STATES = new Set([
  "receipt_pending", "execution_intent_pending", "local_slot_quarantined",
  "journal_read_failed", "journal_delivery_failed",
  "journal_cleanup_failed", "execution_cycle_unavailable", "execution_cycle_contention_retry_exhausted"
]);
export const isCompanionObservationBlockedQueueState = state => OBSERVATION_BLOCKED_QUEUE_STATES.has(state);
