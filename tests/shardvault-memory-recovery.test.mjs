import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { migrate } from '../src/persistence/migrations.js';
import { buildShardVaultMemoryPayload } from '../src/continuity/shardvault-memory-export.js';
import { SyncService } from '../src/conversations/sync-service.js';

test('ShardVault archive recovery warns that rejected candidates return unreviewed', async t => {
  const source = sqliteD1();
  const recovered = sqliteD1();
  t.after(() => { source.close(); recovered.close(); });
  for (const db of [source, recovered]) {
    await migrate(db);
    await db.prepare('CREATE TABLE IF NOT EXISTS memories(id INTEGER PRIMARY KEY, content TEXT)').run();
  }
  await source.prepare("INSERT INTO conversations(id,owner,title,status,created_at,updated_at,metadata) VALUES ('c','owner','x','active',1,1,'{}')").run();
  await source.prepare("INSERT INTO archive_messages(id,conversation_id,role,content,timestamp,provenance,metadata) VALUES ('m','c','user','example',1,'test','{}')").run();
  await source.prepare("INSERT INTO memory_candidates(id,conversation_id,message_id,content,confidence,source,status,created_at) VALUES ('rejected','c','m','example',0.72,'test','REJECTED',1)").run();

  const snapshot = await buildShardVaultMemoryPayload({ DB: source, MELITURGOS_USER: 'owner' });
  assert.equal(snapshot.policy.memory_candidates, 'EXCLUDED_PENDING_STATE_NOT_RESTORED');
  assert.match(snapshot.policy.memory_recovery, /rejected candidates can return as PENDING/);
  assert.match(snapshot.policy.memory_recovery, /separate D1 backup/);
  assert.equal(Object.hasOwn(snapshot, 'memory_candidates'), false);

  const conversation = snapshot.conversations[0];
  await recovered.prepare('INSERT INTO conversations(id,owner,title,status,created_at,updated_at,metadata) VALUES (?,?,?,?,?,?,?)')
    .bind(conversation.id, conversation.owner, conversation.title, conversation.status, conversation.created_at, conversation.updated_at, conversation.metadata).run();
  const message = snapshot.archive_messages[0];
  await recovered.prepare('INSERT INTO archive_messages(id,conversation_id,role,content,timestamp,provenance,metadata) VALUES (?,?,?,?,?,?,?)')
    .bind(message.id, message.conversation_id, message.role, message.content, message.timestamp, message.provenance, message.metadata).run();

  const sync = new SyncService(recovered);
  assert.equal((await sync.syncToMemory({ conversationId: 'c' })).inserted, 1);
  assert.equal((await sync.syncToMemory({ conversationId: 'c' })).inserted, 0);
  const candidate = await recovered.prepare('SELECT message_id,status FROM memory_candidates').first();
  assert.equal(candidate.message_id, 'm');
  assert.equal(candidate.status, 'PENDING');
});
