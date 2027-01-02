import test from 'node:test';
import assert from 'node:assert/strict';

import {
  R2_BYTE_BACKUP_SCHEMA,
  backupR2ObjectBytes,
  restoreR2ObjectBytes,
} from '../src/backup/r2-byte-backup.js';

class FakeBucket {
  constructor(seed={}) {
    this.objects=new Map();
    for(const [key,value] of Object.entries(seed)) this.objects.set(key,{bytes:new TextEncoder().encode(value),httpMetadata:{contentType:'text/plain'}});
  }
  async list({prefix='',cursor}={}) {
    const keys=[...this.objects.keys()].filter(key=>key.startsWith(prefix)).sort();
    const start=cursor?Number(cursor):0;
    const page=keys.slice(start,start+2);
    const next=start+page.length;
    return {
      objects:page.map(key=>({key,size:this.objects.get(key).bytes.byteLength,etag:'etag-'+key,uploaded:'2026-09-26T00:00:00.000Z'})),
      truncated:next<keys.length,
      cursor:next<keys.length?String(next):undefined,
    };
  }
  async get(key) {
    const row=this.objects.get(key);
    if(!row) return null;
    const bytes=new Uint8Array(row.bytes);
    return {
      httpMetadata:row.httpMetadata,
      customMetadata:row.customMetadata,
      async arrayBuffer(){return bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);},
    };
  }
  async put(key,value,options={}) {
    const bytes=value instanceof Uint8Array?new Uint8Array(value):new Uint8Array(value);
    this.objects.set(key,{bytes,httpMetadata:options?.httpMetadata||null,customMetadata:options?.customMetadata||null});
  }
  async delete(key){this.objects.delete(key);}
}

test('GEN2-47 copies every non-backup R2 object and verifies exact bytes',async()=>{
  const bucket=new FakeBucket({
    'media/a.txt':'alpha',
    'docs/b.txt':'beta',
    'backups/system/old.json':'must-skip',
  });
  const out=await backupR2ObjectBytes(bucket,{snapshotId:'system-test'});
  assert.equal(out.type,R2_BYTE_BACKUP_SCHEMA);
  assert.equal(out.objectCount,2);
  assert.deepEqual(out.objects.map(row=>row.key),['docs/b.txt','media/a.txt']);
  assert.ok(out.objects.every(row=>row.backup_key.startsWith('backups/system/r2-bytes/system-test/')));
  assert.equal(out.totalBytes,9);
  for(const row of out.objects) assert.ok(bucket.objects.has(row.backup_key));
});

test('GEN2-47 restores copied R2 bytes into an isolated target and verifies hashes',async()=>{
  const source=new FakeBucket({'media/a.txt':'alpha','docs/b.txt':'beta'});
  const manifest=await backupR2ObjectBytes(source,{snapshotId:'restore-test'});
  const target=new FakeBucket();
  const restored=await restoreR2ObjectBytes(source,target,manifest,{targetPrefix:'drill/'});
  assert.equal(restored.status,'RESTORED_VERIFIED');
  assert.equal(restored.objectCount,2);
  assert.equal(new TextDecoder().decode(target.objects.get('drill/media/a.txt').bytes),'alpha');
  assert.equal(new TextDecoder().decode(target.objects.get('drill/docs/b.txt').bytes),'beta');
});

test('GEN2-47 fails closed and cleans partial copies when an object exceeds bound',async()=>{
  const bucket=new FakeBucket({'a':'ok','b':'this-is-too-large'});
  await assert.rejects(
    ()=>backupR2ObjectBytes(bucket,{snapshotId:'bounded',maxObjectBytes:5}),
    error=>error?.code==='BACKUP_R2_OBJECT_BYTE_LIMIT',
  );
  assert.equal([...bucket.objects.keys()].some(key=>key.startsWith('backups/system/r2-bytes/bounded/')),false);
});

test('GEN2-47 restore refuses tampered backup bytes and cleans target writes',async()=>{
  const source=new FakeBucket({'a':'alpha','b':'beta'});
  const manifest=await backupR2ObjectBytes(source,{snapshotId:'tamper'});
  const victim=manifest.objects.find(row=>row.key==='b');
  source.objects.get(victim.backup_key).bytes=new TextEncoder().encode('evil');
  const target=new FakeBucket();
  await assert.rejects(
    ()=>restoreR2ObjectBytes(source,target,manifest,{targetPrefix:'drill/'}),
    error=>['BACKUP_R2_OBJECT_SIZE_MISMATCH','BACKUP_R2_COPY_INTEGRITY_MISMATCH'].includes(error?.code),
  );
  assert.equal([...target.objects.keys()].some(key=>key.startsWith('drill/')),false);
});

test('bounded parallel restore preserves input ordering and verified bytes',async()=>{
 const source=new FakeBucket(Object.fromEntries(Array.from({length:8},(_,i)=>['key-'+i,'value-'+i])));
 const manifest=await backupR2ObjectBytes(source,{snapshotId:'parallel-test'});
 let active=0,maximum=0;const get=source.get.bind(source);
 source.get=async key=>{active++;maximum=Math.max(maximum,active);await new Promise(resolve=>setImmediate(resolve));active--;return get(key);};
 const target=new FakeBucket();
 const result=await restoreR2ObjectBytes(source,target,manifest,{concurrency:4});
 assert.equal(maximum,4);assert.equal(result.objectCount,8);
 assert.deepEqual(result.objects.map(x=>x.key),manifest.objects.map(x=>x.key));
 for(const descriptor of manifest.objects)assert.deepEqual(target.objects.get(descriptor.key).bytes,source.objects.get(descriptor.key).bytes);
});

test('parallel restore waits for in-flight writes before rollback and stops scheduling on failure',async()=>{
 const source=new FakeBucket({first:'first',second:'second',third:'third'});
 const manifest=await backupR2ObjectBytes(source,{snapshotId:'rollback-test'});
 let releaseSecond,startSecond,writeSecond;
 const secondStarted=new Promise(resolve=>{startSecond=resolve;});
 const secondWritten=new Promise(resolve=>{writeSecond=resolve;});
 const gate=new Promise(resolve=>{releaseSecond=resolve;});
 const original=source.get.bind(source),calls=[];
 source.get=async key=>{
  calls.push(key);if(key===manifest.objects[0].backup_key)throw Error('SYNTHETIC_READ_FAILED');
  startSecond();await gate;return original(key);
 };
 const target=new FakeBucket(),put=target.put.bind(target);
 target.put=async(...args)=>{await put(...args);writeSecond();};
 const rejection=assert.rejects(restoreR2ObjectBytes(source,target,manifest,{concurrency:2}),/SYNTHETIC_READ_FAILED/);
 await secondStarted;releaseSecond();await secondWritten;await rejection;
 assert.equal(calls.length,2);assert.equal(target.objects.size,0);
});

test('parallel restore never converts a falsy provider rejection into success',async()=>{
 for(const rejected of [null,undefined,false,0,'']){
  const source=new FakeBucket({a:'one'}),target=new FakeBucket();
  const manifest=await backupR2ObjectBytes(source,{snapshotId:'reject-test'});
  source.get=async()=>{throw rejected;};
  await assert.rejects(restoreR2ObjectBytes(source,target,manifest,{concurrency:4}),error=>error===rejected);
  assert.equal(target.objects.size,0);
 }
});

test('restore refuses target collisions without overwriting or deleting pre-existing data',async()=>{
 const source=new FakeBucket({a:'new',z:'another'}),target=new FakeBucket({a:'keep',unrelated:'keep-too'});
 const manifest=await backupR2ObjectBytes(source,{snapshotId:'collision-test'});
 await assert.rejects(restoreR2ObjectBytes(source,target,manifest,{concurrency:4}),error=>error?.code==='BACKUP_R2_RESTORE_TARGET_NOT_EMPTY');
 assert.deepEqual([...target.objects.keys()].sort(),['a','unrelated']);
 assert.equal(new TextDecoder().decode(target.objects.get('a').bytes),'keep');
});

test('backup preserves a pre-existing destination instead of overwriting or deleting it',async()=>{
 const bucket=new FakeBucket({a:'original'});
 const manifest=await backupR2ObjectBytes(bucket,{snapshotId:'existing-destination'});
 const destination=manifest.objects[0].backup_key;
 const saved=new Uint8Array(bucket.objects.get(destination).bytes);
 await assert.rejects(backupR2ObjectBytes(bucket,{snapshotId:'existing-destination'}),error=>error?.code==='BACKUP_R2_COPY_TARGET_NOT_EMPTY');
 assert.deepEqual(bucket.objects.get(destination).bytes,saved);
 assert.equal(new TextDecoder().decode(bucket.objects.get('a').bytes),'original');
});

test('backup removes the attempted destination even when put writes then rejects',async()=>{
 const bucket=new FakeBucket({a:'original'}),put=bucket.put.bind(bucket);
 bucket.put=async(...args)=>{await put(...args);throw Error('SYNTHETIC_WRITE_RESPONSE_LOST');};
 await assert.rejects(backupR2ObjectBytes(bucket,{snapshotId:'partial-write'}),/SYNTHETIC_WRITE_RESPONSE_LOST/);
 assert.deepEqual([...bucket.objects.keys()],['a']);
});

test('backup does not alias long R2 keys with the same prefix and identical contents',async()=>{
 const prefix='media/'+('x'.repeat(100))+'/';
 const keys=[prefix+'alpha.json',prefix+'beta.json'];
 const bucket=new FakeBucket(Object.fromEntries(keys.map(key=>[key,'identical'])));
 const manifest=await backupR2ObjectBytes(bucket,{snapshotId:'long-key-collision'});
 assert.equal(manifest.objectCount,keys.length);
 assert.equal(new Set(manifest.objects.map(row=>row.backup_key)).size,keys.length);
 assert.equal(new Set(manifest.objects.map(row=>row.sha256)).size,1);
 const target=new FakeBucket();
 const restored=await restoreR2ObjectBytes(bucket,target,manifest,{concurrency:2});
 assert.equal(restored.objectCount,keys.length);
 assert.equal(restored.totalBytes,18);
 for(const key of keys)assert.deepEqual(target.objects.get(key).bytes,bucket.objects.get(key).bytes);
});

test('recovery sidecar copies distinct long keys concurrently, keeps refusal on reuse, and restores them',async()=>{
 const {default:sidecar}=await import('../release-tools/predeploy-backup-refresh/worker.js');
 const {copyR2Inventory}=await import('../release-tools/predeploy-backup-refresh/r2-copy.mjs');
 const {createHash}=await import('node:crypto');
 const hash=value=>createHash('sha256').update(value).digest('hex');
 const prefix='media/'+('x'.repeat(100))+'/';
 const keys=['alpha','beta','gamma','delta'].map(name=>prefix+name+'.json');
 const bucket=new FakeBucket(Object.fromEntries(keys.map(key=>[key,'identical'])));
 const underlyingGet=bucket.get.bind(bucket);
 bucket.get=async key=>{
  const object=await underlyingGet(key);
  return object?{...object,etag:'etag-'+key,size:bucket.objects.get(key).bytes.byteLength}:null;
 };
 const token='local-fixture-not-a-real-token-000000000000';
 const env={MEDIA_BUCKET:bucket,MEL_PREDEPLOY_BACKUP_REFRESH_TOKEN:token};
 const snapshotId='system-20261229230000000';
 const objects=keys.map(key=>({key,size:9,etag:'etag-'+key}));
 const inventory={objectCount:objects.length,objects};
 const request=async(input,supplied=token)=>{
  const response=await sidecar.fetch(new Request('https://fixture.invalid/r2-copy',{
   method:'POST',headers:{'content-type':'application/json','x-mel-predeploy-backup-refresh':supplied},
   body:JSON.stringify(input),
  }),env);
  return {status:response.status,body:await response.json()};
 };
 const first={snapshot_id:snapshotId,...objects[0]};
 assert.equal((await request(first,'invalid')).status,401);
 const manifest=await copyR2Inventory({
  inventory,snapshotId,recovery:true,
  copyObject:async input=>{
   const result=await request(input);
   assert.equal(result.status,200,result.body.status);
   return result.body;
  },
 });
 assert.equal(new Set(manifest.objects.map(row=>row.backup_key)).size,4);
 for(const row of manifest.objects)assert.equal(bucket.objects.get(row.backup_key).customMetadata.mel_source_key_sha256,hash(row.key));
 const saved=manifest.objects.map(row=>new Uint8Array(bucket.objects.get(row.backup_key).bytes));
 const repeated=await request(first);
 assert.equal(repeated.status,409);
 assert.equal(repeated.body.status,'BACKUP_R2_COPY_TARGET_NOT_EMPTY');
 manifest.objects.forEach((row,index)=>assert.deepEqual(bucket.objects.get(row.backup_key).bytes,saved[index]));
 const target=new FakeBucket();
 const restoration=await restoreR2ObjectBytes(bucket,target,manifest,{concurrency:4});
 assert.equal(restoration.objectCount,4);
 assert.equal(restoration.totalBytes,36);
 for(const key of keys)assert.deepEqual(target.objects.get(key).bytes,bucket.objects.get(key).bytes);
});

test('restore continues to read the opaque destination key recorded by older manifests',async()=>{
 const {createHash}=await import('node:crypto');
 const oldKey='backups/system/r2-bytes/legacy/0123456789abcdef01234567-bWVkaWEvYS50eHQ.bin';
 const source=new FakeBucket({[oldKey]:'historical'});
 const target=new FakeBucket();
 const manifest={type:R2_BYTE_BACKUP_SCHEMA,objects:[{
  key:'media/a.txt',backup_key:oldKey,size:10,sha256:createHash('sha256').update('historical').digest('hex'),
 }]};
 const result=await restoreR2ObjectBytes(source,target,manifest);
 assert.equal(result.objectCount,1);
 assert.equal(new TextDecoder().decode(target.objects.get('media/a.txt').bytes),'historical');
});

test('backup preserves exact R2 key bytes, including boundary spaces and Unicode forms',async()=>{
 const keys=['media/a',' media/a','media/a ',' ','media/é','media/e\u0301',' backups/system/legitimate'];
 const bucket=new FakeBucket(Object.fromEntries(keys.map(key=>[key,'identical'])));
 const manifest=await backupR2ObjectBytes(bucket,{snapshotId:'lossless-key'});
 assert.equal(manifest.objectCount,keys.length);
 assert.deepEqual(new Set(manifest.objects.map(row=>row.key)),new Set(keys));
 assert.equal(new Set(manifest.objects.map(row=>row.backup_key)).size,keys.length);
 const target=new FakeBucket();
 const restored=await restoreR2ObjectBytes(bucket,target,manifest,{concurrency:4});
 assert.equal(restored.objectCount,keys.length);
 for(const key of keys)assert.deepEqual(target.objects.get(key).bytes,bucket.objects.get(key).bytes);
});

test('S03 restore checks owner and expiration without copying unrelated custom metadata',async()=>{
  const bucket=new FakeBucket({'uploads/doc':'text'});
  const lifecycle={owner:'owner',expiresAt:'2026-10-12T00:00:00Z'};
  bucket.objects.get('uploads/doc').customMetadata={...lifecycle,unrelated:'omit-this'};
  const snapshot=await backupR2ObjectBytes(bucket,{snapshotId:'s03'});
  assert.equal(JSON.stringify(snapshot).includes('omit-this'),false);
  const target=new FakeBucket();
  const result=await restoreR2ObjectBytes(bucket,target,snapshot);
  assert.deepEqual(target.objects.get(result.objects[0].target_key).customMetadata,lifecycle);
  const lossy=new FakeBucket();
  lossy.put=(key,bytes)=>FakeBucket.prototype.put.call(lossy,key,bytes);
  await assert.rejects(restoreR2ObjectBytes(bucket,lossy,snapshot),/BACKUP_R2_RESTORE_METADATA_MISMATCH/);
  assert.equal(lossy.objects.size,0);
});
