import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultCapabilityBus } from '../../src/capabilities/default-bus.js';
import { createD1EventBusAdapter } from '../../src/events/d1-event-bus.js';
import { createInMemoryEventBusAdapter, listRequest } from '../../src/events/event-bus.js';
import { sqliteD1 } from '../helpers/sqlite-d1.mjs';

const event = id => ({
  event_id: id,
  topic: 'work.completed',
  source: 'test',
  idempotency_key: `key:${id}`,
  payload: {},
  created_at: 1,
});
const ids = rows => rows.map(row => row.event.event_id);

test('cursor pagination reaches the 501st filtered event after earlier rows change', async t => {
  const db = sqliteD1();
  t.after(() => db.close());
  const bus = createD1EventBusAdapter(db);
  for (let i = 0; i < 502; i++) await bus.publish(event(`e${String(i).padStart(3, '0')}`));
  await bus.publish({ ...event('other'), topic: 'other' });
  const first = await bus.list({ topic: 'work.completed', status: 'PENDING', cursor: '', limit: 500 });
  assert.equal(first.length, 500);
  await db.prepare('DELETE FROM mel_event_bus WHERE event_id=?').bind('e001').run();
  await db.prepare("UPDATE mel_event_bus SET status='ACKED' WHERE event_id=?").bind('e002').run();
  const second = await bus.list({
    topic: 'work.completed', status: 'PENDING', cursor: first.at(-1).event.event_id, limit: 500,
  });
  assert.deepEqual(ids(second), ['e500', 'e501']);
});

test('cursor ordering and continuation agree between memory and D1', async t => {
  const db = sqliteD1();
  t.after(() => db.close());
  const memory = createInMemoryEventBusAdapter();
  const durable = createD1EventBusAdapter(db);
  for (const id of ['z', '\u{10000}', 'a', '\uE000']) {
    await memory.publish(event(id));
    await durable.publish(event(id));
  }
  for (const bus of [memory, durable]) {
    const first = await bus.list({ cursor: '', limit: 2 });
    const second = await bus.list({ cursor: first.at(-1).event.event_id, limit: 2 });
    assert.deepEqual(ids([...first, ...second]), ['a', 'z', '\uE000', '\u{10000}']);
    assert.deepEqual(ids(await bus.list({ limit: 2 })), ['z', '\u{10000}']);
  }
});

test('event.list exposes cursor through CapabilityBus and rejects ambiguous inputs', async t => {
  const db = sqliteD1();
  t.after(() => db.close());
  const bus = createDefaultCapabilityBus({ env: { DB: db, MELITURGOS_USER: 'owner' } });
  const context = { owner: 'owner', permissions: [], requestId: 'event-cursor-test' };
  await bus.execute('event.publish', event('a'), context);
  await bus.execute('event.publish', event('b'), context);
  assert.deepEqual(ids(await bus.execute('event.list', { cursor: 'a', limit: 1 }, context)), ['b']);
  assert.throws(() => listRequest({ cursor: '', offset: 0 }), { code: 'EVENT_LIST_PAGINATION_CONFLICT' });
  assert.throws(() => listRequest({ cursor: null }), { code: 'EVENT_LIST_CURSOR_INVALID' });
  assert.throws(() => listRequest({ cursor: ' a ' }), { code: 'EVENT_LIST_CURSOR_INVALID' });
});

test('a failed D1 cursor read is not reported as an empty page', async t => {
  const db = sqliteD1();
  t.after(() => db.close());
  const bus = createD1EventBusAdapter(db);
  await bus.ready();
  const prepare = db.prepare;
  db.prepare = sql => {
    if (sql.includes('ORDER BY event_id COLLATE BINARY')) {
      return { bind() { return this; }, async all() { return { success: false }; } };
    }
    return prepare(sql);
  };
  await assert.rejects(bus.list({ cursor: '' }), { code: 'EVENT_LIST_UNAVAILABLE', status: 503 });
});
