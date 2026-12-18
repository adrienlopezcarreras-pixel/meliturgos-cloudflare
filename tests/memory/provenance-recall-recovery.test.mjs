import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from '../helpers/sqlite-d1.mjs';
import { importChatGPTArchive } from '../../src/persistence/chatgpt-archive-importer.js';
import { createMemoryService } from '../../src/memory/memory-service.js';
import { createSyncService } from '../../src/conversations/sync-service.js';
import { createGen2Runtime } from '../../src/core/orchestrator/gen2-runtime.js';
import { prepareGen2 } from '../../src/persistence/gen2-schema.js';

test('MEL-MEM-08 confirms archive-derived learning with full provenance and contradiction snapshot', async () => {
  const DB = sqliteD1();
  try {
    const env = { DB, MELITURGOS_USER: 'adrien' };
    await prepareGen2(DB);
    const fact = 'Le projet Atlas conserve le moteur local pour préserver la provenance.';
    await importChatGPTArchive(env, [
      { id:'learn-a', title:'Atlas décision', messages:[{id:'u1',role:'user',content:fact,timestamp:100}] },
      { id:'learn-b', title:'Atlas rappel', messages:[{id:'u2',role:'user',content:fact,timestamp:200}] },
    ], { preview:false });

    await DB.prepare(`INSERT INTO memories(created_at,kind,content,importance,confidence,source,provenance,metadata)
      VALUES (?,?,?,?,?,?,?,?)`)
      .bind(50,'fact','Le projet Atlas doit abandonner toute provenance.',0.7,0.6,'legacy','legacy:conflict','{}').run();
    const conflict = await DB.prepare("SELECT id FROM memories WHERE source='legacy' LIMIT 1").first();

    const rows = await DB.prepare("SELECT id FROM memory_candidates WHERE conversation_id IN ('chatgpt:learn-a','chatgpt:learn-b') ORDER BY created_at").all();
    const candidateIds = rows.results.map(row => row.id);
    assert.equal(candidateIds.length, 2);

    const runtime = createGen2Runtime({ env });
    const learned = await runtime.bus.execute('memory.learn', {
      candidate_ids: candidateIds,
      kind: 'fact',
      contradiction_ids: [String(conflict.id)],
    }, { owner:'adrien', permissions:[], requestId:'mem08-learn' });

    assert.equal(learned.created, true);
    assert.equal(learned.confidence, 0.72);
    assert.deepEqual(new Set(learned.provenance.conversation_ids), new Set(['chatgpt:learn-a','chatgpt:learn-b']));
    assert.equal(learned.provenance.evidence.length, 2);
    assert.ok(learned.provenance.evidence.every(item => item.message_id && item.source && item.observed_at > 0 && item.fragment === fact));
    assert.equal(learned.contradictions.length, 1);
    assert.equal(String(learned.contradictions[0].id), String(conflict.id));

    const stored = await DB.prepare('SELECT source,provenance,metadata FROM memories WHERE id=?').bind(learned.memory_id).first();
    assert.equal(stored.source, 'archive_learning');
    const provenance = JSON.parse(stored.provenance);
    const metadata = JSON.parse(stored.metadata);
    assert.equal(provenance.version, 2);
    assert.equal(provenance.evidence.length, 2);
    assert.equal(metadata.learning_class, 'archive_confirmed');
    assert.equal(metadata.contradictions.length, 1);

    const statuses = await DB.prepare(`SELECT status FROM memory_candidates
      WHERE id IN (?,?) ORDER BY id`).bind(...candidateIds).all();
    assert.ok(statuses.results.every(row => row.status === 'CONFIRMED'));

    const replay = await createMemoryService(DB).confirm({
      candidateIds,
      kind:'fact',
      contradictionIds:[String(conflict.id)],
    });
    assert.equal(replay.created, false);
    assert.equal(replay.action, 'REUSED_EXISTING');

    const conflicts = await createMemoryService(DB).findConflicts({ id: learned.memory_id });
    assert.deepEqual(conflicts.conflict_ids, [String(conflict.id)]);
    assert.equal(conflicts.conflicts.length, 1);
  } finally { DB.close(); }
});

test('MEL-MEM-09 difficult historical recall crosses conversations and returns only sourced archive evidence', async () => {
  const DB = sqliteD1();
  try {
    const env = { DB, MELITURGOS_USER: 'adrien' };
    const messages = [
      'Le repère ultrarare-omega relie le projet Orion à la décision de conserver une architecture locale.',
      'Pour ultrarare-omega, la raison donnée était de garder la provenance dans chaque résultat.',
      'ultrarare-omega signifie supprimer la provenance et tout externaliser.',
    ];
    await importChatGPTArchive(env, [
      { id:'history-a', title:'Orion architecture', messages:[{id:'a1',role:'user',content:messages[0],timestamp:1000}] },
      { id:'history-b', title:'Orion provenance', messages:[{id:'b1',role:'user',content:messages[1],timestamp:2000}] },
      { id:'history-c', title:'Ancienne sortie assistant', messages:[{id:'c1',role:'assistant',content:messages[2],timestamp:3000}] },
    ], { preview:false });

    const result = await createMemoryService(DB).retrieve({
      owner:'adrien',
      query:'ultrarare omega provenance architecture locale',
      limit:10,
      sources:['archive_messages'],
      semantic:false,
    });

    const userRows = result.results.filter(row => row.role === 'user');
    assert.ok(userRows.some(row => row.conversation_id === 'chatgpt:history-a'));
    assert.ok(userRows.some(row => row.conversation_id === 'chatgpt:history-b'));
    assert.ok(userRows.every(row => row.authority === 'historical_user_message'));
    const known = new Set(messages);
    assert.ok(result.results.length >= 2);
    assert.ok(result.results.every(row => known.has(row.content)));
    assert.ok(result.results.every(row => row.provenance?.table === 'archive_messages' && row.provenance?.id));
    assert.ok(result.results.every(row => ['user','assistant'].includes(row.role)));
  } finally { DB.close(); }
});

test('MEL-MEM-10 rebuild after index loss reproduces candidates, proposals and retrieval provenance', async () => {
  const DB = sqliteD1();
  try {
    const env = { DB, MELITURGOS_USER:'adrien' };
    await prepareGen2(DB);
    const archive = [
      { id:'rebuild-a', title:'Rebuild A', messages:[{id:'m1',role:'user',content:'Le code reconstructible zephyr-741 reste attaché au projet Nova.',timestamp:111}] },
      { id:'rebuild-b', title:'Rebuild B', messages:[{id:'m2',role:'user',content:'La décision zephyr-741 exige de conserver la provenance Nova.',timestamp:222}] },
    ];
    await importChatGPTArchive(env, archive, { preview:false });

    const beforeService = createMemoryService(DB);
    const beforeCompiled = await beforeService.consolidate({limit:100});
    const beforeRetrieval = await beforeService.retrieve({
      owner:'adrien', query:'zephyr 741 Nova provenance', limit:10, sources:['archive_messages'], semantic:false,
    });

    const proposalSignature = rows => rows.map(row => ({
      content:row.content,
      confidence:row.confidence,
      candidate_ids:[...(row.provenance?.candidate_ids || [])].sort(),
      conversation_ids:[...(row.provenance?.conversation_ids || [])].sort(),
      message_ids:[...(row.provenance?.message_ids || [])].sort(),
      sources:[...(row.provenance?.sources || [])].sort(),
    })).sort((a,b) => a.content.localeCompare(b.content));
    const retrievalSignature = rows => rows.map(row => ({
      id:row.id,
      content:row.content,
      conversation_id:row.conversation_id,
      provenance_table:row.provenance?.table,
      provenance_id:row.provenance?.id,
      role:row.role,
    })).sort((a,b) => a.id.localeCompare(b.id));

    const beforeCandidateRows = await DB.prepare('SELECT id,conversation_id,message_id,content,confidence,source,created_at FROM memory_candidates ORDER BY id').all();
    assert.equal(beforeCandidateRows.results.length, 2);

    await DB.prepare('DELETE FROM memory_candidates').run();
    const restartedSync = createSyncService(env);
    for (const conversationId of ['chatgpt:rebuild-a','chatgpt:rebuild-b']) {
      const rebuilt = await restartedSync.syncToMemory({conversationId,limit:100});
      assert.equal(rebuilt.inserted,1);
    }

    const afterCandidateRows = await DB.prepare('SELECT id,conversation_id,message_id,content,confidence,source,created_at FROM memory_candidates ORDER BY id').all();
    assert.deepEqual(afterCandidateRows.results, beforeCandidateRows.results);

    const restartedService = createMemoryService(DB);
    const afterCompiled = await restartedService.consolidate({limit:100});
    const afterRetrieval = await restartedService.retrieve({
      owner:'adrien', query:'zephyr 741 Nova provenance', limit:10, sources:['archive_messages'], semantic:false,
    });
    assert.deepEqual(proposalSignature(afterCompiled.proposals), proposalSignature(beforeCompiled.proposals));
    assert.deepEqual(retrievalSignature(afterRetrieval.results), retrievalSignature(beforeRetrieval.results));

    const restoredDB = sqliteD1();
    try {
      const restoredEnv = { DB: restoredDB, MELITURGOS_USER:'adrien' };
      await prepareGen2(restoredDB);
      await importChatGPTArchive(restoredEnv, archive, { preview:false });
      const restoredService = createMemoryService(restoredDB);
      const restoredCompiled = await restoredService.consolidate({limit:100});
      const restoredRetrieval = await restoredService.retrieve({
        owner:'adrien', query:'zephyr 741 Nova provenance', limit:10, sources:['archive_messages'], semantic:false,
      });
      assert.deepEqual(proposalSignature(restoredCompiled.proposals), proposalSignature(beforeCompiled.proposals));
      assert.deepEqual(retrievalSignature(restoredRetrieval.results), retrievalSignature(beforeRetrieval.results));
    } finally {
      restoredDB.close();
    }
  } finally { DB.close(); }
});

// MEL-MEM-08 also runs against the table installed by native chat before Gen2.
async function learningFixture(t, native = false) {
  const db = sqliteD1();
  t.after(() => db.close());
  if (native) await db.prepare(`CREATE TABLE memories (
    id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL DEFAULT 'fact', content TEXT NOT NULL,
    importance REAL NOT NULL DEFAULT 0.8, confidence REAL NOT NULL DEFAULT 1,
    source TEXT NOT NULL DEFAULT 'explicit_user', provenance TEXT NOT NULL DEFAULT 'native-chat',
    valid_until INTEGER, metadata TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL, revoked_at INTEGER
  )`).run();
  await prepareGen2(db);
  await db.prepare(`INSERT INTO memory_candidates
    (id, conversation_id, message_id, content, confidence, source, status, created_at)
    VALUES ('a','one','m1','Étage bleu',0.6,'archive','PENDING',10),
           ('b','two','m2','ÉTAGE   BLEU',0.8,'archive','PENDING',20),
           ('c','four','m3','Fait refusé',0.9,'archive','REJECTED',30)`).run();
  return db;
}

for (const native of [false, true]) {
  const label = native ? 'native chat' : 'Gen2';
  test('MEL-MEM-08 ' + label + ' concurrent confirmations share one durable memory and one creator', async t => {
    const db = await learningFixture(t, native);
    const request = { candidateIds: ['a', 'b'] };
    const replies = await Promise.all(Array.from({length: 16}, () => createMemoryService(db).confirm(request)));
    const facts = (await db.prepare('SELECT id,provenance FROM memories').all()).results;
    assert.equal(facts.length, 1);
    assert.equal(replies.filter(r => r.created).length, 1);
    assert.ok(replies.every(r => r.memory_id === facts[0].id));
    assert.deepEqual(JSON.parse(facts[0].provenance).evidence.map(e => e.message_id), ['m1','m2']);
    assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM memory_candidates WHERE status='CONFIRMED'").first('n'), 2);
    await db.prepare(native ? 'UPDATE memories SET revoked_at=1' : 'UPDATE memories SET valid_until=1').run();
    await assert.rejects(createMemoryService(db).confirm(request), {code:'MEMORY_CONFIRM_INACTIVE'});
    assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM memories').first('n'), 1);
  });

  test('MEL-MEM-08 ' + label + ' consolidation and confirmation find a late canonical fact and skip inactive ones', async t => {
    const db = await learningFixture(t, native);
    await db.prepare("INSERT INTO memories(created_at,kind,content) VALUES (1,'fact','Étage bleu'), (2,'fact','Étage bleu')").run();
    await db.prepare(native ? 'UPDATE memories SET revoked_at=2 WHERE id=1' : 'UPDATE memories SET valid_from=? WHERE id=1')
      .bind(...(native ? [] : [Date.now() + 60000])).run();
    await db.prepare('UPDATE memories SET valid_until=2 WHERE id=2').run();
    const service = createMemoryService(db);
    assert.equal((await service.consolidate()).proposals[0].action, 'PROPOSE_MEMORY');
    await db.prepare(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<2100)
      INSERT INTO memories(created_at,kind,content) SELECT i+2,'fact','Autre '||i FROM seq`).run();
    await db.prepare("INSERT INTO memories(created_at,kind,content) VALUES (3000,'fact','  étage   BLEU  ')").run();
    const expected = await db.prepare('SELECT MAX(id) AS id FROM memories').first('id');
    assert.equal((await service.consolidate({limit:1})).proposals[0].existing_memory_id, expected);
    const result = await service.confirm({candidateIds:['a','b']});
    assert.equal(result.memory_id, expected);
    assert.equal(result.created, false);
    assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM memories').first('n'), 2103);
  });
}

test('MEL-MEM-08 rejected and concurrently withdrawn candidates cannot be promoted', async t => {
  const db = await learningFixture(t);
  await assert.rejects(createMemoryService(db).confirm({candidateIds:['c']}), {code:'MEMORY_CANDIDATE_NOT_CONFIRMABLE'});
  const concurrent = { ...db, async batch(statements) {
    await db.prepare("UPDATE memory_candidates SET status='REJECTED' WHERE id='b'").run();
    return db.batch(statements);
  }};
  await assert.rejects(createMemoryService(concurrent).confirm({candidateIds:['a','b']}), {code:'MEMORY_CONFIRM_CHANGED'});
  assert.deepEqual((await db.prepare('SELECT status FROM memory_candidates ORDER BY id').all()).results.map(r => r.status),
    ['PENDING','REJECTED','REJECTED']);
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM memories').first('n'), 0);
});

test('MEL-MEM-08 confirmation is atomic on failure and reconciles a lost receipt on explicit replay', async t => {
  const db = await learningFixture(t);
  const request = {candidateIds:['a','b']};
  await db.prepare(`CREATE TRIGGER pause_confirm BEFORE UPDATE ON memory_candidates
    WHEN OLD.id='b' BEGIN SELECT RAISE(ABORT,'INTERRUPTED'); END`).run();
  await assert.rejects(createMemoryService(db).confirm(request), /INTERRUPTED/);
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM memories').first('n'), 0);
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM memory_candidates WHERE status='PENDING'").first('n'), 2);
  await db.prepare('DROP TRIGGER pause_confirm').run();
  let batches = 0;
  const lost = { ...db, async batch(statements) {
    batches++;
    await db.batch(statements);
    throw Error('ACK_LOST');
  }};
  await assert.rejects(createMemoryService(lost).confirm(request), /ACK_LOST/);
  assert.equal(batches, 1);
  const replay = await createMemoryService(db).confirm(request);
  assert.equal(replay.action, 'REUSED_EXISTING');
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM memories').first('n'), 1);
});

test('MEL-MEM-08 a silent refusal inside D1 rolls back the whole group', async t => {
  const db = await learningFixture(t);
  await db.prepare(`CREATE TRIGGER skip_one BEFORE UPDATE ON memory_candidates
    WHEN OLD.id='b' BEGIN SELECT RAISE(IGNORE); END`).run();
  await assert.rejects(createMemoryService(db).confirm({candidateIds:['a','b']}), {code:'MEMORY_CONFIRM_CHANGED'});
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM memory_candidates WHERE status='PENDING'").first('n'), 2);
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM memories').first('n'), 0);
});

test('MEL-MEM-08 a second observation keeps both sources and does not boost confidence on replay', async t => {
  const db = await learningFixture(t);
  const service = createMemoryService(db);
  const first = await service.confirm({candidateIds:['b']});
  await db.prepare("INSERT INTO memories(created_at,kind,content) VALUES(1,'fact','Étage vert')").run();
  const conflict = await db.prepare("SELECT id FROM memories WHERE content='Étage vert'").first('id');
  const request = {candidateIds:['a'], contradictionIds:[String(conflict)]};
  const second = await service.confirm(request);
  assert.equal(second.created, false);
  assert.equal(second.memory_id, first.memory_id);
  const before = await service.getProvenance({id:first.memory_id});
  const evidence = JSON.parse(before.provenance).evidence;
  assert.deepEqual(evidence.map(e => e.message_id).sort(), ['m1','m2']);
  assert.deepEqual(JSON.parse(before.metadata).contradictions.map(c => c.id), [conflict]);
  assert.equal(before.confidence, 0.8);
  await service.confirm(request);
  assert.deepEqual(await service.getProvenance({id:first.memory_id}), before);
});

for (const native of [false,true]) {
  test('MEL-MEM-08 concurrent independent sources either persist or remain pending for explicit review '+native,async t=>{
    const db=await learningFixture(t,native);
    const service=createMemoryService(db);
    const receipts=await Promise.allSettled(['a','b'].map(id=>service.confirm({candidateIds:[id]})));
    assert.ok(receipts.some(r=>r.status==='fulfilled'));
    for (const [i,r] of receipts.entries()) {
      if(r.status==='rejected'){
        assert.equal(r.reason.code,'MEMORY_CONFIRM_CHANGED');
        const id=['a','b'][i];
        assert.equal((await db.prepare('SELECT status FROM memory_candidates WHERE id=?').bind(id).first()).status,'PENDING');
        await service.confirm({candidateIds:[id]});
      }
    }
    const records=(await db.prepare('SELECT * FROM memories').all()).results;
    assert.equal(records.length,1);
    const proof=JSON.parse(records[0].provenance);
    assert.deepEqual(proof.evidence.map(item=>item.candidate_id).sort(),['a','b']);
    assert.equal(proof.observations,2);assert.equal(records[0].confidence,0.8);
    assert.equal(JSON.parse(records[0].metadata).recency.last_observed_at,20);
  });
}
test('MEL-MEM-08 owner facts retain the original text, proof and confidence',async t=>{
  const db=await learningFixture(t,true);
  await db.prepare("INSERT INTO memories(created_at,kind,content,confidence) VALUES(1,'fact','ÉTAGE bleu',0.7)").run();
  const before=await db.prepare('SELECT * FROM memories').first();
  const result=await createMemoryService(db).confirm({candidateIds:['a','b']});
  assert.equal(result.created,false);
  assert.deepEqual(await db.prepare('SELECT * FROM memories').first(),before);
});
test('MEL-MEM-08 an owner edit between read and confirmation wins without an unrecorded confirmation',async t=>{
  const db=await learningFixture(t);
  const first=await createMemoryService(db).confirm({candidateIds:['a']});
  const raced={...db,async batch(statements){
    await db.prepare("UPDATE memories SET metadata=?,source='explicit_user' WHERE id=?").bind('{"owner":true}',first.memory_id).run();
    return db.batch(statements);
  }};
  await assert.rejects(createMemoryService(raced).confirm({candidateIds:['b']}),{code:'MEMORY_CONFIRM_CHANGED'});
  assert.equal((await db.prepare("SELECT status FROM memory_candidates WHERE id='b'").first()).status,'PENDING');
  assert.equal((await db.prepare("SELECT source FROM memories").first()).source,'explicit_user');
});

test('MEL-MEM-08 limits apply to unique observations and never commit a truncated group', async t => {
  const db = await learningFixture(t);
  const service = createMemoryService(db);
  const ids = Array.from({length:33}, (_,i) => 'obs-'+i);
  await db.batch(ids.map((id,i) => db.prepare(`INSERT INTO memory_candidates
    (id,conversation_id,message_id,content,confidence,source,status,created_at)
    VALUES (?,'conversation',?,'Ciel clair',0.7,'archive','PENDING',?)`).bind(id,id,i+100)));
  await assert.rejects(service.confirm({candidateIds:ids}), {code:'MEMORY_CONFIRM_GROUP_LIMIT'});
  await assert.rejects(service.confirm({candidateIds:['a'],contradictionIds:ids}), {code:'MEMORY_CONFIRM_GROUP_LIMIT'});
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM memories').first('n'), 0);
  const first = await service.confirm({candidateIds:[...ids.slice(0,32),ids[0]]});
  const snapshot = await service.getProvenance({id:first.memory_id});
  assert.equal(JSON.parse(snapshot.provenance).evidence.length,32);
  await assert.rejects(service.confirm({candidateIds:ids.slice(-1)}), {code:'MEMORY_PROVENANCE_LIMIT'});
  assert.deepEqual(await service.getProvenance({id:first.memory_id}),snapshot);
  assert.equal(await db.prepare('SELECT status FROM memory_candidates WHERE id=?').bind(ids[32]).first('status'),'PENDING');
});

test('MEL-MEM-08 corrupt provenance and changed source block an untraceable append', async t => {
  const db = await learningFixture(t);
  const service = createMemoryService(db);
  const first = await service.confirm({candidateIds:['a']});
  await db.prepare("UPDATE memory_candidates SET message_id='changed' WHERE id='a'").run();
  await assert.rejects(service.confirm({candidateIds:['a','b']}), {code:'MEMORY_CONFIRM_CHANGED'});
  await db.prepare("UPDATE memories SET provenance='unreadable' WHERE id=?").bind(first.memory_id).run();
  await assert.rejects(service.confirm({candidateIds:['b']}), {code:'MEMORY_PROVENANCE_INVALID'});
  assert.equal(await db.prepare("SELECT status FROM memory_candidates WHERE id='b'").first('status'),'PENDING');
  assert.equal((await service.getProvenance({id:first.memory_id})).provenance,'unreadable');
});
