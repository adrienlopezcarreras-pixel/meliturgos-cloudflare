import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {sqliteD1} from './helpers/sqlite-d1.mjs';
import {observeReply} from '../src/diagnostics/core-learning.js';
import {queueErrorRepairs} from '../src/diagnostics/error-ledger.js';
import {createGitHubCodeReader} from '../src/capabilities/github-code-capabilities.js';
import {ROADMAP_CODE_CONTRACTS} from '../src/roadmap/roadmap-code-contracts.js';

test('MAX2 can inspect every source of an actual CHAT_FAILED repair as a whole file',async t=>{
  const db=sqliteD1({maintenanceFence:true});
  t.after(()=>db.close());
  await observeReply(db,{failed:true,code:'PRIVATE_SENTINEL'},{technical:true});
  const repairs=[];
  await queueErrorRepairs(db,{coreOnly:true,enqueue:async request=>{
    repairs.push(request);
    return {error:'LOCAL_INSPECTION_ONLY'};
  }});
  assert.equal(repairs.length,1);
  assert.doesNotMatch(JSON.stringify(repairs),/PRIVATE_SENTINEL/);
  const paths=repairs[0].inspectionPaths;
  assert.ok(paths.includes('src/api/native-chat.js'));
  assert.ok(paths.includes('src/api/chat-stream.js'));
  assert.ok(paths.includes('src/api/native-chat-context.js'));
  assert.ok(paths.some(p=>p.endsWith('.test.mjs')));
  await inspectSources(paths);
});

test('MAX2 can read the roadmap targets, Teacher incident test and extracted chat modules in full',async t=>{
  const targets=Object.values(ROADMAP_CODE_CONTRACTS).flatMap(c=>[...c.code_paths,...c.test_paths]);
  const paths=new Set([...targets,'tests/gen2/max2-local-teacher-review.test.mjs',
    'src/api/native-chat-evidence.js','src/api/native-chat-connectors.js','src/api/native-chat-intents.js','src/api/native-chat-context.js']);
  assert.ok(paths.size>0);
  t.diagnostic('Distinct files checked through the pinned reader: '+paths.size);
  await inspectSources([...paths]);
});

async function inspectSources(paths){
  const sha='a'.repeat(40);
  // Only HTTP is replaced. Use the actual target bytes, reader and limits.
  const files=new Map(await Promise.all(paths.map(async path=>[
    path,await readFile(new URL('../'+path,import.meta.url)),
  ])));
  const reader=createGitHubCodeReader({
    repository:'test/fixture',branch:sha,pinnedSha:sha,
    fetchImpl:async url=>{
      const u=new URL(url);
      assert.equal(u.searchParams.get('ref'),sha);
      const path=u.pathname.split('/contents/')[1];
      const file=files.get(path);
      assert.ok(file,path);
      return Response.json({type:'file',path,sha:'b'.repeat(40),size:file.length,content:file.toString('base64')});
    },
  });
  for(const [path,file] of files){
    const read=await reader.read(path);
    assert.equal(read.branch,sha);
    assert.notEqual(read.partial,true);
    assert.ok(Buffer.from(read.content).equals(file),path);
  }
}

test('pinned code reader preserves the Teacher reservation regression helper',async()=>{
  await inspectSources(['tests/helpers/max2-teacher-reservation-tests.mjs']);
});
