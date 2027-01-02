import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from '../helpers/sqlite-d1.mjs';
import { prepareGen2 } from '../../src/persistence/gen2-schema.js';
import { importChatGPTArchive } from '../../src/persistence/chatgpt-archive-importer.js';
import { createMemoryService } from '../../src/memory/memory-service.js';
import { retrieveContext } from '../../src/core/orchestrator/conversation-context.js';

test('MEL-MEM-06 unifies cognitive memories and ChatGPT archives behind MemoryService retrieval', async () => {
  const DB=sqliteD1();
  try {
    await prepareGen2(DB);
    await importChatGPTArchive({DB,MELITURGOS_USER:'adrien'}, [{
      id:'mem06-archive',
      title:'Décision cuivre',
      collector:{source:'firefox_dom',version:'0.6.4',partial:false,totalMessages:1},
      messages:[{
        id:'u1',
        role:'user',
        content:'Le repère memsixcobalt désigne la décision historique venant des archives ChatGPT.',
        timestamp:100
      }],
    }], {preview:false});

    await DB.prepare("INSERT INTO memories(created_at,kind,content,importance,confidence,source,provenance,metadata) VALUES(?,?,?,?,?,?,?,?)")
      .bind(200,'fact','Le repère memsixcobalt existe aussi dans la mémoire cognitive active.',0.9,0.95,'explicit_user','manual-test','{}')
      .run();

    const service=createMemoryService(DB);
    const out=await service.retrieve({owner:'adrien',query:'memsixcobalt',limit:10});

    assert.equal(out.retrieval,'unified-operational-memory');
    assert.ok(out.results.some(row => (row.source||row.provenance?.table)==='archive_messages'));
    assert.ok(out.results.some(row => (row.source||row.provenance?.table)==='memories'));
    assert.ok(out.results.some(row => row.authority==='historical_user_message'));
    assert.ok(out.evidence_counts.archive>=1);
    assert.ok(out.evidence_counts.memories>=1);
    assert.ok(out.sources_consulted.includes('archive_messages'));
    assert.ok(out.sources_consulted.includes('memories'));
  } finally { DB.close(); }
});

test('conversation context uses the unified operational memory bridge without dumping the corpus', async () => {
  const DB=sqliteD1();
  try {
    await prepareGen2(DB);
    await importChatGPTArchive({DB,MELITURGOS_USER:'adrien'}, [{
      id:'mem06-context',
      title:'Projet mémoire unifiée',
      collector:{source:'firefox_dom',version:'0.6.4',partial:false,totalMessages:2},
      messages:[
        {id:'u1',role:'user',content:'Le mot memsixviolet doit être retrouvé par le pont unifié.',timestamp:10},
        {id:'u2',role:'user',content:'Une autre phrase sans rapport ne doit pas forcer tout le corpus dans le contexte.',timestamp:11}
      ],
    }], {preview:false});

    const context=await retrieveContext(DB,'adrien','memsixviolet');
    assert.equal(context.unified?.retrieval,'unified-operational-memory');
    assert.match(context.prompt,/UNIFIED OPERATIONAL MEMORY/);
    assert.match(context.prompt,/memsixviolet/);
    assert.doesNotMatch(context.prompt,/Une autre phrase sans rapport/);
    assert.ok(context.prompt.length<20000);
  } finally { DB.close(); }
});

for(const schema of ['gen2','chat','mixed']){
  test('MEL-MEM-07 excludes inactive '+schema+' facts before ranking, LIMIT and semantic processing',async t=>{
    const {RAGService}=await import('../../src/search/rag-service.js');
    const DB=sqliteD1();
    t.after(()=>DB.close());
    const now=Date.now();
    const options={owner:'test',query:'cedre',sources:['memories'],limit:1};
    const start=schema!=='chat',revoked=schema!=='gen2';
    await DB.prepare(`CREATE TABLE memories(id INTEGER PRIMARY KEY,created_at INTEGER,content TEXT,importance REAL,
      provenance TEXT,metadata TEXT,valid_until INTEGER${start?',valid_from INTEGER':''}${revoked?',revoked_at INTEGER':''})`).run();
    await DB.prepare("INSERT INTO memories(id,created_at,content,importance) VALUES(1,1,'cedre actif',0.1)").run();
    const inactive=start?'valid_from':'revoked_at';
    await DB.prepare(`WITH RECURSIVE s(n) AS (VALUES(2) UNION ALL SELECT n+1 FROM s WHERE n<4100)
      INSERT INTO memories(id,created_at,content,importance,${inactive})
      SELECT n,n,'cedre indisponible '||n,1,? FROM s`).bind(start?now+600000:now).run();
    if(start&&revoked)await DB.prepare("INSERT INTO memories(id,created_at,content,importance,revoked_at) VALUES(4101,4101,'cedre retire',1,?)").bind(now).run();
    await DB.prepare("INSERT INTO memories(id,created_at,content,importance,valid_until) VALUES(4102,4102,'cedre expire',1,?)").bind(now).run();
    const sent=[];
    const service=createMemoryService(DB,{semanticProvider:async({documents})=>{
      sent.push(...documents);return documents.map(()=>1);
    }});
    const lexical=await RAGService.search(DB,options.owner,options.query,{sources:options.sources,limit:10});
    assert.deepEqual(lexical.results.map(r=>r.content),['cedre actif']);
    assert.deepEqual((await service.search(options)).map(r=>r.content),['cedre actif']);
    const out=await service.retrieve(options);
    assert.deepEqual(out.results.map(r=>r.content),['cedre actif']);
    assert.equal(out.semantic_status,'SUCCEEDED');
    assert.equal(sent.length,1);
    assert.match(sent[0],/cedre actif/);
    assert.doesNotMatch(JSON.stringify([sent,out]),/indisponible|retire|expire/);
    if(revoked)await DB.prepare('UPDATE memories SET revoked_at=? WHERE id=1').bind(now).run();
    else await DB.prepare('UPDATE memories SET valid_from=? WHERE id=1').bind(now+600000).run();
    assert.equal((await service.retrieve(options)).total,0);
    assert.equal(sent.length,1);
  });
}

test('an unavailable memory schema cannot result in an unfiltered semantic query',async t=>{
  const DB=sqliteD1();
  t.after(()=>DB.close());
  await prepareGen2(DB);
  await DB.prepare("INSERT INTO memories(created_at,content) VALUES(1,'cedre actif')").run();
  const prepare=DB.prepare.bind(DB);
  let probes=0,sent=0,reads=0;
  DB.prepare=sql=>{
    if(/PRAGMA table_info\(memories\)/i.test(sql)){probes++;throw Error('table unavailable');}
    if(/FROM memories\b/i.test(sql))reads++;
    return prepare(sql);
  };
  const service=createMemoryService(DB,{semanticProvider:async()=>{sent++;return [1];}});
  const result=await service.retrieve({owner:'test',query:'cedre',sources:['memories']});
  assert.deepEqual([result.total,probes,sent,reads],[null,1,0,0]);
  assert.equal(result.status,"UNAVAILABLE");
  assert.deepEqual(result.failed_sources,["memories"]);
  await assert.rejects(service.search({query:'cedre'}));
  assert.equal(reads,0);
});

test('C10 partial retrieval preserves healthy results and names only failed sources',async t=>{
  const DB=sqliteD1();
  t.after(()=>DB.close());
  await prepareGen2(DB);
  await DB.prepare("INSERT INTO memories(created_at,content) VALUES(1,'cedre actif')").run();
  const prepare=DB.prepare.bind(DB);
  DB.prepare=sql=>/FROM knowledge_artifacts/i.test(sql)?{bind:()=>({all:async()=>({success:false,results:[]})})}:prepare(sql);
  const out=await createMemoryService(DB).retrieve({owner:'test',query:'cedre',sources:['memories','knowledge_artifacts']});
  assert.equal(out.status,'PARTIAL');
  assert.equal(out.partial,true);
  assert.deepEqual(out.failed_sources,['knowledge_artifacts']);
  assert.ok(out.results.length);
});
