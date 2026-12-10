import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {readLeaseDiagnosis,LEASE_SQL} from '../scripts/companion-lease-readonly-diagnosis.mjs';
const now=1800000000000;
const config={accountId:'a'.repeat(32),apiToken:'test',databaseId:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',deviceId:'pc-1',now};
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec("CREATE TABLE computer_devices(id TEXT PRIMARY KEY,platform TEXT,halted INTEGER,metadata TEXT)");
 db.exec(readFileSync(new URL('../migrations/0021_companion_mission_leases.sql',import.meta.url),'utf8'));
 db.prepare('INSERT INTO computer_devices VALUES(?,?,?,?)').run('pc-1','windows',0,JSON.stringify({command_queue_diag:{state:'receipt_pending',received_at:now-1000},private:'NEVER_EXPOSE'}));
 const add=(mission='06',state='ACTIVE',expiry=now-1000,heartbeat=now-5000)=>db.prepare('INSERT INTO companion_mission_leases(lease_id,device_id,mission_id,capability_hash,state,issued_at,expires_at,heartbeat_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run('lease-0000000001','pc-1',mission,'b'.repeat(64),state,now-60000,expiry,heartbeat,now-60000,heartbeat);
 const run=async(extra={})=>readLeaseDiagnosis({...config,fetchImpl:async(url,init)=>{
   const req=JSON.parse(init.body);assert.equal(req.sql,LEASE_SQL);assert.deepEqual(req.params,['pc-1']);
   assert.equal(init.redirect,'error');assert.doesNotMatch(req.sql,/\b(UPDATE|DELETE|INSERT|CREATE|DROP|ALTER|PRAGMA)\b/i);
   const rows=db.prepare(req.sql).all(...req.params);
   return Response.json({success:true,result:[{success:true,meta:{rows_written:0,...extra},results:rows}]});
 },...extra.config});
 return {db,add,run};
}
test('receipt pending with no D1 lease is not proof of native idleness',async t=>{
 const f=fixture(t),r=await f.run();
 assert.equal(r.ok,true);assert.equal(r.locked_count,0);assert.equal(r.lease,null);assert.equal(r.queue_state,'receipt_pending');
 assert.equal(r.reassignment_authorized,false);assert.equal(r.native_quiescence_proven,false);
});
test('expired mission 06 remains visible and unchanged',async t=>{
 const f=fixture(t);f.add();const r=await f.run();
 assert.equal(r.ok,true);assert.equal(r.lease.mission,'06');assert.equal(r.lease.status,'EXPIRED_LOCKED');assert.equal(r.queue_state,'receipt_pending');
 assert.equal(f.db.prepare('SELECT state FROM companion_mission_leases').get().state,'ACTIVE');
 assert.doesNotMatch(JSON.stringify(r),/NEVER_EXPOSE|lease-0000000001|b{64}/);
});
test('quarantine and unlisted mission are not release authorizations',async t=>{
 const f=fixture(t);f.add('private-mission','RELEASING');const r=await f.run();
 assert.equal(r.lease.mission,'UNLISTED');assert.equal(r.lease.status,'RELEASING_LOCKED');assert.equal(r.reassignment_authorized,false);
});
test('missing device and nonzero writes fail closed',async t=>{
 const f=fixture(t);assert.equal((await f.run({rows_written:1})).ok,false);
 f.db.exec('DELETE FROM computer_devices');assert.equal((await f.run()).ok,false);
});
test('stale heartbeat and stale queue remain distinguishable',async t=>{
 const f=fixture(t);f.add('04','ACTIVE',now+10000,now-40000);
 const r=await f.run();assert.equal(r.lease.status,'STALE_LOCKED');
 f.db.prepare('UPDATE computer_devices SET metadata=?').run(JSON.stringify({command_queue_diag:{state:'idle',received_at:now-30000}}));
 assert.equal((await f.run()).queue_state,'UNKNOWN_OR_STALE');
});

test('HTTP diagnostics expose only status and bounded numeric Cloudflare error codes',async()=>{
 const r=await readLeaseDiagnosis({...config,fetchImpl:async()=>Response.json({errors:[{code:10000,message:'SECRET_SQL'},{code:10000},{code:'TOKEN'},{code:-1},{code:7400}]},{status:403})});
 assert.deepEqual(r,{ok:false,code:'DIAGNOSTIC_HTTP_FAILED',http_status:403,cloudflare_codes:[10000,7400]});
 assert.doesNotMatch(JSON.stringify(r),/SECRET_SQL|TOKEN/);
 const plain=await readLeaseDiagnosis({...config,fetchImpl:async()=>new Response('PRIVATE',{status:502})});
 assert.deepEqual(plain,{ok:false,code:'DIAGNOSTIC_HTTP_FAILED',http_status:502,cloudflare_codes:[]});
});

test('D1 7500 probes only connectivity and allowlisted schema, not lease data or writes',async t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec("CREATE TABLE computer_devices(id TEXT PRIMARY KEY,platform TEXT,halted INTEGER,metadata TEXT,private_column TEXT)");
 const seen=[];
 const report=await readLeaseDiagnosis({...config,fetchImpl:async(url,init)=>{
   const {sql,params}=JSON.parse(init.body);seen.push(sql);
   if(sql===LEASE_SQL)return Response.json({errors:[{code:7500,message:'PRIVATE'}]},{status:400});
   assert.deepEqual(params,[]);assert.match(sql,/^SELECT /);
   return Response.json({success:true,result:[{success:true,meta:{rows_written:0},results:db.prepare(sql).all()}]});
 }});
 assert.equal(report.ok,false);assert.equal(seen.length,4);
 assert.deepEqual(report.schema_probes.connectivity,{status:'VERIFIED'});
 assert.deepEqual(report.schema_probes.device_schema,{status:'VERIFIED',missing:[]});
 assert.deepEqual(report.schema_probes.lease_schema,{status:'MISSING_EXPECTED_COLUMNS',missing:['device_id','mission_id','state','issued_at','expires_at','heartbeat_at']});
 assert.doesNotMatch(JSON.stringify(report),/PRIVATE|private_column|locked_count/);
});
test('failed read-only connectivity does not claim schema availability',async()=>{
 let calls=0;
 const r=await readLeaseDiagnosis({...config,fetchImpl:async()=>{
  calls++;return calls===1?Response.json({errors:[{code:7500}]},{status:400}):Response.json({success:true,result:[{success:true,meta:{rows_written:1},results:[{probe:1}]}]});
 }});
 assert.equal(r.ok,false);assert.notEqual(r.schema_probes.connectivity.status,'VERIFIED');
 assert.equal(calls,2);assert.deepEqual(Object.keys(r.schema_probes),['connectivity']);
});

test('HTTP connectivity refusal stops all further diagnostic calls',async()=>{
 let calls=0;
 const r=await readLeaseDiagnosis({...config,fetchImpl:async()=>{
  calls++;return calls===1?Response.json({errors:[{code:7500}]},{status:400}):new Response('private',{status:403});
 }});
 assert.equal(calls,2);assert.equal(r.ok,false);
 assert.deepEqual(r.schema_probes,{connectivity:{status:'HTTP_FAILED',http_status:403}});
});
