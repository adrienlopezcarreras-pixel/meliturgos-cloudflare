import test from 'node:test';
import assert from 'node:assert/strict';

import { SkillRegistry } from '../../src/evolution/skill-registry.js';
import {
  D1SkillRegistryStore,
  restoreD1SkillRegistry,
} from '../../src/evolution/d1-skill-registry-store.js';

import { sqliteD1 } from '../helpers/sqlite-d1.mjs';

function verified(registry, version, capability = 'memory.search') {
  registry.register({
    skillId: 'skill.memory',
    name: 'Memory Search',
    version,
    capabilities: [capability],
    state: 'verified',
    evidence: [{ id: `proof-${version}`, status: 'pass' }],
    metadata: { source: 'test' },
  });
}

test('D1 Skill Registry survives runtime recreation with active version and rollback history', async t => {
  const db = sqliteD1();
  t.after(()=>db.close());
  const store = new D1SkillRegistryStore(db);
  const registry = new SkillRegistry({ store });

  verified(registry, '1.0.0');
  verified(registry, '1.1.0');
  registry.activate('skill.memory', '1.0.0');
  registry.activate('skill.memory', '1.1.0');
  await registry.persist();

  const restored = await restoreD1SkillRegistry(db);
  assert.equal(restored.resolve('skill.memory').version, '1.1.0');
  assert.deepEqual(restored.history('skill.memory').map(row => row.version), ['1.0.0', '1.1.0']);

  const rollback = restored.rollback('skill.memory');
  assert.equal(rollback.active, '1.0.0');
  assert.equal(restored.resolve('skill.memory').version, '1.0.0');
});

test('D1 Skill Registry checksum detects tampering instead of importing corrupt state', async t => {
  const db = sqliteD1();
  t.after(()=>db.close());
  const store = new D1SkillRegistryStore(db);
  const registry = new SkillRegistry({ store });

  verified(registry, '1.0.0');
  registry.activate('skill.memory', '1.0.0');
  await registry.persist();

  await db.prepare("UPDATE mel_skill_registry_snapshots SET snapshot_json=replace(snapshot_json,'Memory Search','Tampered Search') WHERE registry_key='system'").run();

  const restartedStore = new D1SkillRegistryStore(db);
  await assert.rejects(
    () => restartedStore.load(),
    /SKILL_REGISTRY_STORE_CHECKSUM_MISMATCH/,
  );
});

test('D1 Skill Registry keys isolate independent registries', async t => {
  const db = sqliteD1();
  t.after(()=>db.close());

  const storeA = new D1SkillRegistryStore(db, { registryKey: 'owner-a' });
  const a = new SkillRegistry({ store: storeA });
  verified(a, '1.0.0', 'memory.search');
  a.activate('skill.memory', '1.0.0');
  await a.persist();

  const storeB = new D1SkillRegistryStore(db, { registryKey: 'owner-b' });
  const b = new SkillRegistry({ store: storeB });
  b.register({
    skillId: 'skill.code',
    name: 'Code Read',
    version: '2.0.0',
    capabilities: ['code.read'],
    state: 'verified',
    evidence: [{ id: 'proof-code', status: 'verified' }],
    metadata: {},
  });
  b.activate('skill.code', '2.0.0');
  await b.persist();

  const restoredA = await SkillRegistry.restore(new D1SkillRegistryStore(db, { registryKey: 'owner-a' }));
  const restoredB = await SkillRegistry.restore(new D1SkillRegistryStore(db, { registryKey: 'owner-b' }));

  assert.equal(restoredA.resolve('skill.memory').version, '1.0.0');
  assert.equal(restoredB.resolve('skill.code').version, '2.0.0');
  assert.throws(() => restoredA.resolve('skill.code'), /SKILL_REGISTRY_NO_ACTIVE_VERSION/);
});

test('D1 Skill Registry refuses schema drift and invalid snapshots', async t => {
  const db = sqliteD1();
  t.after(()=>db.close());
  const store = new D1SkillRegistryStore(db);

  await assert.rejects(
    () => store.save({ schema: 'wrong', entries: [] }),
    /SKILL_REGISTRY_SNAPSHOT_INVALID/,
  );

  await store.ready();
  await db.prepare('INSERT INTO mel_skill_registry_snapshots VALUES(?,?,?,?,?)').bind('system','wrong-schema','{}','irrelevant',Date.now()).run();

  await assert.rejects(
    () => new D1SkillRegistryStore(db).load(),
    /SKILL_REGISTRY_STORE_SCHEMA_MISMATCH/,
  );
});

test('two actual SQLite writers cannot overwrite each other after restoring the same revision',async t=>{
  const db=sqliteD1();t.after(()=>db.close());
  const seed=await restoreD1SkillRegistry(db);verified(seed,'1');await seed.persist();
  const a=await restoreD1SkillRegistry(db),b=await restoreD1SkillRegistry(db);
  verified(a,'2');verified(b,'3');
  const results=await Promise.allSettled([a.persist(),b.persist()]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.match(results.find(x=>x.status==='rejected').reason.message,/SKILL_REGISTRY_STORE_CONFLICT_RESTORE_REQUIRED/);
  const fresh=await restoreD1SkillRegistry(db);
  assert.equal(fresh.history('skill.memory').length,2);
  assert.ok(['2','3'].includes(fresh.history('skill.memory')[1].version));
  const loser=results[0].status==='rejected'?a:b;
  await assert.rejects(loser.persist(),/SKILL_REGISTRY_STORE_RESTORE_REQUIRED/);
});

test('fresh store may insert missing registry but cannot replace existing one without a restore',async t=>{
  const db=sqliteD1();t.after(()=>db.close());
  const a=new SkillRegistry({store:new D1SkillRegistryStore(db)}),b=new SkillRegistry({store:new D1SkillRegistryStore(db)});
  verified(a,'1');verified(b,'2');
  await a.persist();
  await assert.rejects(b.persist(),/SKILL_REGISTRY_STORE_CONFLICT_RESTORE_REQUIRED/);
  assert.deepEqual((await restoreD1SkillRegistry(db)).history('skill.memory').map(x=>x.version),['1']);
});

test('exact bytes guard catches concurrent tampering even with unchanged checksum and revision',async t=>{
  const db=sqliteD1();t.after(()=>db.close());
  const a=await restoreD1SkillRegistry(db);verified(a,'1');await a.persist();
  await db.prepare("UPDATE mel_skill_registry_snapshots SET snapshot_json='{}' WHERE registry_key='system'").run();
  verified(a,'2');
  await assert.rejects(a.persist(),/SKILL_REGISTRY_STORE_CONFLICT_RESTORE_REQUIRED/);
  await assert.rejects(restoreD1SkillRegistry(db),/SKILL_REGISTRY_STORE_CHECKSUM_MISMATCH/);
});

test('a lost D1 commit acknowledgement never retries or silently merges state',async t=>{
  const db=sqliteD1();t.after(()=>db.close());
  let writes=0;
  const wrapped={prepare(q){
    const statement=db.prepare(q);
    if(!q.startsWith('INSERT INTO mel_skill_registry_snapshots'))return statement;
    return {bind(...args){statement.bind(...args);return {run:async()=>{writes++;await statement.run();throw Error('lost response');}};}};
  }};
  const a=await restoreD1SkillRegistry(wrapped);verified(a,'1');
  await assert.rejects(a.persist(),/SKILL_REGISTRY_STORE_WRITE_UNCONFIRMED_DO_NOT_RETRY/);
  await assert.rejects(a.persist(),/SKILL_REGISTRY_STORE_RESTORE_REQUIRED/);
  assert.equal(writes,1);
  assert.equal((await restoreD1SkillRegistry(db)).history('skill.memory').length,1);
});
