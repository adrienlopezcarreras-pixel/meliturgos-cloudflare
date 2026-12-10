import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import {
  readHistoricalFenceRegistry,
  recordHistoricalFenceRegistry,
  historicalFenceClaimGuard, inspectHistoricalFenceAnchor, historicalFenceBootstrapObjectId, provisionHistoricalFenceAnchor
} from '../src/devices/companion-historical-fence-registry.js';

// This fixture uses the exact registry source inside local workerd, not a
// storage mock. It has no production bindings, credentials or network calls.
test('local workerd SQLite registry survives a restored local D1 command', {timeout: 60000}, async t => {
  const source = await readFile(new URL('../src/devices/companion-historical-fence-registry.js', import.meta.url), 'utf8');
  const mf = new Miniflare({...convertV4MiniflareOptions({
    name: 'companion-historical-fence-fixture',
    modules: true,
    script: source + '\nexport default { fetch() { return new Response(null, {status: 404}); } };',
    compatibilityDate: '2026-09-04',
    cf: false,
    durableObjects: {
      FIXTURE_REGISTRY: {className: 'CompanionHistoricalFenceRegistry', useSQLite: true}
    },
    d1Databases: {FIXTURE_DB: 'companion-fence-local-fixture'}
  })});
  t.after(() => mf.dispose());
  const ns = await mf.getDurableObjectNamespace('FIXTURE_REGISTRY');
  const db = await mf.getD1Database('FIXTURE_DB');
  const epoch = 'a'.repeat(32);
  const command_id = '00000000-0000-0000-0000-0000000000ab';
  const record = {
    command_id, device_id:'fixture-device', owner_id:'fixture-owner',
    plan_sha256:'b'.repeat(64), archive_sha256:'c'.repeat(64),
    archive_length:2566, finished_at:Date.now()-10000
  };
  const env = {
    COMPANION_HISTORICAL_FENCE_REQUIRED:'true',
    COMPANION_HISTORICAL_FENCE_EPOCH:epoch,
    COMPANION_HISTORICAL_FENCE_REGISTRY:ns
  };
  const call = (path, body) => ns.get(ns.idFromName('historical-command-fences-v1')).fetch(
    'https://historical-fence.internal/'+path,
    {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body)}
  );
  assert.equal((await mf.dispatchFetch('http://localhost/provision', {method:'POST'})).status,404);
  assert.equal((await historicalFenceClaimGuard(env,command_id)).ok,false);
  assert.equal((await recordHistoricalFenceRegistry(ns,epoch,record)).ok,false);
  const objectId=historicalFenceBootstrapObjectId(ns);
  assert.match(objectId,/^[a-f0-9]{64}$/);
  assert.equal((await inspectHistoricalFenceAnchor(ns,epoch)).ok,false);
  assert.equal((await provisionHistoricalFenceAnchor(ns,epoch,objectId==='0'.repeat(64)?'1'.repeat(64):'0'.repeat(64))).ok,false);
  assert.equal((await inspectHistoricalFenceAnchor(ns,epoch)).ok,false);
  assert.deepEqual(await provisionHistoricalFenceAnchor(ns,epoch,objectId),{ok:true,anchor_present:true});
  assert.deepEqual(await inspectHistoricalFenceAnchor(ns,epoch),{ok:true,anchor_present:true});
  assert.deepEqual(await historicalFenceClaimGuard(env,command_id),{ok:true,configured:true});

  await db.prepare('CREATE TABLE commands (id TEXT PRIMARY KEY, status TEXT NOT NULL)').run();
  await db.prepare('INSERT INTO commands VALUES (?,?)').bind(command_id,'PENDING').run();
  const snapshot = await db.prepare('SELECT * FROM commands WHERE id=?').bind(command_id).first();
  await db.prepare('UPDATE commands SET status=? WHERE id=?').bind('FAILED',command_id).run();
  const saved = await recordHistoricalFenceRegistry(ns,epoch,record);
  assert.equal(saved.ok,true);
  assert.equal(saved.denied,true);
  assert.deepEqual(await recordHistoricalFenceRegistry(ns,epoch,record),saved);
  assert.equal((await recordHistoricalFenceRegistry(ns,epoch,{...record,archive_length:1})).code,'HISTORICAL_REGISTRY_CONFLICT');

  // Restore only the primary database, leaving the independent object intact.
  await db.batch([
    db.prepare('DELETE FROM commands'),
    db.prepare('INSERT INTO commands VALUES (?,?)').bind(snapshot.id,snapshot.status)
  ]);
  assert.equal((await db.prepare('SELECT status FROM commands WHERE id=?').bind(command_id).first()).status,'PENDING');
  assert.deepEqual(await readHistoricalFenceRegistry(ns,epoch,command_id),saved);
  for (const id of [command_id,command_id.toUpperCase()]) {
    assert.deepEqual(await historicalFenceClaimGuard(env,id),{ok:false,code:'HISTORICAL_COMMAND_NEVER_REPLAY'});
  }
  assert.equal((await historicalFenceClaimGuard({...env,COMPANION_HISTORICAL_FENCE_EPOCH:'d'.repeat(32)},command_id)).ok,false);
  assert.equal((await historicalFenceClaimGuard({...env,COMPANION_HISTORICAL_FENCE_REGISTRY:undefined},command_id)).ok,false);
  assert.equal((await call('delete',{epoch,command_id})).status,404);
  assert.equal((await call('provision',{epoch:'e'.repeat(32),decision:'INITIALIZE_NEW_EMPTY_REGISTRY'})).status,409);
});
