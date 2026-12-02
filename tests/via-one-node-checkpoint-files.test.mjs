import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openCheckpointSource,createAtomicCheckpointSink} from '../src/via-one/node-checkpoint-files.js';
test('file source reads exact bounded slices and detects changes',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'via-test-'));let source;
 try{const p=join(dir,'input');await writeFile(p,Uint8Array.of(1,2,3));source=await openCheckpointSource(p);
 assert.equal(source.size,3);assert.deepEqual(await source.read(1,2),Uint8Array.of(2,3));
 await assert.rejects(source.read(2,2),{code:'VIA_LOCAL_READ_RANGE_INVALID'});
 await writeFile(p,Uint8Array.of(1,2,3,4));
 await assert.rejects(source.assertUnchanged(),{code:'VIA_LOCAL_SOURCE_CHANGED'});
 }finally{await source?.close();await rm(dir,{recursive:true,force:true});}
});
test('atomic restore publishes complete bytes and removes staging',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'via-test-')),target=join(dir,'restored'),sink=createAtomicCheckpointSink(target);
 try{await sink.begin({size:3});await sink.write(0,Uint8Array.of(1,2));await sink.write(2,Uint8Array.of(3));
 await assert.rejects(readFile(target),{code:'ENOENT'});await sink.commit();
 assert.deepEqual(await readFile(target),Buffer.from([1,2,3]));assert.deepEqual(await readdir(dir),['restored']);
 }finally{await sink.abort();await rm(dir,{recursive:true,force:true});}
});
test('existing file is never overwritten; partial transfer is cleaned',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'via-test-')),target=join(dir,'existing');
 const sink=createAtomicCheckpointSink(target);
 try{await writeFile(target,'keep');await sink.begin({size:2});await sink.write(0,Uint8Array.of(1));
 await assert.rejects(sink.commit(),{code:'VIA_LOCAL_INCOMPLETE'});await sink.write(1,Uint8Array.of(2));
 await assert.rejects(sink.commit(),{code:'EEXIST'});await sink.abort();
 assert.equal(await readFile(target,'utf8'),'keep');assert.deepEqual(await readdir(dir),['existing']);
 }finally{await sink.abort();await rm(dir,{recursive:true,force:true});}
});
