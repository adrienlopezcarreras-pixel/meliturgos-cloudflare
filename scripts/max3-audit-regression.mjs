import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const { auditChat,auditCore } = await import(pathToFileURL(resolve(process.cwd(), 'src/diagnostics/domain-audit.js')).href);
const now = Date.parse('2026-10-24T10:00:00Z');
const week = 7 * 24 * 60 * 60 * 1000;
const event = (id, created_at) => ({
  id, created_at, response_excerpt: '{"name":"d1.query","arguments":{}}',
});

const roadmapId=process.argv[2] || 'MEL-AUDIT-03';
if(roadmapId==='MEL-AUDIT-03') {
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
} else if(roadmapId==='MEL-AUDIT-05') {
  test('future backup evidence is invalid, not a healthy backup',()=>{
    const findings=auditCore({lastBackupAt:now+1},{now});
    assert.deepEqual(findings.map(f=>f.code),['BACKUP_STALE']);
    assert.match(findings[0].detail,/aucune sauvegarde/);
    assert.deepEqual(auditCore({lastBackupAt:now},{now}),[]);
    assert.deepEqual(auditCore({lastBackupAt:now-3*24*60*60*1000},{now}),[]);
    assert.deepEqual(auditCore({lastBackupAt:undefined},{now}),[]);
    assert.deepEqual(auditCore({lastBackupAt:now-3*24*60*60*1000-1},{now}).map(f=>f.code),['BACKUP_STALE']);
  });
} else throw new Error('MAX3_AUDIT_REGRESSION_CONTRACT_UNKNOWN');
