/** Preserve actionable fallback diagnostics without copying upstream bodies. */
export function connectorHealthCode(value) {
  return typeof value === 'string' && /^(?:GMAIL|GOOGLE_(?:CALENDAR|TASKS|DRIVE|CONTACTS)|OUTLOOK|ONEDRIVE|MICROSOFT|PIPEDREAM)_(?:AUTH_REQUIRED|ACCOUNT_REQUIRED|HEALTH_FAILED(?:_NETWORK|_TIMEOUT|_AUTH)?)$/.test(value) ? value : '';
}

export function toolFailureDetails(error) {
  const result = { error:String(error?.code || error?.message || 'CAPABILITY_FAILED').slice(0, 180) };
  if (/^[0-9a-f-]{8,64}$/i.test(error?.execution_id || '')) result.execution_id = error.execution_id;
  const health = connectorHealthCode(error?.health_code || error?.reason);
  if (result.error === 'CAPABILITY_UNAVAILABLE' && health) result.health_code = health;
  for (const field of ['native_code', 'fallback_code']) {
    const code = String(error?.[field] || '');
    if (/^[A-Z][A-Z0-9_]{0,159}$/.test(code)) result[field] = code;
  }
  for (const field of ['retryable', 'action_may_have_run', 'partial_creation']) {
    if (typeof error?.[field] === 'boolean') result[field] = error[field];
  }
  // An opaque resource ID is useful to recover a partially created file.
  // Never copy arbitrary provider error bodies or URLs into the receipt.
  if (result.partial_creation === true && typeof error?.created_file_id === 'string'
      && /^[A-Za-z0-9_-]{1,500}$/.test(error.created_file_id)) {
    result.created_file_id = error.created_file_id;
  }
  return result;
}

const LEARNABLE_MISS = new Set(['AGENT_TOOL_NOT_ALLOWED', 'CAPABILITY_NOT_FOUND']);

// A missing tool is a skill to learn. An existing tool that failed for auth,
// approval or an absent account is not: that must not become a new module.
export function missingCapabilityShouldBeLearned(toolResults = []) {
  const rows = Array.isArray(toolResults) ? toolResults : [];
  if (rows.some(row => row?.capability === 'evolution.enqueue')) return false;
  if (rows.some(row => row?.status === 'SUCCEEDED')) return false;
  const failed = rows.filter(row => row?.status === 'FAILED');
  if (!failed.length || failed.some(row => !LEARNABLE_MISS.has(String(row?.error || '')))) return false;
  return true;
}
