import test from 'node:test';
import assert from 'node:assert/strict';
import worker,{acceptLabPairingProof,createLabPairingService,verifyLabPairingReceipt} from '../src/max3/lab-pairing.js';
import {isReservedLabComputerId,LAB_DEVICE_ID} from '../src/max3/lab-device-identity.js';
import {sqliteD1} from './helpers/sqlite-d1.mjs';

const secret='ab'.repeat(32);
const config={pairing_id:'11'.repeat(16),device_id:'max3-lab-fixture',source_sha:'22'.repeat(20),expires_at:50_000};
const ticket={...config,nonce:'33'.repeat(32)};
const sha=async token=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))),b=>b.toString(16).padStart(2,'0')).join('');

function setup(t) {
  const db=sqliteD1(), now=()=>1_000;
  t.after(()=>db.close());
  return {db,now,service:createLabPairingService({labDb:db,configured:config,secret,now})};
}

async function makeConfirmation(service,ticket,now) {
  const proof=await service.prove(ticket);
  const local=await acceptLabPairingProof({secret,ticket,proof:proof.proof,now:now()});
  return {proof,local,body:{...ticket,confirmation:local.confirmation}};
}

test('proof and confirm create one exact halted laboratory association; no bearer crosses the wire',async t=>{
  const {db,service,now}=setup(t);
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
  const {service,db,now}=setup(t);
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
  const {service,db,now}=setup(t);
  const {body}=await makeConfirmation(service,ticket,now);
  const result=await Promise.allSettled([service.confirm(body),service.confirm(body)]);
  assert.equal(result.filter(x=>x.status==='fulfilled').length,1);
  const original=await db.prepare('SELECT * FROM computer_devices').first();
  const next={...config,pairing_id:'55'.repeat(16)};
  const second=createLabPairingService({labDb:db,configured:next,secret,now});
  const candidate=await makeConfirmation(second,{...next,nonce:'66'.repeat(32)},now);
  await assert.rejects(second.confirm(candidate.body),{code:'MAX3_LAB_PAIRING_ALREADY_USED_OR_DEVICE_EXISTS'});
  assert.deepEqual(await db.prepare('SELECT * FROM computer_devices').first(),original);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM max3_lab_pairing_receipts').first()).n,1);
});

test('a failed transactional device insert leaves no receipt and allows retry',async t=>{
  const {service,db,now}=setup(t);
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
  const {db}=setup(t);
  const live={...config,expires_at:Date.now()+60_000};
  const env={MAX3_LAB_PAIRING_ENABLED:'true',LAB_DB:db,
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
  assert.equal((await post(url,{...input,extra:'x'},env)).status,400);
  assert.equal((await post(url,{...input,extra:'x'.repeat(2048)},env)).status,413);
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
