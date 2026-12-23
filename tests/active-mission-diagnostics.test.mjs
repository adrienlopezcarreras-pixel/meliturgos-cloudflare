import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { providerRetryContext } from '../src/evolution/provider-exhaustion-rotation.js';
import { ACTIVE_MISSION_DIAGNOSTIC_SQL, sanitizeActiveMissions } from '../scripts/read-active-mission-diagnostics.mjs';

test('bounded active diagnostic explains real SQL admission without returning private context or changing jobs', async t => {
  const db = sqliteD1(); t.after(() => db.close());
  await missionTables(db);
  for (const [id, requested_by, status] of [['current','mel-autonomy','TEACHER_APPROVED'], ['owner','owner-chat','TEACHER_APPROVED'], ['terminal','mel-autonomy','COMPLETED']]) {
    const result = { autonomy_deferral: { phase: 'bridge', code: 'MENTOR_NO_VALID_CODE_PROPOSAL', attempts: 3, max_attempts: 3, exhausted: true },
      teacher_bridge: { status: 'ANSWERED', review: { target_sha: 'PRIVATE_SHA', request_id: 'PRIVATE_REQUEST' } }, private_prompt: 'PRIVATE_PROMPT' };
    result.autonomy_deferral.context = providerRetryContext({ candidate_branch: 'PRIVATE_BRANCH', result_json: result });
    await db.prepare('INSERT INTO dev_jobs(id,status,requested_by,candidate_branch,optional_context,result_json,created_at) VALUES(?,?,?,?,?,?,?)').bind(id,status,requested_by,'PRIVATE_BRANCH',JSON.stringify({roadmap_id:'ROADMAP-PROOF-GEN2-28',private:'PRIVATE_GOAL'}),JSON.stringify(result),1).run();
  }
  const before = (await db.prepare('SELECT * FROM dev_jobs ORDER BY id').all()).results;
  const safe = sanitizeActiveMissions((await db.prepare(ACTIVE_MISSION_DIAGNOSTIC_SQL).all()).results);
  assert.equal(safe.jobs.length, 1); assert.equal(safe.jobs[0].roadmap_id, 'ROADMAP-PROOF-GEN2-28');
  assert.equal(safe.jobs[0].context_matches, true); assert.equal(safe.jobs[0].admission_rotatable, true);
  assert.equal(safe.jobs[0].attempts, 3); assert.equal(safe.jobs[0].exhausted, true);
  assert.equal(JSON.stringify(safe).includes('PRIVATE'), false);
  assert.deepEqual((await db.prepare('SELECT * FROM dev_jobs ORDER BY id').all()).results, before);
  await db.prepare("UPDATE dev_jobs SET result_json=json_set(result_json,'$.teacher_bridge.status','WAITING_TEACHER') WHERE id='current'").run();
  const waiting = sanitizeActiveMissions((await db.prepare(ACTIVE_MISSION_DIAGNOSTIC_SQL).all()).results);
  assert.equal(waiting.jobs[0].admission_rotatable, false, 'an active Teacher transport must not yield the SQL slot');
  await db.prepare("UPDATE dev_jobs SET result_json=json_set(result_json,'$.teacher_bridge.status','ANSWERED','$.autonomy_deferral.context','stale') WHERE id='current'").run();
  const stale = sanitizeActiveMissions((await db.prepare(ACTIVE_MISSION_DIAGNOSTIC_SQL).all()).results);
  assert.equal(stale.jobs[0].context_matches, false); assert.equal(stale.jobs[0].admission_rotatable, false);
  assert.equal(before.length, (await db.prepare('SELECT * FROM dev_jobs').all()).results.length);
});
test('active diagnostics cap rows and discard raw strings, identifiers and unexpected payload fields', () => {
  const rows = Array.from({length: 12}, () => ({ roadmap_id:'PRIVATE_GOAL', status:'private message', attempts:-2, retry_after:'123', context_matches:'PRIVATE', raw:'PRIVATE' }));
  const result = sanitizeActiveMissions(rows);
  assert.equal(result.jobs.length, 10); assert.equal(result.jobs[0].roadmap_id, null);
  assert.equal(result.jobs[0].status, 'UNSTRUCTURED_VALUE_REDACTED'); assert.equal(result.jobs[0].attempts, null);
  assert.equal(result.jobs[0].retry_after, null); assert.equal(result.jobs[0].context_matches, false);
  assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
});


test('plan and code refusal classes survive a new review without including previous prompts or receipts',async t=>{
 const db=sqliteD1();t.after(()=>db.close());await missionTables(db);
 const result={
  max2_plan_recovery:{reason:'MAX2_LOCAL_PROOF_PAIR_REJECTED',issues:['FORMAT','LENGTH'],attempt:2,
    previous_request:'PRIVATE_REQUEST',archive:'max2-rejected-plan:'+'a'.repeat(64)},
  max2_code_recovery:{reason:'MAX2_PROOF_EDITS_INVALID',attempt:1,archive:'max2-incomplete-code:'+'b'.repeat(64)},
  teacher_bridge:{request:{spec:{local_proof_format:'details-en-v4',objective:'PRIVATE_GOAL'}}},
 };
 await db.prepare("INSERT INTO dev_jobs(id,status,requested_by,optional_context,result_json,created_at) VALUES('PRIVATE_JOB','QUEUED','mel-autonomy','{}',?,1)")
  .bind(JSON.stringify(result)).run();
 const read=async()=>{
  const [row]=(await db.prepare(ACTIVE_MISSION_DIAGNOSTIC_SQL).all()).results;
  assert.doesNotMatch(JSON.stringify(row),/PRIVATE|[ab]{64}/);
  const [safe]=sanitizeActiveMissions([row]).jobs;
  return [safe.plan_format,safe.plan_issue_1,safe.plan_issue_2,safe.plan_retry,safe.code_failure,safe.code_retry];
 };
 const expected=['details-en-v4','FORMAT','LENGTH',2,'MAX2_PROOF_EDITS_INVALID',1];
 assert.deepEqual(await read(),expected);
 await db.prepare("UPDATE dev_jobs SET status='WAITING_TEACHER'").run();
 assert.deepEqual(await read(),expected);
 result.max2_plan_recovery.issues=['PRIVATE'];
 result.max2_code_recovery.reason='PRIVATE';
 result.teacher_bridge.request.spec.local_proof_format='PRIVATE';
 const save=()=>db.prepare('UPDATE dev_jobs SET result_json=?').bind(JSON.stringify(result)).run();
 await save();
 assert.deepEqual(await read(),[null,null,null,2,null,1]);
 result.max2_plan_recovery.archive='max2-rejected-plan:'+'x'.repeat(64);
 result.max2_code_recovery.attempt=9;
 await save();
 assert.deepEqual(await read(),Array(6).fill(null));
 const [fake]=sanitizeActiveMissions([{plan_format:'PRIVATE',plan_issue_1:'PRIVATE',plan_issue_2:['FORMAT'],
  code_failure:'PRIVATE',plan_retry:1.5,code_retry:'1'}]).jobs;
 for(const key of ['plan_format','plan_issue_1','plan_issue_2','code_failure','plan_retry','code_retry'])assert.equal(fake[key],null);
});

test('Mentor diagnostics expose bounded validator codes and stages, never replies or rejection detail', async t => {
  const db = sqliteD1(); t.after(() => db.close());
  await missionTables(db);
  const result = { bridge_preparation_diagnostic: {mentor_failure_codes: Array.from({length:12}, (_,i) => ({
    code: i === 0 ? 'MENTOR_UNINSPECTED_EDIT' : 'PRIVATE_UNTRUSTED_VALUE', stage: i === 0 ? 'repair' : 'PRIVATE_STAGE',
    detail: 'PRIVATE_SOURCE_OR_REPLY', provider: 'PRIVATE_PROVIDER',
  }))} };
  await db.prepare('INSERT INTO dev_jobs(id,status,requested_by,candidate_branch,optional_context,result_json,created_at) VALUES(?,?,?,?,?,?,?)')
    .bind('job','TEACHER_APPROVED','mel-autonomy',null,JSON.stringify({roadmap_id:'GEN2-16'}),JSON.stringify(result),1).run();
  const rows = (await db.prepare(ACTIVE_MISSION_DIAGNOSTIC_SQL).all()).results;
  assert.equal(JSON.stringify(rows).includes('PRIVATE_SOURCE_OR_REPLY'), false);
  assert.equal(JSON.stringify(rows).includes('PRIVATE_PROVIDER'), false);
  const safe = sanitizeActiveMissions(rows);
  assert.equal(safe.jobs[0].mentor_failures.length,8);
  assert.deepEqual(safe.jobs[0].mentor_failures[0],{code:'MENTOR_UNINSPECTED_EDIT',stage:'repair'});
  assert.deepEqual(safe.jobs[0].mentor_failures[1],{code:'OTHER_FAILURE',stage:'unknown'});
  assert.equal(JSON.stringify(safe).includes('PRIVATE'),false);
  assert.deepEqual(sanitizeActiveMissions([{mentor_failures:'malformed'}]).jobs[0].mentor_failures,[]);
});

test('inspect an interrupted local plan as counts and labels without exposing its target, receipts or audit',async t=>{
 const db=sqliteD1(); t.after(()=>db.close());
 await missionTables(db);
 const snapshot={teacher_bridge:{request:{spec:{local_planning_prompt_version:7},target_sha:'PRIVATE'}},
  max2_local_teacher_receipts:[{commandId:'PRIVATE'}],
  work_dag:{status:'RUNNING',candidate_sha:'PRIVATE',nodes:[{status:'RUNNING'},{status:'PENDING'}],audit:['PRIVATE','PRIVATE']}};
 await db.prepare('INSERT INTO dev_jobs(id,status,requested_by,candidate_branch,optional_context,result_json,created_at) VALUES(?,?,?,?,?,?,?)').bind('private','TEACHER_APPROVED','mel-autonomy','main','{}',JSON.stringify(snapshot),1).run();
 const [row]=(await db.prepare(ACTIVE_MISSION_DIAGNOSTIC_SQL).all()).results;
 const project=r=>sanitizeActiveMissions([r]).jobs[0];
 const safe=project(row);
 assert.deepEqual([safe.plan_version,safe.plan_status,safe.plan_first,safe.plan_second,safe.plan_events,safe.teacher_receipts,
  safe.plan_receipts,safe.journal_present,safe.plan_matches_target],[7,'RUNNING','RUNNING','PENDING',2,1,null,false,true]);
 assert.doesNotMatch(JSON.stringify(safe),/PRIVATE/);
 const bad=project({...row,plan_status:'PRIVATE',plan_first:'TOKEN',plan_second:'CREDENTIAL',plan_events:10000,plan_version:88,plan_receipts:-1});
 for(const k of ['plan_status','plan_first','plan_second','plan_events','plan_version','plan_receipts'])assert.equal(bad[k],null);
});

async function missionTables(db) {
  await db.prepare('CREATE TABLE dev_jobs(id TEXT,status TEXT,requested_by TEXT,candidate_branch TEXT,optional_context TEXT,result_json TEXT,created_at INTEGER,updated_at INTEGER)').run();
  await db.prepare('CREATE TABLE computer_commands(id TEXT,device_id TEXT,status TEXT,created_at INTEGER,finished_at INTEGER,plan_json TEXT,session_id TEXT,result_json TEXT,claimed_at INTEGER,error_code TEXT)').run();
  await db.prepare('CREATE TABLE mel_sovereignty_runtime_state(id TEXT,state_json TEXT)').run();
  await db.prepare('CREATE TABLE dev_bridge_state(bridge_id TEXT,status TEXT,metadata_json TEXT)').run();
}

test('rejected coder diagnostics expose only a bounded JSON shape, never model output',async t=>{
 const db=sqliteD1();t.after(()=>db.close());await missionTables(db);
 const archive='max2-incomplete-code:'+'a'.repeat(64),job='PRIVATE_JOB';
 const old={reason:'MAX2_PROOF_EDITS_INVALID',job:{id:job,result_json:{
  teacher_bridge:{request:{spec:{local_proof_code:'pair-v3'}}},
  max2_local_journal:[{commandId:'PRIVATE_COMMAND',deviceId:'PRIVATE_DEVICE',sessionId:'PRIVATE_SESSION'}]}}};
 await db.prepare('INSERT INTO dev_jobs(id,status,requested_by,optional_context,result_json,created_at) VALUES(?,?,?,?,?,?)')
  .bind(job,'WAITING_TEACHER','mel-autonomy','{}',JSON.stringify({max2_code_recovery:{archive}}),1).run();
 await db.prepare('INSERT INTO dev_bridge_state(bridge_id,status,metadata_json) VALUES(?,?,?)')
  .bind(archive,'REJECTED',JSON.stringify(old)).run();
 await db.prepare('INSERT INTO computer_commands(id,device_id,session_id,status,result_json) VALUES(?,?,?,?,?)')
  .bind('PRIVATE_COMMAND','PRIVATE_DEVICE','PRIVATE_SESSION','SUCCEEDED','{}').run();
 const shape=async text=>{
  await db.prepare('UPDATE computer_commands SET result_json=?').bind(JSON.stringify({outputs:[{text}]})).run();
  const rows=(await db.prepare(ACTIVE_MISSION_DIAGNOSTIC_SQL).all()).results;
  assert.doesNotMatch(JSON.stringify(rows),/PRIVATE|[a]{64}/);
  const safe=sanitizeActiveMissions(rows).jobs[0];
  assert.equal(safe.code_output_format,'pair-v3');
  return safe.code_output_shape;
 };
 assert.equal(await shape('PRIVATE invalid'), 'TEXT_NOT_JSON');
 assert.equal(await shape('[PRIVATE]'), 'ARRAY_SYNTAX');
 assert.equal(await shape('[PRIVATE'), 'ARRAY_INCOMPLETE');
 assert.equal(await shape('{PRIVATE}'), 'OBJECT_SYNTAX');
 assert.equal(await shape('{PRIVATE'), 'OBJECT_INCOMPLETE');
 assert.equal(await shape('```PRIVATE```'), 'FENCE_INVALID');
 assert.equal(await shape('PRIVATE ["PRIVATE",{"PRIVATE":true}]'), 'PROSE_PLUS_VALID_ARRAY');
 assert.equal(await shape('PRIVATE {"PRIVATE":true}'), 'PROSE_PLUS_VALID_OBJECT');
 assert.equal(await shape('PRIVATE ```PRIVATE```'), 'PROSE_WITH_FENCE');
 assert.equal(await shape('PRIVATE ["PRIVATE",{"PRIVATE":true}] PRIVATE'), 'PROSE_WITH_VALID_PAIR');
 assert.equal(await shape('PRIVATE [PRIVATE'), 'PROSE_WITH_ARRAY');
 assert.equal(await shape('PRIVATE {PRIVATE'), 'PROSE_WITH_OBJECT');
 assert.equal(await shape('["PRIVATE",{}]'), 'FIXTURE_INVALID');
 assert.equal(await shape('["PRIVATE",{"PRIVATE":true}]'), 'STRUCTURE_ACCEPTED');
 assert.equal(sanitizeActiveMissions([{code_output_shape:'PRIVATE'}]).jobs[0].code_output_shape,null);
 await db.prepare("UPDATE dev_bridge_state SET metadata_json='PRIVATE malformed'").run();
 const [row]=(await db.prepare(ACTIVE_MISSION_DIAGNOSTIC_SQL).all()).results;
 assert.equal(sanitizeActiveMissions([row]).jobs[0].code_output_shape,null);
});

test('Teacher diagnostic limits retry reasons to the current review and never returns archived content',async t=>{
 const db=sqliteD1();t.after(()=>db.close());await missionTables(db);
 const row={teacher_bridge:{request:{request_id:'PRIVATE_CURRENT'}},max2_local_teacher_retry_archive:[]};
 const sample=async entry=>{
  row.max2_local_teacher_retry_archive.push(entry);
  await db.prepare('INSERT OR REPLACE INTO dev_jobs(rowid,id,status,requested_by,optional_context,result_json,created_at) VALUES(1,?,?,?,?,?,?)')
   .bind('PRIVATE_JOB','WAITING_TEACHER','mel-autonomy','{}',JSON.stringify(row),1).run();
  const raw=(await db.prepare(ACTIVE_MISSION_DIAGNOSTIC_SQL).all()).results;
  const safe=sanitizeActiveMissions(raw).jobs[0];
  assert.doesNotMatch(JSON.stringify(safe),/PRIVATE/);
  return safe.teacher_last_retry;
 };
 const entry={schema:'mel.max2.local-teacher-retry/v1',receipt:{requestId:'PRIVATE_CURRENT'},proof:{private:'PRIVATE'}};
 for(const reason of ['INVALID_VERDICT','TERMINAL_FAILURE','NOT_SUBMITTED']){
  assert.equal(await sample({...entry,reason}),reason);
 }
 assert.equal(await sample({...entry,reason:'PRIVATE_MESSAGE'}),null);
 assert.equal(await sample({...entry,receipt:{requestId:'PRIVATE_PRIOR'},reason:'INVALID_VERDICT'}),null);
 assert.equal(await sample({...entry,schema:'other',reason:'INVALID_VERDICT'}),null);
 assert.equal(sanitizeActiveMissions([{teacher_last_retry:'PRIVATE_MESSAGE'}]).jobs[0].teacher_last_retry,null);
});

test('the interrupted plan projection only returns fixed checks and keeps uncertain receipts unknown',async t=>{
 const db=sqliteD1();t.after(()=>db.close());await missionTables(db);
 const deviceId='PRIVATE_DEVICE',modelDigest='PRIVATE_DIGEST';
 const job={teacher_bridge:{request:{request_id:'PRIVATE_REQUEST'}},
  work_dag:{status:'RUNNING',created_at:1,nodes:[{payload:{deviceId,modelDigest}},{payload:{deviceId}}],
    max2_authority:{workerSha:'PRIVATE_HASH',ownerControlVersion:3}},
  max2_local_teacher_receipts:[{requestId:'PRIVATE_REQUEST',commandId:'PRIVATE_COMMAND',deadlineAt:10,
    identity:{deviceId,workerSha:'PRIVATE_HASH',ownerControlVersion:2,modelDigest}}]};
 await db.prepare('INSERT INTO dev_jobs VALUES(?,?,?,?,?,?,?,?)').bind('PRIVATE_ID','TEACHER_APPROVED','mel-autonomy',null,'{}',JSON.stringify(job),1,6).run();
 await db.prepare('INSERT INTO computer_commands(id,device_id,status,created_at,finished_at,plan_json) VALUES(?,?,?,?,?,?)').bind('PRIVATE_COMMAND',deviceId,'SUCCEEDED',0,1,'{}').run();
 const load=async()=>{
  const [row]=(await db.prepare(ACTIVE_MISSION_DIAGNOSTIC_SQL).all()).results;
  assert.equal(JSON.stringify(row).includes('PRIVATE'),false);
  const out=sanitizeActiveMissions([{...row,check_untrusted:'PRIVATE',check_authority:'PRIVATE'}]).jobs[0];
  assert.equal(JSON.stringify(out).includes('PRIVATE'),false);
  assert.equal(out.checkpoint_checks.authority,null);
  return out.checkpoint_checks;
 };
 const first=await load();
 assert.equal(first.worker,true);assert.equal(first.owner,false);assert.equal(first.teacher,true);
 assert.equal(first.device,true);assert.equal(first.command,true);assert.equal(first.slot,false);
 assert.equal(first.idle,true);assert.equal(first.clear,true);assert.equal(first.started,null);
 await db.prepare('INSERT INTO computer_commands(id,device_id,status,created_at,finished_at,plan_json) VALUES(?,?,?,?,?,?)').bind('PRIVATE_NEW',deviceId,'CLAIMED',3,null,'{"steps":[{"payload":{"model_digest":"PRIVATE"}}]}').run();
 const bad=await load();assert.equal(bad.idle,false);assert.equal(bad.clear,false);
 assert.equal(bad.overlap,true);assert.equal(bad.claimed,true);assert.equal(bad.pinned,true);
 assert.equal(bad.earlier,false);assert.equal(bad.later,false);assert.equal(bad.pending,false);
 await db.prepare('UPDATE computer_commands SET created_at=7 WHERE status=?').bind('CLAIMED').run();
 const later=await load();assert.equal(later.later,true);assert.equal(later.overlap,false);assert.equal(later.clear,true);
 await db.prepare('UPDATE dev_jobs SET result_json=json_set(result_json,?,4)').bind('$.work_dag.created_at').run();
 await db.prepare("UPDATE computer_commands SET status='PENDING',created_at=2 WHERE status='CLAIMED'").run();
 const earlier=await load();assert.equal(earlier.earlier,true);assert.equal(earlier.idle,false);assert.equal(earlier.pending,true);
 assert.equal(earlier.unresolved,true);
 assert.equal(earlier.conflict_pending_before,true);
 assert.equal(earlier.conflict_running_after,false);
 assert.equal(later.conflict_claimed_after,true);
 assert.equal(bad.conflict_claimed_during,true);
 assert.equal(first.conflict_pending_before,false);
 const at=Date.now();
 await db.prepare('UPDATE dev_jobs SET result_json=json_set(result_json,?,?),updated_at=?').bind('$.work_dag.created_at',at-10000,at).run();
 const update=plan=>db.prepare("UPDATE computer_commands SET status='RUNNING',created_at=?,plan_json=? WHERE id='PRIVATE_NEW'").bind(at-3600000,plan).run();
 await update('{"steps":[{"action":"ui.snapshot"}]}');
 const old=await load();assert.equal(old.idle,false);assert.equal(old.unresolved,false);
 assert.equal(old.conflict_running_before,false);
 const payload={model_digest:'PRIVATE_MODEL',owner_inference_deadline_ms:at-10000};
 const local=JSON.stringify({steps:[{action:'sovereignty.ai.invoke',payload}]});
 await db.prepare('INSERT INTO computer_commands(id,device_id,status,created_at,finished_at,plan_json) VALUES(?,?,?,?,?,?)')
  .bind('PRIVATE_LOCAL',deviceId,'PENDING',at-120000,null,local).run();
 const mixed=await load();
 assert.equal(mixed.conflict_pending_before,true);
 assert.equal(mixed.conflict_running_before,false,'independent old UI work is not a model conflict');
 assert.equal(mixed.conflict_pending_expired_local,true);
 assert.equal(mixed.conflict_running_expired_local,false);
 assert.equal(mixed.conflict_pending_other,false);
 const isolated={schema:'mel.max2.isolated-inference/v1',isolated_at:at-20000,outcome:'UNKNOWN',replay_safe:false,
  observed:'NO_PRIOR_OLLAMA',original:{receipt:{command_id:'PRIVATE_LOCAL',device_id:deviceId}}};
 await db.prepare("INSERT INTO mel_sovereignty_runtime_state VALUES('max2:inference-isolated:PRIVATE',?)").bind(JSON.stringify(isolated)).run();
 assert.equal((await load()).prior_isolation_match,false,'pending never matches a prior drain');
 await db.prepare("UPDATE computer_commands SET status='RUNNING' WHERE id='PRIVATE_LOCAL'").run();
 assert.equal((await load()).prior_isolation_match,true);
 await db.prepare("UPDATE mel_sovereignty_runtime_state SET state_json=json_set(state_json,'$.original.receipt.command_id','PRIVATE_OTHER')").run();
 assert.equal((await load()).prior_isolation_match,false,'no cross-command inference');

 await db.prepare("UPDATE computer_commands SET status='RUNNING',created_at=?,plan_json=? WHERE id='PRIVATE_LOCAL'")
  .bind(at+1,JSON.stringify({steps:[{action:'sovereignty.ai.invoke',payload:{...payload,owner_inference_deadline_ms:at+90000}}]})).run();
 const next=await load();
 assert.equal(next.conflict_running_after,true);
 assert.equal(next.conflict_running_expired_local,false);
 assert.equal(next.conflict_running_live_local,true);
 assert.equal(next.conflict_pending_before,false);
 await db.prepare("UPDATE computer_commands SET status='SUCCEEDED' WHERE id='PRIVATE_LOCAL'").run();
 assert.equal((await load()).conflict_running_after,false);
 await update('{');const invalid=await load();assert.equal(invalid.malformed,true);assert.equal(invalid.unresolved,true);
});

for(const format of ['compact-v2','fields-v3'])test(format+' completed incident projects only bounded plan labels, tied to the exact device, session and command',async t=>{
 const db=sqliteD1();t.after(()=>db.close());await missionTables(db);
 const spec={local_incident_plan:'bounded-text-v1',local_incident_format:format,local_focus:{ranges:[{path:'PRIVATE_SOURCE'}]}};
 const journal=[1,2].map(n=>({schema:'mel.max2.local-receipt/v1',nodeId:'max2-plan-'+n,deviceId:'PRIVATE_DEVICE',
  sessionId:'PRIVATE_SESSION'+n,commandId:'PRIVATE_COMMAND'+n}));
 const job={teacher_bridge:{request:{spec}},max2_local_journal:journal,work_dag:{status:'COMPLETED'}};
 await db.prepare('INSERT INTO dev_jobs(id,status,requested_by,candidate_branch,optional_context,result_json,created_at) VALUES(?,?,?,?,?,?,?)').bind('PRIVATE_ID','TEACHER_APPROVED','mel-autonomy',null,
  JSON.stringify({source:'error-ledger'}),JSON.stringify(job),1).run();
 const plan={DECISION:'IMPLEMENT',FICHIERS:'PRIVATE_SOURCE',CHANGEMENTS:'PRIVATE_CHANGE',REUTILISATION:'Reuse handler',
  TESTS:'Reject missing entry',RISQUES:'Invalid entry',ROLLBACK:'Revert diff',CRITERES_DE_FIN:'New test passes',LIVE_CHECKS:''};
 const result=text=>JSON.stringify({outputs:[{text}]});
 for(const r of journal)await db.prepare('INSERT INTO computer_commands(id,device_id,status,created_at,finished_at,plan_json,session_id,result_json) VALUES(?,?,?,?,?,?,?,?)')
  .bind(r.commandId,r.deviceId,'SUCCEEDED',0,1,'{}',r.sessionId,result(JSON.stringify(plan))).run();
 for(const [patch,expected] of [[{CHANGEMENTS:'A'.repeat(49)},'LENGTH'],[{TESTS:' '},'BLANK'],[{RISQUES:'None'},'PLACEHOLDER'],[{RISQUES:'无'},'PLACEHOLDER'],
   [{TESTS:'A\nB'},'MULTILINE'],[{FICHIERS:'OTHER_PRIVATE'},'PATH'],[{LIVE_CHECKS:'yes'},'DECISION'],[{TESTS:[]},'FIELDS'],
   [{TESTS:'  TESTS  '},format==='fields-v3'?'TEMPLATE':'REVIEW'],
   [{TESTS:'  StRiNg  '},format==='fields-v3'?'TEMPLATE':'REVIEW'],
   [{TESTS:'Invalid string rejected'},'REVIEW'],
   [Object.fromEntries(['CHANGEMENTS','REUTILISATION','TESTS','RISQUES','ROLLBACK','CRITERES_DE_FIN']
     .map(k=>[k,k==='TESTS'?' General fix ':'general fix'])),format==='fields-v3'?'TEMPLATE':'REVIEW'],
   [{RISQUES:'<specific risk>'},'TEMPLATE'],[{RISQUES:'specific risk'},'TEMPLATE'],[{CHANGEMENTS:'<fix cause>'},'TEMPLATE'],
   [JSON.stringify({...plan,TESTS:'<input expected>'}).replace('<','\\u003c'),'TEMPLATE'],
   [{CHANGEMENTS:'<other private markup>'},'MARKUP'],
   ['not-json','FORMAT'],['```json\n'+JSON.stringify(plan)+'\n```','REVIEW']]){
  await db.prepare('UPDATE computer_commands SET result_json=? WHERE id=?')
   .bind(result(typeof patch==='string'?patch:JSON.stringify({...plan,...patch})),journal[0].commandId).run();
  const [row]=(await db.prepare(ACTIVE_MISSION_DIAGNOSTIC_SQL).all()).results;
  assert.doesNotMatch(JSON.stringify(row),/PRIVATE/);
  assert.equal(row.plan_shape_1,expected);assert.equal(row.plan_shape_2,'REVIEW');
  const safe=sanitizeActiveMissions([{...row,plan_shape_2:'PRIVATE'}]).jobs[0];
  assert.equal(safe.plan_shape_1,expected);assert.equal(safe.plan_shape_2,null);
 }
 await db.prepare("UPDATE computer_commands SET session_id='other' WHERE id=?").bind(journal[0].commandId).run();
 await db.prepare("UPDATE computer_commands SET device_id='other' WHERE id=?").bind(journal[1].commandId).run();
 const [row]=(await db.prepare(ACTIVE_MISSION_DIAGNOSTIC_SQL).all()).results;
 assert.equal(row.plan_shape_1,null);assert.equal(row.plan_shape_2,null);
});

test('V7 projects labels for a matching proof contract and completed receipts only', async t=>{
 const db=sqliteD1();t.after(()=>db.close());await missionTables(db);
 const id='ROADMAP-PROOF-MEL-UI-AUDIT-01',path='src/capabilities/default-bus.js';
 const context={proof_recipe_only:true,roadmap_id:id,verification_target_id:'MEL-UI-AUDIT-01',
   work_mode:'IMPLEMENT',required_proof:'DIFF_TESTS_EXACT_SHA_CI',code_paths:[path]};
 const spec={local_planning_prompt_version:7,roadmap_id:id};
 const journal=[1,2].map(n=>({schema:'mel.max2.local-receipt/v1',nodeId:'max2-plan-'+n,
   deviceId:'PRIVATE_PC',sessionId:'PRIVATE_S'+n,commandId:'PRIVATE_C'+n}));
 const job={teacher_bridge:{request:{spec}},max2_local_journal:journal,work_dag:{status:'COMPLETED'}};
 await db.prepare('INSERT INTO dev_jobs(id,status,requested_by,candidate_branch,optional_context,result_json,created_at) VALUES(?,?,?,?,?,?,?)')
  .bind('PRIVATE_ID','TEACHER_APPROVED','mel-autonomy',null,JSON.stringify(context),JSON.stringify(job),1).run();
 for(const [i,r] of journal.entries()){
  const text=JSON.stringify({DECISION:'IMPLEMENT',FICHIERS:i?'PRIVATE_WRONG':path,CHANGEMENTS:'PRIVATE_CHANGE',
    REUTILISATION:'Reuse audit',TESTS:'Reject missing input',RISQUES:'Missing receipt',ROLLBACK:'Revert diff',
    CRITERES_DE_FIN:'Both tests pass',LIVE_CHECKS:''});
  await db.prepare('INSERT INTO computer_commands(id,device_id,status,created_at,finished_at,plan_json,session_id,result_json) VALUES(?,?,?,?,?,?,?,?)')
    .bind(r.commandId,r.deviceId,'SUCCEEDED',0,1,'{}',r.sessionId,JSON.stringify({outputs:[{text}]})).run();
 }
 const read=async patch=>{
  await db.prepare('UPDATE dev_jobs SET optional_context=?').bind(JSON.stringify({...context,...patch})).run();
  const [row]=(await db.prepare(ACTIVE_MISSION_DIAGNOSTIC_SQL).all()).results;
  assert.doesNotMatch(JSON.stringify(row),/PRIVATE/);
  return [row.plan_shape_1,row.plan_shape_2];
 };
 assert.deepEqual(await read(),['REVIEW','PATH']);
 Object.assign(spec,{local_proof_format:'short-en-v1',local_proof_transport:'bounded-text-v1',local_proof_questions:['LENGTH','EMPTY']});
 await db.prepare('UPDATE dev_jobs SET result_json=?').bind(JSON.stringify(job)).run();
 assert.deepEqual(await read(),['FIELDS','FIELDS']);
 const record=async(i,fields={})=>{
   const text=JSON.stringify({decision:'IMPLEMENT',path,live_checks:'',fix:'PRIVATE_CHANGE',reuse:'Reuse audit',
    test:'Reject missing input',risk:'Missing receipt',rollback:'Revert diff',acceptance:'Both tests pass',...fields});
   await db.prepare('UPDATE computer_commands SET result_json=? WHERE id=?')
    .bind(JSON.stringify({outputs:[{text}]}),journal[i].commandId).run();
 };
 await record(0,{test:''});await record(1,{fix:'x'.repeat(49)});
 assert.deepEqual(await read(),['BLANK','LENGTH']);
 Object.assign(spec,{local_proof_format:'keys-en-v2',local_proof_result:'ok-v1',local_proof_questions:['FORMAT','EMPTY']});
 await db.prepare('UPDATE dev_jobs SET result_json=?').bind(JSON.stringify(job)).run();
 assert.deepEqual(await read(),['BLANK','LENGTH']);
 Object.assign(spec,{local_proof_format:'keys-en-v3',local_proof_questions:['LENGTH','FORMAT']});
 await db.prepare('UPDATE dev_jobs SET result_json=?').bind(JSON.stringify(job)).run();
 await record(0,{test:'é'.repeat(49)});await record(1,{acceptance:undefined});
 assert.deepEqual(await read(),['LENGTH','FIELDS']);
 await record(0,{live_checks:'invented'});await record(1,{path:'PRIVATE_WRONG'});
 assert.deepEqual(await read(),['DECISION','PATH']);
 await record(0);await record(1,{risk:'none'});
 assert.deepEqual(await read(),['REVIEW','PLACEHOLDER']);
 Object.assign(spec,{local_proof_format:'details-en-v4',local_proof_path:path});
 await db.prepare('UPDATE dev_jobs SET result_json=?').bind(JSON.stringify(job)).run();
 assert.deepEqual(await read(),['FIELDS','FIELDS']);
 const six={decision:undefined,path:undefined,live_checks:undefined};
 await record(0,six);await record(1,{...six,reuse:''});
 assert.deepEqual(await read(),['REVIEW','BLANK']);
 await record(1,{...six,path:'PRIVATE_WRONG'});
 assert.deepEqual(await read(),['REVIEW','FIELDS']);
 Object.assign(spec,{local_proof_format:'details-en-v5'});
 await db.prepare('UPDATE dev_jobs SET result_json=?').bind(JSON.stringify(job)).run();
 await record(0,{...six,test:'é'.repeat(65)});await record(1,{...six,risk:'X'.repeat(97)});
 assert.deepEqual(await read(),['REVIEW','LENGTH']);
 const text='fix: PRIVATE_CHANGE\nreuse: existing\ntest: case fails\nrisk: input\nrollback: revert\nacceptance: pass';
 await db.prepare('UPDATE computer_commands SET result_json=? WHERE id=?')
   .bind(JSON.stringify({outputs:[{text}]}),journal[0].commandId).run();
 assert.deepEqual(await read(),['TEXT','LENGTH']);
 for(const patch of [{proof_recipe_only:1},{verification_target_id:'GEN2-01'},{code_paths:['other']},{work_mode:'VERIFY_RUNTIME'}])
   assert.deepEqual(await read(patch),[null,null]);
 await db.prepare("UPDATE computer_commands SET status='FAILED'").run();
 assert.deepEqual(await read(),[null,null]);
});

test('older live phases stay visible ahead of newer queued missions in the bounded diagnostic',async t=>{
 const db=sqliteD1();
 t.after(()=>db.close());
 await missionTables(db);
 const insert=async(status,i)=>db.prepare("INSERT INTO dev_jobs VALUES (?,?, 'mel-autonomy','candidate/mel-clean-autonomy','{}','{}',?,?)")
   .bind('private-'+i,status,i,i).run();
 const active=['WAITING_TEACHER','PLANNING','COUNCIL_COMPLETE','REPAIR_REQUIRED','TEACHER_APPROVED','READY_FOR_REVIEW'];
 for(const [i,state] of active.entries())await insert(state,i+1);
 for(let i=10;i<110;i++)await insert(i%2?'QUEUED':'WAITING_DEPENDENCY',i);
 const {results}=await db.prepare(ACTIVE_MISSION_DIAGNOSTIC_SQL).all();
 const {jobs}=sanitizeActiveMissions(results);
 assert.equal(jobs.length,10);
 assert.deepEqual(jobs.slice(0,6).map(j=>j.status).sort(),[...active].sort());
 assert.equal(jobs[0].status,'READY_FOR_REVIEW');
 assert.equal(jobs[1].status,'TEACHER_APPROVED');
 assert.doesNotMatch(JSON.stringify(jobs),/private-/);
});

test('the two planner receipts report distinct observations, independent of older work on that device', async t=>{
 const db=sqliteD1();t.after(()=>db.close());
 await missionTables(db);
 const deviceId='PRIVATE_DEVICE',sessionId='PRIVATE_SESSION';
 const nodes=['COMPLETED','RUNNING'].map((status,i)=>({id:'max2-plan-'+(i+1),status,
  payload:{schema:'mel.max2.receipt-step/v1',phase:'PLAN',policy:'LOCAL_ONLY',deviceId}}));
 const journal=nodes.map((node,i)=>({schema:'mel.max2.local-receipt/v1',nodeId:node.id,
  commandId:'PRIVATE_COMMAND_'+i,sessionId,deviceId,deadlineAt:8000,operationId:'local-'+String(i).repeat(64),planDigest:'a'.repeat(64)}));
 const data={work_dag:{status:'RUNNING',nodes},max2_local_journal:journal};
 await db.prepare('INSERT INTO dev_jobs VALUES(?,?,?,?,?,?,?,?)').bind('PRIVATE_JOB','TEACHER_APPROVED','mel-autonomy',null,'{}',JSON.stringify(data),1,6).run();
 const read=async()=>{
  const row=await db.prepare(ACTIVE_MISSION_DIAGNOSTIC_SQL).first();
  const safe=sanitizeActiveMissions([row]).jobs[0];
  assert.ok(!JSON.stringify([row,safe]).includes('PRIVATE'));
  assert.equal(sanitizeActiveMissions([{...row,plan_command_2:'PRIVATE'}]).jobs[0].plan_command_2,null);
  return [safe.plan_command_1,safe.plan_command_2];
 };
 const insert=(id,status,claimed,finished,error)=>db.prepare('INSERT INTO computer_commands(id,device_id,status,created_at,finished_at,session_id,claimed_at,error_code,plan_json,result_json) VALUES(?,?,?,?,?,?,?,?,?,?)')
  .bind(id,deviceId,status,2,finished,sessionId,claimed,error,'{}','{"text":"PRIVATE"}').run();
 await insert('old','RUNNING',3,null,null);
 await insert(journal[0].commandId,'SUCCEEDED',3,4,null);
 assert.deepEqual(await read(),['REPORTED_SUCCESS','UNCONFIRMED']);
 await insert(journal[1].commandId,'FAILED',3,4,'SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE');
 assert.deepEqual(await read(),['REPORTED_SUCCESS','PINNED_INCOMPLETE']);
 const change=async(fields,expected)=>{
  await db.prepare('UPDATE computer_commands SET '+fields+' WHERE id=?').bind(journal[1].commandId).run();
  assert.equal((await read())[1],expected);
 };
 await change("error_code='SOVEREIGNTY_AI_OWNER_AUTHORITY_REVOKED'","OWNER_AUTHORITY_REVOKED");
 await change("error_code='SOVEREIGNTY_AI_OWNER_AUTHORITY_CHECK_UNAVAILABLE'","AUTHORITY_CHECK_UNAVAILABLE");
 await change("error_code='PRIVATE'","REPORTED_FAILURE");
 await change("claimed_at=NULL","NO_RECORDED_CLAIM");
 await change("status='PENDING',finished_at=NULL,error_code=NULL,result_json=NULL","PENDING");
 await change("status='RUNNING',claimed_at=3","RUNNING");
 await change("finished_at=5","UNCONFIRMED");
 await change("status='SUCCEEDED',session_id='other'","UNCONFIRMED");
 await change("session_id='PRIVATE_SESSION',device_id='other'","UNCONFIRMED");
 await change("device_id='PRIVATE_DEVICE',status='OTHER'","UNCONFIRMED");
 await change("status='SUCCEEDED'","REPORTED_SUCCESS");
 for(const bad of [[journal[0]], [journal[0],journal[1],journal[1]], [journal[0],{...journal[1],commandId:journal[0].commandId}], [...journal].reverse()]){
  await db.prepare('UPDATE dev_jobs SET result_json=?').bind(JSON.stringify({...data,max2_local_journal:bad})).run();
  assert.notEqual((await read())[1],'REPORTED_SUCCESS');
 }
 assert.ok(Buffer.byteLength(ACTIVE_MISSION_DIAGNOSTIC_SQL)<100000);
});

test('checkpoint follows exactly the active Teacher request after a rotation and never uses an archived command',async t=>{
 const db=sqliteD1();t.after(()=>db.close());await missionTables(db);
 const id='PRIVATE_JOB',deviceId='PRIVATE_DEVICE',requestId='PRIVATE_CURRENT',modelDigest='PRIVATE_MODEL',workerSha='a'.repeat(40);
 const current={schema:'mel.max2.local-teacher-receipt/v1',requestId,commandId:'PRIVATE_COMMAND',deadlineAt:10,sessionId:'PRIVATE_SESSION',
  identity:{jobId:id,requestId,deviceId,workerSha,ownerControlVersion:3,modelDigest,candidateSha:workerSha}};
 const old={requestId:'PRIVATE_OLD',commandId:'PRIVATE_PRIOR',deadlineAt:9,
  identity:{deviceId:'PRIVATE_OTHER',workerSha:'b'.repeat(40),ownerControlVersion:2,modelDigest:'PRIVATE_PREVIOUS'}};
 const inspect=async(receipts,prepared=true)=>{
  const result={teacher_bridge:{request:{request_id:requestId,target_sha:workerSha}},
    ...(prepared?{work_dag:{status:'RUNNING',candidate_sha:workerSha,nodes:[{payload:{deviceId,modelDigest}},{payload:{deviceId}}],
       max2_authority:{workerSha,ownerControlVersion:3,jobId:id,teacherRequestId:requestId}}}:{}),
    max2_local_teacher_receipts:receipts};
  await db.prepare('INSERT OR REPLACE INTO dev_jobs(rowid,id,status,requested_by,optional_context,result_json,created_at,updated_at) VALUES(1,?,?,?,?,?,?,?)')
    .bind(id,'TEACHER_APPROVED','mel-autonomy','{}',JSON.stringify(result),1,6).run();
  const raw=await db.prepare(ACTIVE_MISSION_DIAGNOSTIC_SQL).first();
  const safe=sanitizeActiveMissions([raw]).jobs[0];
  assert.doesNotMatch(JSON.stringify({raw,safe}),/PRIVATE/);
  return safe;
 };
 await db.prepare("INSERT INTO computer_commands(id,device_id,status,created_at,finished_at,plan_json,session_id) VALUES(?,?,'SUCCEEDED',0,1,'{}',?)")
   .bind(current.commandId,deviceId,current.sessionId).run();
 for(const records of [[old,current],[current,old],[null,42,'PRIVATE_TEXT',current],[...Array(7).fill(old),current]]){
  const checks=(await inspect(records)).checkpoint_checks;
  for(const key of ['teacher','authority','worker','owner','device','model','command'])assert.equal(checks[key],true,key);
 }
 assert.equal((await inspect([old,current],false)).plan_matches_target,null);
 for(const records of [[old],[current,current],[current,{...current,commandId:'PRIVATE_OTHER'}],[],[current,{...old,requestId}],
    [...Array(8).fill(old),current],{one:current},null,[{...current,schema:'other'}],[{...current,identity:null}],
    [{...current,identity:{...current.identity,candidateSha:old.identity.workerSha}}],
    [{...current,identity:{...current.identity,requestId:old.requestId}}],
    [{...current,identity:{...current.identity,jobId:'PRIVATE_DIFFERENT'}}]]){
  const checks=(await inspect(records)).checkpoint_checks;
  for(const key of ['teacher','worker','owner','device','model','command'])assert.notEqual(checks[key],true,key);
 }
 const mismatched=(await inspect([old,{...current,sessionId:'PRIVATE_CHANGED'}])).checkpoint_checks;
 assert.equal(mismatched.command,false);
 for(const change of ["error_code='FAILED'","error_code=NULL,finished_at=10","finished_at=-1","status='CLAIMED',finished_at=NULL"]){
  await db.prepare('UPDATE computer_commands SET '+change).run();
  assert.equal((await inspect([old,current])).checkpoint_checks.command,false);
 }
 for(const invalid of [null,'1',true,42,undefined]){
  assert.equal(sanitizeActiveMissions([{plan_matches_target:invalid}]).jobs[0].plan_matches_target,null);
 }
 assert.equal(sanitizeActiveMissions([{plan_matches_target:0}]).jobs[0].plan_matches_target,false);
});

test('mission cap preserves execution priority across many reviews and ignores other owners',async t=>{
 const db=sqliteD1();t.after(()=>db.close());await missionTables(db);
 const add=async(i,status,owner='mel-autonomy')=>{
  const id='PRIVATE_JOB'+i,requestId='PRIVATE_REQUEST'+i,identity={jobId:id,requestId};
  const receipts=Array.from({length:8},(_,j)=>({requestId:i%8===j?requestId:'old'+j,identity}));
  if(i%3===0)receipts[(i+1)%8]={requestId,identity};
  const result={teacher_bridge:{request:{request_id:requestId}},max2_local_teacher_receipts:receipts,
    work_dag:{status:'RUNNING'}};
  await db.prepare('INSERT INTO dev_jobs VALUES(?,?,?,null,?,?,?,?)')
   .bind(id,status,owner,JSON.stringify({roadmap_id:'GEN2-'+i}),JSON.stringify(result),i,i+5).run();
 };
 for(let i=10;i<110;i++)await add(i,'TEACHER_APPROVED');
 await add(1,'CLAIMED');
 await add(2,'COMMITTED');
 await add(111,'CLAIMED','owner-chat');
 await add(112,'CANCELLED');
 const count=async()=>db.prepare('SELECT total_changes() n').first();
 const before=await count();
 const rows=(await db.prepare(ACTIVE_MISSION_DIAGNOSTIC_SQL).all()).results;
 assert.equal(rows.length,10);
 assert.doesNotMatch(JSON.stringify(rows),/PRIVATE/);
 assert.deepEqual(rows.slice(0,2).map(r=>r.status),['COMMITTED','CLAIMED']);
 for(const [k,row] of rows.slice(2).entries()){
  const i=109-k;
  assert.equal(row.roadmap_id,'GEN2-'+i);
  assert.equal(row.teacher_receipts,8);
  assert.equal(row.check_teacher===1,i%3!==0);
 }
 assert.deepEqual(await count(),before);
});
