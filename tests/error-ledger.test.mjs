import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { errorFingerprint, queueErrorRepairs, recordError } from '../src/diagnostics/error-ledger.js';

const T = Date.parse('2026-10-26T07:20:00Z');
async function repairJob(db, id, status, updatedAt = T) {
  await db.prepare('CREATE TABLE IF NOT EXISTS dev_jobs (id TEXT PRIMARY KEY, status TEXT NOT NULL, updated_at INTEGER NOT NULL, error TEXT, goal TEXT, requested_by TEXT, optional_context TEXT)').run();
  await db.prepare('INSERT INTO dev_jobs(id,status,updated_at) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,updated_at=excluded.updated_at').bind(id,status,updatedAt).run();
}


test('the same error on the same route is one fingerprint, ids aside', () => {
  assert.equal(errorFingerprint('GET /api/jobs/123', 'X'), errorFingerprint('GET /api/jobs/456', 'X'));
  assert.notEqual(errorFingerprint('POST /api/chat', 'CHAT_INFERENCE_FAILED'), errorFingerprint('POST /api/chat', 'OTHER'));
});

test('every recorded error becomes one MAX task, reopened if it comes back after its repair', async () => {
  const db = sqliteD1();
  for (let i = 0; i < 3; i++) await recordError(db, { source: 'POST /api/chat', code: 'CHAT_INFERENCE_FAILED', now: T });
  const tasks = [];
  const enqueue = async options => { tasks.push(options); return { job_id: 'job-' + tasks.length }; };
  const first = await queueErrorRepairs(db, { enqueue, now: T });
  assert.equal(first.queued, 1);
  assert.equal(tasks[0].requestedBy, 'mel-autonomy');
  assert.equal(tasks[0].source, 'error-ledger');
  assert.match(tasks[0].goal, /CHAT_INFERENCE_FAILED sur POST \/api\/chat \(3 occurrence/);
  assert.equal((await queueErrorRepairs(db, { enqueue, now: T + 3_600_000 })).queued, 0, 'no duplicate while the repair runs');
  await recordError(db, { source: 'POST /api/chat', code: 'CHAT_INFERENCE_FAILED', now: T + 2 * 86_400_000 });
  await repairJob(db, 'job-1', 'COMPLETED');
  const again = await queueErrorRepairs(db, { enqueue, now: T + 2 * 86_400_000 });
  assert.equal(again.queued, 1);
  assert.match(tasks[1].goal, /Déjà réparée 1 fois sans effet/);
  assert.match(tasks[1].goal, /Changer de méthode pour la génération 2 \(ne pas rejouer job-1\)/);
  assert.notEqual(tasks[1].requestKey, tasks[0].requestKey);
});

test('server errors are captured at the entry and swept every hour', async () => {
  assert.match(await readFile('src/visual-final-entry.js', 'utf8'), /response\.status >= 500[\s\S]*recordError\(env\.DB/);
  assert.match(await readFile('src/diagnostics/self-audit-supervisor.js', 'utf8'), /capture\('error-ledger'/);
});

test('automatic error admission is one per pass and keeps remaining errors in D1', async () => {
  const db = sqliteD1();
  for (const code of ['ERROR_A', 'ERROR_B', 'ERROR_C']) {
    await recordError(db, { source: 'MAX', code, now: T });
  }
  const tasks = [];
  const enqueue = async options => { tasks.push(options); return { job_id: 'job-' + tasks.length }; };
  const first = await queueErrorRepairs(db, { enqueue, now: T, limit: 3 });
  assert.equal(first.queued, 1);
  const waiting = (await db.prepare("SELECT * FROM mel_error_ledger WHERE status = 'OPEN'").all()).results;
  assert.equal(waiting.length, 2, 'unadmitted errors must remain durably OPEN');
  assert.equal((await queueErrorRepairs(db, { enqueue, now: T + 1000, limit: 3 })).queued, 1);
  assert.equal((await queueErrorRepairs(db, { enqueue, now: T + 2000, limit: 3 })).queued, 1);
  assert.equal(tasks.length, 3);
});


test('failed admission leaves the error OPEN for a later retry', async () => {
  const db = sqliteD1();
  await recordError(db, { source: 'MAX', code: 'QUEUE_FULL', now: T });
  const rejected = await queueErrorRepairs(db, { enqueue: async () => ({ error: 'QUEUE_FULL' }), now: T });
  assert.equal(rejected.queued, 0);
  const missingId = await queueErrorRepairs(db, { enqueue: async () => ({}), now: T + 1000 });
  assert.equal(missingId.queued, 0);
  const accepted = await queueErrorRepairs(db, { enqueue: async () => ({ job_id: 'repair-1' }), now: T + 2000 });
  assert.equal(accepted.queued, 1);
});

test('lost admission acknowledgement replays the same durable request after new observations', async () => {
  const db = sqliteD1();
  try {
    await recordError(db, { source: 'MAX', code: 'TIMEOUT', detail: 'first', now: T });
    const admitted = new Map(), requests = [];
    const enqueue = async options => {
      requests.push(structuredClone(options));
      const key = options.requestKey + '\\n' + options.goal;
      if (!admitted.has(key)) {
        admitted.set(key, 'job-' + (admitted.size + 1));
        throw Error('ACK_LOST_AFTER_COMMIT');
      }
      return { job_id: admitted.get(key) };
    };
    assert.equal((await queueErrorRepairs(db, { enqueue, now: T })).queued, 0);
    await recordError(db, { source: 'MAX', code: 'TIMEOUT', detail: 'changed', now: T + 1000 });
    assert.equal((await queueErrorRepairs(db, { enqueue, now: T + 1000 })).queued, 1);
    assert.deepEqual(requests[0], requests[1]);
    assert.equal(admitted.size, 1);
    const row = await db.prepare('SELECT * FROM mel_error_ledger').first();
    assert.equal(row.count, 2);
    assert.equal(row.repairs, 1);
    assert.equal(row.job_id, 'job-1');
    assert.equal(row.status, 'QUEUED');
  } finally { db.close(); }
});

test('overlapping acknowledgement commits advance a repair generation only once', async () => {
  const db = sqliteD1();
  try {
    await recordError(db, { source: 'MAX', code: 'TIMEOUT', now: T });
    let enter, release;
    const entered = new Promise(resolve => { enter = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    let firstRequest;
    const first = queueErrorRepairs(db, { now: T, enqueue: async options => {
      firstRequest = options;
      enter();
      await gate;
      return { job_id: 'same-job' };
    } });
    await entered;
    await recordError(db, { source: 'MAX', code: 'TIMEOUT', now: T + 1000 });
    const second = await queueErrorRepairs(db, { now: T + 1000, enqueue: async options => {
      assert.deepEqual(options, firstRequest);
      return { job_id: 'same-job' };
    } });
    release();
    assert.equal(second.queued, 1);
    assert.equal((await first).queued, 0);
    const row = await db.prepare('SELECT * FROM mel_error_ledger').first();
    assert.equal(row.repairs, 1);
    assert.equal(row.job_id, 'same-job');
    assert.equal(row.queued_at, T + 1000);
  } finally { db.close(); }
});

test('late observations retain the newest diagnostic and earliest occurrence', async () => {
  const db = sqliteD1();
  try {
    await recordError(db, { source: 'MAX', code: 'TIMEOUT', detail: 'newest', now: T + 2000 });
    await recordError(db, { source: 'MAX', code: 'TIMEOUT', detail: 'older', now: T });
    await recordError(db, { source: 'MAX', code: 'TIMEOUT', detail: 'same timestamp', now: T + 2000 });
    const row = await db.prepare('SELECT * FROM mel_error_ledger').first();
    assert.equal(row.count, 3);
    assert.equal(row.first_seen, T);
    assert.equal(row.last_seen, T + 2000);
    assert.equal(row.detail, 'newest');
    await queueErrorRepairs(db, { now: T + 3000, enqueue: async options => {
      assert.equal(options.evidence.last_seen, T + 2000);
      assert.match(options.goal, /newest/);
      return { job_id: 'repair' };
    } });
  } finally { db.close(); }
});

test('late observation cannot hide a recurrence after the reopening threshold', async () => {
  const db = sqliteD1();
  try {
    const enqueue = async () => ({ job_id: 'repair' });
    await recordError(db, { source: 'MAX', code: 'TIMEOUT', now: T });
    assert.equal((await queueErrorRepairs(db, { enqueue, now: T })).queued, 1);
    const later = T + 2 * 86_400_000;
    await recordError(db, { source: 'MAX', code: 'TIMEOUT', now: later });
    await recordError(db, { source: 'MAX', code: 'TIMEOUT', now: T + 1000 });
    await repairJob(db, 'repair', 'FAILED');
    assert.equal((await queueErrorRepairs(db, { enqueue, now: later })).queued, 1);
  } finally { db.close(); }
});

test('recurring error never reopens a repair still running or waiting for a dependency', async () => {
  const db = sqliteD1();
  try {
    let calls = 0;
    const enqueue = async () => ({ job_id: 'repair-' + (++calls) });
    await recordError(db, { source: 'MAX', code: 'TIMEOUT', now: T });
    await queueErrorRepairs(db, { enqueue, now: T });
    const later = T + 2 * 86_400_000;
    await recordError(db, { source: 'MAX', code: 'TIMEOUT', now: later });
    assert.equal((await queueErrorRepairs(db, { enqueue, now: later })).queued, 0);
    for (const status of ['RUNNING', 'WAITING_DEPENDENCY', 'WAITING_TEACHER']) {
      await repairJob(db, 'repair-1', status);
      assert.equal((await queueErrorRepairs(db, { enqueue, now: later })).queued, 0);
      assert.equal((await db.prepare('SELECT status FROM mel_error_ledger').first()).status, 'QUEUED');
    }
    await repairJob(db, 'repair-1', 'FAILED');
    assert.equal((await queueErrorRepairs(db, { enqueue, now: later })).queued, 1);
    assert.equal(calls, 2);
  } finally { db.close(); }
});

test('missing repairs are reported after a day without duplicate admission and disappear after reconciliation', async () => {
  const db = sqliteD1();
  try {
    let calls = 0;
    const enqueue = async () => ({ job_id: 'repair-' + (++calls) });
    await recordError(db, { source: 'MAX', code: 'TIMEOUT', now: T });
    await queueErrorRepairs(db, { enqueue, now: T });
    const early = await queueErrorRepairs(db, { enqueue, now: T + 1000 });
    assert.equal(early.reconciliation.status, 'NO_MISSING_REPAIRS');
    const later = T + 86_400_000;
    const missing = await queueErrorRepairs(db, { enqueue, now: later });
    assert.deepEqual(missing.reconciliation, {
      status: 'RECONCILIATION_REQUIRED', truncated: false,
      missing_jobs: [{ job_id: 'repair-1', generation: 1, snapshot_present: true }],
    });
    assert.equal(calls, 1);
    await repairJob(db, 'repair-1', 'WAITING_DEPENDENCY');
    const restored = await queueErrorRepairs(db, { enqueue, now: later });
    assert.equal(restored.reconciliation.status, 'NO_MISSING_REPAIRS');
    assert.equal(calls, 1);
  } finally { db.close(); }
});

test('successful long repair is not repeated based on observations before its completion', async () => {
  const db = sqliteD1();
  try {
    let calls = 0;
    const enqueue = async () => ({ job_id: 'repair-' + (++calls) });
    await recordError(db, { source: 'MAX', code: 'TIMEOUT', now: T });
    await queueErrorRepairs(db, { enqueue, now: T });
    const completedAt = T + 3 * 86_400_000;
    await recordError(db, { source: 'MAX', code: 'TIMEOUT', now: completedAt - 1000 });
    await repairJob(db, 'repair-1', 'DONE_VERIFIED', completedAt);
    assert.equal((await queueErrorRepairs(db, { enqueue, now: completedAt + 1000 })).queued, 0);
    await recordError(db, { source: 'MAX', code: 'TIMEOUT', now: completedAt });
    assert.equal((await queueErrorRepairs(db, { enqueue, now: completedAt + 1000 })).queued, 0);
    assert.equal(calls, 1);
    await recordError(db, { source: 'MAX', code: 'TIMEOUT', now: completedAt + 1000 });
    assert.equal((await queueErrorRepairs(db, { enqueue, now: completedAt + 1000 })).queued, 1);
    assert.equal(calls, 2);
  } finally { db.close(); }
});

test('orphan pointer is reconciled only to an existing exact canonical repair without replay', async () => {
  const { deriveDevelopmentJobId } = await import('../src/evolution/development-request-identity.js');
  const { createHash } = await import('node:crypto');
  const db = sqliteD1();
  try {
    let calls = 0, request;
    const enqueue = async options => { calls++; request = options; return { job_id: 'lost-pointer' }; };
    await recordError(db, { source: 'MAX', code: 'TIMEOUT', now: T });
    await queueErrorRepairs(db, { enqueue, now: T });
    const id = await deriveDevelopmentJobId(request);
    const seed = 'error-ledger\n' + request.requestKey.replace(/[^a-zA-Z0-9._:-]+/g, '-').slice(0,200) + '\n' + request.goal.toLowerCase();
    assert.equal(id, 'error-ledger-' + createHash('sha256').update(seed).digest('hex').slice(0,32));
    await repairJob(db, id, 'WAITING_DEPENDENCY');
    const later = T + 86400000;
    assert.equal((await queueErrorRepairs(db, { enqueue, now: later })).reconciliation.status, 'RECONCILIATION_REQUIRED');
    await db.prepare('UPDATE dev_jobs SET goal=?,requested_by=?,optional_context=? WHERE id=?')
      .bind(request.goal,'mel-autonomy',JSON.stringify({source:'error-ledger'}),id).run();
    const mismatch = await queueErrorRepairs(db, { enqueue, now: later });
    assert.equal(mismatch.reconciliation.status, 'RECONCILIATION_REQUIRED', 'source alone is not proof of request identity');
    await db.prepare('UPDATE dev_jobs SET optional_context=? WHERE id=?')
      .bind(JSON.stringify({source:'error-ledger',request_key:request.requestKey.replace(/[^a-zA-Z0-9._:-]+/g, '-').slice(0,200)}),id).run();
    const restored = await queueErrorRepairs(db, { enqueue, now: later });
    assert.equal(restored.reconciliation.status, 'NO_MISSING_REPAIRS');
    assert.equal(restored.queued, 0);
    const row = await db.prepare('SELECT * FROM mel_error_ledger').first();
    assert.equal(row.job_id,id);
    assert.equal(row.repairs,1);
    assert.equal(row.queued_at,T);
    assert.equal(calls,1);
  } finally { db.close(); }
});

test('orphan reconciliation advances beyond an irrecoverable first page and wraps durably', async () => {
  const { deriveDevelopmentJobId } = await import('../src/evolution/development-request-identity.js');
  const db = sqliteD1();
  try {
    let calls = 0, last;
    const enqueue = async request => { last = request; return { job_id: 'lost-' + (++calls) }; };
    for (let i=0; i<21; i++) {
      await recordError(db, { source: 'MAX', code: 'ERR_' + String(i).padStart(2,'0'), now:T });
      await queueErrorRepairs(db, { enqueue, now:T });
    }
    const id = await deriveDevelopmentJobId(last);
    await repairJob(db,id,'WAITING_DEPENDENCY');
    await db.prepare('UPDATE dev_jobs SET goal=?,requested_by=?,optional_context=? WHERE id=?')
      .bind(last.goal,'mel-autonomy',JSON.stringify({source:'error-ledger',request_key:last.requestKey.replace(/[^a-zA-Z0-9._:-]+/g, '-').slice(0,200)}),id).run();
    const later = T + 86400000;
    await queueErrorRepairs(db,{enqueue,now:later});
    assert.equal((await db.prepare("SELECT job_id FROM mel_error_ledger WHERE code='ERR_20'").first()).job_id,'lost-21');
    assert.match((await db.prepare('SELECT fingerprint FROM mel_error_reconciliation_cursor WHERE id=1').first()).fingerprint,/ERR_19$/);
    await queueErrorRepairs(db,{enqueue,now:later+1000});
    assert.equal((await db.prepare("SELECT job_id FROM mel_error_ledger WHERE code='ERR_20'").first()).job_id,id);
    assert.equal((await db.prepare('SELECT fingerprint FROM mel_error_reconciliation_cursor WHERE id=1').first()).fingerprint,'');
    assert.equal(calls,21);
  } finally { db.close(); }
});

test('incident plan refusals guide CORE and use only the planner and its regression',async()=>{
 const {incidentPlanIssue}=await import('../src/evolution/max2-local-plan-json.js');
 const {max2Decision,max2RepairDetail,expertQuestion}=await import('../src/evolution/max2-coordination.js');
 const files=[{path:'src/x.js'},{path:'tests/x.test.mjs'}];
 const plan={DECISION:'IMPLEMENT',FICHIERS:'src/x.js',CHANGEMENTS:'',REUTILISATION:'',TESTS:'',RISQUES:'',ROLLBACK:'',CRITERES_DE_FIN:'',LIVE_CHECKS:''};
 assert.equal(incidentPlanIssue('{"invalid":',files),'MAX2_INCIDENT_PLAN_FORMAT');
 for(const [change,suffix] of [[{},'CONTENT'],[{FICHIERS:'tests/x.test.mjs'},'PATH'],[{DECISION:'VERIFY_EXISTING'},'DECISION']])
  assert.equal(incidentPlanIssue(JSON.stringify({...plan,...change}),files),'MAX2_INCIDENT_PLAN_'+suffix);
 for(const suffix of ['PATH','CONTENT','FORMAT','CONTEXT','DECISION','EMPTY','LENGTH','LENGTH_AND_EMPTY','FORMAT_AND_EMPTY','TEMPLATE','DECISION_AND_TEMPLATE']){
  const db=sqliteD1(),code='MAX2_INCIDENT_PLAN_'+suffix;
  const detail=max2RepairDetail(code);
  assert.ok(detail&&expertQuestion(code).includes(detail));
  assert.equal(max2Decision(code).replay,false);
  await recordError(db,{source:'max2/local',code,detail,now:T});
  const tasks=[];
  const enqueue=async options=>{tasks.push(options);return {job_id:'job-1'};};
  for(let i=0;i<3;i++)await queueErrorRepairs(db,{enqueue,now:T+i,coreOnly:true});
  assert.equal(tasks.length,1);
  assert.deepEqual(tasks[0].inspectionPaths,['src/evolution/max2-local-plan-json.js','src/evolution/autonomy-implementation-planner.js','tests/autonomy-implementation-planner.test.mjs']);
 }
});

test('CORE routes a rejected proof to the recipe generator once and never resubmits the command',async t=>{
 const {deriveDevelopmentJobId}=await import('../src/evolution/development-request-identity.js');
 const {verifiedIncidentContract}=await import('../src/evolution/core-repair.js');
 const {selectLocalCodeFocus}=await import('../src/evolution/max2-roadmap-focus.js');
 const {recordAutonomyProgressWatchdog:observe}=await import('../src/evolution/autonomy-progress-watchdog.js');
 const {max2Decision,expertQuestion,max2RepairDetail}=await import('../src/evolution/max2-coordination.js');
 for(const code of ['MAX2_PROOF_TEMPLATE_COPIED','MAX2_PROOF_EDITS_INVALID','MAX2_PROOF_SCOPE_INVALID']){
  const db=sqliteD1({maintenanceFence:true});
  t.after(()=>db.close());
  const tasks=[];
  const enqueue=async options=>{tasks.push(options);return {job_id:await deriveDevelopmentJobId(options)};};
  const tick={max2:{kind:'WAIT',code,message:'SECRET'},progress:{waiting_external:true,
   work_remaining:true,block_reason:code,job_id:'proof',job_status:'TEACHER_APPROVED'}};
  assert.ok(expertQuestion(code)&&max2RepairDetail(code));
  assert.equal(max2Decision(code).replay,false);
  await observe(db,tick,{maxAutonomy:false,now:T});
  await observe(db,{...tick,max2:{code:'OTHER'}},{maxAutonomy:true,now:T+1});
  await queueErrorRepairs(db,{enqueue,now:T+2,coreOnly:true});
  assert.equal(tasks.length,0);
  for(let i=0;i<36;i++){
   const now=T+60000*(i+1);
   const state=await observe(db,tick,{maxAutonomy:true,now});
   assert.equal(state.coordination?.repair_recorded,true);
   await queueErrorRepairs(db,{enqueue,now,coreOnly:true});
  }
  assert.equal(tasks.length,1);
  assert.deepEqual(tasks[0].inspectionPaths,['src/learning/max2-proof-edits.js','src/learning/mentor-engine.js','tests/max2-registered-proof.test.mjs']);
  assert.ok(tasks[0].goal.includes(code));
  assert.doesNotMatch(JSON.stringify(tasks),/SECRET/);
  const event=await db.prepare('SELECT code,count,status FROM mel_error_ledger').first();
  assert.equal(event.code,code);
  assert.equal(event.count,1);
  const req=tasks[0],job={id:await deriveDevelopmentJobId(req),requested_by:req.requestedBy,goal:req.goal,
   optional_context:{inspection_paths:req.inspectionPaths,roadmap_id:null,source:req.source,priority:req.priority,request_key:req.requestKey.replace(/[^a-zA-Z0-9._:-]+/g,'-'),
    candidate_branch_only:true,zero_added_cost:true,rule:'AI_COUNCIL_BEFORE_CODE'}};
  const contract=await verifiedIncidentContract(db,job,{requirePriority:true});
  assert.deepEqual(contract?.test_paths,[req.inspectionPaths[2]]);
  const files=await Promise.all(req.inspectionPaths.map(async path=>({path,content:await readFile(new URL('../'+path,import.meta.url),'utf8')})));
  const focus=await selectLocalCodeFocus({job,candidateSha:'b'.repeat(40),files});
  assert.deepEqual(focus?.ranges.map(r=>r.path),[req.inspectionPaths[0],req.inspectionPaths[2]]);
  const changed=structuredClone(job);
  changed.optional_context.inspection_paths[0]='src/other.js';
  assert.equal(await verifiedIncidentContract(db,changed,{requirePriority:true}),null);

 }
});

test('CORE escalates persistent pre-admission, transport and command waits once and binds an investigation to the right source',async t=>{
 const {deriveDevelopmentJobId}=await import('../src/evolution/development-request-identity.js');
 const {verifiedIncidentContract}=await import('../src/evolution/core-repair.js');
 const {recordAutonomyProgressWatchdog:observe}=await import('../src/evolution/autonomy-progress-watchdog.js');
 const {coreMessages,expertQuestion}=await import('../src/evolution/max2-coordination.js');
 for(const [code,status,source,regression] of [
  ['MAX2_CONTENTION_RETRY_EXHAUSTED','WAITING_TEACHER','src/portability/periodic-companion-receipt-store.js','tests/gen2/periodic-atomic-dispatch-d1.test.mjs'],
  ['MAX2_CONTENTION_RETRY_EXHAUSTED','TEACHER_APPROVED','src/portability/periodic-companion-receipt-store.js','tests/gen2/periodic-atomic-dispatch-d1.test.mjs'],
  ['MAX2_LOCAL_PLAN_COMMAND_UNRESOLVED','TEACHER_APPROVED','src/evolution/max2-plan-command-history.js','tests/gen2/max2-local-teacher-review.test.mjs'],
  ['MAX2_LOCAL_PLAN_TRANSPORT_UNAVAILABLE','WAITING_TEACHER','src/evolution/max2-local-plan-json.js','tests/gen2/max2-local-teacher-review.test.mjs'],
 ]){
  const db=sqliteD1({maintenanceFence:true});
  t.after(()=>db.close());
  const active={id:'private-mission',requested_by:'mel-autonomy',status,updated_at:T-5};
  const control={paused:false,max_autonomy:true,updated_at:T-20,owner_control_version:T-20};
  const tick={max2:{kind:'WAIT',code,message:'PRIVATE RECEIPT'},progress:{waiting_external:true,
   work_remaining:true,block_reason:code,job_id:active.id,job_status:status}};
  const observeAt=now=>observe(db,tick,{maxAutonomy:true,now});
  const tasks=[],enqueue=async req=>{tasks.push(req);return {job_id:await deriveDevelopmentJobId(req)};};
  await observe(db,tick,{maxAutonomy:false,now:T-100});
  await observeAt(T);
  for(let i=0;i<8;i++)assert.equal((await observeAt(T)).incident?.observations,1,'duplicate tick');
  await observeAt(T+60000);
  await queueErrorRepairs(db,{now:T+60100,coreOnly:true,enqueue});
  assert.equal(tasks.length,0);
  const keys=new Set();
  for(let i=2;i<26;i++){
   const now=T+i*60000;
   const state=i===2?(await Promise.all([observeAt(now),observeAt(now)]))[0]:await observeAt(now);
   assert.equal(state.coordination?.replay,false);
   assert.equal(state.coordination?.repair_recorded,true,code);
   assert.equal(state.incident?.observations,i+1);
   const notice=coreMessages({control,active,watchdog:state,now}).find(row=>row.text.includes('registre des corrections'));
   assert.ok(notice,code);
   assert.doesNotMatch(JSON.stringify(notice),/PRIVATE|private-mission/);
   keys.add(notice.key);
   await queueErrorRepairs(db,{now:now+50,coreOnly:true,enqueue});
  }
  assert.equal(keys.size,1);
  assert.equal(tasks.length,1);
  const row=await db.prepare("SELECT code,count,status FROM mel_error_ledger WHERE source='max2/local'").first();
  assert.equal(row.code,code);
  assert.equal(row.count,1);
  assert.equal(row.status,'QUEUED');
  assert.ok(expertQuestion(code));
  const req=tasks[0];
  assert.ok(req.inspectionPaths.includes(source));
  assert.ok(req.inspectionPaths.includes(regression));
  assert.doesNotMatch(JSON.stringify(req),/PRIVATE|private-mission/);
  const job={id:await deriveDevelopmentJobId(req),requested_by:req.requestedBy,goal:req.goal,
   optional_context:{inspection_paths:req.inspectionPaths,roadmap_id:null,source:req.source,priority:req.priority,request_key:req.requestKey.replace(/[^a-zA-Z0-9._:-]+/g,'-'),
    candidate_branch_only:true,zero_added_cost:true,rule:'AI_COUNCIL_BEFORE_CODE'}};
  const contract=await verifiedIncidentContract(db,job,{requirePriority:true});
  assert.deepEqual(contract?.test_paths,[regression]);
  const {selectLocalCodeFocus}=await import('../src/evolution/max2-roadmap-focus.js');
  const files=await Promise.all(req.inspectionPaths.map(async path=>({path,content:await readFile(new URL('../'+path,import.meta.url),'utf8')})));
  const focus=await selectLocalCodeFocus({job,candidateSha:'b'.repeat(40),files});
  assert.ok(focus?.ranges.some(r=>r.path===regression),code);
  assert.ok(focus?.ranges.some(r=>r.path===source||r.path==='src/evolution/max2-local-teacher-review.js'),code);
  // Both snippets must reach this exact guard and its regression, not a
  // similarly named function from the other local planning stages.
  for(const r of focus.ranges){
   const lines=files.find(f=>f.path===r.path).content.split('\n');
   assert.ok(lines.slice(r.startLine-1,r.endLine).join('\n').includes(code),code);
  }
 }
});

test('CORE never combines waits from different jobs, statuses, conflicting evidence, owner pauses or busy leases',async t=>{
 const {recordAutonomyProgressWatchdog:observe}=await import('../src/evolution/autonomy-progress-watchdog.js');
 const db=sqliteD1({maintenanceFence:true});
 t.after(()=>db.close());
 const code='MAX2_CONTENTION_RETRY_EXHAUSTED';
 const tick=(id,status,ts,override={})=>observe(db,{max2:{kind:'WAIT',code},
   progress:{job_id:id,job_status:status,work_remaining:true,waiting_external:true,block_reason:code},
   ...override},{maxAutonomy:true,now:T+ts});
 for(let i=0;i<50;i++)await tick('a','WAITING_TEACHER',i);
 await tick('b','WAITING_TEACHER',60_000);
 await tick('b','TEACHER_APPROVED',120_000);
 await tick('b','TEACHER_APPROVED',180_000,{status:'SKIPPED_LEASE_BUSY'});
 await tick('b','TEACHER_APPROVED',240_000);
 await observe(db,{}, {maxAutonomy:false,now:T+300_000});
 await tick('b','TEACHER_APPROVED',360_000);
 await tick('b','TEACHER_APPROVED',420_000,{max2:{kind:'WAIT',code:'MAX2_LOCAL_TERMINAL_FAILURE'}});
 await tick('b','TEACHER_APPROVED',480_000);
 await tick('b','TEACHER_APPROVED',540_000);
 const lookup=()=>db.prepare("SELECT count FROM mel_error_ledger WHERE source='max2/local'").first();
 assert.equal(await lookup(),null);
 const cycle=await tick('b','TEACHER_APPROVED',600_000);
 assert.equal(cycle.incident.observations,3);
 assert.equal((await lookup()).count,1);
});

test('offline breakdown matches committed observations without counting a stale observer twice', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { prepareIncidentWrite } = await import('../src/diagnostics/error-ledger.js');
  const { inspectCopy } = await import('../scripts/audit-other-tool-failures.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'ledger-copy-'));
  const file = join(dir, 'offline.sqlite');
  const db = sqliteD1({ maintenanceFence:true });
  t.after(async () => { db.close(); await rm(dir, { recursive:true, force:true }); });
  const key = 'runtime-watchdog:core:minute';
  const event = { code:'TOOL_OTHER_FAILED', count:1, detail:'fixture', at:T, key, previous:-1 };
  const winner = await prepareIncidentWrite(db, event);
  const stale = await prepareIncidentWrite(db, event);
  await db.prepare('CREATE TABLE audit_logs(id INTEGER PRIMARY KEY, action TEXT, details_json TEXT)').run();
  await db.prepare("INSERT INTO audit_logs VALUES (1,'capability_bus',?)")
    .bind(JSON.stringify({ capability:'unknown.fixture', status:'FAILED', error_code:'HTTP_429' })).run();
  await db.batch([winner, db.prepare('INSERT INTO dev_bridge_state(bridge_id,last_seen,metadata_json) VALUES(?,?,?)')
    .bind(key,T,JSON.stringify({ tools:{ cursor:1, observed:true, partial:false } }))]);
  assert.equal((await stale.run()).meta.changes, 0);
  await db.prepare('VACUUM INTO ?').bind(file).run();
  assert.deepEqual(inspectCopy(file), { ledger:1, observed:1, delta:0, partial:false,
    categories:{ QUOTA:1 }, event_identity_verified:false });
});
