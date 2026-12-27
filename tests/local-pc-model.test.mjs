import test from 'node:test';
import assert from 'node:assert/strict';
import { localPcCommand, compactMessages, runLocalPcModel } from '../src/models/local-pc-model.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { assertPermissionGrant } from '../src/security/permission-broker.js';
const ownerEnv = DB => ({ DB, MELITURGOS_USER: 'fixture-owner', MELITURGOS_PASSWORD: 'fixture-password' });
const grantId = '00000000-0000-0000-0000-000000000001';
async function grantFixture(db, now) {
  const env = ownerEnv(db);
  await assertPermissionGrant(env, { owner:'fixture-owner',scope:'companion:powershell',resource:'pc',deviceId:'pc' }, now);
  await db.prepare("INSERT INTO permission_grants(grant_id,owner_id,scope,resource,device_id,status,issued_by,created_at,expires_at,idempotency_key,request_hash) VALUES(?,?,?,?,?,'ACTIVE',?,?,?,?,?)")
    .bind(grantId,'fixture-owner','companion:powershell','pc','pc','fixture-owner',now,now+600000,'fixture-idempotency','fixture-hash').run();
  return env;
}

test('conversation reaches PowerShell only as base64; command stays under the engine limit', () => {
  const evil = "'; Remove-Item C:\\ -Recurse; '" + 'é'.repeat(20000);
  const { command, timeout_ms } = localPcCommand({ messages: [{ role: 'system', content: 'S'.repeat(5000) }, { role: 'user', content: evil }] });
  assert.ok(command.length <= 8192, String(command.length));
  assert.ok(timeout_ms <= 600000);
  assert.doesNotMatch(command, /Remove-Item/);
  assert.match(command, /http:\/\/127\.0\.0\.1:11434\/api\/chat/);
  const b64 = command.match(/FromBase64String\('([A-Za-z0-9+/=]+)'\)/)[1];
  const body = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
  assert.equal(body.model, 'mimo-v2.6:9b-q4_K_M');
  assert.equal(body.stream, false);
  assert.equal(body.messages.at(-1).role, 'user');
  assert.throws(() => localPcCommand({ model: "x';calc", messages: [] }), /LOCAL_MODEL_INVALID/);
});

test('compaction keeps the system head and the latest turns', () => {
  const msgs = compactMessages([{ role: 'system', content: 'sys' }, { role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }]);
  assert.deepEqual(msgs.map(m => m.content), ['sys', 'a', 'b', 'c']);
});

test('no Companion online or authorized: nothing is queued', async () => {
  const db = sqliteD1();
  await db.prepare("CREATE TABLE computer_devices(id TEXT PRIMARY KEY,token_hash TEXT,name TEXT,platform TEXT,capabilities TEXT,allowed_apps TEXT,halted INTEGER DEFAULT 0,created_at INTEGER,last_seen_at INTEGER,metadata TEXT)").run();
  await db.prepare("CREATE TABLE computer_commands(id TEXT PRIMARY KEY,device_id TEXT,session_id TEXT,plan_json TEXT,status TEXT,created_at INTEGER,claimed_at INTEGER,finished_at INTEGER,result_json TEXT,error_code TEXT)").run();
  await db.prepare("INSERT INTO computer_devices VALUES('pc','h','PC','windows','[]','[\"powershell\"]',0,0,?,?)").bind(Date.now(), JSON.stringify({ remote_access_enabled: false, engine_heartbeat_at: Date.now() })).run();
  const result = await runLocalPcModel({ env: { DB: db }, messages: [{ role: 'user', content: 'x' }] });
  assert.equal(result.code, 'COMPANION_OFFLINE_OR_NOT_AUTHORIZED');
  assert.equal(result.reason, 'COMPANION_REMOTE_ACCESS_DISABLED');
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM computer_commands').first()).n, 0);
});

test('online authorized Companion: the queued command result is decoded (accents kept, thinking removed)', async () => {
  const db = sqliteD1();
  await db.prepare("CREATE TABLE computer_devices(id TEXT PRIMARY KEY,token_hash TEXT,name TEXT,platform TEXT,capabilities TEXT,allowed_apps TEXT,halted INTEGER DEFAULT 0,created_at INTEGER,last_seen_at INTEGER,metadata TEXT)").run();
  await db.prepare("CREATE TABLE computer_commands(id TEXT PRIMARY KEY,device_id TEXT,session_id TEXT,plan_json TEXT,status TEXT,created_at INTEGER,claimed_at INTEGER,finished_at INTEGER,result_json TEXT,error_code TEXT)").run();
  await db.prepare("INSERT INTO computer_devices VALUES('pc','h','PC','windows','[]','[\"powershell\"]',0,0,?,?)").bind(Date.now(), JSON.stringify({ remote_access_enabled: true, local_compute_enabled: true, engine_heartbeat_at: Date.now() })).run();
  const denied = await runLocalPcModel({ env: ownerEnv(db), messages: [{ role: 'user', content: 'x' }] });
  assert.equal(denied.code, 'PERMISSION_GRANT_REQUIRED');
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM computer_commands').first()).n, 0);
  const env = await grantFixture(db, Date.now());
  const sleep = async () => {
    const row = await db.prepare("SELECT id FROM computer_commands WHERE status='PENDING'").first();
    if (row) {
      const stdout = JSON.stringify({ model: 'qwen3:8b', text_b64: Buffer.from('<think>x</think>Été à Paris', 'utf8').toString('base64') });
      await db.prepare("UPDATE computer_commands SET status='SUCCEEDED',result_json=? WHERE id=?").bind(JSON.stringify({ outputs: [{ stdout }] }), row.id).run();
    }
  };
  const result = await runLocalPcModel({ env, messages: [{ role: 'user', content: 'x' }], sleep });
  const plan = JSON.parse((await db.prepare('SELECT plan_json FROM computer_commands').first()).plan_json);
  assert.equal(plan.permission_owner_id, 'fixture-owner');
  assert.equal(plan.permission_grant_id, grantId);
  assert.equal(plan.steps[0].payload.require_local_powershell_permission, true);
  db.close();
  assert.deepEqual(result, { ok: true, text: 'Été à Paris', model: 'pc:qwen3:8b' });
});

async function timeoutFixture(t) {
  const db = sqliteD1();
  let clock = 1_800_000_000_000;
  t.after(() => db.close());
  await db.prepare("CREATE TABLE computer_devices(id TEXT PRIMARY KEY,token_hash TEXT,name TEXT,platform TEXT,capabilities TEXT,allowed_apps TEXT,halted INTEGER DEFAULT 0,created_at INTEGER,last_seen_at INTEGER,metadata TEXT)").run();
  await db.prepare("CREATE TABLE computer_commands(id TEXT PRIMARY KEY,device_id TEXT,session_id TEXT,plan_json TEXT,status TEXT,created_at INTEGER,claimed_at INTEGER,finished_at INTEGER,result_json TEXT,error_code TEXT)").run();
  await db.prepare("INSERT INTO computer_devices VALUES('pc','h','PC','windows','[]','[\"powershell\"]',0,0,?,?)")
      .bind(clock, JSON.stringify({ remote_access_enabled: true, local_compute_enabled: true, engine_heartbeat_at: clock })).run();
  const env = await grantFixture(db, clock);
  return { db, env, now: () => clock, advance: ms => { clock += ms; } };
}

test('local model requests expire below the MAX tick and record a terminal failure', async t => {
    const { db, env, now, advance } = await timeoutFixture(t);
    const answer = await runLocalPcModel({
      env, messages: [{ role: 'user', content: 'Write code' }],
      now,
      sleep: async () => { advance(211_000); },
    });
    assert.equal(answer.code, 'LOCAL_MODEL_TIMEOUT');
    const command = await db.prepare('SELECT * FROM computer_commands').first();
    assert.equal(command.status, 'FAILED');
    assert.equal(command.error_code, 'LOCAL_MODEL_TIMEOUT');
    const plan = JSON.parse(command.plan_json);
    assert.equal(plan.expires_at - command.created_at, 210_000);
    assert.equal(plan.steps[0].payload.timeout_ms, 210_000);

});

for (const claimed of [false, true]) {
  test('interactive model bounds ' + (claimed ? 'running inference' : 'an unclaimed queue'), async t => {
    const { db, env, now, advance } = await timeoutFixture(t);
    const start = now();
    const result = await runLocalPcModel({ env, messages: [{ role:'user', content:'Bonjour' }], interactive:true, now,
      sleep: async ms => {
        advance(ms);
        if (claimed) await db.prepare("UPDATE computer_commands SET status='RUNNING' WHERE status='PENDING'").run();
      },
    });
    const row = await db.prepare('SELECT * FROM computer_commands').first();
    const plan = JSON.parse(row.plan_json);
    assert.equal(result.code, claimed ? 'LOCAL_MODEL_TIMEOUT' : 'LOCAL_QUEUE_TIMEOUT');
    assert.equal(row.status, 'FAILED');
    assert.equal(row.error_code, result.code);
    assert.equal(plan.expires_at - start, 45000);
    assert.equal(plan.steps[0].payload.timeout_ms, 45000);
    assert.match(plan.steps[0].payload.command, /-TimeoutSec 35\b/);
    assert.ok(now() - start <= (claimed ? 45000 : 12700));
  });
}

test('legacy model transport refuses revoked grants, opt-out, and mission lease enforcement', async () => {
  const db = sqliteD1();
  const clock = 1800000000000;
  try {
    await db.prepare("CREATE TABLE computer_devices(id TEXT PRIMARY KEY,token_hash TEXT,name TEXT,platform TEXT,capabilities TEXT,allowed_apps TEXT,halted INTEGER DEFAULT 0,created_at INTEGER,last_seen_at INTEGER,metadata TEXT)").run();
    await db.prepare("CREATE TABLE computer_commands(id TEXT PRIMARY KEY,device_id TEXT,session_id TEXT,plan_json TEXT,status TEXT,created_at INTEGER,claimed_at INTEGER,finished_at INTEGER,result_json TEXT,error_code TEXT)").run();
    const meta = {remote_access_enabled:true,local_compute_enabled:true,engine_heartbeat_at:clock};
    await db.prepare('INSERT INTO computer_devices VALUES(?,?,?,?,?,?,0,0,?,?)').bind('pc','h','PC','windows','[]','["powershell"]',clock,JSON.stringify(meta)).run();
    const env = await grantFixture(db,clock);
    const run = extra => runLocalPcModel({env:{...env,...extra},messages:[{role:'user',content:'x'}],now:()=>clock,sleep:async()=>assert.fail('must not poll')});
    assert.equal((await run({COMPANION_MISSION_LEASE_ENFORCEMENT:'true'})).code,'COMPANION_MISSION_ROUTE_NOT_READY');
    await db.prepare('UPDATE computer_devices SET metadata=?').bind(JSON.stringify({...meta,local_compute_enabled:false})).run();
    assert.equal((await run({})).code,'LOCAL_MODEL_ADMISSION_CHANGED');
    await db.prepare('UPDATE computer_devices SET metadata=?').bind(JSON.stringify(meta)).run();
    // Race after the successful broker read but before the atomic INSERT.
    // Keep actual SQLite authorization checks; inject only the concurrent STOP.
    const racingDb = { prepare(sql) {
      const prepared = db.prepare(sql);
      if (!sql.startsWith('INSERT INTO computer_commands')) return prepared;
      return { bind(...args) {
        const bound = prepared.bind(...args);
        return { async run() {
          await db.prepare('UPDATE computer_devices SET halted=1 WHERE id=?').bind('pc').run();
          return bound.run();
        } };
      } };
    } };
    assert.equal((await run({DB:racingDb})).code,'LOCAL_MODEL_ADMISSION_CHANGED');
    await db.prepare('UPDATE computer_devices SET halted=0 WHERE id=?').bind('pc').run();
    await db.prepare("UPDATE permission_grants SET status='REVOKED' WHERE grant_id=?").bind(grantId).run();
    assert.equal((await run({})).code,'PERMISSION_GRANT_REQUIRED');
    assert.equal((await db.prepare('SELECT COUNT(*) n FROM computer_commands').first()).n,0);
  } finally { db.close(); }
});

test('cold starts get more time only in strict local mode and never beyond the remaining turn',async t=>{
  const {db,env,now,advance}=await timeoutFixture(t);
  const run=remaining=>runLocalPcModel({env,now,interactive:true,localOnly:true,
    deadlineAt:now()+remaining,messages:[{role:'user',content:'Donne un plan court.'}],
    sleep:async ms=>{
      advance(ms);
      await db.prepare("UPDATE computer_commands SET status='RUNNING' WHERE status='PENDING'").run();
    }});
  const start=now();
  assert.equal((await run(5000)).code,'LOCAL_WINDOW_TOO_SHORT');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n,0);
  assert.equal((await run(90000)).code,'LOCAL_MODEL_TIMEOUT');
  const row=await db.prepare('SELECT * FROM computer_commands').first();
  const plan=JSON.parse(row.plan_json);
  assert.equal(plan.expires_at-start,75000);
  assert.equal(plan.steps[0].payload.timeout_ms,75000);
  assert.match(plan.steps[0].payload.command,/-TimeoutSec 65\b/);
  assert.equal(now()-start,75000);
  assert.equal(row.status,'FAILED');
});

test('interactive context fits encoded prompt and output; background MiMo is bounded to 8192', () => {
  for (const [content, interactive, expected] of [['Établis un plan en cinq étapes.',true,8192], ['Été'.repeat(780),true,12288], ['bonjour',false,8192]]) {
    const messages = [{ role:'system',content:'MEL' },{ role:'user',content }];
    const { command } = localPcCommand({ messages, interactive, localOnly:true });
    const body = JSON.parse(Buffer.from(command.match(/FromBase64String\('([A-Za-z0-9+/=]+)'\)/)[1], 'base64'));
    assert.equal(body.options.num_ctx, expected);
    assert.equal(body.options.num_predict, 4096);
    assert.ok(body.options.num_ctx >= 512 + 4096 + Buffer.byteLength(JSON.stringify(messages)));
    assert.deepEqual(body.messages, messages);
    assert.ok(command.length <= 8192);
  }
});

test('a completed Companion job distinguishes failed processes, malformed and empty model replies', async t => {
  const valid = JSON.stringify({ text_b64:Buffer.from('résultat').toString('base64') });
  const fixtures = [
    [{stdout:valid,exit_code:1,stderr:'private'},'LOCAL_MODEL_PROCESS_FAILED'],
    [{stdout:valid,stdout_truncated:true},'LOCAL_MODEL_OUTPUT_TRUNCATED'],
    [{stdout:'{malformed'},'LOCAL_MODEL_INVALID_RECEIPT'],
    [{stdout:JSON.stringify({text_b64:'%??'})},'LOCAL_MODEL_INVALID_RECEIPT'],
    [{stdout:JSON.stringify({text_b64:'/w=='})},'LOCAL_MODEL_INVALID_RECEIPT'],
    [{stdout:JSON.stringify({text_b64:''})},'LOCAL_MODEL_EMPTY'],
  ];
  for (const [output,code] of fixtures) {
    const {db,env,now} = await timeoutFixture(t);
    const result = await runLocalPcModel({ env, interactive:true, now, messages:[{role:'user',content:'Q'}],
      sleep: async () => {
        await db.prepare("UPDATE computer_commands SET status='SUCCEEDED', result_json=? WHERE status='PENDING'")
          .bind(JSON.stringify({ outputs:[output] })).run();
      },
    });
    assert.deepEqual(result, {ok:false,code});
  }
});

test('the local context rule is admitted once into development learning', async () => {
  const { BOOTSTRAP_CORRECTIONS } = await import('../src/learning/bootstrap-corrections.js');
  const { validateAgentExperience } = await import('../src/learning/agent-xp-protocol.js');
  const rows = BOOTSTRAP_CORRECTIONS.filter(c => c.id === 'codex-pc-context-vram-20261217');
  assert.equal(rows.length, 1);
  assert.equal(validateAgentExperience(rows[0]).ok, true);
});

async function localReceipt(t, text, fields={}, interactive=true) {
  const {db,env,now}=await timeoutFixture(t);
  const stdout=JSON.stringify({action:'local.model.chat',model:'qwen3:8b',
    text_b64:Buffer.from(text,'utf8').toString('base64'),...fields});
  return runLocalPcModel({env,interactive,now,messages:[{role:'user',content:'Question'}],
    sleep:()=>db.prepare("UPDATE computer_commands SET status='SUCCEEDED', result_json=? WHERE status='PENDING'")
      .bind(JSON.stringify({outputs:[{exit_code:0,stdout}]})).run()});
}

test('an unfinished private channel cannot become the local answer or leak through an error',async t=>{
  for (const raw of ['<think>internal-only','<THINK>internal-only','<think>internal-only<think>inner</think>',
    '<|channel|>analysis<|message|>internal-only<|end|>']) {
    assert.deepEqual(await localReceipt(t,raw),{ok:false,code:'LOCAL_MODEL_EMPTY'});
  }
  for(const raw of ['<THINK>internal-only</THINK> Écrit.', 'internal-only</think>Écrit.',
    '<think>outer<think>inner</think>internal-only</think>Écrit.',
    '<|channel|>analysis<|message|>internal-only<|end|><|channel|>final<|message|>Écrit.<|return|>']) {
    assert.equal((await localReceipt(t,raw)).text,'Écrit.');
  }
});

test('literal markup in programming examples survives local answer filtering',async t=>{
  const ticks=String.fromCharCode(96);
  for (const example of [ticks+'<think>balise</think>'+ticks,
    ticks.repeat(3)+'html\n<think>texte</think>\n'+ticks.repeat(3),
    JSON.stringify({html:'<think>exemple</think>'})]) {
    assert.equal((await localReceipt(t,example)).text,example);
  }
});

test('wrong actions and malformed model metadata cannot supply a trusted receipt',async t=>{
  for (const fields of [{action:'local.media'},{model:{}},{model:'bad\nname'},{model:'x'.repeat(512)},
      {eval_count:-1},{done_reason:'error'},{done:false}]) {
    assert.deepEqual(await localReceipt(t,'private response',fields),{ok:false,code:'LOCAL_MODEL_INVALID_RECEIPT'});
  }
  assert.equal((await localReceipt(t,'Réponse.',{model:'custom/team:v1'})).model,'pc:custom/team:v1');
});

test('a length-limited response stays visible and marked in chat but cannot certify a coding result',async t=>{
  for (const fields of [{done_reason:'length'},{eval_count:4096},{done_reason:'max_tokens'}]) {
    const chat=await localReceipt(t,'Début…',fields);
    assert.equal(chat.text,'Début…');
    assert.equal(chat.truncated,true);
    assert.deepEqual(await localReceipt(t,'partial patch',fields,false),{ok:false,code:'LOCAL_MODEL_OUTPUT_TRUNCATED'});
  }
  assert.equal((await localReceipt(t,'Fin.',{done_reason:'stop',eval_count:4096})).truncated,undefined);
});

test('long history gives way to the complete current question and instructions at the serialized UTF-8 boundary',()=>{
  const system={role:'system',content:'MEL · aucune action. '.repeat(46)};
  const request={role:'user',content:'question 🍏 '+ 'éa'.repeat(1234)};
  const history=Array.from({length:14},(_,i)=>({role:i%2?'assistant':'user',content:'ancien 🍏'.repeat(270)}));
  for (const previous of [history,history.slice(-1),[]]) {
    const step=localPcCommand({messages:[system,...previous,request],interactive:true,localOnly:true});
    const body=JSON.parse(Buffer.from(step.command.match(/FromBase64String\('([A-Za-z0-9+/=]+)'\)/)[1],'base64'));
    assert.equal(step.command.length<=8192,true);
    assert.deepEqual(body.messages,[system,request]);
  }
});

test('a local coding task too large to send intact is not admitted from its tail',async t=>{
  const {db,env,now}=await timeoutFixture(t);
  const result=await runLocalPcModel({env,now,model:'mimo-v2.6:9b-q4_K_M',
    messages:[{role:'user',content:'Conserver cette interface. '+'x'.repeat(8000)}],
    sleep:async()=>{throw Error('PARTIAL_TASK_ENQUEUED');}});
  assert.equal(result.code,'LOCAL_PROMPT_TOO_LARGE');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n,0);
});

test('the local coding adapter rejects partial or substituted results and attests the exact observed model',async t=>{
  const {createLocalPcCoderProvider,bindLocalPcWorkersAi}=await import('../src/models/local-pc-model.js');
  const {db,env}=await timeoutFixture(t);
  const now=Date.now();
  await db.prepare('UPDATE computer_devices SET metadata=?,last_seen_at=?')
    .bind(JSON.stringify({remote_access_enabled:true,local_compute_enabled:true,engine_heartbeat_at:now}),now).run();
  let truncated=true;
  let observed='pc:local/team-coder:v2';
  const calls=[];
  const invoke=async (request)=>{
    calls.push(request);
    return {ok:true,truncated,text:'code',model:observed};
  };
  const provider=await createLocalPcCoderProvider(env,invoke);
  assert.ok(provider);
  await assert.rejects(provider.invoke({input:'programme'}),{code:'LOCAL_MODEL_OUTPUT_TRUNCATED'});
  assert.equal(provider.stats.successes,0);
  bindLocalPcWorkersAi(env,invoke);
  const reply=await env.AI.run('test',{prompt:'Question'});
  assert.equal(reply.finish_reason,'length');
  assert.equal(reply.truncated,true);
  truncated=false;
  for (const invalid of ['pc:local/team-coder:v2', 'pc:qwen2.5-coder:7b', undefined]) {
    observed=invalid;
    await assert.rejects(provider.invoke({input:'programme'}),{code:'LOCAL_CODE_MODEL_MISMATCH'});
    assert.equal(provider.stats.successes,0);
  }
  observed='pc:mimo-v2.6:9b-q4_K_M';
  const result=await provider.invoke({input:'programme'});
  assert.equal(result.provenance.model,'mimo-v2.6:9b-q4_K_M');
  assert.equal(provider.stats.successes,1);
  const last=calls.at(-1);
  assert.equal(last.model,'mimo-v2.6:9b-q4_K_M');
  assert.equal(last.pinCoder,true);
});

async function localMentorFixture(t) {
  const { MentorEngine } = await import('../src/learning/mentor-engine.js');
  const { createLocalPcCoderProvider } = await import('../src/models/local-pc-model.js');
  const {db,env} = await timeoutFixture(t);
  const now = Date.now();
  await db.prepare('UPDATE computer_devices SET metadata=?,last_seen_at=?')
    .bind(JSON.stringify({remote_access_enabled:true,local_compute_enabled:true,engine_heartbeat_at:now}),now).run();
  env.MEL_INFERENCE='LOCAL_ONLY';
  const calls=[];
  const modelReply=JSON.stringify({
    summary:'Use the expected value.',
    edits:[{path:'src/example.js',find:'return "old";',replace:'return "new";'}],
    tests:['test:smoke'],confidence:0.8,
  });
  const local=await createLocalPcCoderProvider(env,async ({messages,model})=>{
    calls.push({provider:'pc',prompt:messages[0].content});
    return {ok:true,text:modelReply,model};
  });
  const remote={id:'remote',providerId:'workers-ai',modelId:'remote',async invoke(){
    calls.push({provider:'remote'});return {text:modelReply};
  }};
  const engine=new MentorEngine({providerFactory:async()=>[remote,local]});
  const request={
    env,goal:'Fix the failing example',
    inspectedFiles:[{path:'src/example.js',content:'export function read() {\n  return "old";\n}\n'}],
    previousAttempts:[{error:'EXPECTED_NEW_VALUE'}],
  };
  return {local,remote,request,calls,engine,db};
}

test('LOCAL_ONLY Mentor retries the inspected implementation on the PC with feedback',async t=>{
  const {request,engine,calls,db}=await localMentorFixture(t);
  const result=await engine.propose(request);
  assert.deepEqual(calls.map(c=>c.provider),['pc']);
  assert.match(calls[0].prompt,/EXPECTED_NEW_VALUE/);
  assert.equal(result.code_council.triggered,false);
  assert.equal(result.council.selected_provider,'local-pc-coder');
  assert.match(result.proposal.changes[0].content,/return "new";/);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n,0);
});

test('LOCAL_ONLY Mentor neither exports repairs nor treats its local coder as an independent Council',async t=>{
  const {request,engine,calls}=await localMentorFixture(t);
  for(const override of [{mode:'repair'},{previousAttempts:[{error:'A'},{error:'B'}]}]){
    await assert.rejects(engine.propose({...request,...override}),{code:'MENTOR_NO_ZERO_COST_CODE_PROVIDER'});
  }
  assert.deepEqual(calls,[]);
});

test('LOCAL_ONLY Mentor denies a changed cost proof and never tries cloud when the local runner fails',async t=>{
  const {request,engine,calls,local}=await localMentorFixture(t);
  const {ZeroEuroGovernor}=await import('../src/augmentio/zero-euro-governor.js');
  const guard=new ZeroEuroGovernor();
  assert.equal(guard.allows(local),true);
  const proof=structuredClone(local.costProvenance);
  for(const change of [{verified:false},{addedCost:1},{authorization:{...proof.authorization,model:'other'}}]){
    local.costProvenance={...proof,...change};
    await assert.rejects(engine.propose(request),{code:'MENTOR_NO_ZERO_COST_CODE_PROVIDER'});
    assert.deepEqual(calls,[]);
  }
  local.costProvenance=proof;
  local.invoke=async()=>{calls.push({provider:'pc'});throw new Error('Unavailable');};
  await assert.rejects(engine.propose({...request,previousAttempts:[]}),{code:'MENTOR_NO_VALID_CODE_PROPOSAL'});
  assert.deepEqual(calls.map(c=>c.provider),['pc']);
});

test('LOCAL_ONLY Mentor rejects copied local labels with unrelated cost provenance',async t=>{
  const {engine,request,local,calls}=await localMentorFixture(t);
  local.costProvenance.source='unrelated-service';
  await assert.rejects(engine.propose(request),{code:'MENTOR_NO_ZERO_COST_CODE_PROVIDER'});
  assert.deepEqual(calls,[]);
});

test('the local coder rechecks its bound cost authorization immediately at invocation',async t=>{
  const {local,calls}=await localMentorFixture(t);
  local.costProvenance.authorization.adapter_id='other';
  await assert.rejects(local.invoke({input:'test'}),{code:'ZERO_EURO_AUTHORIZATION_REQUIRED'});
  assert.deepEqual(calls,[]);
});

test('LOCAL_ONLY Mentor finds the built-in coder without cloud and refuses a stopped device',async t=>{
  const {db,request}=await localMentorFixture(t);
  const {MentorEngine}=await import('../src/learning/mentor-engine.js');
  let cloudCalls=0;
  const engine=new MentorEngine();
  const env={...request.env,AI:{async run(){cloudCalls++;throw Error('Remote call');}}};
  const [provider]=await engine._providers(env);
  assert.equal(provider?.id,'local-pc-coder');
  await db.prepare('UPDATE computer_devices SET halted=1').run();
  await assert.rejects(engine.propose({...request,env}),{code:'MENTOR_NO_ZERO_COST_CODE_PROVIDER'});
  await assert.rejects(provider.invoke({input:'test'}),{code:'COMPANION_OFFLINE_OR_NOT_AUTHORIZED'});
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n,0);
  assert.equal(cloudCalls,0);
});

test('legacy chat and Code requests never delegate GPU selection to the local server', () => {
  for (const pinCoder of [false, true]) {
    for (const interactive of [false, true]) {
      const {command} = localPcCommand({
        messages: [{role:'user', content:'GPU consent is separate from local compute.'}],
        pinCoder, interactive, localOnly:true, preserveTask:true
      });
      const payload = command.match(/FromBase64String\('([A-Za-z0-9+/=]+)'\)/)[1];
      assert.equal(JSON.parse(Buffer.from(payload, 'base64')).options.num_gpu, 0);
    }
  }
});
