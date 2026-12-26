import test from 'node:test';
import assert from 'node:assert/strict';
import worker,{acceptLabPairingProof,createLabPairingService,makeLabPairingReconciliation,verifyLabPairingReceipt,makeLabHaltedStatusRequest,verifyLabHaltedStatus} from '../src/max3/lab-pairing.js';
import {isReservedLabComputerId,LAB_DEVICE_ID} from '../src/max3/lab-device-identity.js';
import {sqliteD1} from './helpers/sqlite-d1.mjs';

const secret='ab'.repeat(32);
const labId='fe'.repeat(32);
async function provisionFixtureIdentity(db,sourceSha,identity=labId) {
  await db.prepare('CREATE TABLE max3_lab_database_identity(singleton INTEGER PRIMARY KEY CHECK(singleton=1),lab_id TEXT NOT NULL,scope TEXT NOT NULL,source_sha TEXT NOT NULL)').run();
  await db.prepare('INSERT INTO max3_lab_database_identity VALUES(1,?,?,?)').bind(identity,'MAX3_LAB_PAIRING_ONLY',sourceSha).run();
}
const config={pairing_id:'11'.repeat(16),device_id:'max3-lab-fixture',source_sha:'22'.repeat(20),expires_at:50_000};
const ticket={...config,nonce:'33'.repeat(32)};
const sha=async token=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))),b=>b.toString(16).padStart(2,'0')).join('');

async function setup(t,{identity=true}={}) {
  const db=sqliteD1(), now=()=>1_000;
  t.after(()=>db.close());
  if(identity) await provisionFixtureIdentity(db,config.source_sha);
  return {db,now,service:createLabPairingService({labDb:db,configured:config,secret,now,databaseIdentity:labId})};
}

async function makeConfirmation(service,ticket,now) {
  const proof=await service.prove(ticket);
  const local=await acceptLabPairingProof({secret,ticket,proof:proof.proof,now:now()});
  return {proof,local,body:{...ticket,confirmation:local.confirmation}};
}

test('proof and confirm create one exact halted laboratory association; no bearer crosses the wire',async t=>{
  const {db,service,now}=await setup(t);
  const {proof,local,body}=await makeConfirmation(service,ticket,now);
  assert.match(local.token,/^[A-Za-z0-9_-]{43}$/);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='computer_devices'").first()).n,0,'proof is read-only');
  const confirmed=await service.confirm(body);
  assert.equal(confirmed.status,'PAIRED_HALTED');
  assert.equal(confirmed.activation_allowed,false);
  assert.equal(await verifyLabPairingReceipt({secret,ticket,receipt:confirmed,now:now()}),true);
  await assert.rejects(verifyLabPairingReceipt({secret,ticket,receipt:{...confirmed,receipt_proof:proof.proof},now:now()}),
    {code:'MAX3_LAB_PAIRING_RECEIPT_INVALID'});
  await assert.rejects(verifyLabPairingReceipt({secret,ticket,receipt:{...confirmed,activation_allowed:true},now:now()}),
    {code:'MAX3_LAB_PAIRING_RECEIPT_INVALID'});
  for(const external of [proof,body,confirmed]) {
    assert.ok(!JSON.stringify(external).includes(secret));
    assert.ok(!JSON.stringify(external).includes(local.token));
  }
  const row=await db.prepare('SELECT * FROM computer_devices').first();
  assert.equal(row.id,config.device_id);
  assert.equal(row.token_hash,await sha(local.token));
  assert.equal(row.halted,1);
  assert.equal(row.last_seen_at,0);
  assert.deepEqual(JSON.parse(row.capabilities),[]);
  assert.deepEqual(JSON.parse(row.allowed_apps),[]);
  const metadata=JSON.parse(row.metadata);
  assert.equal(metadata.scope,'MAX3_LAB');
  assert.equal(metadata.remote_access_enabled,false);
  assert.equal(metadata.local_compute_enabled,false);
  assert.deepEqual(metadata.allowed_paths,[]);
  await assert.rejects(service.confirm(body),{code:'MAX3_LAB_PAIRING_ALREADY_USED_OR_DEVICE_EXISTS'});
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM max3_lab_pairing_receipts').first()).n,1);
});

test('wrong worker proof, secret, ticket, identity, SHA, expiry, nonce or body field cannot pair',async t=>{
  const {service,db,now}=await setup(t);
  const {proof,body}=await makeConfirmation(service,ticket,now);
  for(const variant of [
    {...ticket,device_id:'production-pc'}, {...ticket,device_id:'max3-lab-other'},
    {...ticket,source_sha:'4'.repeat(40)}, {...ticket,pairing_id:'5'.repeat(32)},
    {...ticket,expires_at:999}, {...ticket,expires_at:601_001},
    {...ticket,nonce:'x'.repeat(64)}, {...ticket,owner_authorized:true},
  ]) await assert.rejects(service.prove(variant));
  await assert.rejects(acceptLabPairingProof({secret:'aa'.repeat(32),ticket,proof:proof.proof,now:now()}),
    {code:'MAX3_LAB_PAIRING_WORKER_PROOF_INVALID'});
  await assert.rejects(acceptLabPairingProof({secret,ticket:{...ticket,nonce:'44'.repeat(32)},proof:proof.proof,now:now()}),
    {code:'MAX3_LAB_PAIRING_WORKER_PROOF_INVALID'});
  await assert.rejects(service.confirm({...body,confirmation:proof.proof}),{code:'MAX3_LAB_PAIRING_CONFIRMATION_INVALID'});
  await assert.rejects(service.confirm({...body,nonce:'44'.repeat(32)}),{code:'MAX3_LAB_PAIRING_CONFIRMATION_INVALID'});
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='computer_devices'").first()).n,0);
});

test('concurrent confirmations admit one; a later independently prepared ticket cannot overwrite an existing device or lift STOP',async t=>{
  const {service,db,now}=await setup(t);
  const {body}=await makeConfirmation(service,ticket,now);
  const result=await Promise.allSettled([service.confirm(body),service.confirm(body)]);
  assert.equal(result.filter(x=>x.status==='fulfilled').length,1);
  const original=await db.prepare('SELECT * FROM computer_devices').first();
  const next={...config,pairing_id:'55'.repeat(16)};
  const second=createLabPairingService({labDb:db,configured:next,secret,now,databaseIdentity:labId});
  const candidate=await makeConfirmation(second,{...next,nonce:'66'.repeat(32)},now);
  await assert.rejects(second.confirm(candidate.body),{code:'MAX3_LAB_PAIRING_ALREADY_USED_OR_DEVICE_EXISTS'});
  assert.deepEqual(await db.prepare('SELECT * FROM computer_devices').first(),original);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM max3_lab_pairing_receipts').first()).n,1);
});

test('one dedicated laboratory database cannot enroll a second independent device',async t=>{
  const {db,service,now}=await setup(t);
  const next={...config,pairing_id:'55'.repeat(16),device_id:'max3-lab-other'};
  const second=createLabPairingService({labDb:db,configured:next,secret,now,databaseIdentity:labId});
  const first=(await makeConfirmation(service,ticket,now)).body;
  const other=(await makeConfirmation(second,{...next,nonce:'66'.repeat(32)},now)).body;
  const outcomes=await Promise.allSettled([service.confirm(first),second.confirm(other)]);
  assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(outcomes.filter(x=>x.status==='rejected'&&x.reason.code==='MAX3_LAB_PAIRING_ALREADY_USED_OR_DEVICE_EXISTS').length,1);
  for(const name of ['computer_devices','max3_lab_pairing_receipts','max3_lab_status_keys'])
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM '+name).first()).n,1);
});

test('orphaned pairing state cannot be overwritten by fresh enrollment',async t=>{
  const tables=['computer_devices','max3_lab_pairing_receipts','max3_lab_status_keys'];
  for(const survivor of tables){
    const {db,service,now}=await setup(t);
    await service.confirm((await makeConfirmation(service,ticket,now)).body);
    for(const table of tables.filter(name=>name!==survivor)) await db.prepare('DELETE FROM '+table).run();
    const before=(await db.prepare('SELECT * FROM '+survivor).all()).results;
    const next={...config,pairing_id:'55'.repeat(16),device_id:'max3-lab-other'};
    const second=createLabPairingService({labDb:db,configured:next,secret,now,databaseIdentity:labId});
    const {body}=await makeConfirmation(second,{...next,nonce:'66'.repeat(32)},now);
    await assert.rejects(second.confirm(body),{code:'MAX3_LAB_PAIRING_ALREADY_USED_OR_DEVICE_EXISTS'});
    assert.deepEqual((await db.prepare('SELECT * FROM '+survivor).all()).results,before);
    for(const table of tables.filter(name=>name!==survivor))
      assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM '+table).first()).n,0);
  }
});

test('status and reconciliation refuse a database with additional association rows',async t=>{
  const {db,service,now}=await setup(t);
  const {local,body}=await makeConfirmation(service,ticket,now);
  await service.confirm(body);
  const statusRequest=await makeLabHaltedStatusRequest({token:local.token,ticket,challenge:'83'.repeat(32),now:now()});
  const recoveryRequest=await makeLabPairingReconciliation({secret,ticket,challenge:'84'.repeat(32),now:now()});
  const cases=[
    ["INSERT INTO computer_devices SELECT 'max3-lab-other',token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at,metadata FROM computer_devices","DELETE FROM computer_devices WHERE id='max3-lab-other'"],
    ["INSERT INTO max3_lab_pairing_receipts SELECT 'other','max3-lab-other',source_sha,nonce,token_hash,confirmed_at,'other' FROM max3_lab_pairing_receipts","DELETE FROM max3_lab_pairing_receipts WHERE pairing_id='other'"],
    ["INSERT INTO max3_lab_status_keys SELECT 'other',credential FROM max3_lab_status_keys","DELETE FROM max3_lab_status_keys WHERE pairing_id='other'"],
  ];
  for(const [mutate,restore] of cases){
    await db.prepare(mutate).run();
    await assert.rejects(service.status(statusRequest),{code:'MAX3_LAB_PAIRING_STATUS_UNCONFIRMED'});
    await assert.rejects(service.reconcile(recoveryRequest),{code:'MAX3_LAB_PAIRING_RECONCILIATION_UNCONFIRMED'});
    await db.prepare(restore).run();
  }
  assert.equal(await verifyLabHaltedStatus({token:local.token,request:statusRequest,response:await service.status(statusRequest),now:now()}),true);
  assert.equal(await verifyLabPairingReceipt({secret,ticket,receipt:await service.reconcile(recoveryRequest),reconciliationNonce:recoveryRequest.reconciliation_nonce,now:now()}),true);
});

test('confirmation withholds a signed success if the committed association changes before response',async t=>{
  for(const sql of [
    "UPDATE computer_devices SET halted=0",
    "UPDATE max3_lab_database_identity SET lab_id='changed'",
    "UPDATE max3_lab_pairing_receipts SET attempt_id='changed'",
    "UPDATE max3_lab_status_keys SET credential='changed'",
  ]){
    const {db,service,now}=await setup(t);
    const {body}=await makeConfirmation(service,ticket,now);
    const batch=db.batch.bind(db);
    let attempts=0;
    db.batch=async statements=>{
      attempts++;
      const results=await batch(statements);
      await db.prepare(sql).run();
      return results;
    };
    await assert.rejects(service.confirm(body),{code:'MAX3_LAB_PAIRING_CONFIRMATION_UNCONFIRMED'});
    assert.equal(attempts,1);
    // The committed record is uncertain, not rolled back or silently replayed.
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM max3_lab_pairing_receipts').first()).n,1);
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_devices').first()).n,1);
  }
});

test('confirmation withholds success if ticket expires after commit without replaying the committed enrollment',async t=>{
  const {db,now}=await setup(t);
  let clock=now();
  const service=createLabPairingService({labDb:db,configured:config,secret,databaseIdentity:labId,now:()=>clock});
  const {body}=await makeConfirmation(service,ticket,()=>clock);
  const batch=db.batch.bind(db);
  let attempts=0;
  db.batch=async statements=>{
    attempts++;
    const results=await batch(statements);
    clock=ticket.expires_at;
    return results;
  };
  await assert.rejects(service.confirm(body),{code:'MAX3_LAB_PAIRING_IDENTITY_OR_EXPIRY_INVALID'});
  assert.equal(attempts,1);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM max3_lab_pairing_receipts').first()).n,1);
});

test('a failed transactional device insert leaves no receipt and allows retry',async t=>{
  const {service,db,now}=await setup(t);
  const initial=await makeConfirmation(service,ticket,now);
  const originalBatch=db.batch;
  // Fail the device insert after executing receipt creation in the same SQL transaction.
  db.batch=async statements=>{
    await db.prepare(`CREATE TRIGGER IF NOT EXISTS abort_lab_pair BEFORE INSERT ON computer_devices
      BEGIN SELECT RAISE(ABORT,'fixture interrupted'); END`).run();
    return originalBatch(statements);
  };
  await assert.rejects(service.confirm(initial.body),/fixture interrupted/);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM max3_lab_pairing_receipts').first()).n,0);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_devices').first()).n,0);
  db.batch=originalBatch;
  await db.prepare('DROP TRIGGER abort_lab_pair').run();
  assert.equal((await service.confirm(initial.body)).status,'PAIRED_HALTED');
});

test('isolated worker refuses production bindings, origin, methods, extra fields and oversized requests before pairing',async t=>{
  const {db}=await setup(t,{identity:false});
  const live={...config,expires_at:Date.now()+60_000};
  const env={MAX3_LAB_PAIRING_ENABLED:'true',LAB_DB:db,MAX3_LAB_DB_ID:labId,
    MAX3_LAB_PAIRING_ID:live.pairing_id,MAX3_LAB_PAIRING_DEVICE_ID:live.device_id,
    MAX3_LAB_PAIRING_SOURCE_SHA:live.source_sha,MAX3_LAB_PAIRING_EXPIRES_AT:String(live.expires_at),
    MAX3_LAB_PAIRING_SECRET:secret};
  const input={...live,nonce:ticket.nonce};
  const url='http://127.0.0.1:17693/api/max3/lab/pairing/proof';
  const post=(url,body,env)=>worker.fetch(new Request(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),env);
  const poison={prepare(){assert.fail('production D1 read');}};
  assert.equal((await post(url,input,{...env,DB:poison})).status,503);
  assert.equal((await post(url,input,{...env,MELITURGOS_USER:'fixture'})).status,503);
  assert.equal((await post(url,input,{...env,MAX3_LAB_PAIRING_ENABLED:'false'})).status,503);
  assert.equal((await post(url.replace('127.0.0.1','localhost'),input,env)).status,404);
  assert.equal((await worker.fetch(new Request(url),env)).status,404);
  assert.equal((await post(url,{...input,extra:'x'.repeat(2048)},env)).status,413);
  for(const key of ['MEL_GITHUB_TOKEN','R2','OWNER_SECRET','UNDECLARED_BINDING']) {
    assert.equal((await post(url,input,{...env,[key]:poison})).status,503);
  }
  const missing=await post(url,input,env);
  assert.equal(missing.status,503);
  assert.equal((await missing.json()).code,'MAX3_LAB_PAIRING_DB_IDENTITY_REQUIRED');
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='max3_lab_database_identity' OR name='computer_devices'").first()).n,0);
  await provisionFixtureIdentity(db,live.source_sha);
  assert.equal((await post(url,{...input,extra:'x'},env)).status,400);
  for(const change of [{MAX3_LAB_DB_ID:'ac'.repeat(32)},{MAX3_LAB_PAIRING_SOURCE_SHA:'aa'.repeat(20)},{MAX3_LAB_DB_ID:'0'.repeat(64)}]) {
    const rejected=await post(url,input,{...env,...change});
    assert.equal(rejected.status,503);
    assert.equal((await rejected.json()).code,'MAX3_LAB_PAIRING_DB_IDENTITY_REQUIRED');
  }
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='computer_devices'").first()).n,0);
  const proof=await (await post(url,input,env)).json();
  const local=await acceptLabPairingProof({secret,ticket:input,proof:proof.proof});
  const response=await post(url.replace('proof','confirm'),{...input,confirmation:local.confirmation},env);
  assert.equal(response.status,200);
  const receipt=await response.json();
  assert.equal(receipt.status,'PAIRED_HALTED');
  assert.equal(await verifyLabPairingReceipt({secret,ticket:input,receipt}),true);
});

test('ordinary Companion namespace reservation covers case/whitespace and strict lab identity is bounded',()=>{
  for(const id of ['MAX3-LAB-foo',' max3-lab-x','max3-lab-','max3-lab-../bad'])assert.equal(isReservedLabComputerId(id),true);
  assert.equal(isReservedLabComputerId('production-pc'),false);
  assert.equal(LAB_DEVICE_ID.test('max3-lab-'+ 'a'.repeat(71)),true);
  assert.equal(LAB_DEVICE_ID.test('max3-lab-'+ 'a'.repeat(72)),false);
});

test('actual ordinary pairing and device-auth functions reject lab ids before their storage/auth calls',async()=>{
  const {readFile}=await import('node:fs/promises');
  const {runInNewContext}=await import('node:vm');
  const source=await readFile(new URL('../src/devices/computer-companion-api.js',import.meta.url),'utf8');
  const auth=source.slice(source.indexOf('async function authDevice('),source.indexOf('async function createPairCode('));
  const pair=source.slice(source.indexOf('async function pair(request,env)'),source.indexOf('// An explicit owner decision'));
  const poison=()=>assert.fail('ordinary auth or DB path reached for laboratory identity');
  const scope={safe:v=>typeof v==='string'?v.trim().slice(0,200):'',isReservedLabComputerId,json:(v,status)=>Response.json(v,{status}),
    tables:poison,requireAuth:poison,bearer:poison};
  const funcs=runInNewContext(auth+'\n'+pair+'\n;({authDevice,pair})',scope);
  const a=await funcs.authDevice(new Request('https://production.example',{headers:{'x-mel-computer-id':'MAX3-LAB-01'}}),{});
  assert.equal(a.response.status,403);
  const b=await funcs.pair(new Request('https://production.example',{method:'POST',body:JSON.stringify({computer_id:'max3-lab-01',pair_code:'fixture'})}),{});
  assert.equal(b.status,403);
});


test('lost confirmation is reconciled by a read-only authenticated operation, never by replaying the write',async t=>{
  const {db,service,now}=await setup(t);
  const challenge='77'.repeat(32);
  const request=await makeLabPairingReconciliation({secret,ticket,challenge,now:now()});
  const initial=await makeConfirmation(service,ticket,now);
  // A read against a DB not yet initialized cannot establish absence and
  // must not create even an empty table.
  await assert.rejects(service.reconcile(request));
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='computer_devices'").first()).n,0);
  const original=await service.confirm(initial.body);
  const before=await db.prepare('SELECT * FROM computer_devices').first();
  const originalReceipt=await db.prepare('SELECT * FROM max3_lab_pairing_receipts').first();
  const prepare=db.prepare.bind(db);
  const batch=db.batch;
  let reads=0;
  db.prepare=sql=>{assert.match(sql,/^SELECT /);reads++;return prepare(sql);};
  db.batch=()=>assert.fail('reconciliation cannot batch writes');
  const recovered=await service.reconcile(request);
  assert.equal(reads,2);
  assert.equal(await verifyLabPairingReceipt({secret,ticket,receipt:recovered,reconciliationNonce:challenge,now:now()}),true);
  assert.equal(recovered.reconciliation_nonce,challenge);
  for(const [proof,expected] of [[original,challenge],[recovered,'88'.repeat(32)],[recovered,undefined]]) {
    await assert.rejects(verifyLabPairingReceipt({secret,ticket,receipt:proof,reconciliationNonce:expected,now:now()}));
  }
  await assert.rejects(service.reconcile({...request,reconciliation:initial.body.confirmation}),{code:'MAX3_LAB_PAIRING_RECONCILIATION_INVALID'});
  await assert.rejects(service.reconcile({...request,reconciliation_nonce:'88'.repeat(32)}),{code:'MAX3_LAB_PAIRING_RECONCILIATION_INVALID'});
  assert.equal(reads,2,'bad proofs never touch SQL');
  assert.deepEqual(await prepare('SELECT * FROM computer_devices').first(),before);
  assert.deepEqual(await prepare('SELECT * FROM max3_lab_pairing_receipts').first(),originalReceipt);
  db.prepare=prepare;db.batch=batch;
  for(const change of [
    "UPDATE computer_devices SET halted=0",
    "UPDATE computer_devices SET last_seen_at=999",
    `UPDATE computer_devices SET capabilities='["run"]'`,
    `UPDATE computer_devices SET allowed_apps='["cmd"]'`,
    "UPDATE computer_devices SET metadata='{}'",
    "UPDATE computer_devices SET token_hash='changed'",
    "UPDATE max3_lab_pairing_receipts SET nonce='changed'",
  ]) {
    await db.prepare(change).run();
    await assert.rejects(service.reconcile(request),{code:'MAX3_LAB_PAIRING_RECONCILIATION_UNCONFIRMED'});
    await db.prepare('UPDATE computer_devices SET halted=?,last_seen_at=?,capabilities=?,allowed_apps=?,metadata=?,token_hash=?')
      .bind(before.halted,before.last_seen_at,before.capabilities,before.allowed_apps,before.metadata,before.token_hash).run();
    await db.prepare('UPDATE max3_lab_pairing_receipts SET nonce=?').bind(originalReceipt.nonce).run();
  }
  const expired=createLabPairingService({labDb:db,configured:config,secret,now:()=>ticket.expires_at,databaseIdentity:labId});
  await assert.rejects(expired.reconcile(request),{code:'MAX3_LAB_PAIRING_IDENTITY_OR_EXPIRY_INVALID'});
  await db.prepare('DELETE FROM computer_devices').run();
  await assert.rejects(service.reconcile(request),{code:'MAX3_LAB_PAIRING_RECONCILIATION_UNCONFIRMED'});
});

test('read-only HTTP reconciliation rejects old receipts and claims without fresh challenge',async t=>{
  const {db}=await setup(t,{identity:false});
  const live={...config,expires_at:Date.now()+60_000};
  const env={MAX3_LAB_PAIRING_ENABLED:'true',LAB_DB:db,MAX3_LAB_DB_ID:labId,
    MAX3_LAB_PAIRING_ID:live.pairing_id,MAX3_LAB_PAIRING_DEVICE_ID:live.device_id,
    MAX3_LAB_PAIRING_SOURCE_SHA:live.source_sha,MAX3_LAB_PAIRING_EXPIRES_AT:String(live.expires_at),
    MAX3_LAB_PAIRING_SECRET:secret};
  await provisionFixtureIdentity(db,live.source_sha);
  const scope={...live,nonce:ticket.nonce};
  const post=(route,body)=>worker.fetch(new Request('http://127.0.0.1:17693/api/max3/lab/pairing/'+route,
     {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),env);
  const request=await makeLabPairingReconciliation({secret,ticket:scope,challenge:'99'.repeat(32)});
  assert.equal((await post('reconcile',request)).status,503);
  const proof=await (await post('proof',scope)).json();
  const local=await acceptLabPairingProof({secret,ticket:scope,proof:proof.proof});
  const confirmed=await post('confirm',{...scope,confirmation:local.confirmation});
  assert.equal(confirmed.status,200);
  assert.equal((await post('reconcile',{...scope,reconciliation:local.confirmation})).status,400);
  const response=await post('reconcile',request);
  assert.equal(response.status,200);
  assert.equal(await verifyLabPairingReceipt({secret,ticket:scope,receipt:await response.json(),reconciliationNonce:request.reconciliation_nonce}),true);
});


test('lab database identity is fenced inside the actual pairing batch, not only before it',async t=>{
  const {db,service,now}=await setup(t);
  const {body}=await makeConfirmation(service,ticket,now);
  const originalBatch=db.batch;
  db.batch=async statements=>{
    // A real SQLite change after the earlier identity check and before the
    // transaction starts. Neither the receipt nor the HALTED device may appear.
    await db.prepare('UPDATE max3_lab_database_identity SET lab_id=?').bind('a'.repeat(64)).run();
    return originalBatch(statements);
  };
  await assert.rejects(service.confirm(body),{code:'MAX3_LAB_PAIRING_DB_IDENTITY_REQUIRED'});
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM max3_lab_pairing_receipts').first()).n,0);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_devices').first()).n,0);
  assert.equal((await db.prepare('SELECT lab_id FROM max3_lab_database_identity').first()).lab_id,'a'.repeat(64));
});

test('read-only reconciliation refuses an otherwise valid receipt if the database identity changes',async t=>{
  const {db,service,now}=await setup(t);
  const {body}=await makeConfirmation(service,ticket,now);
  await service.confirm(body);
  const request=await makeLabPairingReconciliation({secret,ticket,challenge:'7a'.repeat(32),now:now()});
  const before=await db.prepare('SELECT * FROM computer_devices').first();
  await db.prepare('UPDATE max3_lab_database_identity SET source_sha=?').bind('d'.repeat(40)).run();
  await assert.rejects(service.reconcile(request),{code:'MAX3_LAB_PAIRING_RECONCILIATION_UNCONFIRMED'});
  assert.deepEqual(await db.prepare('SELECT * FROM computer_devices').first(),before);
});

test('reconciliation refuses a changed halted generation after its first authenticated read',async t=>{
  const {db,service,now}=await setup(t);
  const {body}=await makeConfirmation(service,ticket,now);
  await service.confirm(body);
  const request=await makeLabPairingReconciliation({secret,ticket,challenge:'7b'.repeat(32),now:now()});
  const prepare=db.prepare.bind(db);
  const original=await prepare('SELECT * FROM max3_lab_pairing_receipts').first();
  const cases=[
    ["UPDATE computer_devices SET halted=0","UPDATE computer_devices SET halted=1",[]],
    ["UPDATE max3_lab_database_identity SET lab_id='changed'","UPDATE max3_lab_database_identity SET lab_id=?",[labId]],
    ["UPDATE max3_lab_pairing_receipts SET attempt_id='changed'","UPDATE max3_lab_pairing_receipts SET attempt_id=?",[original.attempt_id]],
  ];
  for(const [mutate,restore,values] of cases){
    let reads=0;
    db.prepare=sql=>{
      assert.match(sql,/^SELECT /);
      const statement=prepare(sql),first=statement.first.bind(statement);
      statement.first=async()=>{
        const result=await first();
        if(++reads===1)await prepare(mutate).run();
        return result;
      };
      return statement;
    };
    db.batch=()=>assert.fail('reconciliation must never batch writes');
    await assert.rejects(service.reconcile(request),{code:'MAX3_LAB_PAIRING_RECONCILIATION_UNCONFIRMED'});
    assert.equal(reads,2);
    await prepare(restore).bind(...values).run();
  }
  db.prepare=prepare;
  assert.equal(await verifyLabPairingReceipt({secret,ticket,receipt:await service.reconcile(request),
    reconciliationNonce:request.reconciliation_nonce,now:now()}),true);
});

test('reconciliation proof is withheld if the ticket expires at the final read',async t=>{
  const {db,service,now}=await setup(t);
  const {body}=await makeConfirmation(service,ticket,now);
  await service.confirm(body);
  const request=await makeLabPairingReconciliation({secret,ticket,challenge:'7c'.repeat(32),now:now()});
  let clock=now(),reads=0;
  const reader=createLabPairingService({labDb:db,configured:config,secret,databaseIdentity:labId,now:()=>clock});
  const prepare=db.prepare.bind(db);
  db.prepare=sql=>{
    assert.match(sql,/^SELECT /);
    const statement=prepare(sql),first=statement.first.bind(statement);
    statement.first=async()=>{
      const result=await first();
      if(++reads===2)clock=ticket.expires_at;
      return result;
    };
    return statement;
  };
  db.batch=()=>assert.fail('reconciliation must never batch writes');
  await assert.rejects(reader.reconcile(request),{code:'MAX3_LAB_PAIRING_IDENTITY_OR_EXPIRY_INVALID'});
  assert.equal(reads,2);
  assert.equal((await prepare('SELECT COUNT(*) AS n FROM max3_lab_pairing_receipts').first()).n,1);
});

test('post-enrollment status authenticates a fresh challenge without pairing secret or bearer on the wire',async t=>{
  const {db,service,now}=await setup(t);
  const {local,body}=await makeConfirmation(service,ticket,now);
  await service.confirm(body);
  const key=await db.prepare('SELECT credential FROM max3_lab_status_keys').first();
  assert.match(key.credential,/^[a-f0-9]{64}$/);
  assert.notEqual(key.credential,await sha(local.token));
  const later=ticket.expires_at+10_000;
  const reader=createLabPairingService({labDb:db,configured:config,databaseIdentity:labId,now:()=>later});
  const request=await makeLabHaltedStatusRequest({token:local.token,ticket,challenge:'91'.repeat(32),now:later});
  const before=await db.prepare('SELECT * FROM computer_devices').first();
  const prepare=db.prepare.bind(db);
  let reads=0;
  db.prepare=sql=>{assert.match(sql,/^SELECT /);reads++;return prepare(sql);};
  db.batch=()=>assert.fail('status must never dispatch or write');
  const response=await reader.status(request);
  assert.equal(await verifyLabHaltedStatus({token:local.token,request,response,now:later}),true);
  assert.equal(response.activation_allowed,false);
  assert.equal(reads,2);
  for(const external of [request,response]) {
    assert.ok(!JSON.stringify(external).includes(local.token));
    assert.ok(!JSON.stringify(external).includes(key.credential));
    assert.ok(!JSON.stringify(external).includes(secret));
  }
  for(const altered of [{...response,activation_allowed:true},{...response,proof:request.proof},
    {...response,challenge:'92'.repeat(32)},{...response,source_sha:'44'.repeat(20)}]) {
    await assert.rejects(verifyLabHaltedStatus({token:local.token,request,response:altered,now:later}));
  }
  await assert.rejects(verifyLabHaltedStatus({token:local.token,request,response,now:later+30_001}));
  await assert.rejects(reader.status({...request,proof:response.proof}));
  await assert.rejects(reader.status({...request,challenge:'92'.repeat(32)}));
  await assert.rejects(reader.status({...request,requested_at:later-30_001}));
  await assert.rejects(reader.status({...request,owner_authorized:true}));
  const forged=await makeLabHaltedStatusRequest({token:'a'.repeat(43),ticket,challenge:'93'.repeat(32),now:later});
  await assert.rejects(reader.status(forged));
  assert.deepEqual(await prepare('SELECT * FROM computer_devices').first(),before);
  db.prepare=prepare;
  for(const change of [
    "UPDATE computer_devices SET halted=0",
    "UPDATE computer_devices SET last_seen_at=999",
    "UPDATE computer_devices SET metadata='{}'",
    "UPDATE computer_devices SET token_hash='changed'",
    "UPDATE max3_lab_database_identity SET lab_id='changed'",
    "DELETE FROM max3_lab_status_keys"
  ]) {
    await db.prepare(change).run();
    await assert.rejects(reader.status(request),{code:'MAX3_LAB_PAIRING_STATUS_UNCONFIRMED'});
    await db.prepare('UPDATE computer_devices SET halted=?,last_seen_at=?,metadata=?,token_hash=?')
      .bind(before.halted,before.last_seen_at,before.metadata,before.token_hash).run();
    await db.prepare('UPDATE max3_lab_database_identity SET lab_id=?').bind(labId).run();
  }
});

test('a halted record changed during HMAC verification cannot produce a signed status',async t=>{
  const {db,service,now}=await setup(t);
  const {local,body}=await makeConfirmation(service,ticket,now);
  await service.confirm(body);
  const request=await makeLabHaltedStatusRequest({token:local.token,ticket,challenge:'83'.repeat(32),now:now()});
  const prepare=db.prepare.bind(db);
  const reader=createLabPairingService({labDb:db,configured:config,databaseIdentity:labId,now});
  const key=(await prepare('SELECT credential FROM max3_lab_status_keys').first()).credential;
  const receipt=await prepare('SELECT * FROM max3_lab_pairing_receipts').first();
  const cases=[
    ["UPDATE computer_devices SET halted=0","UPDATE computer_devices SET halted=1",[]],
    ["UPDATE max3_lab_database_identity SET lab_id='changed'","UPDATE max3_lab_database_identity SET lab_id=?",[labId]],
    ["UPDATE max3_lab_status_keys SET credential='changed'","UPDATE max3_lab_status_keys SET credential=?",[key]],
    ["UPDATE max3_lab_pairing_receipts SET attempt_id='changed'","UPDATE max3_lab_pairing_receipts SET attempt_id=?",[receipt.attempt_id]],
  ];
  for(const [mutate,restore,values] of cases){
    let reads=0;
    db.prepare=sql=>{
      assert.match(sql,/^SELECT /);
      const statement=prepare(sql),first=statement.first.bind(statement);
      statement.first=async()=>{
        const result=await first();
        if(++reads===1)await prepare(mutate).run();
        return result;
      };
      return statement;
    };
    db.batch=()=>assert.fail('read-only status must not batch writes');
    await assert.rejects(reader.status(request),{code:'MAX3_LAB_PAIRING_STATUS_UNCONFIRMED'});
    assert.equal(reads,2);
    await prepare(restore).bind(...values).run();
  }
  db.prepare=prepare;
  assert.equal(await verifyLabHaltedStatus({token:local.token,request,response:await reader.status(request),now:now()}),true);
});

test('status transport is independently enabled and cannot call pairing or production commands',async t=>{
  const {db}=await setup(t,{identity:false});
  const live={...config,expires_at:Date.now()+60_000};
  await provisionFixtureIdentity(db,live.source_sha);
  const env={LAB_DB:db,MAX3_LAB_DB_ID:labId,MAX3_LAB_PAIRING_ENABLED:'true',
    MAX3_LAB_PAIRING_ID:live.pairing_id,MAX3_LAB_PAIRING_DEVICE_ID:live.device_id,
    MAX3_LAB_PAIRING_SOURCE_SHA:live.source_sha,MAX3_LAB_PAIRING_EXPIRES_AT:String(live.expires_at),
    MAX3_LAB_PAIRING_SECRET:secret};
  const scope={...live,nonce:ticket.nonce};
  const post=(route,body,env)=>worker.fetch(new Request('http://127.0.0.1:17693/api/'+route,
    {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),env);
  const proof=await (await post('max3/lab/pairing/proof',scope,env)).json();
  const local=await acceptLabPairingProof({secret,ticket:scope,proof:proof.proof});
  assert.equal((await post('max3/lab/pairing/confirm',{...scope,confirmation:local.confirmation},env)).status,200);
  const {MAX3_LAB_PAIRING_SECRET,MAX3_LAB_PAIRING_EXPIRES_AT,...rest}=env;
  const statusEnv={...rest,MAX3_LAB_PAIRING_ENABLED:'false',MAX3_LAB_STATUS_ENABLED:'true'};
  const request=await makeLabHaltedStatusRequest({token:local.token,ticket:scope,challenge:'78'.repeat(32)});
  assert.equal((await post('max3/lab/status',request,env)).status,503);
  assert.equal((await post('max3/lab/status',request,{...statusEnv,DB:db})).status,503);
  for(const unsafe of [
    {...statusEnv,MAX3_LAB_PAIRING_ENABLED:'true'},
    {...statusEnv,MAX3_LAB_PAIRING_SECRET:secret},
    {...statusEnv,MAX3_LAB_PAIRING_EXPIRES_AT:String(live.expires_at)}
  ]) assert.equal((await post('max3/lab/status',request,unsafe)).status,503);
  assert.equal((await post('max3/lab/pairing/proof',scope,{...env,MAX3_LAB_STATUS_ENABLED:'true'})).status,503);
  assert.equal((await post('max3/lab/pairing/proof',scope,statusEnv)).status,503);
  assert.equal((await post('computer/v1/commands',request,statusEnv)).status,503);
  for(const headers of [{authorization:'Bearer inert'},{cookie:'inert=1'},{forwarded:'for=127.0.0.1'},{'x-forwarded-for':'127.0.0.1'}]) {
    const rejected=await worker.fetch(new Request('http://127.0.0.1:17693/api/max3/lab/status',
      {method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(request)}),statusEnv);
    assert.equal(rejected.status,400);
  }
  const result=await post('max3/lab/status',request,statusEnv);
  assert.equal(result.status,200);
  assert.equal(await verifyLabHaltedStatus({token:local.token,request,response:await result.json()}),true);
});

test('failure to persist the distinct status credential rolls back the complete pairing transaction',async t=>{
  const {db,service,now}=await setup(t);
  const {body}=await makeConfirmation(service,ticket,now);
  const originalBatch=db.batch;
  db.batch=async statements=>{
    await db.prepare(`CREATE TRIGGER reject_status_key BEFORE INSERT ON max3_lab_status_keys
      BEGIN SELECT RAISE(ABORT,'status credential interrupted'); END`).run();
    return originalBatch(statements);
  };
  await assert.rejects(service.confirm(body),/status credential interrupted/);
  for(const table of ['computer_devices','max3_lab_pairing_receipts','max3_lab_status_keys'])
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM '+table).first()).n,0);
});

test('ordinary owner routes and MCP adapters reject lab targets even with owner authorization',async t=>{
  const {readFile}=await import('node:fs/promises');
  const {runInNewContext}=await import('node:vm');
  const {parse}=await import('acorn');
  const source=await readFile(new URL('../src/devices/computer-companion-api.js',import.meta.url),'utf8');
  const ast=parse(source,{ecmaVersion:'latest',sourceType:'module'});
  const names=['maybeHandleComputerApi','ownerCommand','ownerDesktopViewRequest','ownerArchiveDevice','ownerHalt',
    'ownerRevoke','ownerPower','ownerSovereigntyCommand','ownerPcControl','ownerSubmitProposal','submitSignedProposalBody',
    'ownerStatus','ownerMissionInventory','historicalPlanReview','historicalReplayFence','ownerPowerShellRequestStatus',
    'submitPowerShellForMcp','lookupPowerShellForMcp','validMcpPowerShellSubmit','validMcpPowerShellLookup','proposalDeviceKey'];
  const declarations=ast.body.map(node=>node.type==='ExportNamedDeclaration'?node.declaration:node).filter(Boolean);
  const functions=names.map(name=>{
    const f=declarations.find(n=>n.type==='FunctionDeclaration'&&n.id.name===name);
    assert.ok(f,name);
    return source.slice(f.start,f.end);
  });
  const constants=['COMPUTER_API_BASE','COMPUTER_ROUTES','mcpPowerShellId','mcpPowerShellKey'].map(name=>{
    const n=declarations.find(n=>n.type==='VariableDeclaration'&&n.declarations.some(d=>d.id.name===name));
    assert.ok(n,name);return source.slice(n.start,n.end);
  });
  const poison=()=>assert.fail('ordinary storage or secret path reached by a laboratory identity');
  const scope={URL,isReservedLabComputerId,safe:v=>typeof v==='string'?v.trim().slice(0,200):'',
    json:(v,status)=>Response.json(v,{status}),requireAuth:()=>({ok:true}),
    authorizeOwnerOrPcProof:async()=>({ok:true,kind:'owner'}),authenticatedPrimaryPowerShellOwner:()=> 'owner',
    permissionBrokerPrincipal:()=>({owner:'owner'}),authenticatedMcpPowerShellPrincipal:poison,
    tables:poison,proposalTables:poison,proposalHmacMasterBytes:poison};
  const funcs=runInNewContext([...constants,...functions,';({COMPUTER_ROUTES,'+names.join(',')+'})'].join('\n'),scope);
  const env={COMPANION_SIGNED_PROPOSALS_ENABLED:'true',COMPANION_MISSION_INVENTORY_ENABLED:'true',
    DB:{prepare:poison,batch:poison}};
  const base='https://production.example/api/computer/v1';
  const check=async r=>{assert.equal(r.status,403);assert.equal((await r.json()).code,'MAX3_LAB_DEVICE_ROUTE_REQUIRED');};
  for(const id of ['max3-lab-fixture','MAX3-LAB-FIXTURE']){
    const routes=funcs.COMPUTER_ROUTES;
    for(const key of ['commands','desktopViewRequest','archiveDevice','halt','resume','revoke','power','sovereigntyCommand','pcControl','proposalSubmit']){
      await check(await funcs.maybeHandleComputerApi(new Request('https://production.example'+routes[key],{
        method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({computer_id:id,archived:true})}),env));
    }
    const query='?computer_id='+encodeURIComponent(id);
    for(const route of [routes.status,routes.status+'?historical_plan_review=1',routes.pcControl+'/idempotent',
      '/api/computer/v1/mission-inventory','/api/computer/v1/historical-replay-fence']){
      const url='https://production.example'+route+(route.includes('?')?'&'+query.slice(1):query)+'&command_id=12345678-1234-1234-1234-123456789abc';
      await check(await funcs.maybeHandleComputerApi(new Request(url,{headers:{'idempotency-key':'fixture-key'}}),env));
    }
    await check(await funcs.submitSignedProposalBody(env,{computer_id:id}));
    assert.equal((await funcs.submitPowerShellForMcp(new Request(base),env,{computer_id:id,idempotency_key:'fixture-key',command:'inert'})).code,'MAX3_LAB_DEVICE_ROUTE_REQUIRED');
    assert.equal((await funcs.lookupPowerShellForMcp(new Request(base),env,{computer_id:id,request_key:'fixture-key'})).code,'MAX3_LAB_DEVICE_ROUTE_REQUIRED');
    assert.equal(await funcs.proposalDeviceKey(env,id),null);
  }
  // Existing non-lab requests still enter their ordinary path (the deliberately
  // poisoned storage adapter makes any actual mutation impossible in this test).
  await assert.rejects(funcs.ownerHalt(new Request(base,{method:'POST',body:JSON.stringify({computer_id:'production-pc'})}),env,false),/ordinary storage/);
  // A deliberately contaminated SQLite registry cannot advertise/select the
  // laboratory identity through the ordinary status endpoint either.
  const db=sqliteD1();t.after(()=>db.close());
  await db.prepare('CREATE TABLE computer_devices(id TEXT PRIMARY KEY,last_seen_at INTEGER,halted INTEGER)').run();
  await db.prepare('CREATE TABLE computer_commands(id TEXT PRIMARY KEY,device_id TEXT,created_at INTEGER)').run();
  await db.prepare('INSERT INTO computer_devices VALUES(?,?,?),(?,?,?)').bind('MAX3-LAB-FIXTURE',100,1,'production-pc',10,0).run();
  scope.tables=async()=>{};
  scope.normalizeDevice=row=>row;
  scope.getOwnerCompanionComputeReadiness=()=>({});
  scope.normalizeCommand=row=>row;
  const status=await funcs.maybeHandleComputerApi(new Request(base+'/status'),{DB:db});
  assert.equal(status.status,200);
  const body=await status.json();
  assert.deepEqual(body.devices.map(row=>row.id),['production-pc']);
  assert.equal(body.selected_id,'production-pc');
  assert.equal((await db.prepare("SELECT halted FROM computer_devices WHERE id='MAX3-LAB-FIXTURE'").first()).halted,1);
});
