// Usage: node scripts/audit-other-tool-failures.mjs <offline-copy.sqlite>
// Counts only. Never invoke the bus, print raw exception text or assume that
// the most recent N retained events correspond to N ledger observations.
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { toolIncident } from '../src/diagnostics/core-tool-incidents.js';

function category(code) {
  if (typeof code !== 'string' || !code) return 'NO_CODE';
  if (!/^[A-Z0-9_]{1,120}$/.test(code)) return 'UNCLASSIFIED';
  for (const [family, pattern] of [
    ['QUOTA', /(?:^|_)(?:QUOTA|RATE_LIMIT|RATE_LIMITED|429)(?:_|$)/],
    ['TIMEOUT', /(?:^|_)(?:TIMEOUT|TIMED_OUT|ETIMEDOUT)(?:_|$)/],
    ['ACCESS', /(?:^|_)(?:FORBIDDEN|UNAUTHORIZED|DENIED|401|403)(?:_|$)/],
    ['UNAVAILABLE', /(?:^|_)(?:UNAVAILABLE|NOT_CONFIGURED|503|ECONNRESET)(?:_|$)/],
    ['INVALID_INPUT', /(?:^|_)(?:INVALID_INPUT|INVALID_ARGUMENT|VALIDATION_FAILED)(?:_|$)/],
  ]) if (pattern.test(code)) return family;
  return 'UNCLASSIFIED';
}

export function inspectCopy(path) {
  const db = new DatabaseSync(path, { readOnly: true, allowExtension: false });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN');
    const state = db.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='runtime-watchdog:core:minute'").get();
    const tools = JSON.parse(state?.metadata_json ?? '{}').tools;
    if (!Number.isSafeInteger(tools?.cursor) || tools.cursor < 0) throw Error('CURSOR_REQUIRED');
    const ledger = db.prepare("SELECT count FROM mel_error_ledger WHERE source='core/tool' AND code='TOOL_OTHER_FAILED'").all();
    if (ledger.length !== 1 || !Number.isSafeInteger(ledger[0].count) || ledger[0].count < 0) throw Error('LEDGER_REQUIRED');
    const rows = db.prepare(`SELECT json_extract(details_json,'$.capability') AS capability,
      json_extract(details_json,'$.error_code') AS reason FROM audit_logs
      WHERE action='capability_bus' AND id>0 AND id<=?
      AND CASE WHEN json_valid(details_json) THEN json_extract(details_json,'$.status') END='FAILED'`);
    const categories = {};
    let observed = 0;
    for (const { capability, reason } of rows.iterate(tools.cursor)) {
      if (toolIncident(capability, reason) !== 'TOOL_OTHER_FAILED') continue;
      const key = category(reason);
      categories[key] = (categories[key] ?? 0) + 1;
      observed++;
    }
    // Cold start skips older incidents, retention can remove others. The
    // ledger lacks per-event IDs, so even equal counts do not prove identity.
    return { ledger: ledger[0].count, observed, categories, delta: observed - ledger[0].count,
      partial: tools.partial !== false || tools.observed !== true, event_identity_verified: false };
  } finally { db.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) throw Error('COPY_REQUIRED');
    console.log(JSON.stringify(inspectCopy(process.argv[2])));
  } catch {
    console.error('OFFLINE_TOOL_AUDIT_INCOMPLETE');
    process.exitCode = 1;
  }
}
