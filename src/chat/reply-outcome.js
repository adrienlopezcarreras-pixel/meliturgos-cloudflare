// Shared by native chat and the embedded client. Keep this function standalone.
// An HTTP success (including a replay) is not evidence that an action succeeded.
export function melReplyOutcome(data) {
  if (data?.response_truncated === true || (data?.streamed === true && data.truncated === true)
      || data?.stream_error || data?.outcome === 'PARTIAL_ERROR') return 'PARTIAL_ERROR';
  if (data?.ok === false || data?.operation_ok === false || data?.outcome === 'ERROR') return 'ERROR';
  if (Array.isArray(data?.receipts) && data.receipts.length && data.receipts.every(row => row?.status === 'FAILED')) return 'ERROR';
  return 'RESULT';
}
