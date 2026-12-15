import test from 'node:test';
import assert from 'node:assert/strict';
import {writePasters,readPasters,deletePastersProbe,PASTERS_MAX_RAW_BYTES,PASTERS_MAX_ENCODED_BYTES} from '../src/continuity/shardvault-pasters-adapter.js';
import {__autonomousTest as discovery} from '../src/continuity/autonomous-repositories.js';
import {__shardvaultTest as runtime} from '../src/continuity/shardvault-runtime.js';

const endpoint={id:'pasters-io-public',adapter:'pasters_io_b64',backend:'http',urlTemplate:'https://pasters.io/?mel_object={objectId}',maxBytes:PASTERS_MAX_ENCODED_BYTES,expectedRetentionDays:365};
const raw='https://pasters.io/probeId', deletion='https://pasters.io/d/deleteToken', payload=Uint8Array.of(0,1,254,255);
test('documented exact raw contract, retention and synthetic deletion',async(t)=>{
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    calls.push([String(url),options.method]);
    assert.equal(options.redirect,'manual');
    if(options.method==='POST'){
      assert.equal(String(url),'https://pasters.io/?expires=1y');
      assert.equal(options.body,'AAH-_w');
      assert.equal(options.headers['content-type'],'application/octet-stream');
      return new Response(raw,{status:201,headers:{'X-Delete-Url':deletion}});
    }
    if(options.method==='DELETE'){assert.equal(String(url),deletion);return new Response(null,{status:204});}
    assert.equal(String(url),raw);
    return new Response('AAH-_w',{headers:{'content-type':'text/plain','X-Paste-Expires-In':'365'}});
  });
  const result=await discovery.candidateWrite(endpoint,raw,payload,'probe',{});
  assert.equal(result.readUrl,raw);
  assert.deepEqual(await discovery.candidateReadBytes(endpoint,raw),payload);
  await deletePastersProbe(result.deleteUrl);
  const saved=await runtime.upload({},endpoint,'probe',payload);
  assert.deepEqual(saved,{remoteUrl:raw});
  assert.deepEqual(await runtime.download({},endpoint,'probe',saved),payload);
  assert.deepEqual(calls.map(x=>x[1]),['POST','GET','DELETE','POST','GET']);
});
test('partial writes cleaned up, 429 not retried, untrusted locators refused',async(t)=>{
  let status=206,calls=0;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    calls++;
    if(options.method==='DELETE')return new Response(null,{status:204});
    return new Response(raw,{status,headers:status===206?{'X-Delete-Url':deletion}:{}});
  });
  await assert.rejects(()=>writePasters('AAH-_w'),/206/);
  assert.equal(calls,2);
  status=429;await assert.rejects(()=>writePasters('AAH-_w'),/429/);assert.equal(calls,3);
  await assert.rejects(()=>readPasters('https://other.invalid/probe'),/LOCATOR_INVALID/);
  assert.equal(calls,3);
});
test('raw body and minimum retention fail closed; restore still reads older valid fragments',async(t)=>{
  let body='AAH-_w',days='89',type='text/plain';
  t.mock.method(globalThis,'fetch',async()=>new Response(body,{headers:{'content-type':type,'X-Paste-Expires-In':days}}));
  await assert.rejects(()=>readPasters(raw,{minRetentionDays:90}),/RETENTION_UNPROVEN/);
  assert.equal(await readPasters(raw),'AAH-_w');
  days='365';body='{"content":"AAH-_w"}';
  await assert.rejects(()=>readPasters(raw,{minRetentionDays:90}),/RAW_CONTENT_INVALID/);
  body='AAH-_w';type='text/html';
  await assert.rejects(()=>readPasters(raw),/RAW_CONTENT_INVALID/);
});
test('representative chunk cap uses only the proven synthetic capacity',()=>{
  assert.equal(discovery.representativeChunkLimit(endpoint),PASTERS_MAX_RAW_BYTES);
  assert.equal(Math.ceil(PASTERS_MAX_RAW_BYTES*4/3),PASTERS_MAX_ENCODED_BYTES);
});
