import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyConfiguredCompanionOAuthOwner as verify} from '../src/devices/companion-mcp-oauth.js';

const resource='https://mel.fixture/mcp',issuer='https://auth.fixture/',owner='fixture-owner';
const request=()=>new Request(resource,{headers:{authorization:'Bearer fixture-token'}});
const expiration=()=>Math.floor(Date.now()/1000)+60;
const serviceEnv=validateToken=>({MCP_OAUTH_VALIDATION_MODE:'service-binding',MCP_RESOURCE_URL:resource,
  MCP_OAUTH_OWNER_SUB:owner,MCP_OAUTH_ISSUER:issuer,AUTH_SERVER:{validateToken}});
const serviceResult=()=>({audience:resource,userId:owner,expiresAt:expiration(),scope:['companion:status']});
const httpEnv={MCP_OAUTH_VALIDATION_MODE:'introspection',MCP_OAUTH_INTROSPECTION_URL:issuer+'introspect',
  MCP_OAUTH_CLIENT_ID:'fixture',MCP_OAUTH_CLIENT_SECRET:'fixture',MCP_OAUTH_OWNER_SUB:owner,
  MCP_OAUTH_AUDIENCE:resource,MCP_OAUTH_ISSUER:issuer};
const httpResult=()=>({active:true,scope:'companion:status',sub:owner,aud:resource,iss:issuer,exp:expiration()});

// Advance only the monotonic observable time, not timer callbacks. This
// models an overloaded event loop whose microtask wins the timer race.
for(const elapsed of [4999,5000,5001]){
  test('private OAuth receipt at elapsed '+elapsed+' ms',async t=>{
    let clock=100;
    t.mock.method(performance,'now',()=>clock);
    const result=await verify(request(),serviceEnv(async()=>{clock=100+elapsed;return serviceResult()}));
    assert.equal(result.authenticated,elapsed<5000);
    assert.equal(result.owner,elapsed<5000);
  });
  test('HTTP OAuth response at elapsed '+elapsed+' ms',async t=>{
    let clock=100,signal;
    t.mock.method(performance,'now',()=>clock);
    t.mock.method(globalThis,'fetch',async(_url,options)=>{
      signal=options.signal;clock=100+elapsed;return Response.json(httpResult());
    });
    const result=await verify(request(),httpEnv);
    assert.equal(result.authenticated,elapsed<5000);
    assert.equal(result.owner,elapsed<5000);
    assert.equal(signal.aborted,elapsed>=5000);
  });
}
test('service invocation still queued after deadline is never dispatched',async t=>{
  let clock=100,calls=0;
  t.mock.method(performance,'now',()=>clock);
  const pending=verify(request(),serviceEnv(async()=>{calls++;return serviceResult()}));
  clock=5100;
  assert.equal((await pending).authenticated,false);
  assert.equal(calls,0);
});
test('HTTP invocation still queued after deadline is never dispatched',async t=>{
  let clock=100,calls=0;
  t.mock.method(performance,'now',()=>clock);
  t.mock.method(globalThis,'fetch',async()=>{calls++;return Response.json(httpResult())});
  const pending=verify(request(),httpEnv);
  clock=5100;
  assert.equal((await pending).authenticated,false);
  assert.equal(calls,0);
});
test('HTTP introspection body crossing the deadline cannot authenticate',async t=>{
  let clock=100,signal;
  t.mock.method(performance,'now',()=>clock);
  t.mock.method(globalThis,'fetch',async(_url,options)=>{
    signal=options.signal;
    return new Response(new ReadableStream({pull(controller){
      clock=5100;
      controller.enqueue(new TextEncoder().encode(JSON.stringify(httpResult())));
      controller.close();
    }}),{headers:{'content-type':'application/json'}});
  });
  assert.equal((await verify(request(),httpEnv)).authenticated,false);
  assert.equal(signal.aborted,true);
});
