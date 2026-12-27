import test from 'node:test';
import assert from 'node:assert/strict';
import { localPcCommand, runLocalPcModel, LOCAL_PC_CODER_MODEL } from '../src/models/local-pc-model.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { assertPermissionGrant } from '../src/security/permission-broker.js';

async function codeReceipt(fields,interactive=false,processFields={}) {
  const db=sqliteD1(), now=()=>1800000000000;
  try {
    await db.prepare("CREATE TABLE computer_devices(id TEXT PRIMARY KEY,token_hash TEXT,name TEXT,platform TEXT,capabilities TEXT,allowed_apps TEXT,halted INTEGER DEFAULT 0,created_at INTEGER,last_seen_at INTEGER,metadata TEXT)").run();
    await db.prepare("CREATE TABLE computer_commands(id TEXT PRIMARY KEY,device_id TEXT,session_id TEXT,plan_json TEXT,status TEXT,created_at INTEGER,claimed_at INTEGER,finished_at INTEGER,result_json TEXT,error_code TEXT)").run();
    await db.prepare("INSERT INTO computer_devices VALUES('pc','h','PC','windows','[]','[\"powershell\"]',0,0,?,?)").bind(now(),JSON.stringify({remote_access_enabled:true,local_compute_enabled:true,engine_heartbeat_at:now()})).run();
    const env={DB:db,MELITURGOS_USER:'fixture-owner',MELITURGOS_PASSWORD:'fixture-password'};
    await assertPermissionGrant(env,{owner:'fixture-owner',scope:'companion:powershell',resource:'pc',deviceId:'pc'},now());
    await db.prepare("INSERT INTO permission_grants(grant_id,owner_id,scope,resource,device_id,status,issued_by,created_at,expires_at,idempotency_key,request_hash) VALUES(?,?,?,?,?,'ACTIVE',?,?,?,?,?)").bind('00000000-0000-0000-0000-000000000001','fixture-owner','companion:powershell','pc','pc','fixture-owner',now(),now()+600000,'fixture-idempotency','fixture-hash').run();
    const stdout=JSON.stringify({action:'local.model.chat',model:LOCAL_PC_CODER_MODEL,text_b64:Buffer.from('code result').toString('base64'),eval_count:3,...fields});
    return await runLocalPcModel({env,now,interactive,pinCoder:true,model:LOCAL_PC_CODER_MODEL,messages:[{role:'user',content:'Write code'}],sleep:async()=>{
      const row=await db.prepare("SELECT plan_json FROM computer_commands WHERE status='PENDING'").first();
      assert.equal(JSON.parse(row.plan_json).steps[0].payload.require_success_exit,true);
      await db.prepare("UPDATE computer_commands SET status='SUCCEEDED', result_json=? WHERE status='PENDING'").bind(JSON.stringify({outputs:[{exit_code:0,stdout,...processFields}]})).run();
    }});
  } finally {db.close();}
}

test('Code receipt cannot certify an answer without explicit completion',async()=>{
  for(const interactive of [false,true])for(const fields of [{},{done:true},{done_reason:'stop'},{done:false,done_reason:'stop'}])
    assert.deepEqual(await codeReceipt(fields,interactive),{ok:false,code:'LOCAL_MODEL_INVALID_RECEIPT'});
});
test('Code accepts explicit stop only, rejects truncated results in either mode',async()=>{
  for(const interactive of [false,true]){
    assert.deepEqual(await codeReceipt({done:true,done_reason:'stop'},interactive),{ok:true,text:'code result',model:'pc:'+LOCAL_PC_CODER_MODEL});
    for(const done_reason of ['length','max_tokens'])
      assert.deepEqual(await codeReceipt({done:true,done_reason},interactive),{ok:false,code:'LOCAL_MODEL_OUTPUT_TRUNCATED'});
  }
});
test('Code PowerShell transports stop metadata in background and interactive variants',()=>{
  for(const interactive of [false,true]){
    const {command}=localPcCommand({model:LOCAL_PC_CODER_MODEL,pinCoder:true,interactive,messages:[{role:'user',content:'code'}]});
    assert.match(command,/done=\$r\.done/);
    assert.match(command,/done_reason=\[string\]\$r\.done_reason/);
    assert.ok(command.length<=8192);
  }
});

for(const interactive of [false,true]){
  const mode=interactive?'interactive':'background';
  const complete={done:true,done_reason:'stop'};
  for(const [label,processFields] of Object.entries({failed:{ok:false},timedOut:{timed_out:true},missingExit:{exit_code:undefined},wrongAction:{action:'local.model.chat'}})){
    test('Code '+mode+' refuses '+label+' despite SUCCEEDED',async()=>{
      assert.equal((await codeReceipt(complete,interactive,processFields)).ok,false);
    });
  }
  test('Code '+mode+' requires action provenance and accepts a coherent process',async()=>{
    assert.deepEqual(await codeReceipt({...complete,action:undefined},interactive),{ok:false,code:'LOCAL_MODEL_INVALID_RECEIPT'});
    assert.deepEqual(await codeReceipt(complete,interactive,{ok:true,timed_out:false,action:'system.exec'}),{ok:true,text:'code result',model:'pc:'+LOCAL_PC_CODER_MODEL});
  });
}

test('pinned Code requires the exact native terminal marker, not a normalized alias',async()=>{
  for(const interactive of [false,true]){
    for(const done_reason of ['STOP','Stop',' stop','stop ','\tstop\n','\u00a0stop\u00a0','stop\u0000',['stop'],true]){
      assert.deepEqual(await codeReceipt({done:true,done_reason},interactive),{ok:false,code:'LOCAL_MODEL_INVALID_RECEIPT'},JSON.stringify({interactive,done_reason}));
    }
    assert.deepEqual(await codeReceipt({done:true,done_reason:'stop'},interactive),{ok:true,text:'code result',model:'pc:'+LOCAL_PC_CODER_MODEL});
  }
});
