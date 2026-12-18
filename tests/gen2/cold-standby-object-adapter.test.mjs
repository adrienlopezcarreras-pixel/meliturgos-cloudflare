import test from 'node:test';
import assert from 'node:assert/strict';

import { createColdObjectStoreAdapter } from '../../src/resilience/cold-standby-object-adapter.js';

function memoryStore() {
  const data = new Map();
  return {
    data,
    async put(key, value, options) {
      const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
      data.set(key, { bytes: new Uint8Array(bytes), options });
    },
    async get(key) {
      const row = data.get(key);
      if (!row) return null;
      return { async arrayBuffer() { return row.bytes.buffer.slice(row.bytes.byteOffset, row.bytes.byteOffset + row.bytes.byteLength); } };
    },
  };
}

function plan(overrides = {}) {
  return {
    standby_id: 'standby-a',
    destination_id: 'external-cold',
    manifest_sha256: 'a'.repeat(64),
    activation_allowed: false,
    ...overrides,
  };
}

test('MEL-RES-04 copies opaque encrypted bytes and verifies readback without production mutation', async () => {
  const store = memoryStore();
  const adapter = createColdObjectStoreAdapter({ store, prefix: 'archive' });
  const payload = new TextEncoder().encode('encrypted-envelope-'.repeat(4));

  const result = await adapter.prepare(plan(), { encrypted_bundle: payload });

  assert.equal(result.ok, true);
  assert.equal(result.encrypted, true);
  assert.equal(result.readback_verified, true);
  assert.equal(result.production_mutation, false);
  assert.equal(result.activation_performed, false);
  assert.match(result.object_key, /^archive\/cold-standby\/external-cold\/standby-a\//);
  assert.equal(store.data.size, 1);
});

test('MEL-RES-04 prepare refuses missing or tiny encrypted material', async () => {
  const adapter = createColdObjectStoreAdapter({ store: memoryStore() });
  await assert.rejects(() => adapter.prepare(plan(), {}), { code: 'COLD_STANDBY_ENCRYPTED_BUNDLE_REQUIRED' });
  await assert.rejects(() => adapter.prepare(plan(), { encrypted_bundle: 'tiny' }), { code: 'COLD_STANDBY_ENCRYPTED_BUNDLE_TOO_SMALL' });
});

test('MEL-RES-04 prepare refuses any activation-enabled plan', async () => {
  const adapter = createColdObjectStoreAdapter({ store: memoryStore() });
  await assert.rejects(
    () => adapter.prepare(plan({ activation_allowed: true }), { encrypted_bundle: 'x'.repeat(64) }),
    { code: 'COLD_STANDBY_PREPARE_MUST_NOT_ACTIVATE' },
  );
});

test('MEL-RES-04 activation only materializes verified restore bytes and never switches traffic', async () => {
  const store = memoryStore();
  const adapter = createColdObjectStoreAdapter({ store });
  const payload = new TextEncoder().encode('encrypted-envelope-'.repeat(4));
  const prepared = await adapter.prepare(plan(), { encrypted_bundle: payload });

  const activated = await adapter.activate(
    plan({ activation_allowed: true }),
    { expected_content_sha256: prepared.content_sha256 },
  );

  assert.equal(activated.restore_material_ready, true);
  assert.equal(activated.production_mutation, false);
  assert.equal(activated.traffic_switched, false);
  assert.equal(activated.activation_performed, false);
  assert.equal(activated.content_sha256, prepared.content_sha256);
});

test('MEL-RES-04 activation fails closed on integrity mismatch', async () => {
  const store = memoryStore();
  const adapter = createColdObjectStoreAdapter({ store });
  await adapter.prepare(plan(), { encrypted_bundle: 'encrypted-envelope-'.repeat(4) });

  await assert.rejects(
    () => adapter.activate(plan({ activation_allowed: true }), { expected_content_sha256: 'b'.repeat(64) }),
    { code: 'COLD_STANDBY_OBJECT_INTEGRITY_MISMATCH' },
  );
});

test('readiness requires a pinned content digest and never records a traffic switch', async()=>{
  const {createColdStandbyController}=await import('../../src/resilience/cold-standby.js');
  const store=memoryStore(),adapter=createColdObjectStoreAdapter({store}),logs=[];
  const controller=createColdStandbyController({adapter,authorize:async()=>true,audit:async row=>logs.push(row)});
  const request={
    standby_id:'standby-a',
    destination:{id:'cold',authorized:true,encrypted:true},
    recovery:{bundle_id:'bundle-a',source_commit:'abc123',manifest_sha256:'a'.repeat(64),verified:true},
    readiness:{snapshot_present:true,config_present:true,identity_present:true,restore_tested:true,integrity_verified:true,checked_at:'2026-12-01T00:00:00Z'},
    activation:{requested:true,mode:'MANUAL',approval:{approved:true,action:'ACTIVATE_COLD_STANDBY',standby_id:'standby-a',manifest_sha256:'a'.repeat(64)}},
  };
  const prepared=await controller.prepare(request,{encrypted_bundle:crypto.getRandomValues(new Uint8Array(64))});
  await assert.rejects(controller.activate(request),{code:'COLD_STANDBY_CONTENT_HASH_REQUIRED'});
  const context={expected_content_sha256:prepared.adapter_result.content_sha256};
  const restore=await controller.activate(request,context);
  assert.equal(restore.ok,true);
  assert.equal(restore.activation_performed,false);
  assert.equal(restore.status,'RESTORE_MATERIAL_READY');
  assert.equal(restore.adapter_result.traffic_switched,false);
  store.data.get(prepared.adapter_result.object_key).bytes[0]^=1;
  await assert.rejects(controller.activate(request,context),{code:'COLD_STANDBY_OBJECT_INTEGRITY_MISMATCH'});
  assert.deepEqual(logs.map(r=>r.status),['PREPARED','ACTIVATION_UNCONFIRMED','RESTORE_MATERIAL_READY','ACTIVATION_UNCONFIRMED']);
});
