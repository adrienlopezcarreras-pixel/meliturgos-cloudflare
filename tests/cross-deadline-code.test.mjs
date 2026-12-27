import test from 'node:test';
import assert from 'node:assert/strict';
import {runLocalPcModel,LOCAL_PC_CODER_MODEL} from '../src/models/local-pc-model.js';
import {sqliteD1} from './helpers/sqlite-d1.mjs';
import {assertPermissionGrant} from '../src/security/permission-broker.js';
async function attempt({interactive,late=false,missing=false,strict=true}) {
  const db=sqliteD1(),start=1800000000000;
  let clock=start,now=()=>clock,plan;
  try {
    await db.prepare("CREATE TABLE computer_devices(id TEXT PRIMARY KEY,token_hash TEXT,name TEXT,platform TEXT,capabilities TEXT,allowed_apps TEXT,halted INTEGER DEFAULT 0,created_at INTEGER,last_seen_at INTEGER,metadata TEXT)").run();
    await db.prepare("CREATE TABLE computer_commands(id TEXT PRIMARY KEY,device_id TEXT,session_id TEXT,plan_json TEXT,status TEXT,created_at INTEGER,claimed_at INTEGER,finished_at INTEGER,result_json TEXT,error_code TEXT)").run();
    await db.prepare("INSERT INTO computer_devices VALUES('pc','h','PC','windows','[]','[\"powershell\"]',0,0,?,?)").bind(start,JSON.stringify({remote_access_enabled:true,local_compute_enabled:true,engine_heartbeat_at:start})).run();
    const env={DB:db,MELITURGOS_USER:'fixture-owner',MELITURGOS_PASSWORD:'fixture-password'};
    await assertPermissionGrant(env,{owner:'fixture-owner',scope:'companion:powershell',resource:'pc',deviceId:'pc'},start);
    await db.prepare("INSERT INTO permission_grants(grant_id,owner_id,scope,resource,device_id,status,issued_by,created_at,expires_at,idempotency_key,request_hash) VALUES(?,?,?,?,?,'ACTIVE',?,?,?,?,?)").bind('00000000-0000-0000-0000-000000000001','fixture-owner','companion:powershell','pc','pc','fixture-owner',start,start+600000,'fixture-idempotency','fixture-hash').run();
    const result=await runLocalPcModel({env,now,interactive,pinCoder:true,localOnly:strict,model:LOCAL_PC_CODER_MODEL,
      deadlineAt:start+90000,messages:[{role:'user',content:'Write code'}],sleep:async()=>{
        const row=await db.prepare("SELECT plan_json FROM computer_commands").first();
        plan=JSON.parse(row.plan_json);
        assert.equal(plan.permission_owner_id,'fixture-owner');
        const command=plan.steps[0].payload.command;
        assert.match(command,/done=\$r\.done/);assert.match(command,/done_reason=\[string\]\$r\.done_reason/);
        const body=JSON.parse(Buffer.from(command.match(/FromBase64String\('([A-Za-z0-9+/=]+)'\)/)[1],'base64'));
        assert.equal(body.options.num_gpu,0);
        assert.equal(body.model,LOCAL_PC_CODER_MODEL);
        clock=late?plan.expires_at:plan.expires_at-1;
        const stdout=JSON.stringify({action:'local.model.chat',model:LOCAL_PC_CODER_MODEL,text_b64:Buffer.from('code result').toString('base64'),eval_count:3,...(missing?{}:{done:true,done_reason:'stop'})});
        await db.prepare("UPDATE computer_commands SET status='SUCCEEDED', result_json=?,finished_at=? WHERE status='PENDING'").bind(JSON.stringify({outputs:[{exit_code:0,stdout}]}),clock).run();
      }});
    const receipt=await db.prepare('SELECT status,finished_at FROM computer_commands').first();
    assert.equal(receipt.status,'SUCCEEDED');
    assert.equal(receipt.finished_at,clock);
    return result;
  }finally{db.close();}
}
test('combined MiMo Code and deadline guards accept only complete results before the boundary',async()=>{
  for(const interactive of [true,false]){
    assert.deepEqual(await attempt({interactive}),{ok:true,text:'code result',model:'pc:'+LOCAL_PC_CODER_MODEL});
    assert.deepEqual(await attempt({interactive,missing:true}),{ok:false,code:'LOCAL_MODEL_INVALID_RECEIPT'});
    assert.deepEqual(await attempt({interactive,late:true}),{ok:false,code:'LOCAL_MODEL_TIMEOUT'});
  }
});
