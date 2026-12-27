import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createModuleLabPrivateEndpoint,createModuleLabPrivateTransport} from '../src/modules/module-lab-private-transport.js';
const URL='https://module-lab.internal/v1/generate',header='x-mel-module-lab-request-sha256';
const body=()=>({schema:'mel.module-lab.isolated-generation/v1',expires_at:Date.now()+60_000,cloud_fallback_allowed:false});
const sha=b=>createHash('sha256').update(b).digest('hex');
const bytes=o=>new TextEncoder().encode(JSON.stringify(o));
const stream=(data,empty=false,tiny=false)=>new ReadableStream({start(c){if(empty)c.enqueue(new Uint8Array());if(tiny){for(const b of data)c.enqueue(Uint8Array.of(b))}else c.enqueue(data);c.close()}});
function endpoint(){let calls=0;const ep=createModuleLabPrivateEndpoint({authorize:async()=>true,generator:{async generateCandidate(){calls++;return {candidate:'fixture'}}}});return{ep,count:()=>calls}}
function request(b,empty=false,tiny=false){return new Request(URL,{method:'POST',headers:{'content-type':'application/json',[header]:sha(b)},body:stream(b,empty,tiny),duplex:'half'})}
test('Lab empty fragment before valid request is rejected before generation',async()=>{const f=endpoint();const res=await f.ep.fetch(request(bytes(body()),true));assert.equal(res.status,409);assert.equal(f.count(),0)});
test('Lab empty fragment before correlated response is refused',async()=>{const transport=createModuleLabPrivateTransport({async fetch(_,o){return new Response(stream(bytes({candidate:'fixture'}),true),{headers:{'content-type':'application/json',[header]:o.headers[header]}})}});await assert.rejects(transport.generateCandidate(body()),{code:'MODULE_LAB_PRIVATE_TRANSPORT_FORMAT'})});
test('Lab legitimate fragmented request and response remain accepted',async()=>{const f=endpoint();const t=createModuleLabPrivateTransport({async fetch(_,o){const req=request(o.body,false,true);const res=await f.ep.fetch(req);assert.equal(res.status,200);return new Response(stream(new Uint8Array(await res.arrayBuffer()),false,true),{headers:res.headers})}});assert.deepEqual(await t.generateCandidate(body()),{candidate:'fixture'});assert.equal(f.count(),1)});
