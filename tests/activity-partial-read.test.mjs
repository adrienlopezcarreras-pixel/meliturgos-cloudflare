import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/ui-entry.js';
import { migrate } from '../src/persistence/migrations.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';

const auth = { authorization: 'Basic ' + Buffer.from('owner:fixture-password').toString('base64') };

async function setup(t, failedSource = null, failure = 'throw') {
  const db = sqliteD1();
  t.after(() => db.close());
  await migrate(db);
  await db.prepare('INSERT INTO backup_objects (id, object_key, metadata_json, created_at) VALUES (?, ?, ?, ?)')
    .bind('backup-1', 'snapshot', '{}', 100).run();
  const prepare = db.prepare.bind(db);
  db.prepare = sql => {
    if (failedSource && sql.startsWith(`SELECT * FROM ${failedSource} `)) {
      return { bind() { return this; }, async all() {
        if (failure === 'throw') throw new Error('injected read failure');
        return failure === 'malformed' ? {} : { success: false, results: [] };
      } };
    }
    return prepare(sql);
  };
  const env = { DB: db, MELITURGOS_USER: 'owner', MELITURGOS_PASSWORD: 'fixture-password' };
  const response = await worker.fetch(new Request('https://mel.example/api/mel/activity', { headers: auth }), env, { waitUntil() {} });
  return { response, body: await response.json() };
}

test('activity distinguishes a successfully read empty journal', async t => {
  const { response, body } = await setup(t);
  assert.equal(response.status, 200);
  assert.equal(body.partial, false);
  assert.equal(body.sources.audit_logs, 'ok');
  assert.deepEqual(body.events.filter(event => event.id.startsWith('audit:')), []);
});

for (const failure of ['throw', 'failed-result', 'malformed']) {
  test(`activity exposes an audit read failure (${failure}) instead of an empty journal`, async t => {
    const { response, body } = await setup(t, 'audit_logs', failure);
    assert.equal(response.status, 503);
    assert.equal(body.ok, false);
    assert.equal(body.partial, true);
    assert.equal(body.error, 'ACTIVITY_PARTIAL');
    assert.equal(body.sources.audit_logs, 'unavailable');
    assert.equal(body.sources.dev_jobs, 'ok');
    assert.equal(body.counts.audits, null);
    assert.equal(body.counts.events, null);
    assert.ok(Array.isArray(body.events));
    assert.ok(body.events.some(event => event.id === 'backup:backup-1'));
    assert.doesNotMatch(JSON.stringify(body), /injected read failure/);
  });
}

for (const [source, count] of [['dev_jobs', 'jobs'], ['mentor_lessons', 'lessons'], ['backup_objects', 'backups']]) {
  test(`activity exposes ${source} as unavailable`, async t => {
    const { response, body } = await setup(t, source);
    assert.equal(response.status, 503);
    assert.equal(body.sources[source], 'unavailable');
    assert.equal(body.counts[count], null);
    assert.equal(body.sources.audit_logs, 'ok');
  });
}
