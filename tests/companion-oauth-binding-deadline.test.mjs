import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyConfiguredCompanionOAuthOwner} from '../src/devices/companion-mcp-oauth.js';
const resource='https://mel.fixture/mcp',deny={authenticated:false,owner:false,scopes:[]};
const req=signal=>new Request(resource,{headers:{authorization:'Bearer fixture:grant:secret'},signal});
const response=()=>({audience:resource,userId:'fixture-owner',expiresAt:Math.floor(Date.now()/1000)+60,scope:['companion:status','companion:control']});
const env=validateToken=>({MCP_OAUTH_VALIDATION_MODE:'service-binding',MCP_RESOURCE_URL:resource,MCP_OAUTH_OWNER_SUB:'fixture-owner',MCP_OAUTH_ISSUER:'https://auth.fixture/',AUTH_SERVER:{validateToken}});
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}}
async function bounded(promise,ms){let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('qualification watchdog: verifier did not settle')),ms)})])}finally{clearTimeout(timer)}}
test('pre-aborted request never invokes private OAuth service',async()=>{
 const ctrl=new AbortController();ctrl.abort();let calls=0;
 const actual=await bounded(verifyConfiguredCompanionOAuthOwner(req(ctrl.signal),env(async()=>{calls++;return response()})),500);
 assert.deepEqual(actual,deny);assert.equal(calls,0);
});
test('abort during service call returns deny before late valid owner token',async()=>{
 const ctrl=new AbortController(),rpc=deferred();let calls=0;
 const result=verifyConfiguredCompanionOAuthOwner(req(ctrl.signal),env(()=>{calls++;return rpc.promise}));
 await Promise.resolve();assert.equal(calls,1);ctrl.abort();
 try{assert.deepEqual(await bounded(result,500),deny)}finally{rpc.resolve(response())}
 assert.deepEqual(await result,deny);
});
test('an unresolved private service call fails closed within its actual deadline',async()=>{
 const rpc=deferred();const began=performance.now();
 const result=verifyConfiguredCompanionOAuthOwner(req(),env(()=>rpc.promise));
 try{assert.deepEqual(await bounded(result,6000),deny);assert.ok(performance.now()-began>=4500)}finally{rpc.resolve(response())}
 assert.deepEqual(await result,deny);
});
test('late RPC rejection after cancellation is consumed and does not change the result',async()=>{
 const ctrl=new AbortController(),rpc=deferred();const result=verifyConfiguredCompanionOAuthOwner(req(ctrl.signal),env(()=>rpc.promise));await Promise.resolve();ctrl.abort();
 try{assert.deepEqual(await bounded(result,500),deny)}finally{rpc.reject(new Error('late fixture rejection'))}
 await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(await result,deny);
});
test('timely private service owner verification retains only granted known scopes',async()=>{
 const actual=await bounded(verifyConfiguredCompanionOAuthOwner(req(),env(async()=>({...response(),scope:['companion:status','companion:control','unknown:scope']}))),500);
 assert.deepEqual(actual,{authenticated:true,owner:true,scopes:['companion:status','companion:control']});
});
