import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {CompanionHistoricalFenceRegistry,readHistoricalFenceRegistry} from '../src/devices/companion-historical-fence-registry.js';
const epoch='a'.repeat(32), command_id='00000000-0000-0000-0000-0000000000ab';
const record={command_id,device_id:'fixture-device',owner_id:'fixture-owner',plan_sha256:'b'.repeat(64),archive_sha256:'c'.repeat(64),archive_length:2566,finished_at:Date.now()-10000};
function fixture(t){
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec('CREATE TABLE kv(k TEXT PRIMARY KEY,v TEXT NOT NULL)');
  let tail=Promise.resolve();
  const storage={transaction(fn){const run=tail.then(async()=>{db.exec('BEGIN IMMEDIATE');try{const result=await fn({get:async k=>{const r=db.prepare('SELECT v FROM kv WHERE k=?').get(k);return r?JSON.parse(r.v):undefined},put:async(k,v)=>db.prepare('INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k,JSON.stringify(v)),list:async()=>new Map(db.prepare('SELECT k,v FROM kv LIMIT 1').all().map(r=>[r.k,JSON.parse(r.v)]))});db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e}});tail=run.catch(()=>{});return run}};
  const registry=new CompanionHistoricalFenceRegistry({storage});
  const call=(path,body)=>registry.fetch(new Request('https://registry.internal/'+path,{method:'POST',body:JSON.stringify(body)}));
  const namespace={idFromName:n=>n,get:n=>{assert.equal(n,'historical-command-fences-v1');return {fetch:(url,init)=>registry.fetch(new Request(url,init))}}};
  return {db,call,namespace,provision:()=>call('provision',{epoch,decision:'INITIALIZE_NEW_EMPTY_REGISTRY'}),put:r=>call('record',{epoch,decision:'NEVER_REPLAY_TERMINAL_COMMAND_ID',record:r}),read:()=>readHistoricalFenceRegistry(namespace,epoch,command_id)};
}
test('no automatic provisioning; missing or wrong independent registry fails closed',async t=>{
  const f=fixture(t);assert.equal((await f.read()).denied,true);assert.equal((await f.read()).ok,false);
  assert.equal((await f.put(record)).status,503);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM kv').get().n,0);
  assert.equal((await f.provision()).status,200);assert.deepEqual(await f.read(),{ok:true,denied:false,record:null});
  assert.equal((await readHistoricalFenceRegistry(f.namespace,'d'.repeat(32),command_id)).denied,true);
});
test('create-only exact retry and conflicting concurrent writes',async t=>{
  const f=fixture(t);await f.provision();const [a,b]=await Promise.all([f.put(record),f.put({...record,archive_length:999})]);assert.equal(a.status,200);assert.equal(b.status,409);const first=await a.json();assert.deepEqual(await (await f.put(record)).json(),first);assert.deepEqual(await f.read(),{ok:true,denied:true,record:first.record});assert.equal((await f.call('delete',{epoch,command_id})).status,404);assert.equal((await f.call('provision',{epoch:'e'.repeat(32),decision:'INITIALIZE_NEW_EMPTY_REGISTRY'})).status,409);
});
test('independent tombstone survives an earlier primary database snapshot',async t=>{
  const f=fixture(t);await f.provision();const primary=new DatabaseSync(':memory:');t.after(()=>primary.close());primary.exec('CREATE TABLE commands(id TEXT,status TEXT)');primary.prepare('INSERT INTO commands VALUES(?,?)').run(command_id,'PENDING');const before=primary.prepare('SELECT * FROM commands').get();primary.exec("UPDATE commands SET status='FAILED'");await f.put(record);primary.exec('DELETE FROM commands');primary.prepare('INSERT INTO commands VALUES(?,?)').run(before.id,before.status);assert.equal(primary.prepare('SELECT status FROM commands').get().status,'PENDING');assert.equal((await f.read()).denied,true);
});
test('malformed records, unanchored storage and corrupt receipts deny',async t=>{
  const f=fixture(t);await f.provision();assert.equal((await f.put({...record,raw_plan:'not allowed'})).status,400);assert.equal((await f.put({...record,command_id:command_id.toUpperCase()})).status,400);assert.equal((await f.put({...record,device_id:[record.device_id]})).status,400);assert.equal((await f.call('lookup',{epoch,command_id:[command_id]})).status,400);await f.put(record);f.db.prepare('UPDATE kv SET v=? WHERE k=?').run('{}','deny:'+command_id);assert.equal((await f.read()).ok,false);f.db.prepare('DELETE FROM kv WHERE k=?').run('registry-anchor');assert.equal((await f.read()).ok,false);assert.equal((await f.provision()).status,503);assert.equal((await f.read()).denied,true);
});
test('binding unavailable or malformed response never clears claim',async()=>{
  for(const ns of [null,{idFromName:n=>n,get:()=>({fetch:()=>{throw Error('offline')}})},{idFromName:n=>n,get:()=>({fetch:()=>Response.json({ok:true,denied:false})})}])assert.deepEqual(await readHistoricalFenceRegistry(ns,epoch,command_id),{ok:false,denied:true,code:'HISTORICAL_REGISTRY_UNAVAILABLE'});
});

const {recordHistoricalFenceRegistry,historicalFenceClaimGuard}=await import('../src/devices/companion-historical-fence-registry.js');
test('write requires independent readback, retries are exact and conflict is explicit',async t=>{
  const f=fixture(t);await f.provision();const saved=await recordHistoricalFenceRegistry(f.namespace,epoch,record);
  assert.equal(saved.ok,true);assert.equal(saved.denied,true);
  assert.deepEqual(await recordHistoricalFenceRegistry(f.namespace,epoch,record),saved);
  assert.equal((await recordHistoricalFenceRegistry(f.namespace,epoch,{...record,archive_length:1})).code,'HISTORICAL_REGISTRY_CONFLICT');
  const broken={idFromName:n=>n,get:n=>({fetch:async(url,init)=>url.endsWith('/lookup')?new Response('',{status:503}):f.namespace.get(n).fetch(url,init)})};
  assert.equal((await recordHistoricalFenceRegistry(broken,epoch,record)).ok,false);
});
test('configured claim fails closed after rollback and upper-case alias cannot bypass',async t=>{
  const f=fixture(t);const env={COMPANION_HISTORICAL_FENCE_REQUIRED:'true',COMPANION_HISTORICAL_FENCE_EPOCH:epoch,COMPANION_HISTORICAL_FENCE_REGISTRY:f.namespace};
  assert.deepEqual(await historicalFenceClaimGuard({},command_id),{ok:true,configured:false});
  assert.equal((await historicalFenceClaimGuard(env,command_id)).ok,false);await f.provision();
  assert.deepEqual(await historicalFenceClaimGuard(env,command_id),{ok:true,configured:true});
  await recordHistoricalFenceRegistry(f.namespace,epoch,record);
  for(const id of [command_id,command_id.toUpperCase()])assert.deepEqual(await historicalFenceClaimGuard(env,id),{ok:false,code:'HISTORICAL_COMMAND_NEVER_REPLAY'});
  assert.equal((await historicalFenceClaimGuard({COMPANION_HISTORICAL_FENCE_REQUIRED:'true'},command_id)).ok,false);
  assert.equal((await historicalFenceClaimGuard({COMPANION_HISTORICAL_FENCE_EPOCH:epoch},command_id)).ok,false);
});

const {inspectHistoricalFenceAnchor,historicalFenceRegistryRequired}=await import('../src/devices/companion-historical-fence-registry.js');
test('anchor preflight is read-only, strict, and never reprovisions absent storage',async t=>{
  const f=fixture(t);
  const unavailable={ok:false,code:'HISTORICAL_REGISTRY_UNAVAILABLE'};
  assert.deepEqual(await inspectHistoricalFenceAnchor(f.namespace,epoch),unavailable);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM kv').get().n,0);
  assert.equal((await f.call('anchor',{epoch,decision:'INITIALIZE_NEW_EMPTY_REGISTRY'})).status,400);
  assert.equal((await f.provision()).status,200);
  const before=f.db.prepare('SELECT * FROM kv ORDER BY k').all();
  assert.deepEqual(await inspectHistoricalFenceAnchor(f.namespace,epoch),{ok:true,anchor_present:true});
  assert.deepEqual(await inspectHistoricalFenceAnchor(f.namespace,'d'.repeat(32)),unavailable);
  assert.deepEqual(f.db.prepare('SELECT * FROM kv ORDER BY k').all(),before);
  f.db.prepare('DELETE FROM kv WHERE k=?').run('registry-anchor');
  assert.deepEqual(await inspectHistoricalFenceAnchor(f.namespace,epoch),unavailable);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM kv').get().n,0);
  const malformed={idFromName:n=>n,get:()=>({fetch:()=>Response.json({ok:true,anchor_present:true})})};
  assert.deepEqual(await inspectHistoricalFenceAnchor(malformed,epoch),unavailable);
  assert.deepEqual(await inspectHistoricalFenceAnchor(null,epoch),unavailable);
  assert.equal(historicalFenceRegistryRequired({COMPANION_HISTORICAL_FENCE_BOOTSTRAP:f.namespace}),false);
  assert.equal(historicalFenceRegistryRequired({COMPANION_HISTORICAL_FENCE_REGISTRY:f.namespace}),true);
});
