import test from 'node:test';
import assert from 'node:assert/strict';
import {sanitizeMax2Inventory,readMax2OllamaInventory} from '../scripts/read-max2-ollama-inventory.mjs';
import {readMax2OllamaManifestInventory} from '../src/pages/max2-owner-mandate-ui.js';
const tags=()=>({models:[{name:'qwen2.5:1.5b',model:'qwen2.5:1.5b',digest:'a'.repeat(64),size:986000000,private:'omit'},
  {name:'qwen2.5-coder:1.5b',digest:'sha256:'+'b'.repeat(64)},{name:'example-cloud:latest',digest:'c'.repeat(64)}]});
test('local manifest export integrates with existing owner mandate import, no invented digests',()=>{
  const output=sanitizeMax2Inventory(JSON.stringify(tags()));
  assert.equal(output.models.length,2);
  assert.ok(output.models.every(x=>Object.keys(x).sort().join(',')==='digest,model,name'));
  const names=['qwen2.5:1.5b','qwen2.5-coder:1.5b','qwen2.5-coder:1.5b'];
  const manifests=readMax2OllamaManifestInventory(JSON.stringify(output),names);
  assert.deepEqual(manifests,names.map((model,i)=>({model,modelDigest:(i?'b':'a').repeat(64)})));
});
test('reject ambiguous aliases, duplicate names, malformed manifests and oversized inventory',()=>{
  for(const mutate of [x=>x.models.push({...x.models[0],name:'Qwen2.5:1.5b'}),x=>x.models[0].model='wrong',
    x=>x.models[0].digest='short',x=>x.models=null]){
    const x=tags();mutate(x);assert.throws(()=>sanitizeMax2Inventory(JSON.stringify(x)));
  }
  assert.throws(()=>sanitizeMax2Inventory(' '.repeat(262145)));
});
test('fetch performs exactly one GET to fixed loopback endpoint and refuses redirects',async()=>{
  const calls=[];
  const output=await readMax2OllamaInventory({fetchImpl:async(url,options)=>{
    calls.push({url,options});return new Response(JSON.stringify(tags()));
  }});
  assert.equal(output.models.length,2);
  assert.equal(calls.length,1);const {url,options}=calls[0];
  assert.equal(url,'http://127.0.0.1:11434/api/tags');
  assert.equal(options.method,'GET');assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit');
  assert.equal(options.body,undefined);
});
test('unavailable Ollama, oversized HTTP body and network errors do not trigger inference or retry',async()=>{
  for(const respond of [()=>new Response('unavailable',{status:503}),()=>new Response(' '.repeat(262145)),
    ()=>{throw Error('offline');}]){
    let calls=0;
    await assert.rejects(readMax2OllamaInventory({fetchImpl:async()=>{calls++;return respond();}}));
    assert.equal(calls,1);
  }
});
