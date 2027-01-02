import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runExpiredMediaCleanup } from '../src/media/media-vault-cleanup.js';

test('media cleanup skips cleanly when R2 is unavailable', async () => {
  const result = await runExpiredMediaCleanup({ MELITURGOS_USER:'adrien' });
  assert.equal(result.ok, true);
  assert.equal(result.skipped, true);
  assert.equal(result.deleted, 0);
});

test('media cleanup deletes only expired objects owned by current owner', async () => {
  const deleted=[];
  const now=Date.parse('2026-10-01T00:00:00Z');
  const env={
    MELITURGOS_USER:'adrien',
    MEDIA_BUCKET:{
      async list(options){
        assert.ok(['uploads/','computer/screenshots/'].includes(options.prefix));
        assert.deepEqual(options.include,['customMetadata']);
        return {
          truncated:false,
          objects:[
            {key:'uploads/old.bin',customMetadata:{owner:'adrien',expiresAt:'2026-09-30T23:59:59Z'}},
            {key:'uploads/future.bin',customMetadata:{owner:'adrien',expiresAt:'2026-10-02T00:00:00Z'}},
            {key:'uploads/other.bin',customMetadata:{owner:'other',expiresAt:'2026-09-30T23:59:59Z'}},
            {key:'uploads/legacy.bin',customMetadata:{owner:'adrien'}},
            {key:'computer/screenshots/pc-1/cmd-old.png',customMetadata:{owner:'adrien',expiresAt:'2026-09-30T23:59:59Z'}},
            {key:'computer/screenshots/pc-1/cmd-future.png',customMetadata:{owner:'adrien',expiresAt:'2026-10-02T00:00:00Z'}},
            {key:'computer/screenshots/pc-2/cmd-other.png',customMetadata:{owner:'other',expiresAt:'2026-09-30T23:59:59Z'}},
          ].filter(object=>object.key.startsWith(options.prefix)),
        };
      },
      async delete(keys){ deleted.push(...keys); },
    },
  };

  const result=await runExpiredMediaCleanup(env,{now});
  assert.deepEqual(deleted,['uploads/old.bin','computer/screenshots/pc-1/cmd-old.png']);
  assert.equal(result.scanned,7);
  assert.equal(result.deleted,2);
  assert.equal(result.status,'MEDIA_CLEANUP_COMPLETE');
});

test('media cleanup scan stays bounded', async () => {
  const requestedLimits=[];
  const env={
    MELITURGOS_USER:'adrien',
    MEDIA_BUCKET:{
      async list(options){
        requestedLimits.push(options.limit);
        return {
          truncated:false,
          objects:Array.from({length:3},(_,i)=>({
            key:options.prefix+i+'.bin',
            customMetadata:{owner:'adrien',expiresAt:'2026-09-30T00:00:00Z'},
          })).slice(0,options.limit),
        };
      },
      async delete(){},
    },
  };
  const result=await runExpiredMediaCleanup(env,{now:Date.parse('2026-10-01T00:00:00Z'),maxObjects:3});
  assert.deepEqual(requestedLimits,[2,1]);
  assert.equal(result.scanned,3);
  assert.equal(result.deleted,3);
});

test('hourly maintenance wires the Media Vault cleanup into the canonical Worker', async () => {
  const source=await readFile(new URL('../src/index.js',import.meta.url),'utf8');
  assert.match(source,/import \{ runExpiredMediaCleanup \} from "\.\/media\/media-vault-cleanup\.js";/);
  assert.match(source,/runExpiredMediaCleanup\(env\)\.catch/);
  assert.match(source,/\[MEL MediaVault\] expired media cleanup failed/);
});

test('E06 progress survives across sweeps and a rejected deletion does not advance either prefix',async t=>{
  const {sqliteD1}=await import('./helpers/sqlite-d1.mjs');
  const DB=sqliteD1();t.after(()=>DB.close());
  let fail=true;
  const removed=[];
  const env={DB,MEDIA_BUCKET:{
    async list({prefix,cursor,limit}){
      if(!cursor)return {truncated:true,cursor:prefix+'next',objects:Array.from({length:limit},(_,i)=>({key:prefix+i}))};
      assert.equal(cursor,prefix+'next');
      return {truncated:false,objects:[{key:prefix+'expired',customMetadata:{owner:'owner',expiresAt:'2026-01-01T00:00:00Z'}}]};
    },
    async delete(keys){if(fail)throw new Error('offline');removed.push(...keys);}
  }};
  const sweep=()=>runExpiredMediaCleanup(env,{now:Date.parse('2027-01-01T00:00:00Z')});
  const first=await sweep();
  assert.equal(first.scanned,1000);assert.equal(first.has_more,true);
  await assert.rejects(sweep(),/offline/);
  fail=false;
  assert.equal((await sweep()).has_more,false);
  assert.deepEqual(removed,['uploads/expired','computer/screenshots/expired']);
  assert.equal((await sweep()).scanned,1000);
});
