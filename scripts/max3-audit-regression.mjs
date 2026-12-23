import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const { auditChat } = await import(pathToFileURL(resolve(process.cwd(), 'src/diagnostics/domain-audit.js')).href);
const now = Date.parse('2026-10-24T10:00:00Z');
const week = 7 * 24 * 60 * 60 * 1000;
const event = (id, created_at) => ({
  id, created_at, response_excerpt: '{"name":"d1.query","arguments":{}}',
});

test('future chat events do not produce weekly findings', () => {
  assert.deepEqual(auditChat([event('future', now + 1)], { now }), []);
});

test('weekly chat findings include both boundaries but not future or older events', () => {
  const findings = auditChat([
    event('old', now - week - 1), event('start', now - week),
    event('now', now), event('future', now + 1),
  ], { now });
  assert.deepEqual(findings.map(finding => finding.code), ['CHAT_RAW_TOOL_CALL_SHOWN']);
  assert.deepEqual(findings[0].evidence_refs.map(ref => ref.id), ['start', 'now']);
});
