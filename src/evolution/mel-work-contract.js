export const MEL_WORK_SCHEMA = 'mel.work.v1';
export const MEL_WORK_MAX_AGENT_ID = 128;
export const MEL_WORK_MAX_IDEMPOTENCY_KEY = 160;
export const MEL_WORK_MAX_CHECKPOINT_BYTES = 16 * 1024;

function fail(code) {
  throw Object.assign(new TypeError(code), { code });
}

export function normalizeMelWorkAgentId(value) {
  const id = typeof value === 'string' ? value.trim() : '';
  if (!id || id.length > MEL_WORK_MAX_AGENT_ID || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(id)) {
    fail('MEL_WORK_AGENT_ID_INVALID');
  }
  return id;
}

export function normalizeMelWorkIdempotencyKey(value) {
  const key = typeof value === 'string' ? value.trim() : '';
  if (!key || key.length > MEL_WORK_MAX_IDEMPOTENCY_KEY || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(key)) {
    fail('MEL_WORK_IDEMPOTENCY_KEY_INVALID');
  }
  return key;
}

export function normalizeMelWorkLeaseMs(value, { min = 15_000, max = 5 * 60_000 } = {}) {
  const lease = Number(value);
  if (!Number.isSafeInteger(lease) || lease < min || lease > max) fail('MEL_WORK_LEASE_INVALID');
  return lease;
}

export function normalizeMelWorkCheckpoint(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('MEL_WORK_CHECKPOINT_INVALID');
  const sequence = Number(value.sequence);
  if (!Number.isSafeInteger(sequence) || sequence < 1) fail('MEL_WORK_CHECKPOINT_SEQUENCE_INVALID');
  const checkpoint = {
    sequence,
    phase: typeof value.phase === 'string' ? value.phase.trim().slice(0, 80) : '',
    progress: Number.isFinite(Number(value.progress)) ? Math.max(0, Math.min(100, Number(value.progress))) : null,
    source_sha: typeof value.source_sha === 'string' && /^[a-f0-9]{40}$/i.test(value.source_sha) ? value.source_sha.toLowerCase() : null,
    evidence: value.evidence && typeof value.evidence === 'object' && !Array.isArray(value.evidence) ? value.evidence : {},
  };
  if (!checkpoint.phase) fail('MEL_WORK_CHECKPOINT_PHASE_REQUIRED');
  if (new TextEncoder().encode(JSON.stringify(checkpoint)).byteLength > MEL_WORK_MAX_CHECKPOINT_BYTES) {
    fail('MEL_WORK_CHECKPOINT_TOO_LARGE');
  }
  return checkpoint;
}

export function assertMelWorkCheckpointAdvances(previous, next) {
  const normalized = normalizeMelWorkCheckpoint(next);
  const priorSequence = Number(previous?.sequence || 0);
  if (normalized.sequence <= priorSequence) fail('MEL_WORK_CHECKPOINT_NOT_MONOTONIC');
  if (previous?.source_sha && normalized.source_sha && previous.source_sha !== normalized.source_sha) {
    fail('MEL_WORK_CHECKPOINT_SOURCE_SHA_CHANGED');
  }
  return normalized;
}

export function createMelWorkLease({ agentId, idempotencyKey, now = Date.now(), leaseMs }) {
  const agent_id = normalizeMelWorkAgentId(agentId);
  const idempotency_key = normalizeMelWorkIdempotencyKey(idempotencyKey);
  const duration = normalizeMelWorkLeaseMs(leaseMs);
  const issued_at = Number(now);
  if (!Number.isSafeInteger(issued_at) || issued_at <= 0) fail('MEL_WORK_CLOCK_INVALID');
  return Object.freeze({
    schema: MEL_WORK_SCHEMA,
    agent_id,
    idempotency_key,
    issued_at,
    expires_at: issued_at + duration,
  });
}

export function assertMelWorkLeaseOwner(lease, { agentId, now = Date.now() } = {}) {
  if (!lease || lease.schema !== MEL_WORK_SCHEMA) fail('MEL_WORK_LEASE_INVALID');
  if (lease.agent_id !== normalizeMelWorkAgentId(agentId)) fail('MEL_WORK_LEASE_OWNER_MISMATCH');
  if (!Number.isSafeInteger(Number(now)) || Number(now) >= Number(lease.expires_at)) fail('MEL_WORK_LEASE_EXPIRED');
  return true;
}
