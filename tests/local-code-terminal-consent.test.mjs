import test from 'node:test';
import assert from 'node:assert/strict';
import {runLocalPcModel, LOCAL_PC_CODER_MODEL} from '../src/models/local-pc-model.js';
import {sqliteD1} from './helpers/sqlite-d1.mjs';
import {assertPermissionGrant} from '../src/security/permission-broker.js';

const start=1800000000000;
const grant='00000000-0000-0000-0000-000000000001';
const metadata={remote_access_enabled:true,local_compute_enabled:true,engine_heartbeat_at:start};

async function execute(t,change,{interactive=false,lateRead=false,expireOnRead=false,failRead=false}={}){
 const db=sqliteD1();t.after(()=>db.close());
 let clock=start,plan;
 await db.prepare("CREATE TABLE computer_devices(id TEXT PRIMARY KEY,token_hash TEXT,name TEXT,platform TEXT,capabilities TEXT,allowed_apps TEXT,halted INTEGER DEFAULT 0,created_at INTEGER,last_seen_at INTEGER,metadata TEXT)").run();
 await db.prepare("CREATE TABLE computer_commands(id TEXT PRIMARY KEY,device_id TEXT,session_id TEXT,plan_json TEXT,status TEXT,created_at INTEGER,claimed_at INTEGER,finished_at INTEGER,result_json TEXT,error_code TEXT)").run();
 await db.prepare("INSERT INTO computer_devices VALUES('pc','h','PC','windows','[]','[\"powershell\"]',0,0,?,?)").bind(start,JSON.stringify(metadata)).run();
 const env={DB:db,MELITURGOS_USER:'fixture-owner',MELITURGOS_PASSWORD:'fixture-password'};
 await assertPermissionGrant(env,{owner:'fixture-owner',scope:'companion:powershell',resource:'pc',deviceId:'pc'},start);
 await db.prepare("INSERT INTO permission_grants(grant_id,owner_id,scope,resource,device_id,status,issued_by,created_at,expires_at,idempotency_key,request_hash) VALUES(?,?,?,?,?,'ACTIVE',?,?,?,?,?)").bind(grant,'fixture-owner','companion:powershell','pc','pc','fixture-owner',start,start+600000,'fixture-idempotency','fixture-hash').run();
 if(lateRead||expireOnRead||failRead)env.DB={prepare(sql){
  const prepared=db.prepare(sql);
  if(!sql.includes('AS terminal_consent'))return prepared;
  return {bind(...args){const bound=prepared.bind(...args);return {...bound,async first(){if(failRead)throw Error("fixture unavailable");const row=await bound.first();clock=lateRead?plan.expires_at:start+2;return row}}}};
 }};
 const result=await runLocalPcModel({env,now:()=>clock,interactive,pinCoder:true,model:LOCAL_PC_CODER_MODEL,messages:[{role:'user',content:'Write code'}],sleep:async()=>{
  plan=JSON.parse((await db.prepare("SELECT plan_json FROM computer_commands").first()).plan_json);
  clock=start+1;
  const stdout=JSON.stringify({action:'local.model.chat',model:LOCAL_PC_CODER_MODEL,text_b64:Buffer.from('code result').toString('base64'),eval_count:3,done:true,done_reason:'stop'});
  await db.prepare("UPDATE computer_commands SET status='SUCCEEDED', result_json=?,finished_at=? WHERE status='PENDING'").bind(JSON.stringify({outputs:[{exit_code:0,stdout}]}),clock).run();
  if(change)await change(db,clock);
 }});
 const receipt=await db.prepare("SELECT status,finished_at,result_json FROM computer_commands").first();
 assert.equal(receipt.status,'SUCCEEDED');assert.equal(receipt.finished_at,start+1);assert.ok(receipt.result_json);
 return result;
}
const denied={ok:false,code:'LOCAL_CODE_TERMINAL_CONSENT_CHANGED'};
for(const [label,change] of Object.entries({
 STOP:db=>db.prepare("UPDATE computer_devices SET halted=1").run(),
 revoked:db=>db.prepare("UPDATE permission_grants SET status='REVOKED'").run(),
 expired:(db,clock)=>db.prepare("UPDATE permission_grants SET expires_at=?").bind(clock).run(),
 'local compute disabled':db=>db.prepare("UPDATE computer_devices SET metadata=?").bind(JSON.stringify({...metadata,local_compute_enabled:false})).run(),
 'remote access disabled':db=>db.prepare("UPDATE computer_devices SET metadata=?").bind(JSON.stringify({...metadata,remote_access_enabled:false})).run(),
 'PowerShell removed':db=>db.prepare("UPDATE computer_devices SET allowed_apps='[]'").run(),
 'wrong grant resource':db=>db.prepare("UPDATE permission_grants SET resource='other'").run()
}))test('Code receipt refused after '+label,async t=>assert.deepEqual(await execute(t,change,{interactive:true}),denied));
test('Code retains a coherent authorized receipt',async t=>assert.deepEqual(await execute(t,null),{ok:true,text:'code result',model:'pc:'+LOCAL_PC_CODER_MODEL}));
test('Code cannot consume a result when the terminal authorization read reaches its deadline',async t=>assert.deepEqual(await execute(t,null,{interactive:true,lateRead:true}),{ok:false,code:'LOCAL_MODEL_TIMEOUT'}));
test('Code refuses a grant expiring while reading terminal consent',async t=>assert.deepEqual(await execute(t,db=>db.prepare("UPDATE permission_grants SET expires_at=?").bind(start+2).run(),{expireOnRead:true}),denied));
test('Code fails closed if terminal authorization is unavailable',async t=>assert.deepEqual(await execute(t,null,{failRead:true}),{ok:false,code:'LOCAL_CODE_TERMINAL_CONSENT_UNAVAILABLE'}));
