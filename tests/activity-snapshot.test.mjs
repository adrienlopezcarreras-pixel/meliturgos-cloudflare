import test from 'node:test';
import assert from 'node:assert/strict';
import { buildActivitySnapshot, classifyAuditAction } from '../src/activity/activity-snapshot.js';

test('activity categories are derived from persisted action names', () => {
  assert.equal(classifyAuditAction('memory.write'), 'memory');
  assert.equal(classifyAuditAction('lora.train'), 'learning');
  assert.equal(classifyAuditAction('ci.smoke.test'), 'test');
  assert.equal(classifyAuditAction('drive.backup'), 'backup');
  assert.equal(classifyAuditAction('cloudflare.deploy'), 'deployment');
  assert.equal(classifyAuditAction('teacher.review'), 'development');
});

test('activity snapshot exposes recorded evidence and no invented percentage', () => {
  const snapshot = buildActivitySnapshot({
    jobs: [{
      id: 'owner-chat-1',
      status: 'WAITING_TEACHER',
      goal: 'Corriger MEL',
      requested_by: 'owner-chat',
      created_at: 100,
      updated_at: 200,
      tests_json: JSON.stringify([{ name: 'smoke', ok: true }]),
      result_json: JSON.stringify({ dev_bridge: { needs_repair: false } }),
    }],
    audits: [{ id: 1, timestamp: 300, action: 'memory.write', details_json: '{"key":"x"}' }],
    lessons: [{ id: 'l1', created_at: 250, goal: 'conversation', lesson: 'Réponse naturelle validée', outcome: 'PASS', score: 1 }],
    backups: [{ id: 'b1', created_at: 150, object_key: 'checkpoint.json', metadata_json: '{}' }],
    deployment: { sha: 'abc123', branch: 'release/test' },
  });

  assert.equal(snapshot.deployment.sha, 'abc123');
  assert.ok(snapshot.events.some((event) => event.category === 'memory'));
  assert.ok(snapshot.events.some((event) => event.category === 'learning'));
  assert.ok(snapshot.events.some((event) => event.category === 'backup'));
  assert.ok(snapshot.events.some((event) => event.category === 'test'));
  const waiting = snapshot.events.find((event) => event.id === 'job:owner-chat-1');
  assert.match(waiting.explanation, /Teacher/);
  assert.match(waiting.explanation, /poursuivre|avancer/);
  assert.doesNotMatch(JSON.stringify(snapshot), /progress_percent|fake_percentage|%/i);
});

test('a terminal job status alone does not establish a correlated receipt or commit', () => {
  const {events}=buildActivitySnapshot({jobs:[
    {id:'bare-completed',status:'COMPLETED'},
    {id:'bare-committed',status:'COMMITTED'},
  ]});
  const completed=events.find(event=>event.id==='job:bare-completed');
  const committed=events.find(event=>event.id==='job:bare-committed');
  assert.match(completed.explanation,/déclaré terminé/i);
  assert.match(committed.explanation,/déclaré/i);
  for(const event of [completed,committed])
    assert.doesNotMatch(event.explanation,/preuve.+corrélée|commit identifié/i);
});

test('retired Council activity is historical even when an old retry was recorded', () => {
  const retry = { last_error: 'historical error', attempts: 2 };
  const snapshot = buildActivitySnapshot({ jobs: [
    { id: 'legacy-council', status: 'COUNCIL_COMPLETE', result_json: {} },
    { id: 'legacy-retry', status: 'COUNCIL_COMPLETE', result_json: { runtime_retry: retry } },
  ] });
  for (const id of ['legacy-council','legacy-retry']) {
    const event = snapshot.events.find(row => row.id === 'job:' + id);
    assert.equal(event.status, 'COUNCIL_COMPLETE');
    assert.match(event.explanation, /historique/);
    assert.match(event.explanation, /aucune reprise automatique/);
    assert.doesNotMatch(event.explanation, /préparation du contrôle Teacher|Nouvelle tentative automatique/);
  }
  assert.deepEqual(snapshot.events.find(row => row.id === 'job:legacy-retry').evidence.runtime_retry, retry);
});
