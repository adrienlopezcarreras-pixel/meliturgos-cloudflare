import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryService } from '../src/memory/memory-service.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';

test('direct memory search keeps literal long queries and temporal/revocation fences', async()=>{
  const db=sqliteD1();
  try{
    await db.prepare('CREATE TABLE memories (id INTEGER PRIMARY KEY, content TEXT, importance INTEGER, created_at INTEGER, valid_from INTEGER, valid_until INTEGER, revoked_at INTEGER)').run();
    const query='long literal memory '+ 'a'.repeat(65) + ' 100% literal_underlines';
    for(const [id,content,expiry,revoked] of [[1,query,null,null],[2,query,1,null],[3,'irrelevant',null,null],[4,query,null,1],[5,query.replace('%','x').replace('_','z'),null,null]]){
      await db.prepare('INSERT INTO memories VALUES (?,?,1,1,NULL,?,?)').bind(id,content,expiry,revoked).run();
    }
    const service=createMemoryService(db);
    const ids=async text=>(await service.search({query:text,limit:12})).map(row=>row.id);
    assert.deepEqual((await ids('long literal memory')).sort(),[1,5]);
    assert.deepEqual(await ids(query),[1]);
    assert.deepEqual(await ids('100% literal_underlines'),[1]);
  }finally{db.close();}
});
