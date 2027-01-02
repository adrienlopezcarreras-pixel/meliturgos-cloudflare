import assert from 'node:assert/strict';
import test from 'node:test';

import { createNotificationService } from '../../src/notifications/notification-service.js';
import { createD1NotificationService, createD1NotificationStore } from '../../src/notifications/d1-notification-store.js';
import { sqliteD1 } from '../helpers/sqlite-d1.mjs';

const allowAll = async () => true;
const context = { owner: 'adrien', requestId: 'notification-d1-test' };

function service(db, owner, transports = {}) {
  return createNotificationService({
    store: createD1NotificationStore(db, { owner }),
    authorize: allowAll,
    transports,
    clock: (() => {
      let tick = 0;
      return () => `2026-09-25T09:40:${String(tick++).padStart(2, '0')}Z`;
    })(),
  });
}

test('GEN2-41 D1 subscriptions survive service recreation', async () => {
  const db = sqliteD1();
  try {
    const first = service(db, 'adrien');
    await first.subscribe({
      id: 'browser-main',
      channel: 'WEB_PUSH',
      target: {
        endpoint: 'https://push.example.test/durable',
        keys: { auth: 'secret' },
      },
    }, context);

    const second = service(db, 'adrien');
    const rows = await second.listSubscriptions({}, context);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, 'browser-main');
    assert.equal(rows[0].channel, 'WEB_PUSH');
    assert.equal(rows[0].targetHint, 'push.example.test');
    assert.equal(JSON.stringify(rows).includes('secret'), false);
  } finally {
    db.close();
  }
});

test('GEN2-41 D1 notification state is strictly owner-scoped', async () => {
  const db = sqliteD1();
  try {
    const adrien = service(db, 'adrien');
    const other = service(db, 'other-owner');

    await adrien.subscribe({
      id: 'same-id',
      channel: 'COMPANION',
      target: { deviceId: 'adrien-device' },
    }, context);

    await other.subscribe({
      id: 'same-id',
      channel: 'COMPANION',
      target: { deviceId: 'other-device' },
    }, { owner: 'other-owner', requestId: 'other' });

    const adrienRows = await adrien.listSubscriptions({}, context);
    const otherRows = await other.listSubscriptions({}, { owner: 'other-owner' });

    assert.equal(adrienRows.length, 1);
    assert.equal(otherRows.length, 1);
    assert.equal(adrienRows[0].id, 'same-id');
    assert.equal(otherRows[0].id, 'same-id');
    assert.equal(adrienRows[0].targetHint.endsWith('n-device'), true);
    assert.equal(otherRows[0].targetHint.endsWith('r-device'), true);
  } finally {
    db.close();
  }
});

test('GEN2-41 delivery idempotency survives Worker/service restart', async () => {
  const db = sqliteD1();
  let sends = 0;
  try {
    const first = service(db, 'adrien', {
      COMPANION: {
        async send() { sends += 1; },
      },
    });
    await first.subscribe({
      id: 'pc',
      channel: 'COMPANION',
      target: { deviceId: 'windows-pc-1' },
    }, context);

    const input = {
      idempotencyKey: 'event:work:durable:1',
      notification: {
        title: 'Travail terminé',
        body: 'Livraison durable.',
      },
    };

    const delivered = await first.send(input, context);
    assert.equal(delivered.status, 'DELIVERED');
    assert.equal(delivered.duplicate, false);
    assert.equal(sends, 1);

    const restarted = service(db, 'adrien', {
      COMPANION: {
        async send() { sends += 1; },
      },
    });
    const replay = await restarted.send(input, context);

    assert.equal(replay.duplicate, true);
    assert.equal(replay.status, 'DELIVERED');
    assert.equal(sends, 1);
  } finally {
    db.close();
  }
});

test('GEN2-41 owner-scoped idempotency keys do not collide across owners', async () => {
  const db = sqliteD1();
  const sends = [];
  try {
    const adrien = service(db, 'adrien', {
      COMPANION: { async send() { sends.push('adrien'); } },
    });
    const other = service(db, 'other-owner', {
      COMPANION: { async send() { sends.push('other'); } },
    });

    await adrien.subscribe({
      id: 'a',
      channel: 'COMPANION',
      target: { deviceId: 'a-device' },
    }, context);
    await other.subscribe({
      id: 'b',
      channel: 'COMPANION',
      target: { deviceId: 'b-device' },
    }, { owner: 'other-owner' });

    const input = {
      idempotencyKey: 'same-event-key',
      notification: { title: 'Test', body: 'Owner isolation.' },
    };

    const a = await adrien.send(input, context);
    const b = await other.send(input, { owner: 'other-owner' });

    assert.equal(a.duplicate, false);
    assert.equal(b.duplicate, false);
    assert.deepEqual(sends.sort(), ['adrien', 'other']);
  } finally {
    db.close();
  }
});

test('GEN2-41 D1 store exposes durable bounded status and unsubscribe persists', async () => {
  const db = sqliteD1();
  try {
    const store = createD1NotificationStore(db, { owner: 'adrien' });
    const instance = createNotificationService({
      store,
      authorize: allowAll,
      transports: {},
    });

    await instance.subscribe({
      id: 'browser',
      channel: 'WEB_PUSH',
      target: { endpoint: 'https://push.example.test/status', keys: {} },
    }, context);

    const before = await store.status();
    assert.deepEqual(before, {
      owner: 'adrien',
      subscriptions: 1,
      deliveries: 0,
      durable: true,
    });

    await instance.unsubscribe({ id: 'browser' }, context);

    const after = await createD1NotificationStore(db, { owner: 'adrien' }).status();
    assert.equal(after.subscriptions, 0);
    assert.equal(after.deliveries, 0);
    assert.equal(after.durable, true);
  } finally {
    db.close();
  }
});


test('GEN2-41 D1 service factory fails closed on owner-context mismatch', async () => {
  const db = sqliteD1();
  try {
    const instance = createD1NotificationService({
      db,
      owner: 'adrien',
      authorize: async () => true,
    });

    await assert.rejects(
      instance.listSubscriptions({}, { owner: 'other-owner', requestId: 'wrong-owner' }),
      error => error?.code === 'NOTIFICATION_PERMISSION_DENIED' && error?.status === 403,
    );

    const allowed = await instance.listSubscriptions({}, { owner: 'adrien', requestId: 'right-owner' });
    assert.deepEqual(allowed, []);
  } finally {
    db.close();
  }
});

test('E04 expired preparation is reclaimed once and fences its old worker', async () => {
  const db = sqliteD1();
  try {
    let at = Date.parse('2027-01-02T10:00:00Z');
    let releaseRead;
    let readStarted;
    const reading = new Promise(resolve => { readStarted = resolve; });
    const gate = new Promise(resolve => { releaseRead = resolve; });
    let sends = 0;
    const firstStore = createD1NotificationStore(db, { owner: 'adrien' });
    const list = firstStore.listSubscriptions.bind(firstStore);
    firstStore.listSubscriptions = async () => { readStarted(); await gate; return list(); };
    const options = { authorize: allowAll, clock: () => new Date(at).toISOString(),
      transports: { COMPANION: { async send() { sends++; } } } };
    const first = createNotificationService({ ...options, store: firstStore });
    const second = createNotificationService({ ...options, store: createD1NotificationStore(db, { owner: 'adrien' }) });
    await second.subscribe({ id: 'pc', channel: 'COMPANION', target: { deviceId: 'pc' } }, context);
    const input = { idempotencyKey: 'event:resume', notification: { title: 'Test', body: 'Reprise.' } };
    const old = first.send(input, context);
    await reading;
    const preparing = await second.send(input, context);
    assert.equal(preparing.status, 'PREPARING');
    assert.equal('preparationToken' in preparing, false);
    assert.equal('requestDigest' in preparing, false);
    await assert.rejects(second.send({ ...input, notification: { title: 'Other', body: 'Reprise.' } }, context),
      { code: 'NOTIFICATION_IDEMPOTENCY_CONFLICT' });
    at += 60_001;
    const [recovered, competing] = await Promise.all([second.send(input, context), second.send(input, context)]);
    assert.equal([recovered, competing].filter(row => !row.duplicate).length, 1);
    releaseRead();
    assert.equal((await old).duplicate, true);
    assert.equal(sends, 1);
    assert.equal((await createD1NotificationStore(db, { owner: 'adrien' }).getDelivery(input.idempotencyKey)).status, 'DELIVERED');
  } finally {
    db.close();
  }
});

test('E04 an uncertain started delivery is never resent after the preparation lease', async () => {
  const db = sqliteD1();
  try {
    let at = Date.parse('2027-01-02T10:00:00Z');
    let releaseSend;
    let sendStarted;
    const sending = new Promise(resolve => { sendStarted = resolve; });
    const gate = new Promise(resolve => { releaseSend = resolve; });
    let sends = 0;
    const options = { authorize: allowAll, clock: () => new Date(at).toISOString(),
      transports: { COMPANION: { async send() { sends++; sendStarted(); await gate; } } } };
    const first = createNotificationService({ ...options, store: createD1NotificationStore(db, { owner: 'adrien' }) });
    const restarted = createNotificationService({ ...options, store: createD1NotificationStore(db, { owner: 'adrien' }) });
    await first.subscribe({ id: 'pc', channel: 'COMPANION', target: { deviceId: 'pc' } }, context);
    const input = { idempotencyKey: 'event:uncertain', notification: { title: 'Test', body: 'Livraison.' } };
    const pending = first.send(input, context);
    await sending;
    at += 120_000;
    const result = await restarted.send(input, context);
    assert.equal(result.status, 'IN_PROGRESS');
    assert.equal(result.duplicate, true);
    assert.equal(sends, 1);
    releaseSend();
    assert.equal((await pending).status, 'DELIVERED');
    const store = createD1NotificationStore(db, { owner: 'adrien' });
    await store.claimDelivery('event:legacy', {
      idempotencyKey: 'event:legacy', status: 'IN_PROGRESS', startedAt: '2020-01-01T00:00:00Z',
    });
    const legacy = await restarted.send({ ...input, idempotencyKey: 'event:legacy' }, context);
    assert.equal(legacy.status, 'IN_PROGRESS');
    assert.equal(legacy.duplicate, true);
    assert.equal(sends, 1);
  } finally {
    db.close();
  }
});

test('E04 a transient setup or pre-send read failure can be retried', async () => {
  const db = sqliteD1();
  try {
    let at = Date.parse('2027-01-02T10:00:00Z');
    let sends = 0;
    const prepare = db.prepare.bind(db);
    let setupFailed = false;
    db.prepare = sql => {
      if (!setupFailed) { setupFailed = true; throw Error('temporary setup failure'); }
      return prepare(sql);
    };
    const store = createD1NotificationStore(db, { owner: 'adrien' });
    const instance = createNotificationService({ store, authorize: allowAll,
      clock: () => new Date(at).toISOString(),
      transports: { COMPANION: { async send() { sends++; } } } });
    await assert.rejects(instance.listSubscriptions({}, context), /temporary setup failure/);
    await instance.subscribe({ id: 'pc', channel: 'COMPANION', target: { deviceId: 'pc' } }, context);
    const list = store.listSubscriptions.bind(store);
    let readFailed = false;
    store.listSubscriptions = async () => {
      if (!readFailed) { readFailed = true; throw Error('temporary read failure'); }
      return list();
    };
    const input = { idempotencyKey: 'event:read-failure', notification: { title: 'Test', body: 'Réessai.' } };
    await assert.rejects(instance.send(input, context), /temporary read failure/);
    at += 60_001;
    assert.equal((await instance.send(input, context)).status, 'DELIVERED');
    assert.equal(sends, 1);
  } finally {
    db.close();
  }
});

test('E04 an unsuccessful D1 read is not reported as an empty successful delivery', async () => {
  const db = sqliteD1();
  try {
    let at = Date.parse('2027-01-02T10:00:00Z');
    let sends = 0;
    const store = createD1NotificationStore(db, { owner: 'adrien' });
    const instance = createNotificationService({ store, authorize: allowAll,
      clock: () => new Date(at).toISOString(),
      transports: { COMPANION: { async send() { sends++; } } } });
    await instance.subscribe({ id: 'pc', channel: 'COMPANION', target: { deviceId: 'pc' } }, context);
    const prepare = db.prepare.bind(db);
    let broken = true;
    db.prepare = sql => {
      if (broken && sql.includes('SELECT id,channel,target_json')) {
        return { bind() { return { async all() { return { success: false }; } }; } };
      }
      return prepare(sql);
    };
    const input = { idempotencyKey: 'event:unavailable', notification: { title: 'Test', body: 'Réessai.' } };
    await assert.rejects(instance.send(input, context), { code: 'NOTIFICATION_DB_UNAVAILABLE' });
    assert.equal(sends, 0);
    broken = false;
    at += 60_001;
    assert.equal((await instance.send(input, context)).status, 'DELIVERED');
    assert.equal(sends, 1);
  } finally {
    db.close();
  }
});
