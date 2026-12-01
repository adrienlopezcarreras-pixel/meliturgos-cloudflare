import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { D1DevJobRepository } from '../src/dev/d1-dev-job-repository.js';

test('D1 mel.work.v1 owner STOP fence prevents a new lease claim', async () => {
  const db = sqliteD1();
  try {
    const repository = new D1DevJobRepository(db);
    const job = await repository.create({ id: 'mel-work-d1-stop-01', requested_by: 'via-test', goal: 'STOP fence' });
    await db.prepare(`INSERT INTO dev_bridge_state(bridge_id,status,metadata_json,updated_at)
      VALUES('mel-autonomy-control','PAUSED','{"paused":true,"source":"owner-ui","reason":"owner-stop"}',?)`)
      .bind(30_000_000).run();
    const lease = await repository.claimMelWork(job.id, {
      agentId: 'via-win-01', idempotencyKey: 'claim:d1-stop:1', now: 30_000_000, leaseMs: 60_000,
    });
    assert.equal(lease, null);
    assert.equal((await repository.get(job.id)).result_json?.mel_work?.lease, undefined);
  } finally {
    db.close();
  }
});
