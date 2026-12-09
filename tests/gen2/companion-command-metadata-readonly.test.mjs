import test from 'node:test';
import assert from 'node:assert/strict';
import {readCommandMetadata} from '../../scripts/companion-command-metadata-readonly.mjs';
import {readFile} from 'node:fs/promises';
const computerId='test-device',commandId='255683db-a178-445c-9090-04f8f8ad6549',oidc='fake.test.token';
const row={id:commandId,device_id:computerId,status:'FAILED',error_code:'COMPUTER_RESULT_NOT_RUNNING',created_at:1,claimed_at:2,finished_at:3,result:{secret:'do-not-log'}};
const data=commands=>({ok:true,selected_id:computerId,commands,devices:[{secret:'device-secret'}]});
const response=value=>({ok:true,json:async()=>value});
test('single exact GET and bounded metadata only',async()=>{
 let calls=0;
 const result=await readCommandMetadata({computerId,commandId,oidc,fetchImpl:async(url,init)=>{
   calls++;assert.equal(url.pathname,'/api/computer/v1/status');assert.equal(url.searchParams.get('computer_id'),computerId);assert.equal(url.searchParams.get('command_id'),commandId);
   assert.equal(init.method,'GET');assert.equal(init.redirect,'error');assert.equal(init.body,undefined);
   return response(data([row]));
 }});
 assert.equal(calls,1);assert.equal(result.found,true);assert.equal(result.status,'FAILED');assert.equal(result.result_present,true);
 assert.equal(result.native_quiescence_proven,false);assert.equal(result.reconciliation_authorized,false);
 assert.doesNotMatch(JSON.stringify(result),/do-not-log|device-secret|fake.test.token/);
});
test('missing row does not imply quiescence',async()=>{
 const r=await readCommandMetadata({computerId,commandId,oidc,fetchImpl:async()=>response(data([]))});
 assert.equal(r.found,false);assert.equal(r.native_quiescence_proven,false);
});
test('invalid inputs never call transport',async()=>{
 for(const bad of [{computerId:''},{commandId:'not-a-uuid'},{oidc:''}])await assert.rejects(readCommandMetadata({computerId,commandId,oidc,...bad,fetchImpl:async()=>assert.fail('network') }),/RECONCILE_/);
});
test('mismatched and multiple rows rejected',async()=>{
 for(const rows of [[{...row,device_id:'other'}],[{...row,id:'other'}],[{...row,status:'CANCELLED'}],[row,row]]) await assert.rejects(readCommandMetadata({computerId,commandId,oidc,fetchImpl:async()=>response(data(rows))}),/RECONCILE_/);
});
test('transport errors sanitized',async()=>{
 await assert.rejects(readCommandMetadata({computerId,commandId,oidc,fetchImpl:async()=>{throw new Error('secret')}}),/^Error: RECONCILE_TRANSPORT_FAILED$/);
});
test('manual lookup excludes ordinary relay work',async()=>{
 const y=await readFile(new URL('../../.github/workflows/cloudflare-api-relay.yml',import.meta.url),'utf8');
 assert.ok(y.includes("inputs.reconcile_computer_id != '' || inputs.reconcile_command_id != ''"));
 assert.ok(y.includes("inputs.reconcile_computer_id == '' && inputs.reconcile_command_id == ''"));
 const lookup=y.slice(y.indexOf('name: Exact read-only Companion command metadata'),y.indexOf('name: Heartbeat and process queued Cloudflare API jobs'));
 assert.doesNotMatch(lookup,/secrets\.|CLOUDFLARE_API_TOKEN/);
});
