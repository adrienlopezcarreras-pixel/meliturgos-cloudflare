import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { MentorMemoryRepository, MAX2_CODER_OBSERVATION } from '../src/learning/mentor-memory.js';
import {
  mimoFeedbackEnabled, buildMimoChatFeedback, buildMimoGptAdviceFeedback, buildMimoCostReport,
  buildMimoMax3Feedback, persistMimoFeedback, captureMimoMax3Feedback,
  decideMimoKaggleCycle, readMimoFeedbackQueue, MIMO_FEEDBACK_KIND,
} from '../src/learning/mimo-feedback-loop.js';

const h = c => 'sha256:' + c.repeat(64);
const input = { conversationId:'conversation-1', requestId:'message-1',
  input:'Private question 123', response:'Private answer 456', at:1234 };
const config = { MEL_LORA_TRAINING_PROFILE:'mimo' };
test('capture follows MiMo profile, never preview or explicit opt-out', () => {
  assert.equal(mimoFeedbackEnabled(config),true);
  assert.equal(mimoFeedbackEnabled({}),false);
  assert.equal(mimoFeedbackEnabled({...config,MEL_RUNTIME_ENV:'preview'}),false);
  assert.equal(mimoFeedbackEnabled({...config,MEL_MIMO_FEEDBACK_CAPTURE:'false'}),false);
});
test('successful answer without difficulty does not create an incident', () => {
  assert.equal(buildMimoChatFeedback({...input,quality:{ok:true}}),null);
});
test('uncertainty, inference failure, negative feedback, failed tools and GPT advice are individually captured', () => {
  for (const flags of [{uncertain:true},{inferenceUnavailable:true},{negativeFeedback:true},
    {failedTools:[{error:'COMPANION_UNAVAILABLE'}]},{consultations:[{id:'consult-1'}]}, {quality:{ok:false}}]) {
    const row=buildMimoChatFeedback({...input,...flags});
    assert.equal(row.state,'WAIT_VERIFIED_CORRECTION');
    assert.equal(row.validation.validated,false);
    assert.equal(row.training_authorized,false);
  }
});
test('paid action is isolated owner-cost case, not training or work authorization', () => {
  const row=buildMimoChatFeedback({...input,failedTools:[{error:'PAYMENT_REQUIRED'}]});
  assert.equal(row.state,'WAIT_OWNER_COST_REPORT');
  assert.equal(row.promotion_authorized,false);
  assert.equal(row.training_authorized,false);
});
test('never store raw user text, model output, arbitrary error text, or advisory content', () => {
  const row=buildMimoChatFeedback({...input,failedTools:[{error:'private secret: abcdefgh'}],privateData:true});
  const data=JSON.stringify(row);
  assert.equal(data.includes(input.input),false);
  assert.equal(data.includes(input.response),false);
  assert.equal(data.includes('abcdefgh'),false);
  assert.equal(row.private_data,true);
  const gpt=buildMimoGptAdviceFeedback({conversationId:'conv',consultationId:'gpt1',answer:'private response'});
  assert.equal(JSON.stringify(gpt).includes('private response'),false);
  assert.equal(gpt.training_authorized,false);
});
test('canonical id stable over retry and timestamps; private classification is identity bound', () => {
  const a=buildMimoChatFeedback({...input,uncertain:true});
  const b=buildMimoChatFeedback({...input,uncertain:true,at:5678});
  assert.equal(a.id,b.id);
  assert.notEqual(a.id,buildMimoChatFeedback({...input,uncertain:true,privateData:true}).id);
  assert.notEqual(a.id,buildMimoChatFeedback({...input,uncertain:true,requestId:'other-id'}).id);
});
test('missing source pointer refuses capture; invalid consultation not admitted', () => {
  assert.equal(buildMimoChatFeedback({...input,conversationId:'',uncertain:true}),null);
  assert.equal(buildMimoGptAdviceFeedback({conversationId:'conv',consultationId:'',answer:'answer'}),null);
});
const job = {id:'job-5',result_json:{max3_checkpoint:{attempts:[
  {result:'FAILED',failure_kind:'ASSERTION',fingerprint:'private raw error',context:{prompt_sha256:'a'.repeat(64)}},
  {result:'COMMITTED',tests_ok:true}],consultations:[{id:'consult-4',status:'ANSWERED'}],advice:'private advice'},
  max3_git_result:{command_id:'git1',commit_sha:'1'.repeat(40)},
  max3_coder:{command_id:'coder1'},
  max3_coder_result:{command_id:'coder1',text:'private corrected response'},
  max3_ci_observation:{status:'MAX3_CI_OBSERVED',verified:true,commit_sha:'1'.repeat(40),command_id:'git1'}}};
test('Max3 failed attempt and CI-observed correction candidate remain unvalidated', () => {
  const a=buildMimoMax3Feedback(job);
  assert.equal(a.length,2);
  assert.equal(a[0].state,'WAIT_VERIFIED_CORRECTION');
  assert.equal(a[1].state,'WAIT_INDEPENDENT_TEACHER_REVIEW');
  for(const row of a) assert.equal(row.training_authorized,false);
  assert.equal(JSON.stringify(a).includes('private raw error'),false);
  assert.equal(JSON.stringify(a).includes('private advice'),false);
  assert.equal(JSON.stringify(a).includes('private corrected response'),false);
});
test('mismatched/non-green CI, mismatched coder, or no before/after do not claim correction candidate', () => {
  for(const mutate of [
    r=>r.max3_ci_observation.commit_sha='2'.repeat(40),
    r=>r.max3_ci_observation.verified=false,
    r=>r.max3_coder_result.command_id='other',
    r=>r.max3_checkpoint.attempts.at(-1).tests_ok=false,
    r=>r.max3_coder_result.text='',
  ]) {
    const j=structuredClone(job);mutate(j.result_json);
    assert.equal(buildMimoMax3Feedback(j).length,1);
  }
});
test('STOP/revocation is not a training failure and excessive attempt history refused', () => {
  const j=structuredClone(job); j.result_json.max3_checkpoint.attempts=[{result:'BLOCKED',failure_kind:'MAX3_STOPPED'}];
  assert.deepEqual(buildMimoMax3Feedback(j),[]);
  j.result_json.max3_checkpoint.attempts=Array(5).fill({result:'FAILED',failure_kind:'ASSERTION'});
  assert.deepEqual(buildMimoMax3Feedback(j),[]);
});
test('ledger insertion is idempotent and uses noncorrection kind with unvalidated evidence', async () => {
  const seen=new Set(),rows=[];
  const db={prepare(sql){ assert.match(sql,/INSERT OR IGNORE INTO mentor_lessons/);
    return {bind(...args){return {async run(){if(seen.has(args[0]))return {meta:{changes:0}};
      seen.add(args[0]);rows.push(args);return {meta:{changes:1}};}};}};}};
  const receipt=buildMimoChatFeedback({...input,uncertain:true});
  const a=await persistMimoFeedback({...config,DB:db},receipt,{initialize:async()=>{}});
  const b=await persistMimoFeedback({...config,DB:db},receipt,{initialize:async()=>{}});
  assert.equal(a.status,'MIMO_FEEDBACK_RECORDED');assert.equal(b.status,'MIMO_FEEDBACK_DUPLICATE');
  assert.equal(rows[0][3],MIMO_FEEDBACK_KIND);
  assert.equal(JSON.parse(rows[0][5]).validation.validated,false);
  assert.notEqual(rows[0][3],'TEACHER_CORRECTION');
});
test('write failure is reported without throwing or blocking a mission; disabled capture does not access DB', async () => {
  const db={prepare(){throw new Error('D1 failure');}};
  const receipt=buildMimoChatFeedback({...input,uncertain:true});
  assert.equal((await persistMimoFeedback({...config,DB:db},receipt,{initialize:async()=>{}})).status,'MIMO_FEEDBACK_STORAGE_UNAVAILABLE');
  assert.equal((await persistMimoFeedback({DB:db},receipt)).status,'SKIPPED');
  assert.deepEqual(await captureMimoMax3Feedback({DB:db},job),[]);
});
const bundle={status:'INDEPENDENTLY_REVIEWED_PRIVATE_BUNDLE',independent_review_verified:true,
 private_export_authorized:true,holdout_separate:true,training_authorized:true,zero_cost_only:true,platform:'KAGGLE',
 manifest_sha256:h('a'),dataset_sha256:h('b'),eval_dataset_sha256:h('c'),holdout_sha256:h('d'),
 dataset_slug:'owner/private-bundle',dataset_version:3,new_verified_examples:20};
const due={bundle,ownerEnabled:true,gpuQuotaVerified:true,now:200_000_000};
test('daily cycle eligible only for private reviewed new Kaggle bundle; never activation', () => {
  const result=decideMimoKaggleCycle(due);
  assert.equal(result.dispatch,true);assert.equal(result.platform,'KAGGLE');
  assert.equal(result.activation_authorized,false);assert.equal(result.dataset_version,3);
  assert.equal(result.zero_cost_only,true);
});
test('STOP, no opt-in, active run, and unverified quota independently refuse dispatch', () => {
  for(const options of [{stop:true},{ownerEnabled:false},{activeRun:true},{gpuQuotaVerified:false}]) assert.equal(decideMimoKaggleCycle({...due,...options}).dispatch,false);
});
test('refuse mixed datasets, unreviewed content, unapproved transfer, CPU/PC, missing version and insufficient novel rows', () => {
  for(const changed of [{eval_dataset_sha256:h('b')},{independent_review_verified:false},{private_export_authorized:false},
    {training_authorized:false},{holdout_separate:false},{platform:'WINDOWS'},{zero_cost_only:false},{dataset_version:0},
    {new_verified_examples:19}]) assert.equal(decideMimoKaggleCycle({...due,bundle:{...bundle,...changed}}).dispatch,false);
});
test('same manifest and less than 24h refuse; different qualified bundle after cadence accepted', () => {
  assert.equal(decideMimoKaggleCycle({...due,priorRun:{manifest_sha256:h('a'),started_at:1}}).dispatch,false);
  assert.equal(decideMimoKaggleCycle({...due,priorRun:{manifest_sha256:h('e'),started_at:due.now-1000}}).dispatch,false);
  assert.equal(decideMimoKaggleCycle({...due,priorRun:{manifest_sha256:h('e'),started_at:due.now-86_400_000}}).dispatch,true);
});
test('malformed interval or count cannot weaken daily policy', () => {
  for(const changed of [{intervalMs:10},{minNewExamples:0},{now:NaN}]) assert.equal(decideMimoKaggleCycle({...due,...changed}).dispatch,false);
});

test('real SQLite ledger deduplicates and owner queue projects only bounded metadata', async () => {
  const sqlite=new DatabaseSync(':memory:');
  try {
    sqlite.exec('CREATE TABLE mentor_lessons(id TEXT PRIMARY KEY, job_id TEXT, goal TEXT, kind TEXT, lesson TEXT, evidence_json TEXT, outcome TEXT, score REAL, tags_json TEXT, created_at INTEGER)');
    const db={prepare(sql){const stmt=sqlite.prepare(sql);return {bind(...args){return {
      async run(){return {meta:{changes:Number(stmt.run(...args).changes)}};},
      async first(){return stmt.get(...args);},async all(){return {results:stmt.all(...args)}}};
    }};}};
    const options={initialize:async()=>{}};
    const env={...config,DB:db};
    const incident=buildMimoChatFeedback({...input,uncertain:true});
    assert.equal((await persistMimoFeedback(env,incident,options)).recorded,true);
    assert.equal((await persistMimoFeedback(env,incident,options)).recorded,false);
    sqlite.prepare('UPDATE mentor_lessons SET evidence_json=? WHERE id=?').run(
      JSON.stringify({...incident, raw:'PRIVATE RAW TEXT', source_ref:{...incident.source_ref, private_token:'secret'}}),incident.id);
    const queue=await readMimoFeedbackQueue(env,{...options,limit:1000});
    assert.equal(queue.total,1);
    assert.equal(queue.records[0].id,incident.id);
    assert.equal(queue.records[0].training_authorized,false);
    assert.equal(queue.activation_authorized,false);
    assert.equal(JSON.stringify(queue).includes('PRIVATE RAW TEXT'),false);
    assert.equal(JSON.stringify(queue).includes('private_token'),false);
    assert.equal(JSON.stringify(queue).includes('fingerprints'),false);
  } finally { sqlite.close(); }
});

test('monetary block produces a scoped owner report with no invented price or payment authorization',()=>{
  const cost=buildMimoCostReport([{status:'FAILED',capability:'media.generate',error:'PAID_PROVIDER_DISABLED'}, {status:'SUCCEEDED',capability:'files.read'}]);
  assert.equal(cost.status,'WAIT_OWNER_COST_REPORT');
  assert.deepEqual(cost.blocked_capabilities,['media.generate']);
  assert.equal(cost.estimated_amount,null);
  assert.equal(cost.expense_authorized,false);
  assert.equal(cost.other_tasks_blocked,false);
  assert.equal(buildMimoCostReport([{status:'FAILED',error:'TOKEN_BUDGET_EXCEEDED'}]),null);
  assert.equal(buildMimoCostReport([{status:'SUCCEEDED',error:'PAYMENT_REQUIRED'}]),null);
});

function feedbackDb(sqlite, statements = []) {
  return { prepare(sql) {
    statements.push(sql);
    const stmt = sqlite.prepare(sql);
    const bind = (...args) => ({
      run: () => ({ success:true, meta:{ changes:stmt.run(...args).changes } }),
      first: () => stmt.get(...args),
      all: () => ({ results:stmt.all(...args) }),
    });
    return { bind, ...bind() };
  } };
}

for (const backend of ['SQLite', 'fallback']) {
  test(backend + ' excludes MiMo observations and daily drafts before the trusted recall limit', async t => {
    const sqlite = backend === 'SQLite' ? new DatabaseSync(':memory:') : null;
    if (sqlite) t.after(() => sqlite.close());
    const memory = new MentorMemoryRepository(sqlite ? feedbackDb(sqlite) : null);
    await memory.remember({ id:'trusted', lesson:'use verified historical evidence', created_at:1 });
    await memory.remember({ kind:MAX2_CODER_OBSERVATION, lesson:'coder observation', created_at:2 });
    for (const kind of [MIMO_FEEDBACK_KIND, 'MIMO_FEEDBACK_REVIEWED', 'MIMO_FEEDBACK_DAILY_DRAFT']) {
      for (let i=0; i<10; i++) await memory.remember({ kind, lesson:'observation', created_at:i+3 });
      assert.equal((await memory.recent({ kind })).length, 10);
      assert.deepEqual((await memory.context('evidence', { limit:1 })).map(row => row.id), ['trusted']);
    }
  });
}

test('queue GET never migrates a missing or existing ledger', async t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  const statements = [];
  const env = { DB:feedbackDb(sqlite, statements) };
  const missing = await readMimoFeedbackQueue(env);
  assert.equal(missing.status, 'MIMO_FEEDBACK_STORAGE_UNAVAILABLE');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM sqlite_master').get().n, 0);
  sqlite.exec('CREATE TABLE mentor_lessons(id TEXT, kind TEXT, evidence_json TEXT, created_at INTEGER)');
  const empty = await readMimoFeedbackQueue(env);
  assert.equal(empty.status, 'MIMO_FEEDBACK_QUEUE');
  assert.equal(empty.total, 0);
  assert.ok(statements.every(sql => /^\s*SELECT\b/i.test(sql)));
});

test('MAX3 correction requires valid, independent Git and coder command links', () => {
  for (const field of ['git', 'coder']) {
    for (const id of [undefined, null, '', 'bad id', 'X'.repeat(201), 23]) {
      const current = structuredClone(job);
      const r = current.result_json;
      if (field === 'git') r.max3_git_result.command_id = r.max3_ci_observation.command_id = id;
      else r.max3_coder_result.command_id = r.max3_coder.command_id = id;
      assert.deepEqual(buildMimoMax3Feedback(current).map(row => row.source), ['MAX3']);
    }
  }
  const current = structuredClone(job);
  const r = current.result_json;
  r.max3_coder_result.command_id = r.max3_coder.command_id = r.max3_git_result.command_id;
  assert.equal(buildMimoMax3Feedback(current).length, 1);
});

test('MAX3 capture requires a provisioned ledger and never runs migrations', async t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  const statements = [];
  const env = { ...config, DB:feedbackDb(sqlite, statements) };
  const missing = await captureMimoMax3Feedback(env, job);
  assert.deepEqual(missing.map(row => row.status), Array(2).fill('MIMO_FEEDBACK_STORAGE_UNAVAILABLE'));
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM sqlite_master').get().n, 0);
  await new MentorMemoryRepository(env.DB).init();
  statements.length = 0;
  const first = await captureMimoMax3Feedback(env, job);
  const retry = await captureMimoMax3Feedback(env, job);
  assert.deepEqual(first.map(row => row.recorded), [true, true]);
  assert.deepEqual(retry.map(row => row.recorded), [false, false]);
  assert.equal(statements.length, 4);
  assert.ok(statements.every(sql => /^INSERT OR IGNORE INTO mentor_lessons/.test(sql)));
  const queue = await readMimoFeedbackQueue(env);
  assert.equal(queue.total, 2);
  const correction = queue.records.find(row => row.source === 'MAX3_CORRECTION_CANDIDATE');
  assert.equal(correction.source_ref.command_id, 'git1');
  assert.equal(correction.source_ref.coder_command_id, 'coder1');
});

test('older incidents remain reviewable after 100 rows, ties, corrupt evidence and a concurrent insert',async t=>{
  const sqlite=new DatabaseSync(':memory:');
  t.after(()=>sqlite.close());
  sqlite.exec('CREATE TABLE mentor_lessons(id TEXT PRIMARY KEY, kind TEXT, evidence_json TEXT, created_at INTEGER)');
  const writes=sqlite.prepare('INSERT INTO mentor_lessons VALUES(?,?,?,?)');
  function add(i,at){
    const row=buildMimoChatFeedback({...input,requestId:'review-'+i,uncertain:true,at});
    writes.run(row.id,MIMO_FEEDBACK_KIND,JSON.stringify(row),at);
  }
  for(let i=0;i<204;i++)add(i,i<50?1000:2000);
  const statements=[],env={DB:feedbackDb(sqlite,statements)};
  const ordered=sqlite.prepare('SELECT id FROM mentor_lessons ORDER BY created_at DESC,id DESC').all().map(row=>row.id);
  sqlite.prepare("UPDATE mentor_lessons SET evidence_json='invalid' WHERE id=?").run(ordered[99]);
  const first=await readMimoFeedbackQueue(env,{limit:1000});
  assert.equal(first.records.length,99);
  assert.match(first.next_cursor,/^2000\.[0-9a-f]{64}$/);
  add(205,3000);
  const second=await readMimoFeedbackQueue(env,{limit:100,after:first.next_cursor});
  const third=await readMimoFeedbackQueue(env,{limit:100,after:second.next_cursor});
  assert.equal(second.records.length,100);
  assert.equal(third.next_cursor,null);
  assert.deepEqual([...first.records,...second.records,...third.records].map(r=>r.id),ordered.filter((_,i)=>i!==99));
  assert.ok(statements.every(sql=>/^SELECT\b/.test(sql)));
  for(const after of ['bad',first.next_cursor+'x','9007199254740992.'+'1'.repeat(64),null,1])
    assert.equal((await readMimoFeedbackQueue(env,{after})).status,'MIMO_FEEDBACK_CURSOR_INVALID');
});

test('time, retry and token limits never become financial decisions in chat or MAX3',()=>{
  for(const error of ['TOKEN_BUDGET_EXCEEDED','MENTOR_TIME_BUDGET_EXHAUSTED','ATTEMPT_BUDGET_EXHAUSTED',
    'WORKERS_AI_NEURON_BUDGET_UNAVAILABLE','MODULE_LAB_INSPECTION_BUDGET_EXCEEDED','QUOTA_OR_BUDGET']){
    const failedTools=[{status:'FAILED',error}];
    assert.equal(buildMimoCostReport(failedTools),null,error);
    assert.equal(buildMimoChatFeedback({...input,failedTools}).state,'WAIT_VERIFIED_CORRECTION',error);
    const j=structuredClone(job);
    j.result_json.max3_checkpoint.attempts[0].failure_kind=error;
    assert.equal(buildMimoMax3Feedback(j)[0].state,'WAIT_VERIFIED_CORRECTION',error);
  }
});

test('missing proof of zero cost and monetary denials produce a scoped report',()=>{
  for(const code of ['ZERO_EURO_ADDED_COST_NOT_ZERO','ZERO_EURO_ADDED_COST_UNKNOWN','ZERO_EURO_COST_UNKNOWN',
    'ZERO_EURO_BUDGET_EXCEEDED','IMAGE_ANALYSIS_ZERO_COST_PROOF_REQUIRED','PAID_PROVIDER_DISABLED_FREE_ONLY',
    'PAYMENT_REQUIRED','PRICING_CHANGE_REQUIRES_BUDGET_REVIEW_BEFORE_USE','BILLING_UNAVAILABLE']){
    const failedTools=[{capability:'media.generate',status:'FAILED',code}];
    const report=buildMimoCostReport(failedTools);
    assert.equal(report?.status,'WAIT_OWNER_COST_REPORT',code);
    assert.equal(buildMimoChatFeedback({...input,failedTools}).state,report.status,code);
    assert.deepEqual(report.blocked_capabilities,['media.generate']);
    assert.equal(report.expense_authorized,false);
    assert.equal(report.other_tasks_blocked,false);
    assert.equal(report.estimated_amount,null);
    assert.equal(report.cost_verified,false);
  }
});

test('monetary tool code survives generic errors and bounded reasons without exposing raw text',()=>{
  const noisy=Array.from({length:30},(_,i)=>({status:'FAILED',error:'GENERIC_FAILURE_'+i}));
  for(const error of ['TOOL_FAILED','private text to discard']){
    const failedTools=[...noisy,{status:'FAILED',error,code:'ZERO_EURO_COST_UNKNOWN',capability:'media.generate'}];
    const report=buildMimoCostReport(failedTools);
    const incident=buildMimoChatFeedback({...input,failedTools});
    assert.equal(report?.status,'WAIT_OWNER_COST_REPORT');
    assert.equal(incident.state,report.status);
    assert.equal(incident.reasons.length,24);
    assert.equal(JSON.stringify([incident,report]).includes('private text'),false);
    assert.deepEqual(report.blocked_capabilities,['media.generate']);
  }
  assert.equal(buildMimoCostReport([{status:'FAILED',error:'payment required by external provider'}]),null);
});
