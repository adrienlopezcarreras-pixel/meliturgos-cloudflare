// Single definition shared by runtime, batch accounting and the watchdog.
const USEFUL_AUTONOMY_EVENTS = new Set([
  'JOB_COMPLETED',
  'JOB_STATE_ADVANCED',
  'MAX2_RECEIPT_STEP_PERSISTED',
  'MAX2_TEACHER_REQUEST_QUEUED',
  'MAX2_TEACHER_REPLY_RECONCILED',
  'MAX2_LOCAL_TEACHER_REVIEW_RECORDED',
  'MAX2_LOCAL_TEACHER_STALE_ARCHIVED',
  // A retry preserves evidence of a failed attempt. No verdict was received.
  'MAX2_LEGACY_TEACHER_ARCHIVED',
  'IMPLEMENTATION_PREPARED',
  'BRIDGE_PACKAGE_PREPARED',
  'ROADMAP_COMPLETION_ADVANCED',
  'COMPLETION_REJECTED_AND_DIAGNOSED',
]);

export function autonomyTickAdvanced(events) {
  return (Array.isArray(events) ? events : []).some(event => USEFUL_AUTONOMY_EVENTS.has(event));
}
