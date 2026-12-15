import test from 'node:test';
import assert from 'node:assert/strict';
import {__autonomousTest as discovery} from '../src/continuity/autonomous-repositories.js';
import {__shardvaultTest as runtime} from '../src/continuity/shardvault-runtime.js';

const endpoint={id:'pst-rs-abhicracker-public',adapter:'pst_rs_b64',backend:'http',urlTemplate:'https://pst.rs.abhicracker.com/?mel_object={objectId}',maxBytes:1048576};
const raw='https://pst.rs.abhicracker.com/raw/probe-id';
const payload=Uint8Array.of(0,1,254,255);
for(const [name,write,read] of [
  ['discovery',()=>discovery.candidateWrite(endpoint,endpoint.urlTemplate.replace('{objectId}','probe'),payload,'probe',{}),()=>discovery.candidateReadBytes(endpoint,raw)],
  ['runtime',()=>runtime.upload({},endpoint,'probe',payload),()=>runtime.download({},endpoint,'probe',{remoteUrl:raw})]
]){
  test(name+' requests raw text and rejects truncated writes and non-raw content',async(t)=>{
    let status=201,body='AAH-_w';
    t.mock.method(globalThis,'fetch',async(url,options)=>{
      if(options.method==='POST'){
        assert.equal(options.headers.accept,'application/json');
        assert.equal(options.headers['x-paste-ttl'],'1y');
        assert.equal(options.body,'AAH-_w');
        return new Response(JSON.stringify({id:'probe-id'}),{status,headers:{'content-type':'application/json'}});
      }
      assert.equal(String(url),raw);
      assert.equal(options.headers.accept,'text/plain');
      return new Response(body,{status:200,headers:{'content-type':'text/plain'}});
    });
    const locator=await write();
    assert.equal(locator.readUrl??locator.remoteUrl,raw);
    assert.deepEqual(await read(),payload);
    body='{"content":"AAH-_w"}';
    await assert.rejects(read,/PST_RS_RAW_CONTENT_INVALID/);
    status=206;
    await assert.rejects(write,/206/);
  });
}
test('representative probe accounts for base64 expansion below provider capacity',()=>{
  const limit=discovery.representativeChunkLimit(endpoint);
  assert.ok(Math.ceil(limit*4/3)<=endpoint.maxBytes);
});
