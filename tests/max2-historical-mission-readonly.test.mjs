import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readHistoricalMax2Mission,HISTORICAL_MISSION_ID,HISTORICAL_MISSION_SQL} from '../scripts/read-max2-historical-mission.mjs';

const creds={accountId:'a'.repeat(32),databaseId:'11111111-2222-3333-4444-555555555555',apiToken:'fixture-read-token'};
const journal=(i=1)=>({schema:'mel.max2.local-receipt/v1',nodeId:'max2-plan-'+i,commandId:'command-'+i,deviceId:'device',sessionId:'session',operationId:'local-'+'f'.repeat(64),deadlineAt:100,planDigest:'a'.repeat(64),private:'DO_NOT_EXPORT'});
const teacher={schema:'mel.max2.local-teacher-receipt/v1',identity:{jobId:HISTORICAL_MISSION_ID,deviceId:'device',requestId:'request-t'},requestId:'request-t',commandId:'command-t',sessionId:'session',deadlineAt:100,planDigest:'b'.repeat(64)};
function dbFixture({local=[journal(1),journal(2)],teachers=[teacher],slots=true}={}){
 const db=new DatabaseSync(':memory:');
 db.exec('CREATE TABLE dev_jobs(id TEXT,requested_by TEXT,status TEXT,updated_at INT,result_json TEXT);CREATE TABLE computer_commands(id TEXT,device_id TEXT,session_id TEXT,status TEXT,created_at INT,claimed_at INT,finished_at INT);CREATE TABLE mel_sovereignty_runtime_state(id TEXT,state_json TEXT)');
 const add=db.prepare('INSERT INTO dev_jobs VALUES(?,?,?,?,?)');
 add.run(HISTORICAL_MISSION_ID,'mel-autonomy','TEACHER_APPROVED',105,JSON.stringify({max2_local_journal:local,max2_local_teacher_receipts:teachers,teacher_bridge_history:[{}],bridge_preparation_diagnostic:{code:'MAX2_HANDOFF_IMPLEMENTATION_INVALID'},secret:'DO_NOT_EXPORT'}));
 add.run('other-mission','mel-autonomy','TEACHER_APPROVED',110,JSON.stringify({max2_local_journal:[{...journal(),commandId:'unrelated'}]}));
 const cmd=db.prepare('INSERT INTO computer_commands VALUES(?,?,?,?,?,?,?)');
 cmd.run('command-1','device','session','SUCCEEDED',10,20,30);cmd.run('command-2','device','session','SUCCEEDED',10,20,40);
 cmd.run('command-t','device','other-session','FAILED',10,20,40);cmd.run('unrelated','device','session','SUCCEEDED',10,20,30);
 if(slots){const slot=db.prepare('INSERT INTO mel_sovereignty_runtime_state VALUES(?,?)');slot.run('companion-ai-prevalidation:remote-receipt',JSON.stringify({status:'SETTLED',receipt:{device_id:'device',command_id:'command-2',private:'DO_NOT_EXPORT'}}));slot.run('companion-infrastructure-prevalidation:remote-receipt',JSON.stringify({status:'SETTLED',receipt:{command_id:'other'}}));}
 db.exec('PRAGMA query_only=ON');return db;
}
async function call(db,meta={rows_written:0}){
 return readHistoricalMax2Mission({...creds,fetchImpl:async(url,init)=>{
  assert.equal(new URL(url).pathname,'/client/v4/accounts/'+creds.accountId+'/d1/database/'+creds.databaseId+'/query');
  assert.equal(init.redirect,'error');const {sql,params}=JSON.parse(init.body);
  assert.equal(sql,HISTORICAL_MISSION_SQL);assert.deepEqual(params,[HISTORICAL_MISSION_ID]);
  const rows=db.prepare(sql).all(...params);return Response.json({success:true,result:[{success:true,meta,results:rows}]});
 }});
}
test('exact historical mission inventory correlates only selected command identities and slots',async()=>{
 const db=dbFixture();try{
  const p=await call(db);assert.equal(p.ok,true);assert.equal(p.receipts.length,3);assert.equal(p.stored_handoff_code,'MAX2_HANDOFF_IMPLEMENTATION_INVALID');
  assert.deepEqual(p.receipts.map(x=>[x.step,x.status,x.identity_shape_match]),[['FIRST_PLAN','SUCCEEDED',true],['SECOND_PLAN','SUCCEEDED',true],['TEACHER','FAILED',false]]);
  assert.deepEqual(p.slots.map(x=>[x.kind,x.state,x.linked_to_journal]),[['AI','SETTLED',true],['INFRASTRUCTURE','SETTLED',false],['SOURCE_CONTROL','ABSENT',false]]);
  assert.equal(p.replay_safe,false);assert.equal(p.archive_authorized,false);assert.equal(p.complete_reconciliation,false);assert.equal(p.cryptographic_receipts_verified,false);
  const out=JSON.stringify(p);for(const privateValue of ['DO_NOT_EXPORT','command-2','other-session','unrelated','fixture-read-token'])assert.ok(!out.includes(privateValue));
 }finally{db.close();}
});
test('duplicate journal command cannot look like correlated proof',async()=>{
 const db=dbFixture({local:[journal(1),{...journal(2),commandId:'command-1'}],teachers:[],slots:false});try{const p=await call(db);assert.equal(p.ok,true);assert.ok(p.receipts.every(x=>!x.identity_shape_match));assert.ok(p.slots.every(x=>x.state==='ABSENT'));}finally{db.close();}
});
test('oversized journal or non-array journal fails closed',async()=>{
 for(const local of [Array.from({length:33},(_,i)=>journal(i)),{not:'array'}]){const db=dbFixture({local});try{const p=await call(db);assert.equal(p.code,'HISTORICAL_JOURNAL_INVALID_OR_UNBOUNDED');assert.equal(p.ok,false);}finally{db.close();}}
});
test('nonzero or missing write metrics never authorize observation',async()=>{
 const db=dbFixture();try{for(const meta of [{rows_written:1},{},{rows_written:0,changed_db:true}]){const p=await call(db,meta);assert.equal(p.code,'D1_READ_ONLY_UNPROVEN');assert.equal(p.replay_safe,false);}}finally{db.close();}
});
test('dedicated credential required before network',async()=>{let calls=0;const p=await readHistoricalMax2Mission({...creds,apiToken:'',fetchImpl:()=>{calls++;}});assert.equal(p.code,'DEDICATED_D1_READ_ACCESS_REQUIRED');assert.equal(calls,0);});
test('HTTP denial and transport error do not echo private details',async()=>{
 const a=await readHistoricalMax2Mission({...creds,fetchImpl:async()=>new Response('private',{status:403})});assert.equal(a.code,'D1_READ_ACCESS_DENIED');
 const b=await readHistoricalMax2Mission({...creds,fetchImpl:async()=>{throw Error('private token');}});assert.equal(b.code,'D1_READ_TRANSPORT_OR_RESPONSE_FAILED');assert.ok(!JSON.stringify(b).includes('private'));
});
test('a JSON string containing a fake receipt is not accepted as a journal object',async()=>{
 const db=dbFixture({local:[JSON.stringify(journal(1)),{...journal(2),planDigest:'z'.repeat(64)}],teachers:[]});
 try{const p=await call(db);assert.equal(p.ok,true);assert.ok(p.receipts.every(x=>!x.identity_shape_match));}finally{db.close();}
});
test('absent or ambiguous exact mission never returns a positive inventory',async()=>{
 const fixture=dbFixture();try{
  const a=await readHistoricalMax2Mission({...creds,fetchImpl:async()=>Response.json({success:true,result:[{success:true,meta:{rows_written:0},results:[]}]})});assert.equal(a.code,'HISTORICAL_MISSION_MISSING_OR_AMBIGUOUS');
  const b=await readHistoricalMax2Mission({...creds,fetchImpl:async()=>Response.json({success:true,result:[{success:true,meta:{rows_written:0},results:[{},{}]}]})});assert.equal(b.code,'HISTORICAL_MISSION_MISSING_OR_AMBIGUOUS');
 }finally{fixture.close();}
});
test('existing workflow exposes a fixed historical mode without weakening main/owner or secret gates',async()=>{
 const {readFile}=await import('node:fs/promises');
 const w=await readFile(new URL('../.github/workflows/max2-cutover-readonly-evidence.yml',import.meta.url),'utf8');
 assert.equal((w.match(/github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main' && github\.actor == github\.repository_owner && github\.triggering_actor == github\.repository_owner/g)||[]).length,2);
 assert.match(w,/- HISTORICAL_MISSION/);
 assert.match(w,/HISTORICAL_MISSION\)\s+node scripts\/read-max2-historical-mission\.mjs \| tee[^\n]+\s+exit 0 ;;/);
 assert.doesNotMatch(w,/contents: write|secrets\.CLOUDFLARE_API_TOKEN/);
 const pr=w.split('  pr-contract:\n')[1].split('  contract:\n')[0];
 assert.match(pr,/tests\/max2-historical-mission-readonly\.test\.mjs/);
 assert.doesNotMatch(pr,/secrets\.|npm ci/);
});

test('historical identity shape rejects SQLite coercion and malformed identifiers',async()=>{
 const cases=[
  {commandId:123,deviceId:456,sessionId:789},
  {commandId:'command-invalid',deviceId:'device space',sessionId:'session'},
  {commandId:'command-long',deviceId:'d'.repeat(181),sessionId:'session'},
  {commandId:'command-null',deviceId:'device\0tail',sessionId:'session'},
  {commandId:'command-digest',deviceId:'device',sessionId:'session',planDigest:'a'.repeat(64)+'\0tail'},
  {commandId:'command-operation',deviceId:'device',sessionId:'session',operationId:'local-'+'f'.repeat(64)+'\0tail'}
 ];
 for(const raw of cases){
  const record={...journal(),...raw};
  const db=dbFixture({local:[record],teachers:[],slots:false});
  try{
   db.exec('PRAGMA query_only=OFF');
   db.prepare('INSERT INTO computer_commands VALUES(?,?,?,?,?,?,?)').run(String(record.commandId),String(record.deviceId),String(record.sessionId),'SUCCEEDED',10,20,30);
   db.exec('PRAGMA query_only=ON');
   const p=await call(db);assert.equal(p.ok,true);
   assert.equal(p.receipts[0].identity_shape_match,false,'bad receipt shape passed: '+String(raw.commandId));
   assert.equal(p.replay_safe,false);
  }finally{db.close();}
 }
});

test('historical teacher request identity uses a bounded string, not a coerced number',async()=>{
 const db=dbFixture({local:[],teachers:[{...teacher,identity:{...teacher.identity,requestId:123},requestId:123}],slots:false});
 try{
  db.exec('PRAGMA query_only=OFF');
  db.prepare('UPDATE computer_commands SET session_id=? WHERE id=?').run('session','command-t');
  db.exec('PRAGMA query_only=ON');
  const p=await call(db);assert.equal(p.ok,true);assert.equal(p.receipts[0].identity_shape_match,false);
 }finally{db.close();}
});

test('historical identity preserves the retired runtime ASCII alphabet and exact length boundary',async()=>{
 const record={...journal(),commandId:'A-Z_a.b:9',deviceId:'d'.repeat(180),sessionId:'s-_.:0'};
 const db=dbFixture({local:[record],teachers:[],slots:false});
 try{
  db.exec('PRAGMA query_only=OFF');
  db.prepare('INSERT INTO computer_commands VALUES(?,?,?,?,?,?,?)').run(record.commandId,record.deviceId,record.sessionId,'SUCCEEDED',10,20,30);
  db.exec('PRAGMA query_only=ON');
  const p=await call(db);assert.equal(p.ok,true);assert.equal(p.receipts[0].identity_shape_match,true);
  assert.equal(p.cryptographic_receipts_verified,false);assert.equal(p.replay_safe,false);
 }finally{db.close();}
});
