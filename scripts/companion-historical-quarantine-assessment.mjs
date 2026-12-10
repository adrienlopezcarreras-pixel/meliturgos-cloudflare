// Read-only consistency assessment of independently collected historical evidence.
// This is not authentication, a native receipt, a replay fence or permission to
// retire a quarantine. Never wire this result alone to the execution lane.
export function assessHistoricalQuarantine(expected, archive, receipt, boot, server) {
  const pos = n => Number.isSafeInteger(n) && n > 0;
  const uuid = s => typeof s === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(s);
  const digest = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
  const identity = typeof expected?.computer_id === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(expected.computer_id)
    && uuid(expected.command_id) && digest(expected.sha256) && pos(expected.length);
  const archiveMatches = !!identity && archive?.computer_id === expected.computer_id
    && archive.sha256 === expected.sha256 && archive.length === expected.length
    && pos(archive.created_at) && pos(archive.last_write_at) && archive.created_at <= archive.last_write_at;
  const receiptMatches = !!identity && receipt?.command_id === expected.command_id
    && receipt.sha256 === expected.sha256 && receipt.action === 'system.exec'
    && receipt.output_count === 1 && typeof receipt.ok === 'boolean'
    && Number.isSafeInteger(receipt.exit_code) && pos(receipt.duration_ms)
    && typeof receipt.stdout_truncated === 'boolean' && typeof receipt.stderr_truncated === 'boolean';
  const bootAfterArchive = archiveMatches && boot?.computer_id === expected.computer_id
    && pos(boot.last_boot_at) && pos(boot.observed_at) && boot.last_boot_at > archive.last_write_at
    && boot.observed_at >= boot.last_boot_at;
  const serverTerminal = !!identity && server?.schema === 'via.companion.command-metadata.v1'
    && server.read_only === true && server.found === true
    && server.computer_id === expected.computer_id && server.command_id === expected.command_id
    && ['FAILED','SUCCEEDED'].includes(server.status)
    && pos(server.created_at) && pos(server.claimed_at) && pos(server.finished_at)
    && server.created_at <= server.claimed_at && server.claimed_at <= server.finished_at;
  const blockers = [];
  if (!identity) blockers.push('EXPECTED_IDENTITY_INVALID');
  if (!archiveMatches) blockers.push('ARCHIVE_BINDING_OR_TIME_UNCONFIRMED');
  if (!receiptMatches) blockers.push('RECEIPT_BINDING_UNCONFIRMED');
  if (!bootAfterArchive) blockers.push('POST_ARCHIVE_BOOT_UNCONFIRMED');
  if (!serverTerminal) blockers.push('CLAIMED_TERMINAL_SERVER_ROW_UNCONFIRMED');
  if (receiptMatches && (receipt.stdout_truncated || receipt.stderr_truncated)) blockers.push('HISTORICAL_OUTPUT_TRUNCATED');
  return { schema:'via.companion.historical-assessment.v1',
    state: blockers.length ? 'EVIDENCE_INCOMPLETE' : 'EVIDENCE_CONSISTENT_FOR_REVIEW',
    checks:{archive_matches:!!archiveMatches,receipt_matches:!!receiptMatches,boot_after_archive:!!bootAfterArchive,server_claimed_terminal:!!serverTerminal},
    blockers, native_quiescence_proven:false, persistent_effects_reviewed:false,
    replay_fence_installed:false, reconciliation_authorized:false };
}

// Cross-check two separately collected readbacks; never treat either as native authority.
function compareHistoricalOwnerReview(expected, server, review) {
  const pos = n => Number.isSafeInteger(n) && n > 0;
  const exact = typeof expected?.computer_id === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(expected.computer_id)
    && typeof expected.command_id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(expected.command_id)
    && server?.schema === 'via.companion.command-metadata.v1' && server.read_only === true && server.found === true
    && server.computer_id === expected.computer_id && server.command_id === expected.command_id
    && server.status === 'FAILED' && pos(server.created_at) && pos(server.claimed_at) && pos(server.finished_at)
    && server.created_at <= server.claimed_at && server.claimed_at <= server.finished_at
    && review?.ok === true && review.schema === 'via.companion.historical-plan-review.v1' && review.read_only === true
    && review.computer_id === expected.computer_id && review.command_id === expected.command_id && review.status === server.status
    && review.created_at === server.created_at && review.claimed_at === server.claimed_at && review.finished_at === server.finished_at
    && review.classification === 'EXACT_LEGACY_OLLAMA_LOOPBACK_TEMPLATE'
    && typeof review.plan_sha256 === 'string' && /^[a-f0-9]{64}$/.test(review.plan_sha256)
    && review.native_quiescence_proven === false && review.persistent_effects_reviewed === false
    && review.replay_fence_installed === false && review.reconciliation_authorized === false;
  return !!exact;
}

export function assessHistoricalQuarantineWithOwnerReview(expected, archive, receipt, boot, server, review) {
  const base = assessHistoricalQuarantine(expected, archive, receipt, boot, server);
  const ownerMatches = compareHistoricalOwnerReview(expected, server, review);
  const blockers = [...base.blockers];
  if (!ownerMatches) blockers.push('HISTORICAL_OWNER_REVIEW_BINDING_UNCONFIRMED');
  return { ...base, schema:'via.companion.historical-owner-assessment.v1',
    state: blockers.length ? 'EVIDENCE_INCOMPLETE' : 'EVIDENCE_CONSISTENT_FOR_REVIEW',
    checks:{...base.checks,owner_review_matches:ownerMatches},blockers };
}
