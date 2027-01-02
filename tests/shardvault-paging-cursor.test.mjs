import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { buildShardVaultMemoryPayload } from '../src/continuity/shardvault-memory-export.js';

test('ShardVault paging does not skip later rows when an earlier row is deleted', async t => {
  const db = sqliteD1();
  t.after(() => db.close());
  for (const table of ['memories', 'conversations', 'archive_messages']) {
    await db.prepare(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY, content TEXT)`).run();
  }
  await db.prepare("INSERT INTO memories(id,content) VALUES (1,'one'),(2,'two'),(3,'three')").run();
  const prepare = db.prepare.bind(db);
  let pages = 0;
  const wrapped = {
    prepare(sql) {
      const statement = prepare(sql);
      if (!/FROM memories\s/.test(sql)) return statement;
      return {
        bind(...args) {
          const query = statement.bind(...args);
          return {
            async all() {
              if (++pages === 2) await prepare('DELETE FROM memories WHERE id=1').run();
              return query.all();
            },
          };
        },
      };
    },
  };
  const snapshot = await buildShardVaultMemoryPayload({ DB: wrapped }, { limit: 2 });
  assert.deepEqual(snapshot.memories.map(row => row.id), [1, 2, 3]);
  assert.equal(snapshot.coverage.tables.memories.total, 3);
  assert.equal(snapshot.coverage.consistency, 'PAGED_NON_TRANSACTIONAL');
  assert.equal(snapshot.memories.some(row => Object.hasOwn(row, '__shardvault_cursor')), false);
});

test('ShardVault paging preserves 64-bit rowid boundaries without numeric rounding', async t => {
  const db = sqliteD1();
  t.after(() => db.close());
  for (const table of ['memories', 'conversations', 'archive_messages']) {
    await db.prepare(`CREATE TABLE ${table} (content TEXT)`).run();
  }
  await db.prepare("INSERT INTO memories(rowid,content) VALUES (9007199254740993,'second'),(9007199254740992,'first'),(1,'anchor')").run();
  const snapshot = await buildShardVaultMemoryPayload({ DB: db }, { limit: 1 });
  assert.deepEqual(snapshot.memories.map(row => row.content), ['anchor', 'first', 'second']);
});
