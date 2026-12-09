import test from 'node:test';
import assert from 'node:assert/strict';
import { discoverLatestEncryptedSnapshotKey } from '../../release-tools/predeploy-backup-refresh/r2-snapshot-discovery.mjs';

const accountId = 'a'.repeat(32), apiToken = 'test-only-token';
const options = {accountId, apiToken, now:Date.parse('2026-11-03T22:00:00Z')};
const entry = (name, when, size = 128) => ({
  key: 'backups/system/' + name + '.enc.json', last_modified: when, size,
});
const page = (rows, info = {}) =>
  new Response(JSON.stringify({success:true,result:rows,
    result_info:{is_truncated:false,...info}}), {
    status:200,headers:{'content-type':'application/json'},
  });

test('selects the newest encrypted snapshot across paginated read-only R2 listings', async () => {
  const urls=[], reqs=[];
  const result=await discoverLatestEncryptedSnapshotKey({...options,
    fetchImpl:async(url,init)=>{
      const parsed=new URL(url);
      urls.push(parsed);
      reqs.push(init);
      return urls.length===1
        ? page([entry('older','2026-10-30T10:00:00Z')],{is_truncated:true,cursor:'next-1'})
        : page([
          entry('newest','2026-11-03T21:00:00Z'),
          entry('old','2026-10-20T21:00:00Z'),
        ]);
    },
  });
  assert.equal(result,'backups/system/newest.enc.json');
  assert.equal(urls.length,2);
  assert.equal(urls[0].hostname,'api.cloudflare.com');
  assert.equal(urls[0].searchParams.get('prefix'),'backups/system/');
  // Nested backup payloads must be grouped so the object pagination budget
  // is spent on encrypted root-level system snapshots instead.
  assert.equal(urls[0].searchParams.get('delimiter'),'/');
  assert.equal(urls[0].searchParams.get('per_page'),'1000');
  assert.equal(urls[1].searchParams.get('delimiter'),'/');
  assert.equal(urls[1].searchParams.get('cursor'),'next-1');
  assert.equal(reqs.every(i=>i.method==='GET'&&i.redirect==='error'),true);
  assert.equal(reqs.every(i=>i.headers.authorization==='Bearer '+apiToken),true);
});

test('ignores nonencrypted data, improper paths, empty objects and invalid dates', async () => {
  const rows=[
    entry('valid','2026-11-03T10:00:00Z'),
    {key:'secrets/master.key',size:100,last_modified:'2026-11-03T10:00:00Z'},
    {key:'backups/system/../../private.enc.json',size:100,last_modified:'2026-11-03T10:00:00Z'},
    {key:'backups/system/incomplete.enc.json',size:0,last_modified:'2026-11-03T10:00:00Z'},
    entry('date-invalid','invalid'),
  ];
  const key=await discoverLatestEncryptedSnapshotKey({...options,fetchImpl:async()=>page(rows)});
  assert.equal(key,'backups/system/valid.enc.json');
});
test('automatic recovery never silently selects a stale or future-dated snapshot',async()=>{
  const recent = entry('recent','2026-11-03T20:30:00Z');
  assert.equal(await discoverLatestEncryptedSnapshotKey({...options,fetchImpl:async()=>page([
    entry('stale','2026-10-30T10:00:00Z'), recent,
  ])}), recent.key);
  for (const rows of [
    [entry('old','2026-10-30T10:00:00Z')],
    [entry('future','2026-11-04T08:00:00Z'),entry('old','2026-10-30T10:00:00Z')],
  ]) await assert.rejects(discoverLatestEncryptedSnapshotKey({
    ...options,fetchImpl:async()=>page(rows),
  }), error=>error.code==='ISOLATED_R2_SNAPSHOT_STALE');
  await assert.rejects(discoverLatestEncryptedSnapshotKey({
    ...options,maxAgeMs:0,fetchImpl:async()=>{throw Error('should never fetch');},
  }), error=>error.code==='ISOLATED_R2_LIST_CONFIG_INVALID');
});

test('missing, denied and garbled R2 listings fail closed with safe codes',async()=>{
  for(const [response,code] of [
    [page([]),'ISOLATED_R2_SNAPSHOT_NOT_FOUND'],
    [new Response('',{status:403}),'ISOLATED_R2_LIST_ACCESS_DENIED'],
    [new Response('{invalid',{status:200}),'ISOLATED_R2_LIST_RESPONSE_INVALID'],
    [new Response(JSON.stringify({result:[]}),{status:200}),'ISOLATED_R2_LIST_RESPONSE_INVALID'],
  ]) await assert.rejects(discoverLatestEncryptedSnapshotKey({
    ...options,fetchImpl:async()=>response,
  }), error=>error.code===code&&error.message===code);
});
test('ambiguous pagination metadata cannot masquerade as a complete object listing', async()=>{
  const valid=entry('recent','2026-11-03T20:30:00Z');
  for(const result_info of [{}, {is_truncated:'false'}, {is_truncated:0}, {is_truncated:null}, []]) {
    await assert.rejects(discoverLatestEncryptedSnapshotKey({
      ...options,fetchImpl:async()=>new Response(JSON.stringify({
        success:true,result:[valid],result_info,
      }),{status:200}),
    }),error=>error.code===(Array.isArray(result_info)?'ISOLATED_R2_LIST_PAGINATION_METADATA_MISSING':'ISOLATED_R2_LIST_TRUNCATION_UNCONFIRMED'));
  }
  assert.equal(await discoverLatestEncryptedSnapshotKey({
    ...options,fetchImpl:async()=>page([valid],{is_truncated:false}),
  }),valid.key);
});

test('missing cursors, repeated cursors and incomplete pagination cannot select old snapshots',async()=>{
  const old=entry('old','2026-10-29T10:00:00Z');
  for(const [reply,code] of [
    [async()=>page([old],{is_truncated:true}),'ISOLATED_R2_LIST_CURSOR_INVALID'],
    [async()=>page([old],{is_truncated:true,cursor:'again'}),'ISOLATED_R2_LIST_CURSOR_INVALID'],
  ]) {
    let n=0;
    await assert.rejects(discoverLatestEncryptedSnapshotKey({
      ...options,maxPages:3,fetchImpl:async()=>{n++;return reply(n);}
    }),e=>e.code===code);
  }
  await assert.rejects(discoverLatestEncryptedSnapshotKey({
    ...options,maxPages:1,fetchImpl:async()=>page([old],{is_truncated:true,cursor:'next'}),
  }),e=>e.code==='ISOLATED_R2_LIST_PAGE_LIMIT');
});
test('unbounded response body and invalid credentials never yield a candidate',async()=>{
  await assert.rejects(discoverLatestEncryptedSnapshotKey({
    ...options,fetchImpl:async()=>new Response('x'.repeat(2*1024*1024+1)),
  }),e=>e.code==='ISOLATED_R2_LIST_BODY_TOO_LARGE');
  for(const cfg of [{accountId:'bad'}, {apiToken:''}, {maxPages:0}]) {
    await assert.rejects(discoverLatestEncryptedSnapshotKey({...options,...cfg,fetchImpl:async()=>{throw Error('not reached')}}),
      e=>e.code==='ISOLATED_R2_LIST_CONFIG_INVALID');
  }
});

test('manual main-branch restore stays read-only and runs targeted checks without full-suite delay', async()=>{
  const {readFile}=await import('node:fs/promises');
  const workflow=await readFile(new URL('../../.github/workflows/mel-res-05-encrypted-backup-ci.yml',import.meta.url),'utf8');
  const router=await readFile(new URL('../../.github/workflows/linux-contracts-ci.yml',import.meta.url),'utf8');
  const {families}=await import('../../scripts/ci/linux-contracts-plan.mjs');
  assert.doesNotMatch(workflow,/^  pull_request:/m);
  assert.doesNotMatch(workflow,/run: npm test/);
  const family=families.find(f=>f.name==='mel-res-05-encrypted-backup-ci');
  assert.ok(family?.full&&family?.security&&family?.check&&family?.install);
  assert.ok(family.tests.includes('tests/maintenance/r2-snapshot-discovery.test.mjs'));
  assert.match(router,/if\(plan\.full\)/);
  assert.match(router,/run\('npm',\['test'\]\)/);
  assert.match(workflow,/schedule:\n\s+- cron: '23 3 \* \* \*'/);
  assert.match(workflow,/group: mel-res-05-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}/);
  assert.match(workflow,/cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/);
  assert.match(workflow,/isolated-snapshot-restore:\n\s+if: \(github\.event_name == 'workflow_dispatch' \|\| github\.event_name == 'schedule'\) && github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow,/concurrency:\n\s+group: mel-isolated-snapshot-restore\n\s+cancel-in-progress: false/);
  assert.match(workflow,/MEL_RESTORE_SNAPSHOT_KEY: \$\{\{ inputs\.snapshot_key \}\}/);
  assert.match(workflow,/needs: encrypted-backup/);
  assert.match(workflow,/run: node scripts\/runtime-security-gate\.mjs/);
  assert.match(workflow,/run: node release-tools\/predeploy-backup-refresh\/isolated-restore-runner\.mjs/);
  assert.doesNotMatch(workflow,/run:\s*(?:wrangler deploy|npm run deploy|git push)/);
});

test('auto restore checks decrypted snapshot age, not just the R2 object modification date',async()=>{
  const {requireFreshDecryptedSnapshot,DEFAULT_AUTO_RESTORE_MAX_AGE_MS}=await import('../../release-tools/predeploy-backup-refresh/r2-snapshot-discovery.mjs');
  const now=options.now;
  assert.equal(requireFreshDecryptedSnapshot({createdAt:'2026-11-03T21:00:00.000Z'},{now}),true);
  assert.equal(requireFreshDecryptedSnapshot({createdAt:new Date(now-DEFAULT_AUTO_RESTORE_MAX_AGE_MS).toISOString()},{now}),true);
  for(const createdAt of [
    '2026-10-29T21:00:00.000Z',
    new Date(now+60_000).toISOString(),
  ]) assert.throws(()=>requireFreshDecryptedSnapshot({createdAt},{now}),e=>e.code==='ISOLATED_R2_SNAPSHOT_STALE');
  for(const value of [{},{createdAt:'invalid'},{createdAt:'2026-11-03T21:00:00+00:00'}])
    assert.throws(()=>requireFreshDecryptedSnapshot(value,{now}),e=>e.code==='ISOLATED_R2_SNAPSHOT_TIMESTAMP_INVALID');
  assert.throws(()=>requireFreshDecryptedSnapshot({createdAt:new Date(now).toISOString()},{now,maxAgeMs:0}),e=>e.code==='ISOLATED_R2_SNAPSHOT_FRESHNESS_CONFIG_INVALID');
  const {readFileSync}=await import('node:fs');
  const runner=readFileSync(new URL('../../release-tools/predeploy-backup-refresh/isolated-restore-runner.mjs',import.meta.url),'utf8');
  assert.match(runner,/const autoSelected=!key/);
  assert.match(runner,/restoreEncryptedSystemSnapshot\(\{reader,key,autoSelected,/);
  const pipeline=readFileSync(new URL('../../release-tools/predeploy-backup-refresh/restore-encrypted-system.mjs',import.meta.url),'utf8');
  assert.match(pipeline,/if\(autoSelected\)requireFreshDecryptedSnapshot\(snapshot\)/);
  assert.ok(pipeline.indexOf('requireFreshDecryptedSnapshot(snapshot)')<pipeline.indexOf("stage('RESTORE')"));
});

test('optional truncation flag with a valid cursor continues until explicit completion',async()=>{
  const recent=entry('recent','2026-11-03T20:30:00Z');
  let calls=0;
  const key=await discoverLatestEncryptedSnapshotKey({...options,fetchImpl:async url=>{
    calls++;
    if(calls===1)return new Response(JSON.stringify({success:true,result:[],result_info:{cursor:'next'}}));
    assert.equal(new URL(url).searchParams.get('cursor'),'next');
    return page([recent]);
  }});
  assert.equal(calls,2);
  assert.equal(key,recent.key);
});
test('absent or contradictory pagination remains fail closed with content-free diagnostics',async()=>{
  for(const [info,code] of [
    [undefined,'ISOLATED_R2_LIST_PAGINATION_METADATA_MISSING'],
    [{cursor:42},'ISOLATED_R2_LIST_CURSOR_INVALID'],
    [{is_truncated:false,cursor:'next'},'ISOLATED_R2_LIST_PAGINATION_CONTRADICTORY'],
    [{cursor:''},'ISOLATED_R2_LIST_TRUNCATION_UNCONFIRMED'],
  ])await assert.rejects(discoverLatestEncryptedSnapshotKey({...options,fetchImpl:async()=>new Response(JSON.stringify({success:true,result:[],result_info:info}))}),e=>e.code===code&&e.message===code);
});

test('newest snapshot above old memory cap is selected; over-limit newest never falls back',async()=>{
 const recent=entry('large','2026-11-03T21:00:00Z',513*1024*1024);
 const older=entry('older','2026-11-03T20:00:00Z');
 assert.equal(await discoverLatestEncryptedSnapshotKey({...options,fetchImpl:async()=>page([older,recent])}),recent.key);
 const over=entry('over','2026-11-03T21:30:00Z',4*1024**3+1);
 await assert.rejects(discoverLatestEncryptedSnapshotKey({...options,fetchImpl:async()=>page([older,recent,over])}),/ISOLATED_R2_SNAPSHOT_SIZE_LIMIT/);
});

test('automatic discovery uses the distinct registered index only for ambiguous R2 pagination',async()=>{
 const {discoverAutomaticEncryptedSnapshot}=await import('../../release-tools/predeploy-backup-refresh/r2-snapshot-discovery.mjs');
 let fallbacks=0;
 const known={key:'backups/system/registered.enc.json',integritySha256:'a'.repeat(64),selectionSource:'REGISTERED_D1_INDEX'};
 const fallback={discoverRegistered:async()=>{fallbacks++;return known;}};
 for(const info of [undefined,{}]){
  const result=await discoverAutomaticEncryptedSnapshot({...options,fetchImpl:async()=>new Response(JSON.stringify({success:true,result:[],result_info:info}))},fallback);
  assert.deepEqual(result,known);
 }
 const complete=await discoverAutomaticEncryptedSnapshot({...options,fetchImpl:async()=>page([entry('recent','2026-11-03T20:30:00Z')])},fallback);
 assert.equal(complete.selectionSource,'COMPLETE_R2_LIST');assert.equal(complete.integritySha256,null);
 for(const response of [new Response('',{status:403}),page([]),page([],{is_truncated:false,cursor:'next'})]){
  await assert.rejects(discoverAutomaticEncryptedSnapshot({...options,fetchImpl:async()=>response},fallback));
 }
 assert.equal(fallbacks,2);
});
test('registered fallback selects exactly one fresh encrypted verified row with fixed read-only SQL',async()=>{
 const {discoverLatestRegisteredEncryptedSnapshot}=await import('../../release-tools/predeploy-backup-refresh/r2-snapshot-discovery.mjs');
 const date='2026-11-03T21:00:00.000Z';
 const row={id:'registered',object_key:'backups/system/registered.enc.json',created_at:Date.parse(date),snapshot_created_at:date,integrity_sha256:'a'.repeat(64),restore_integrity_sha256:'a'.repeat(64),verified:1,encrypted:1,restore_verified:1};
 const db={...options,databaseId:'a'.repeat(8)+'-aaaa-aaaa-aaaa-'+'a'.repeat(12)};
 const body=(rows,meta={changes:0,rows_written:0,changed_db:false})=>new Response(JSON.stringify({success:true,result:[{success:true,results:rows,meta}]}));
 const result=await discoverLatestRegisteredEncryptedSnapshot({...db,fetchImpl:async(url,init)=>{
  assert.equal(new URL(url).hostname,'api.cloudflare.com');
  assert.match(new URL(url).pathname,/\/d1\/database\/[^/]+\/query$/);
  assert.equal(init.method,'POST');assert.equal(init.redirect,'error');
  const sql=JSON.parse(init.body).sql;
  assert.match(sql,/^SELECT id, object_key, created_at/);
  assert.match(sql,/ORDER BY created_at DESC, id DESC LIMIT 1$/);
  assert.doesNotMatch(sql,/;|\b(?:UPDATE|DELETE|INSERT|CREATE|DROP|PRAGMA)\b/i);
  return body([row]);
 }});
 assert.deepEqual(result,{key:row.object_key,integritySha256:row.integrity_sha256,selectionSource:'REGISTERED_D1_INDEX'});
 for(const invalid of [{...row,object_key:'backups/system/other.enc.json'},{...row,verified:0},{...row,restore_verified:0},{...row,restore_integrity_sha256:'b'.repeat(64)},{...row,created_at:row.created_at+1}]){
  await assert.rejects(discoverLatestRegisteredEncryptedSnapshot({...db,fetchImpl:async()=>body([invalid])}),/ISOLATED_REGISTERED_BACKUP_METADATA_INVALID/);
 }
 const stale='2026-10-29T21:00:00.000Z';
 await assert.rejects(discoverLatestRegisteredEncryptedSnapshot({...db,fetchImpl:async()=>body([{...row,snapshot_created_at:stale,created_at:Date.parse(stale)}])}),/ISOLATED_R2_SNAPSHOT_STALE/);
 await assert.rejects(discoverLatestRegisteredEncryptedSnapshot({...db,fetchImpl:async()=>body([row,row])}),/ISOLATED_REGISTERED_BACKUP_RESPONSE_INVALID/);
 await assert.rejects(discoverLatestRegisteredEncryptedSnapshot({...db,fetchImpl:async()=>body([row],{rows_written:1})}),/ISOLATED_REGISTERED_BACKUP_RESPONSE_INVALID/);
});
test('registered automatic fallback retains authenticated snapshot binding and explicitly labels the source',async()=>{
 const {readFile}=await import('node:fs/promises');
 const runner=await readFile(new URL('../../release-tools/predeploy-backup-refresh/isolated-restore-runner.mjs',import.meta.url),'utf8');
 const pipeline=await readFile(new URL('../../release-tools/predeploy-backup-refresh/restore-encrypted-system.mjs',import.meta.url),'utf8');
 assert.match(runner,/restoreEncryptedSystemSnapshot\(\{reader,key,autoSelected,expectedIntegritySha256,/);
 assert.match(runner,/complete_r2_listing_verified:selectionSource==='COMPLETE_R2_LIST'/);
 assert.match(runner,/automatic_freshness_enforced:autoSelected/);
 assert.match(pipeline,/snapshot\.integritySha256!==expectedIntegritySha256/);
 assert.ok(pipeline.indexOf('ISOLATED_REGISTERED_BACKUP_INTEGRITY_MISMATCH')<pipeline.indexOf("stage('RESTORE')"));
});
