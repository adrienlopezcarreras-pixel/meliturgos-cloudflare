import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { migrate } from '../src/persistence/migrations.js';
import { getChatGPTImportStatus } from '../src/persistence/chatgpt-archive-importer.js';
import { OpenLoopService, MemoryOpenLoopStore, openLoopId } from '../src/conversations/open-loop-service.js';
import { inferKnowledgeCapability } from '../src/api/knowledge-intent.js';
import { saveObjective, readActiveObjective, updateObjectiveStep } from '../src/api/chat-objective-api.js';
import { deriveConversationFocus } from '../src/api/conversation-focus.js';
import { loadConversationFocusState, saveConversationFocusState } from '../src/api/conversation-focus-store.js';
import { NORMAL_RUNTIME_SOURCE } from '../src/pages/mvp-runtime.js';
import { buildBenchmarkComparisonEvidence } from '../src/evaluation/benchmark-evidence.js';
import { evaluateRegressionGate } from '../src/evaluation/regression.js';
import { compareBenchmarkScores } from '../src/evaluation/benchmarks.js';
import ui from '../src/ui-entry.js';

function local(t) {
  const DB=sqliteD1();
  t.after(()=>DB.close());
  return {DB};
}

function failSql(DB, pattern) {
  const prepare=DB.prepare.bind(DB);
  DB.prepare=sql=>{
    if(pattern.test(sql)) throw Error('simulated unavailable source');
    return prepare(sql);
  };
  return ()=>{DB.prepare=prepare;};
}

test('A09 failed unsynced count is unknown even with archived messages',async t=>{
  const env=local(t);
  await migrate(env.DB);
  await env.DB.prepare("INSERT INTO conversations(id,owner,title,status,created_at,updated_at,metadata) VALUES ('c','owner','x','active',1,1,'{}')").run();
  await env.DB.prepare("INSERT INTO archive_messages(id,conversation_id,role,content,timestamp,provenance,metadata) VALUES ('m','c','user','test',1,'chatgpt_export','{}')").run();
  failSql(env.DB,/FROM archive_messages a\s+WHERE a.provenance='chatgpt_export'\s+AND NOT EXISTS/);
  const state=await getChatGPTImportStatus(env);
  assert.equal(state.messages,1);
  assert.equal(state.memory_sync_complete,false);
  assert.equal(state.unsynced_messages,null);
  assert.deepEqual(state.failed_counts,['unsyncedMessages']);
});

test('R04 R05 failed audit source and declared completion remain distinct',async t=>{
  const env=local(t);
  await migrate(env.DB);
  env.MELITURGOS_PASSWORD='fixture';
  const read=async()=> (await ui.fetch(new Request('https://mel.test/api/mel/activity',{headers:{authorization:'Bearer fixture'}}),env,{})).json();
  assert.equal((await read()).partial,false);
  const prepare=env.DB.prepare.bind(env.DB);
  env.DB.prepare=sql=>{
    if(sql.startsWith('SELECT * FROM audit_logs')) return {bind:()=>({all:async()=>({success:false,results:[]})})};
    if(sql.startsWith('SELECT * FROM dev_jobs')) return {bind:()=>({all:async()=>({results:[{id:'one',status:'COMPLETED'}]})})};
    return prepare(sql);
  };
  const result=await read();
  assert.equal(result.partial,true);
  assert.equal(result.sources.audit_logs,'unavailable');
  assert.match(JSON.stringify(result),/déclaré terminé/);
});

test('T07 T09 stale events, legacy IDs and ambiguous pairs',async()=>{
  const loops=new OpenLoopService(new MemoryOpenLoopStore());
  const a={conversationId:'alpha::beta',taskId:'gamma'}, b={conversationId:'alpha',taskId:'beta::gamma'};
  assert.notEqual(openLoopId(a),openLoopId(b));
  const prior=await loops.recordEvent({...a,id:'alpha::beta::gamma',type:'task.completed',at:10});
  const late=await loops.recordEvent({...a,type:'task.waiting',at:9});
  assert.deepEqual(late,prior);
  const distinct=await loops.recordEvent({...b,type:'task.waiting',at:11});
  assert.notEqual(distinct.id,prior.id);
  assert.equal(openLoopId({conversationId:'x',taskId:'y'}),'x::y');
});

test('K01 file content survives line breaks up to the chat input limit',()=>{
  const prefix='Crée un fichier contenant ';
  for(const length of [5030,100000]){
    const content='ligne 1\n\n'+'z'.repeat(length-prefix.length-9);
    assert.equal(inferKnowledgeCapability(prefix+content).input.content,content);
  }
});

test('C19 unavailable focus is distinct from absence, write refusal is visible',async t=>{
  const env=local(t);
  assert.equal(await loadConversationFocusState(env,'c'),null);
  const constraints=['reste uniquement sur le sujet'];
  await saveConversationFocusState(env,'c',{anchor:'livraison du projet',constraints});
  const restore=failSql(env.DB,/SELECT .*conversation_focus_state/);
  await assert.rejects(loadConversationFocusState(env,'c'),/CONVERSATION_FOCUS_READ_FAILED/);
  restore();
  const focus=deriveConversationFocus(Array(40).fill({role:'user',content:'continue'}),'continue',await loadConversationFocusState(env,'c'));
  assert.deepEqual(focus.constraints,constraints);
  failSql(env.DB,/INSERT INTO conversation_focus_state/);
  assert.equal(await saveConversationFocusState(env,'c',focus),false);
});

test('O01 O02 O03 same turn preserves progress, new turn replaces, corrupt data survives',async t=>{
  const env=local(t);
  const args={text:'Objectif : lire\ncalculer;vérifier',turnId:'one'};
  const plan=await saveObjective(env,args);
  assert.deepEqual(plan.steps.map(x=>x.label),['lire','calculer','vérifier']);
  await updateObjectiveStep(env,{stepId:'s1',state:'done'});
  assert.equal((await saveObjective(env,args)).steps[0].state,'done');
  const next=await saveObjective(env,{...args,turnId:'two'});
  assert.notEqual(next.id,plan.id);
  await assert.rejects(saveObjective(env,args),/OBJECTIVE_CHANGED/);
  assert.equal((await readActiveObjective(env)).id,next.id);
  await env.DB.prepare("UPDATE mel_chat_objectives SET steps='{' WHERE status='ACTIVE'").run();
  await assert.rejects(updateObjectiveStep(env,{label:'extra'}),/OBJECTIVE_STEPS_CORRUPT/);
  assert.equal((await env.DB.prepare("SELECT steps FROM mel_chat_objectives WHERE status='ACTIVE'").first()).steps,'{');
  assert.equal((await saveObjective(env,{text:'Objectif : '+Array(10).fill('ligne').join('\n')})).steps.length,8);
});

test('V02 V03 missing score is distinct from zero and partial proof is ineligible',()=>{
  for(const overall of [null,undefined,0]){
    const input={baseline:{overall},candidate:{overall:1}};
    assert.equal(compareBenchmarkScores(input.baseline,input.candidate).baseline,overall??null);
    const gate=evaluateRegressionGate(input);
    assert.equal(gate.blockers.some(x=>x.code==='BENCHMARK_OVERALL_SCORE_REQUIRED'),overall==null);
    assert.equal(buildBenchmarkComparisonEvidence({...input,artifacts:['declared']}).xp_eligible,false);
  }
});

test('U23 oversize text or composed message keeps pending files for one later send',()=>{
  const noop=()=>{};
  const ctx={MAX_INPUT:100000,pendingFiles:[{name:'file'}],status:{},input:{focus:noop},
    messageQueue:[],melAttachmentContext:()=> 'attachment',renderPendingFiles:noop,add:noop,showSentPhotos:noop,
    setPending:noop,updateCount:noop,pumpQueue:noop,sending:false,retryTurnText:'',crypto,document:{getElementById:noop},uncensored:null};
  const source=NORMAL_RUNTIME_SOURCE;
  vm.runInNewContext(source.slice(source.indexOf('function queueMessage('),source.indexOf('let failedChatTurn')),ctx);
  for(const size of [100001,99998]){
    ctx.queueMessage('x'.repeat(size));
    assert.equal(ctx.pendingFiles.length,1);
    assert.equal(ctx.messageQueue.length,0);
  }
  ctx.queueMessage('ok');
  assert.equal(ctx.pendingFiles.length,0);
  assert.equal(ctx.messageQueue.length,1);
  assert.match(ctx.messageQueue[0].text,/attachment/);
});

import { createD1ProjectAdapter } from '../src/planning/d1-project-service.js';
import { D1PlanningStore } from '../src/work/d1-planning-store.js';
import { createConversationService } from '../src/conversations/conversation-service.js';
import { handleFileUpload } from '../src/api/file-upload.js';

test('C02 C03 stable pagination and owner-bound latest conversation',async t=>{
  const env=local(t), service=createConversationService(env);
  await service.migrate();
  for(let i=0;i<102;i++) await env.DB.prepare('INSERT INTO conversations(id,owner,status,created_at,updated_at) VALUES(?,?,?,?,?)')
    .bind('c'+i,i===101?'':'owner',i>0&&i<101?'archived':'active',1,i+1).run();
  assert.equal((await service.latestForOwner('owner')).id,'c0');
  assert.equal((await service.list({owner:'owner',offset:100}))[0].id,'c0');
  for(let i=0;i<1001;i++) await env.DB.prepare("INSERT INTO archive_messages(id,conversation_id,role,content,timestamp) VALUES(?,'c0','user','test',1)").bind('m'+i).run();
  const messages=[...await service.getMessages('c0'),...await service.getMessages('c0',{offset:1000})];
  assert.equal(new Set(messages.map(m=>m.id)).size,1001);
  let page=await service.historyPage('c0');
  const history=page.messages;
  await env.DB.prepare("INSERT INTO archive_messages(id,conversation_id,role,content,timestamp) VALUES('new','c0','user','new',2)").run();
  while(page.has_more){
    page=await service.historyPage('c0',page.before);
    history.unshift(...page.messages);
  }
  assert.deepEqual(history.map(m=>m.id),messages.map(m=>m.id));
});

test('C13 text extraction distinguishes the exact limit and one extra character',async()=>{
  for(const size of [120000,120001]){
    const body=new FormData();
    body.append('file',new File(['x'.repeat(size)],'note.txt',{type:'text/plain'}));
    const response=await handleFileUpload(new Request('https://mel.test/api/files/upload',{method:'POST',body}),{},{authorized:true});
    const result=await response.json();
    assert.equal(result.extracted_length,120000);
    assert.equal(result.text_length,size);
    assert.equal(result.truncated,size>120000);
  }
});

test('C18 H01 1001 projects both ways and competing project and decision transitions',async t=>{
  const {DB}=local(t), store=createD1ProjectAdapter(DB);
  for(let i=0;i<1001;i++) await store.createProject({project_id:'p'+i,title:'Test',objectives:['verify'],status:'PLANNED',created_at:1,updated_at:1,metadata:{}});
  for(const order of ['asc','desc']){
    const rows=[];
    for(const offset of [0,500,1000]) rows.push(...await store.listProjects({order,offset,limit:500}));
    assert.equal(new Set(rows.map(r=>r.project_id)).size,1001);
    assert.equal(rows.length,1001);
  }
  await store.recordDecision({decision_id:'d',project_id:'p0',title:'Test',rationale:'verify',status:'PROPOSED',decided_at:1,updated_at:1,source:'owner',confidence:1,metadata:{}});
  for(const [method,identity,states] of [['setProjectStatus',{project_id:'p0'},['ACTIVE','COMPLETED']],['setDecisionStatus',{decision_id:'d'},['ADOPTED','REJECTED']]]){
    const results=await Promise.allSettled(states.map(status=>store[method]({...identity,status,changed_at:2})));
    const rejected=results.filter(x=>x.status==='rejected');
    assert.equal(rejected.length,1);
    assert.match(rejected[0].reason.code,/RACE_LOST/);
  }
});

test('P05 201 events are readable in stable order across pages',async t=>{
  const store=new D1PlanningStore(local(t).DB);
  for(let i=0;i<201;i++) await store.appendEvent('plan','step',{i});
  const rows=[...await store.history('plan',{limit:200}),...await store.history('plan',{offset:200})];
  assert.deepEqual(rows.map(row=>row.detail.i),Array.from({length:201},(_,i)=>i));
});

import { createWorkPlan } from '../src/work/planning-engine.js';

test('P02 P03 P04 concurrent transitions preserve snapshots and rollback on journal failure',async t=>{
  const {DB}=local(t), store=new D1PlanningStore(DB);
  for(const id of ['edit','link','fail']){
    await store.create(createWorkPlan({id,goal:'Test planning history',steps:['a','b'].map(key=>({id:key,capability:'echo',input:{value:key},idempotent:true}))}));
  }
  for(const id of ['edit','link']){
    const results=await Promise.allSettled([store.updateTask(id,'a','RUNNING'),
      id==='edit'?store.updateTask(id,'b','RUNNING'):store.linkWorkDag(id,'work-link')]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    assert.equal(results.find(r=>r.status==='rejected').reason.code,'WORK_PLAN_CONCURRENT_UPDATE');
    const row=await DB.prepare('SELECT * FROM work_plans WHERE id=?').bind(id).first();
    assert.equal(row.work_dag_id,JSON.parse(row.record_json).work_dag_id);
    assert.equal((await store.history(id)).length,2);
  }
  await DB.prepare("CREATE TRIGGER stop_event BEFORE INSERT ON work_plan_events BEGIN SELECT RAISE(ABORT,'journal refused'); END").run();
  await assert.rejects(store.updateTask('fail','a','RUNNING'),/journal refused/);
  assert.equal((await store.loadRecord('fail')).tasks[0].status,'PENDING');
});

import { D1EventBusAdapter } from '../src/events/d1-event-bus.js';
import { buildShardVaultMemoryPayload } from '../src/continuity/shardvault-memory-export.js';
import InternetService from '../src/services/internet-service.js';

test('E01 E02 E03 expired claim, corrupt head and 501 filtered events',async t=>{
  const {DB}=local(t);
  const bus=new D1EventBusAdapter(DB);
  for(let i=0;i<503;i++) await bus.publish({event_id:'e'+i,topic:'work.completed',source:'fixture',
    idempotency_key:'key'+i,payload:{i},created_at:1});
  await DB.prepare("UPDATE mel_event_bus SET payload_json='{' WHERE event_id='e0'").run();
  const byId=bus.byEventId.bind(bus);
  bus.byEventId=async id=>{
    if(id==='e1') await DB.prepare("UPDATE mel_event_bus SET consumer='other',lease_token='other' WHERE event_id='e1'").run();
    return byId(id);
  };
  const page=await bus.pull({consumer:'one',now:2,limit:1});
  assert.equal(page[0].event.event_id,'e2');
  assert.equal((await byId('e0')).status,'DEAD');
  const filtered=await bus.list({topic:'work.completed',offset:500,limit:1});
  assert.equal(filtered[0].event.event_id,'e500');
});

test('S05 S06 S07 S08 essential failure, optional absence, paging, redaction and coverage',async t=>{
  const env=local(t);
  for(const name of ['memories','conversations','archive_messages']) await env.DB.prepare('CREATE TABLE '+name+' (id INTEGER PRIMARY KEY, metadata_json TEXT)').run();
  for(const value of ['{"a":{"password":"dummy"}}','{"api_key":"dummy"','{}']) await env.DB.prepare('INSERT INTO memories(metadata_json) VALUES (?)').bind(value).run();
  const small=await buildShardVaultMemoryPayload(env,{limit:2});
  assert.equal(small.memories.length,3);
  assert.equal(small.coverage.tables.plugin_versions.state,'ABSENT_OPTIONAL');
  assert.doesNotMatch(JSON.stringify(small),/dummy/);
  assert.match(small.policy.memory_candidates,/EXCLUDED/);
  await env.DB.prepare('WITH RECURSIVE seq(i) AS (VALUES(4) UNION ALL SELECT i+1 FROM seq WHERE i<10001) INSERT INTO memories(id) SELECT i FROM seq').run();
  const large=await buildShardVaultMemoryPayload(env);
  assert.equal(large.coverage.tables.memories.total,10001);
  assert.equal(large.memories.at(-1).id,10001);
  failSql(env.DB,/FROM conversations/);
  await assert.rejects(buildShardVaultMemoryPayload(env),/SHARDVAULT_READ_FAILED/);
});

test('H05 fetch starts are spaced across two services sharing a Worker environment',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
  const env={}, starts=[];
  const one=new InternetService(env), two=new InternetService(env);
  const pending=[one,two,one].map(async service=>{await service.ensureRateLimit();starts.push(Date.now());});
  for(let i=0;i<2;i++){
    await Promise.resolve();
    await Promise.resolve();
    t.mock.timers.tick(1000);
  }
  await Promise.all(pending);
  assert.deepEqual(starts,[1000,2000,3000]);
});

import {compileWorkPlanNodes} from '../src/work/planning-engine.js';
import {createWorkDag} from '../src/work/work-dag.js';

test('C16 typed work parameters survive while secret fields stay redacted',()=>{
  const input={authorization_id:'grant-123',max_tokens:250,authorization:'sensitive',token:'sensitive',
    nested:{authorization_id:'Bearer not-a-real-token',max_tokens:'sensitive'}};
  const plan=createWorkPlan({id:'params',goal:'Test',steps:[{id:'one',capability:'echo',input}]});
  const dag=createWorkDag({id:'dag-params',jobId:'params',goal:'Test',nodes:compileWorkPlanNodes(plan)});
  for(const data of [plan.steps[0].input,dag.nodes[0].payload.input]){
    assert.equal(data.max_tokens,250);
    assert.equal(data.authorization_id,'grant-123');
    assert.doesNotMatch(JSON.stringify(data),/sensitive|not-a-real-token/);
  }
});

test('S01 redacted D1 reference lists restore as valid empty JSON arrays',async t=>{
  const {sanitize}=await import('../src/resilience/recovery-bundle.js');
  const {DB}=local(t);
  const input={secret_references:'["private-fixture"]',password:'private-fixture'};
  const row=sanitize(input,{preserveDigests:true});
  assert.equal(JSON.stringify(row).includes('private-fixture'),false);
  await DB.prepare('CREATE TABLE restore_example (secret_references TEXT NOT NULL)').run();
  await DB.prepare('INSERT INTO restore_example VALUES (?)').bind(row.secret_references).run();
  assert.deepEqual(JSON.parse((await DB.prepare('SELECT * FROM restore_example').first()).secret_references),[]);
  assert.equal(sanitize(input).secret_references,'[REDACTED]');
});
