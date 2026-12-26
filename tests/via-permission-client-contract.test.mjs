import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { maybeHandlePermissionBroker } from '../src/security/permission-broker.js';

// Request/receipt contract of VIA 6.0.13 Permission Center (private reviewed
// native source e7e65a267c0d58c9b81f6d533f05931f07c4f20af2b694e1708bc0044d83d310).
// Real Broker handler + disposable SQL. Never call production, run a command,
// bind a real device, or claim a native UI or physical permission qualification.
const owner = 'via-fixture-owner';
const device = 'DESKTOP-VIA-TEST-01';
const key = 'via-fixture-grant-request-0001';
const grantBody = { scope: 'companion:powershell', resource: device, device_id: device, until_revoked: true };
const auth = 'Basic ' + Buffer.from('via-fixture-user:only-a-test').toString('base64');

async function fixture(t) {
  const DB = sqliteD1();
  t.after(() => DB.close());
  await DB.prepare('CREATE TABLE computer_devices(id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, halted INTEGER NOT NULL)').run();
  await DB.prepare('INSERT INTO computer_devices VALUES(?,?,?)').bind(device, 'fixture-not-a-credential', 0).run();
  const env = { DB, MELITURGOS_USER: 'via-fixture-user', MELITURGOS_PASSWORD: 'only-a-test', MEL_PERMISSION_OWNER_ID: owner };
  async function call(path, method = 'GET', body = null, headers = {}) {
    const response = await maybeHandlePermissionBroker(new Request('https://via-fixture.invalid/api/permissions/v1' + path, {
      method,
      headers: { authorization: auth, 'x-mel-expected-permission-owner': encodeURIComponent(owner),
        ...(body !== null ? { 'content-type': 'application/json' } : {}), ...headers },
      ...(body !== null ? { body: JSON.stringify(body) } : {}),
    }), env);
    assert.ok(response instanceof Response);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return { status: response.status, data: await response.json() };
  }
  return { call, DB, env };
}

test('VIA native inventory, explicit binding and permanent-grant receipt lifecycle', async t => {
  const { call } = await fixture(t);
  const identity = await call('/health', 'GET');
  assert.equal(identity.status, 200);
  assert.deepEqual(identity.data, { ok: true, schema: 'mel.permission-broker/v1', storage: 'D1', owner });
  assert.deepEqual((await call('/grants')).data, { ok: true, schema: 'mel.permission-broker.grants/v1', grants: [] });
  assert.deepEqual((await call('/audit')).data, { ok: true, events: [] });
  assert.deepEqual((await call('/devices')).data, { ok: true, can_enroll: true, devices: [] });

  const bound = await call('/devices', 'POST', { device_id: device, confirm: true });
  assert.equal(bound.status, 201);
  assert.deepEqual(bound.data, { ok: true, device_id: device });
  const active = (await call('/devices')).data.devices;
  assert.equal(active.length, 1);
  assert.equal(active[0].device_id, device);
  assert.equal(active[0].status, 'ACTIVE');
  assert.equal(active[0].revoked_at, null);
  assert.equal(Object.hasOwn(active[0], 'token_hash'), false);

  const created = await call('/grants', 'POST', grantBody, { 'idempotency-key': key });
  assert.equal(created.status, 201);
  assert.equal(created.data.ok, true);
  assert.equal(created.data.replayed, false);
  const g = created.data.grant;
  assert.match(g.id, /^[A-Za-z0-9-]{36}$/);
  assert.equal(g.owner, owner);
  assert.equal(g.scope, grantBody.scope);
  assert.equal(g.resource, device);
  assert.equal(g.device_id, device);
  assert.equal(g.status, 'ACTIVE');
  assert.equal(g.until_revoked, true);
  assert.equal(g.expires_at, Number.MAX_SAFE_INTEGER);
  assert.ok(Number.isSafeInteger(g.created_at));
  const query = '?grant_id=' + encodeURIComponent(g.id);
  const list = await call('/grants' + query);
  assert.equal(list.status, 200);
  assert.equal(list.data.schema, 'mel.permission-broker.grants/v1');
  assert.deepEqual(list.data.grants, [g]);
  const audit = (await call('/audit' + query)).data.events;
  assert.equal(audit.length, 1);
  assert.equal(audit[0].grant_id, g.id);
  assert.equal(audit[0].action, 'GRANT_CREATED');
  assert.equal(audit[0].at, g.created_at);
  assert.equal(audit[0].actor, g.issued_by);
  assert.equal(audit[0].details.scope, g.scope);
  assert.equal(audit[0].details.resource, g.resource);
  assert.equal(audit[0].details.device_id, g.device_id);
  assert.equal(audit[0].details.expires_at, g.expires_at);
  assert.equal(audit[0].details.until_revoked, true);

  const replay = await call('/grants', 'POST', grantBody, { 'idempotency-key': key });
  assert.equal(replay.status, 200);
  assert.equal(replay.data.replayed, true);
  assert.deepEqual(replay.data.grant, g);
  assert.equal((await call('/audit' + query)).data.events.length, 1);

  const revoked = await call('/grants/' + encodeURIComponent(g.id) + '/revoke', 'POST', {});
  assert.equal(revoked.status, 200);
  assert.equal(revoked.data.grant.status, 'REVOKED');
  assert.equal(revoked.data.grant.id, g.id);
  assert.ok(Number.isSafeInteger(revoked.data.grant.revoked_at));
  assert.deepEqual((await call('/grants' + query)).data.grants, [revoked.data.grant]);
  const revokedAudit = (await call('/audit' + query)).data.events;
  assert.equal(revokedAudit.filter(e => e.action === 'GRANT_REVOKED' && e.at === revoked.data.grant.revoked_at).length, 1);
  assert.equal((await call('/grants/' + encodeURIComponent(g.id) + '/revoke', 'POST', {})).status, 200);
  assert.equal((await call('/audit' + query)).data.events.filter(e => e.action === 'GRANT_REVOKED').length, 1);

  const detached = await call('/devices/' + encodeURIComponent(device) + '/revoke', 'POST', {});
  assert.equal(detached.status, 200);
  assert.deepEqual(detached.data, { ok: true, device_id: device, revoked: true });
  const devices = (await call('/devices')).data.devices;
  assert.equal(devices.length, 1);
  assert.equal(devices[0].device_id, device);
  assert.equal(devices[0].status, 'REVOKED');
  assert.ok(Number.isSafeInteger(devices[0].revoked_at));
});

test('VIA expected-owner guard is enforced before privileged reads and writes', async t => {
  const { call } = await fixture(t);
  const wrong = { 'x-mel-expected-permission-owner': 'other-owner' };
  for (const [path, method, body] of [
    ['/grants', 'GET', null], ['/audit', 'GET', null], ['/devices', 'GET', null],
    ['/devices', 'POST', { device_id: device, confirm: true }],
    ['/grants', 'POST', grantBody],
  ]) {
    const r = await call(path, method, body, { ...wrong, 'idempotency-key': key });
    assert.equal(r.status, 409);
    assert.equal(r.data.code, 'PERMISSION_OWNER_CHANGED');
  }
  assert.deepEqual((await call('/grants')).data.grants, []);
  assert.deepEqual((await call('/devices')).data.devices, []);
  assert.deepEqual((await call('/audit')).data.events, []);
});

test('VIA cannot bind without confirmation or obtain a wildcard PowerShell grant', async t => {
  const { call } = await fixture(t);
  assert.equal((await call('/devices', 'POST', { device_id: device })).status, 400);
  const wildcard = await call('/grants', 'POST', { ...grantBody, resource: '*' }, { 'idempotency-key': key });
  assert.equal(wildcard.status, 400);
  assert.equal(wildcard.data.code, 'POWERSHELL_GRANT_REQUIRES_EXACT_DEVICE');
  const absentKey = await call('/grants', 'POST', grantBody);
  assert.equal(absentKey.status, 400);
  assert.equal(absentKey.data.code, 'IDEMPOTENCY_KEY_REQUIRED');
  assert.deepEqual((await call('/grants')).data.grants, []);
  assert.deepEqual((await call('/audit')).data.events, []);
});

test('VIA retries cannot change the approved request under the same idempotency key', async t => {
  const { call } = await fixture(t);
  const created = await call('/grants', 'POST', grantBody, { 'idempotency-key': key });
  assert.equal(created.status, 201);
  const conflict = await call('/grants', 'POST', { scope: grantBody.scope, resource: device, device_id: device, ttl_seconds: 3600 }, { 'idempotency-key': key });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.data.code, 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_REQUEST');
  assert.deepEqual((await call('/grants')).data.grants, [created.data.grant]);
  assert.equal((await call('/audit')).data.events.length, 1);
});

test('VIA refuses unauthenticated and cross-site rights changes', async t => {
  const { call } = await fixture(t);
  assert.equal((await call('/health', 'GET', null, { authorization: '' })).status, 401);
  assert.equal((await call('/grants', 'POST', grantBody, { authorization: '', 'idempotency-key': key })).status, 401);
  const cross = await call('/devices', 'POST', { device_id: device, confirm: true }, { origin: 'https://other.invalid' });
  assert.equal(cross.status, 403);
  assert.equal(cross.data.code, 'CROSS_SITE_MUTATION_FORBIDDEN');
  assert.deepEqual((await call('/grants')).data.grants, []);
  assert.deepEqual((await call('/devices')).data.devices, []);
  assert.deepEqual((await call('/audit')).data.events, []);
});

test('VIA can revoke an exact device with a URI-escaped colon, without admitting other escapes', async t => {
  const { call, DB } = await fixture(t);
  const target = 'fixture:pc';
  const other = 'fixture:other';
  for (const id of [target, other]) {
    await DB.prepare('INSERT INTO computer_devices VALUES(?,?,?)').bind(id, 'test-hash', 0).run();
    assert.equal((await call('/devices', 'POST', { device_id: id, confirm: true })).status, 201);
  }
  for (const bad of ['fixture%253Apc', 'fixture%2Fpc', 'fixture%20pc', 'fixture%00pc']) {
    assert.equal((await call('/devices/' + bad + '/revoke', 'POST', {})).status, 404);
  }
  assert.ok((await call('/devices')).data.devices.every(row => row.status === 'ACTIVE'));
  const path = '/devices/' + encodeURIComponent(target) + '/revoke';
  assert.equal((await call(path, 'POST', {}, { 'x-mel-expected-permission-owner': 'other' })).status, 409);
  assert.deepEqual(await call(path, 'POST', {}), { status: 200, data: { ok: true, device_id: target, revoked: true } });
  assert.equal((await call('/devices/fixture%3apc/revoke', 'POST', {})).status, 200);
  assert.equal((await call('/devices/fixture:pc/revoke', 'POST', {})).status, 200);
  const rows = (await call('/devices')).data.devices;
  assert.equal(rows.find(row => row.device_id === target).status, 'REVOKED');
  assert.equal(rows.find(row => row.device_id === other).status, 'ACTIVE');
  assert.equal((await call('/audit')).data.events.filter(e => e.action === 'DEVICE_UNBOUND').length, 1);
});
