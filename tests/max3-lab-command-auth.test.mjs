import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeLabCommandRequest, authenticateLabCommandRequest, makeLabCommandResponse,
  verifyLabCommandResponse, createLabCommandNonceClaim, LAB_COMMAND_NONCE_TABLE_SQL
} from '../src/max3/lab-command-auth.js';

const binding={lab_id:'a1'.repeat(32),pairing_id:'b2'.repeat(16),device_id:'max3-lab-fixture',
  source_sha:'c3'.repeat(20),key_id:'d4'.repeat(16)};
const secret='e5'.repeat(32),nonce='f6'.repeat(32),now=100_000;
const empty=new Uint8Array(), body=new TextEncoder().encode('{"text":"été"}');
const opts={binding,secret,nonce,now,method:'POST',path:'/api/computer/v1/result',body};
const make=()=>makeLabCommandRequest(opts);
const accept=(request,extra={})=>authenticateLabCommandRequest({...opts,request,claimNonce:async()=>true,...extra});

// Real file-backed SQLite with two independent connections and reopen. The
// adapter is the same minimal prepare/bind/run result shape as the D1 caller.
function sqliteAdapter(sqlite) {
  return {prepare(sql){return {bind(...args){return {async run(){return {meta:{changes:Number(sqlite.prepare(sql).run(...args).changes)}};}};}};}};
}
function database(t) {
  const dir=mkdtempSync(join(tmpdir(),'max3-command-auth-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'command.sqlite');
  const db=new DatabaseSync(path);
  db.exec('CREATE TABLE max3_lab_database_identity(singleton INTEGER PRIMARY KEY,lab_id TEXT,scope TEXT,source_sha TEXT)');
  db.prepare('INSERT INTO max3_lab_database_identity VALUES(1,?,?,?)').run(binding.lab_id,'MAX3_LAB_COMMAND_ONLY',binding.source_sha);
  db.exec(LAB_COMMAND_NONCE_TABLE_SQL);
  return {db,path};
}
test('exact authenticated request, body and response without bearer disclosure', async()=>{
  const request=await make();
  assert.match(request.proof,/^[a-f0-9]{64}$/);
  assert.ok(!JSON.stringify(request).includes(secret));
  const checked=await accept(request);
  assert.deepEqual(checked.body,body);
  const responseBody=new TextEncoder().encode('{"ok":true}');
  const response=await makeLabCommandResponse({binding,secret,request,requestBody:body,status:200,body:responseBody,now});
  assert.ok(!JSON.stringify(response).includes(secret));
  const verified=await verifyLabCommandResponse({binding,secret,request,requestBody:body,response,status:200,body:responseBody,now});
  assert.equal(verified.status,200);
  assert.deepEqual(verified.body,responseBody);
});
test('all route, method, identity, body, nonce and timestamp tampering fails before a replay claim',async()=>{
  const request=await make();let claims=0;
  const claimNonce=async()=>{claims++;return true;};
  for(const changed of [{nonce:'a1'.repeat(32)},{issued_at:now-1},{body_sha256:'a0'.repeat(32)},
    {method:'GET',path:'/api/computer/v1/commands'},{path:'/api/computer/v1/heartbeat'},
    {proof:'ab'.repeat(32)},{extra:true},{path:'/api/computer/v1/result\n'},{nonce:nonce+'\n'}]) {
    await assert.rejects(accept({...request,...changed},{claimNonce}));
  }
  for(const override of [{body:new Uint8Array([9])},{secret:'cd'.repeat(32)},{now:now-1},{now:now+30_001},
    {binding:{...binding,device_id:'max3-lab-other'}},{binding:{...binding,source_sha:'aa'.repeat(20)}},
    {binding:{...binding,key_id:'bb'.repeat(16)}},{binding:{...binding,lab_id:'cc'.repeat(32)}},
    {binding:{...binding,pairing_id:'dd'.repeat(16)}}]) await assert.rejects(accept(request,{claimNonce,...override}));
  assert.equal(claims,0);
});
test('only canonical lab routes and exact method/body pairing are admitted',async()=>{
  for(const path of ['/api/computer/v1/commands','/api/computer/v1/lab-ready','/api/computer/v1/control-state?command_id=abc-1']) {
    await makeLabCommandRequest({...opts,path,method:'GET',body:empty});
  }
  for(const path of ['/api/computer/v1/lab-ready?x=1','/api/computer/v1/lab-ready/','/api/computer/v1/commands?x=1','/api/computer/v1/control-state?command_id=x\n',
    '/api/computer/v1/control-state?command_id=foo&other=1','/api/computer/v1/proposals/next','//evil.invalid',
    '/api/computer/v1/commands/../result','/api/computer/v1/control-state?command_id=%2e','/api/computer/v1/commands\n']) {
    await assert.rejects(makeLabCommandRequest({...opts,path,method:'GET',body:empty}));
  }
  await assert.rejects(makeLabCommandRequest({...opts,method:'GET',path:'/api/computer/v1/commands'}));
  await assert.rejects(makeLabCommandRequest({...opts,body:empty}));
  await assert.rejects(makeLabCommandRequest({...opts,binding:{...binding,device_id:'max3-lab-fixture\n'}}));
});
test('replay claim is mandatory, literal and durable across independent connections',async t=>{
  const request=await make();
  for(const claimNonce of [undefined,async()=>false,async()=>1,async()=> 'true',async()=>{throw Error('offline');}])
    await assert.rejects(accept(request,{claimNonce}));
  const {db,path}=database(t);
  const other=new DatabaseSync(path);
  const claimA=createLabCommandNonceClaim({db:sqliteAdapter(db),binding});
  const claimB=createLabCommandNonceClaim({db:sqliteAdapter(other),binding});
  const concurrent=await Promise.allSettled([accept(request,{claimNonce:claimA}),accept(request,{claimNonce:claimB})]);
  assert.equal(concurrent.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(db.prepare('SELECT count(*) n FROM max3_lab_command_nonces').get().n,1);
  db.close();other.close();
  const reopened=new DatabaseSync(path);
  try {
    const claim=createLabCommandNonceClaim({db:sqliteAdapter(reopened),binding});
    await assert.rejects(accept(request,{claimNonce:claim}),{code:'MAX3_LAB_COMMAND_NONCE_REFUSED'});
  } finally {reopened.close();}
});
test('pairing or foreign database identity cannot claim a command nonce',async t=>{
  const request=await make(),{db}=database(t);
  try {
    const claim=createLabCommandNonceClaim({db:sqliteAdapter(db),binding});
    db.exec("UPDATE max3_lab_database_identity SET scope='MAX3_LAB_PAIRING_ONLY'");
    await assert.rejects(accept(request,{claimNonce:claim}),{code:'MAX3_LAB_COMMAND_NONCE_REFUSED'});
    db.exec("UPDATE max3_lab_database_identity SET scope='MAX3_LAB_COMMAND_ONLY',lab_id='foreign'");
    await assert.rejects(accept(request,{claimNonce:claim}),{code:'MAX3_LAB_COMMAND_NONCE_REFUSED'});
    assert.equal(db.prepare('SELECT count(*) n FROM max3_lab_command_nonces').get().n,0);
  } finally {db.close();}
});
test('worker response is bound to the exact request, status and raw bytes; redirects fail',async()=>{
  const request=await make(), responseBody=new TextEncoder().encode('{"ok":true}');
  const args={binding,secret,request,requestBody:body,status:200,body:responseBody,now};
  const response=await makeLabCommandResponse(args);
  for(const change of [{status:201},{body_sha256:'11'.repeat(32)},{proof:request.proof},{extra:true},{status:302}])
    await assert.rejects(verifyLabCommandResponse({...args,response:{...response,...change}}));
  await assert.rejects(verifyLabCommandResponse({...args,response,body:empty}));
  const differentRequest=await makeLabCommandRequest({...opts,nonce:'17'.repeat(32)});
  await assert.rejects(verifyLabCommandResponse({...args,request:differentRequest,response}));
  await assert.rejects(verifyLabCommandResponse({...args,response,now:now+30_001}));
  await assert.rejects(makeLabCommandResponse({...args,status:302}));
});
test('verified body is an independent byte snapshot',async()=>{
  const original=new Uint8Array(body);
  const request=await makeLabCommandRequest({...opts,body:original});
  const pending=accept(request,{body:original});
  original.fill(0);
  const checked=await pending;
  assert.deepEqual(checked.body,body);
});

test('actual HTTP context and delayed nonce claim cannot authorize dispatch',async()=>{
  const r=await make();let claims=0;
  const claimNonce=async()=>{claims++;return true;};
  for(const extra of [{method:'GET'},{path:'/api/computer/v1/heartbeat'},{method:undefined},{path:undefined}])
    await assert.rejects(accept(r,{claimNonce,...extra}),{code:'MAX3_LAB_COMMAND_HTTP_CONTEXT_MISMATCH'});
  assert.equal(claims,0);
  let time=now;
  await assert.rejects(accept(r,{clock:()=>time,claimNonce:async()=>{time+=30001;return true;}}));
  const valid=await accept(r);assert.equal(valid.owner_authorized,false);
  let reads=0;const strange={...r};Object.defineProperty(strange,'proof',{get(){reads++;return r.proof;}});
  await assert.rejects(accept(strange));assert.equal(reads,0);
  const responseBody=new TextEncoder().encode('{"ok":true}');
  const params={binding,secret,request:r,requestBody:body,status:200,body:responseBody,now};
  const response=await makeLabCommandResponse(params);
  await assert.rejects(verifyLabCommandResponse({...params,response,status:201}),{code:'MAX3_LAB_COMMAND_HTTP_CONTEXT_MISMATCH'});
  await assert.rejects(verifyLabCommandResponse({...params,response,status:undefined}),{code:'MAX3_LAB_COMMAND_HTTP_CONTEXT_MISMATCH'});
});
