import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { exportD1SystemState } from '../src/backup/system-backup-runtime.js';

test('D1 backup detects deletion when consecutive boundary rows have identical values', async t => {
  const db = sqliteD1();
  t.after(() => db.close());
  await db.prepare('CREATE TABLE example (value TEXT)').run();
  await db.prepare("INSERT INTO example(value) VALUES ('same'),('same'),('same'),('last')").run();
  const prepare = db.prepare.bind(db);
  let pages = 0;
  const wrapped = {
    prepare(sql) {
      const statement = prepare(sql);
      if (!/FROM "example" ORDER BY/.test(sql)) return statement;
      return {
        bind(...args) {
          const query = statement.bind(...args);
          return {
            async all() {
              if (++pages === 2) await prepare('DELETE FROM example WHERE rowid=1').run();
              return query.all();
            },
          };
        },
      };
    },
  };
  await assert.rejects(exportD1SystemState(wrapped, { pageSize: 2 }), /BACKUP_TABLE_CHANGED:example/);
});

test('D1 backup preserves columns that shadow rowid and the internal cursor name', async t => {
  const db = sqliteD1();
  t.after(() => db.close());
  await db.prepare('CREATE TABLE example (rowid TEXT, __mel_backup_rowid TEXT, value TEXT)').run();
  await db.prepare("INSERT INTO example VALUES ('a','one','x'),('b','two','y')").run();
  const backup = await exportD1SystemState(db, { pageSize: 1 });
  assert.deepEqual(backup.tables[0].rows.map(row => ({ ...row })), [
    { rowid: 'a', __mel_backup_rowid: 'one', value: 'x' },
    { rowid: 'b', __mel_backup_rowid: 'two', value: 'y' },
  ]);
});

test('D1 backup refuses tables that shadow every SQLite rowid alias', async t => {
  const db = sqliteD1();
  t.after(() => db.close());
  await db.prepare('CREATE TABLE example (rowid TEXT, _rowid_ TEXT, oid TEXT)').run();
  await assert.rejects(exportD1SystemState(db), /BACKUP_TABLE_ROWID_UNAVAILABLE:example/);
});

test('D1 backup compares 64-bit row identities without numeric rounding', async t => {
  const db = sqliteD1();
  t.after(() => db.close());
  await db.prepare('CREATE TABLE example (value TEXT)').run();
  await db.prepare("INSERT INTO example(rowid,value) VALUES (9007199254740993,'second'),(9007199254740992,'first'),(1,'anchor')").run();
  const backup = await exportD1SystemState(db, { pageSize: 1 });
  assert.deepEqual(backup.tables[0].rows.map(row => row.value), ['anchor', 'first', 'second']);
});
