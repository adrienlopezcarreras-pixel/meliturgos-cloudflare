import test from 'node:test';
import assert from 'node:assert/strict';
import { auditDevelopment, persistWeeklyDevelopmentAudit } from '../src/diagnostics/development-audit.js';

const NOW = Date.parse('2026-10-24T10:00:00Z');
const job = (over) => ({ requested_by: 'mel-autonomy', updated_at: NOW - 3600_000, status: 'QUEUED', ...over });

test('MEL-AUDIT-02 records a durable weekly report and deduplicated findings without dispatching a repair', async t => {
  const { sqliteD1 } = await import('./helpers/sqlite-d1.mjs');
  const db = sqliteD1();
  t.after(() => db.close());
  const rows = [
    job({ id: 'delivered', status: 'COMPLETED', optional_context: { roadmap_id: 'MEL-A' } }),
    job({ id: 'blocked', status: 'WAITING_DEPENDENCY', optional_context: { roadmap_id: 'MEL-B' } }),
    ...Array.from({ length: 4 }, (_, i) => job({ id: 'retry-' + i, status: 'FAILED', optional_context: { roadmap_id: 'MEL-C' } })),
  ];
  const report = auditDevelopment({ now: NOW, jobs: [...rows, rows[0]] });
  assert.equal(report.summary.jobs, 6, 'a duplicated snapshot must not count as another attempt');
  assert.equal(report.summary.completed, 1);
  assert.equal(report.summary.blocked, 1);
  assert.equal(report.summary.repeated_objectives, 1);
  assert.ok(report.findings.some(f => f.code === 'MISSION_LOOP'));
  assert.equal(report.findings.some(f => f.code === 'NO_DELIVERY_THIS_WEEK'), false);
  const repeat = { ...report, findings: [...report.findings, report.findings[0]] };
  const first = await persistWeeklyDevelopmentAudit(db, repeat, { now: NOW });
  const second = await persistWeeklyDevelopmentAudit(db, repeat, { now: NOW + 3000 });
  assert.equal(first.persisted, true);
  assert.equal(first.week_start, second.week_start);
  const saved = await db.prepare('SELECT report_json FROM mel_development_audit_reports').all();
  assert.equal(saved.results.length, 1);
  assert.equal(JSON.parse(saved.results[0].report_json).summary.blocked, 1);
  const findings = await db.prepare('SELECT code,detail FROM mel_development_audit_findings').all();
  assert.equal(findings.results.length, new Set(report.findings.map(f => JSON.stringify([f.code, f.detail]))).size);
  const jobs = await db.prepare('SELECT COUNT(*) AS total FROM dev_jobs').first().catch(() => ({ total: 0 }));
  assert.equal(Number(jobs?.total || 0), 0, 'recording audit evidence must not enqueue jobs');
});

test('late weekly snapshot cannot undo a repair and a failed replacement rolls back all rows', async t => {
  const { sqliteD1 } = await import('./helpers/sqlite-d1.mjs');
  const db = sqliteD1();
  t.after(() => db.close());
  const write = (code, time) => persistWeeklyDevelopmentAudit(db, { findings: [{ code, detail: 'evidence' }] }, { now: NOW + time });
  await write('REPAIRED', 1000);
  const old = await write('FAILED', 200);
  assert.equal(old.persisted, false);
  assert.equal(old.reason, 'STALE_SNAPSHOT');
  await db.prepare("CREATE TRIGGER stop_evidence BEFORE INSERT ON mel_development_audit_findings WHEN NEW.code='FAIL_INSERT' BEGIN SELECT RAISE(ABORT,'write interrupted'); END").run();
  await assert.rejects(write('FAIL_INSERT', 2000), /write interrupted/);
  const stored = await db.prepare('SELECT report_json,updated_at FROM mel_development_audit_reports').first();
  assert.equal(stored.updated_at, NOW + 1000);
  assert.equal(JSON.parse(stored.report_json).findings[0].code, 'REPAIRED');
  assert.equal((await db.prepare('SELECT code FROM mel_development_audit_findings').first()).code, 'REPAIRED');
});

test('the weekly snapshot records more than 100 findings with bounded queries and no invented receipt', async t => {
  const { sqliteD1 } = await import('./helpers/sqlite-d1.mjs');
  const db = sqliteD1();
  t.after(() => db.close());
  const snapshot = { findings: Array.from({ length: 180 }, (_, i) => ({ code: 'ENTRY', detail: String(i) })) };
  const writes = [];
  const tracked = { ...db, batch: rows => { writes.push(rows.length); return db.batch(rows); } };
  const first = await persistWeeklyDevelopmentAudit(tracked, snapshot, { now: NOW });
  assert.equal(first.findings_recorded, 180);
  assert.ok(writes.length === 1 && writes[0] <= 4);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM mel_development_audit_findings').first()).n, 180);
  await assert.rejects(persistWeeklyDevelopmentAudit({ ...db, batch: async () => [] }, snapshot, { now: NOW + 1 }), /AUDIT_WRITE_UNCONFIRMED/);
});
