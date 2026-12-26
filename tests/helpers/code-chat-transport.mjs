import assert from 'node:assert/strict';
import {assertPermissionGrant} from '../../src/security/permission-broker.js';

// Isolated SQLite only. Exercise the real model selection, enqueue, receipt
// decoder and archive. No process is started and no PC is contacted.
export async function codeChatTransport(env, text, reportedModel='mimo-v2.6:9b-q4_K_M'){
  const db=env.DB;
  assert.equal(typeof db.prepare('SELECT 1').runSync,'function');
  const owner=env.MELITURGOS_USER||'test-owner';
  env.MELITURGOS_USER=owner;
  env.MELITURGOS_PASSWORD||='fixture-only';
  const now=Date.now();
  await db.prepare('CREATE TABLE IF NOT EXISTS computer_devices(id TEXT PRIMARY KEY,token_hash TEXT,name TEXT,platform TEXT,capabilities TEXT,allowed_apps TEXT,halted INTEGER,created_at INTEGER,last_seen_at INTEGER,metadata TEXT)').run();
  await db.prepare('CREATE TABLE IF NOT EXISTS computer_commands(id TEXT PRIMARY KEY,device_id TEXT,session_id TEXT,plan_json TEXT,status TEXT,created_at INTEGER,claimed_at INTEGER,finished_at INTEGER,result_json TEXT,error_code TEXT)').run();
  await db.prepare('INSERT INTO computer_devices(id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at,metadata) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .bind('fixture-pc','fixture','PC','windows','[]','["powershell"]',0,now,now,JSON.stringify({remote_access_enabled:true,local_compute_enabled:true,engine_heartbeat_at:now})).run();
  await assertPermissionGrant(env,{owner,scope:'companion:powershell',resource:'fixture-pc',deviceId:'fixture-pc'},now);
  await db.prepare("INSERT INTO permission_grants(grant_id,owner_id,scope,resource,device_id,status,issued_by,created_at,expires_at,idempotency_key,request_hash) VALUES(?,?,?,?,?,'ACTIVE',?,?,?,?,?)")
    .bind(crypto.randomUUID(),owner,'companion:powershell','fixture-pc','fixture-pc',owner,now,now+600000,'test','test').run();
  const stdout=JSON.stringify({action:'local.model.chat',model:reportedModel,text_b64:Buffer.from(text).toString('base64'),done:true,done_reason:'stop'});
  await db.prepare('CREATE TEMP TABLE mock_ollama_answer(receipt TEXT)').run();
  await db.prepare('INSERT INTO mock_ollama_answer VALUES(?)').bind(JSON.stringify({outputs:[{stdout,exit_code:0}]})).run();
  await db.prepare(`CREATE TEMP TRIGGER mock_ollama AFTER INSERT ON computer_commands
    WHEN NEW.device_id='fixture-pc' AND NEW.status='PENDING'
    BEGIN UPDATE computer_commands SET status='SUCCEEDED',result_json=(SELECT receipt FROM mock_ollama_answer) WHERE id=NEW.id; END`).run();
  return async()=>{
    const rows=(await db.prepare("SELECT plan_json FROM computer_commands WHERE device_id='fixture-pc'").all()).results;
    return rows.map(({plan_json})=>{
      const command=JSON.parse(plan_json).steps[0].payload.command;
      assert.doesNotMatch(command,/local-(?:coder|model)\.txt/);
      const b64=command.match(/FromBase64String\('([A-Za-z0-9+/=]+)'\)/)[1];
      const body=JSON.parse(Buffer.from(b64,'base64'));
      assert.equal(body.model,'mimo-v2.6:9b-q4_K_M');
      return body;
    });
  };
}
