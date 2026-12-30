import test from 'node:test';
import assert from 'node:assert/strict';
import { runLocalPcModel, LOCAL_PC_CODER_MODEL } from '../src/models/local-pc-model.js';
import { assertPermissionGrant } from '../src/security/permission-broker.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';

async function fixture(t, completion={done:true,done_reason:'stop'}) {
  const db=sqliteD1();
  t.after(()=>db.close());
  let clock=1800000000000;
  const grantId='00000000-0000-0000-0000-000000000001';
  const env={DB:db,MELITURGOS_USER:'fixture-owner',MELITURGOS_PASSWORD:'fixture-password'};
  await db.prepare("CREATE TABLE computer_devices(id TEXT PRIMARY KEY,token_hash TEXT,name TEXT,platform TEXT,capabilities TEXT,allowed_apps TEXT,halted INTEGER DEFAULT 0,created_at INTEGER,last_seen_at INTEGER,metadata TEXT)").run();
  await db.prepare("CREATE TABLE computer_commands(id TEXT PRIMARY KEY,device_id TEXT,session_id TEXT,plan_json TEXT,status TEXT,created_at INTEGER,claimed_at INTEGER,finished_at INTEGER,result_json TEXT,error_code TEXT)").run();
  await db.prepare('INSERT INTO computer_devices VALUES(?,?,?,?,?,?,0,0,?,?)').bind('pc','h','PC','windows','[]','["powershell"]',clock,JSON.stringify({remote_access_enabled:true,local_compute_enabled:true,engine_heartbeat_at:clock})).run();
  await assertPermissionGrant(env,{owner:'fixture-owner',scope:'companion:powershell',resource:'pc',deviceId:'pc'},clock);
  await db.prepare("INSERT INTO permission_grants(grant_id,owner_id,scope,resource,device_id,status,issued_by,created_at,expires_at,idempotency_key,request_hash) VALUES(?,?,?,?,?,'ACTIVE',?,?,?,?,?)").bind(grantId,'fixture-owner','companion:powershell','pc','pc','fixture-owner',clock,clock+600000,'fixture-idempotency','fixture-hash').run();
  const receipt=JSON.stringify({outputs:[{exit_code:0,stdout:JSON.stringify({action:'local.model.chat',model:LOCAL_PC_CODER_MODEL,text_b64:Buffer.from('Réponse complète.').toString('base64'),...completion})}]});
  const succeed=()=>db.prepare("UPDATE computer_commands SET status='SUCCEEDED',result_json=? WHERE status='PENDING'").bind(receipt).run();
  return {db,env,now:()=>clock,advance:ms=>{clock+=ms;},receipt,succeed};
}
for(const [name,delay,readDelay,expected] of [
  ['before deadline',44999,0,true],
  ['at deadline',45000,0,false],
  ['after delayed polling wake',45001,0,false],
  ['after delayed result read',44999,2,false],
]){
  test('pinned local receipt '+name,async t=>{
    const f=await fixture(t);
    const db=readDelay?{prepare(sql){
      const real=f.db.prepare(sql);
      if(!sql.startsWith('SELECT status,result_json,error_code FROM computer_commands'))return real;
      return {bind(...args){const bound=real.bind(...args);return {async first(){const row=await bound.first();f.advance(readDelay);return row;}};}};
    }}:f.db;
    const result=await runLocalPcModel({env:{...f.env,DB:db},model:LOCAL_PC_CODER_MODEL,pinCoder:true,interactive:true,now:f.now,
      deadlineAt:f.now()+45000,messages:[{role:'user',content:'Question'}],
      sleep:async()=>{f.advance(delay);await f.succeed();}});
    if(expected)assert.deepEqual(result,{ok:true,text:'Réponse complète.',model:'pc:'+LOCAL_PC_CODER_MODEL});
    else assert.deepEqual(result,{ok:false,code:'LOCAL_MODEL_TIMEOUT'});
    const row=await f.db.prepare('SELECT status,result_json,error_code FROM computer_commands').first();
    // Reject late consumption without falsifying the underlying device receipt.
    assert.equal(row.status,'SUCCEEDED');
    assert.equal(row.result_json,f.receipt);
    assert.equal(row.error_code,null);
  });
}

test('pinned local receipt without completion is refused even before deadline, without rewriting the receipt',async t=>{
  const f=await fixture(t,{});
  const result=await runLocalPcModel({env:f.env,model:LOCAL_PC_CODER_MODEL,pinCoder:true,interactive:true,now:f.now,
    deadlineAt:f.now()+45000,messages:[{role:'user',content:'Question'}],
    sleep:async()=>{f.advance(44999);await f.succeed();}});
  assert.deepEqual(result,{ok:false,code:'LOCAL_MODEL_INVALID_RECEIPT'});
  const row=await f.db.prepare('SELECT status,result_json,error_code FROM computer_commands').first();
  assert.equal(row.status,'SUCCEEDED');
  assert.equal(row.result_json,f.receipt);
  assert.equal(row.error_code,null);
});
