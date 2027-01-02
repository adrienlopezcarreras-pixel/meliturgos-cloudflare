import test from 'node:test';
import assert from 'node:assert/strict';
import { isSubstantialMelTask, requiresOperationalMelWork, findMelWorkReference, buildSubstantialMelNodes, launchSubstantialMelTask } from '../src/work/mel-general-kickoff.js';
import { createWorkDag, WorkDagRunner, DevJobWorkDagStore, verifyWorkDag } from '../src/work/work-dag.js';
import { OpenLoopService } from '../src/conversations/open-loop-service.js';

import { CapabilityBus } from '../src/capabilities/capability-bus.js';
import { registerWorkCapabilities } from '../src/capabilities/work-capabilities.js';
import { registerOpenLoopCapabilities } from '../src/capabilities/open-loop-capabilities.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';

const GOAL = 'Rédige une étude complète et détaillée sur la comparaison de trois méthodes documentaires. Décompose les preuves, vérifie les limites, conserve les notes en étapes et produis un véritable livrable en plusieurs parties, avec une vérification finale.';

test('large tasks enter durable mode while ordinary chat does not', () => {
  assert.equal(isSubstantialMelTask(GOAL), true);
  assert.equal(isSubstantialMelTask('Bonjour, comment ça va ?'), false);
  assert.equal(isSubstantialMelTask('Pourquoi le serveur dit réponse trop lente ?'), false);
  assert.equal(isSubstantialMelTask('Quel est le statut du long travail demandé hier ?'), false);
  assert.equal(isSubstantialMelTask('Je veux que tu rédiges une étude longue et complète avec plusieurs chapitres, preuves documentées et révisions critiques détaillées.'), true);
});

test('entire 100k-character input is retained in bounded persisted work node payloads', () => {
  const source = 'Rédige une étude complète avec plusieurs parties, études et citations. ' + 'Observation scientifique très détaillée. '.repeat(2200);
  const nodes = buildSubstantialMelNodes(source);
  const parts = nodes.filter(row => row.id.startsWith('ingest-'));
  assert.ok(parts.length > 10);
  assert.ok(nodes.length <= 64);
  assert.ok(nodes.every(row => row.idempotent === true));
  const recovered = parts.map(row => row.payload.input.split('\n').slice(1).join('\n')).join('');
  assert.equal(recovered, source);
  assert.ok(nodes.every(row => row.payload.input.length <= 12000));
});

test('follow-up references exact persistent job from assistant history only for progress requests', () => {
  const id = 'mel-goal-0123456789abcdef0123456789abcdef';
  assert.equal(findMelWorkReference('Où en est ce travail ?', [{ role:'assistant',content:'Référence : ' + id }]), id);
  assert.equal(findMelWorkReference('Bonjour', [{ role:'assistant',content:'Référence : ' + id }]), null);
  assert.equal(findMelWorkReference('Écris une autre histoire', [{ role:'assistant',content:'Référence : ' + id }]), null);
});

test('large goal kickoff stores a real job and schedules a single background node, no external write', async () => {
  const calls = [];
  const scheduled = [];
  let record = null;
  const bus = {execute: async (name, input) => {
    calls.push(name);
    if (name === 'work.status') {
      if (!record) throw new Error('WORK_DAG_NOT_FOUND');
      return {status:'RUNNING',node_counts:{PENDING:record.nodes.length,COMPLETED:0},completed:false,blocked:false};
    }
    if (name === 'work.create') {record = input;return {id: input.id};}
    if (name === 'openloop.capture') return {ok:true};
    if (name === 'work.run') return {status:'RUNNING'};
    throw new Error('UNEXPECTED_' + name);
  }};
  const context = {waitUntil: p => scheduled.push(p)};
  const result = await launchSubstantialMelTask({bus, text:GOAL, conversationId:'test', context});
  assert.equal(result.ok, true);
  assert.equal(result.created, true);
  assert.equal(result.started, true);
  assert.equal(record.nodes[0].kind, 'AUGMENTIO');
  assert.equal(record.conversationId, 'test');
  assert.equal(scheduled.length, 1);
  await Promise.all(scheduled);
  assert.ok(calls.includes('openloop.capture'));
  assert.ok(calls.includes('work.run'));
  assert.ok(!calls.some(item => /submit|claim|pay/.test(item)));
  const same = await launchSubstantialMelTask({bus, text:GOAL, conversationId:'test', context: {}});
  assert.equal(same.created, false);
  assert.equal(same.id, result.id);
  assert.equal(same.started, false);
  assert.equal(scheduled.length, 1, 'repeated HTTP requests must not double-schedule the same work');
  assert.equal(calls.filter(item => item === 'work.run').length, 1);
  assert.equal(calls.filter(item => item === 'work.create').length, 1);
});

test('Work DAG yields at every bounded successful checkpoint and resumes', async () => {
  const initial = createWorkDag({
    id:'example-work',jobId:'example-work',goal:GOAL,nodes:[
      {id:'a',kind:'TASK',idempotent:true,payload:{}},
      {id:'b',kind:'TASK',depends_on:['a'],idempotent:true,payload:{}},
      {id:'c',kind:'TASK',depends_on:['b'],idempotent:true,payload:{}},
    ],
  });
  const sequence = [];
  let job = {id:initial.job_id,result_json:{}};
  let writes = 0;
  const store = new DevJobWorkDagStore({
    get: async () => structuredClone(job),
    update: async (id, patch) => {assert.equal(id,job.id);writes++;job={...job,...structuredClone(patch)};},
  },initial.job_id);
  await store.save(initial);
  const runner = new WorkDagRunner({store,executors:{TASK:async node => {sequence.push(node.id);return {artifacts:[{kind:'step',text:node.id}]};}}});
  const first = await runner.run(null,{maxSteps:1});
  assert.equal(first.status,'RUNNING');
  assert.deepEqual(sequence,['a']);
  assert.equal(first.nodes.filter(node=>node.status==='COMPLETED').length,1);
  const second = await runner.run(null,{maxSteps:1});
  assert.deepEqual(sequence,['a','b']);
  assert.equal(second.status,'RUNNING');
  const third = await runner.run(null,{maxSteps:1});
  // The last bounded step persists the terminal completion marker.
  assert.deepEqual(sequence,['a','b','c']);
  assert.ok(third.nodes.every(node=>node.status==='COMPLETED'));
  assert.equal(third.status,'COMPLETED');
  assert.equal(await verifyWorkDag(third),true);
  const completedWrites = writes;
  const final = await runner.run(null,{maxSteps:1});
  assert.equal(writes,completedWrites);
  assert.deepEqual(final,third);
  assert.equal(final.audit.filter(row=>row.event==='WORK_DAG_COMPLETED').length,1);
  assert.equal(final.status,'COMPLETED');
  assert.deepEqual(sequence,['a','b','c']);
});

test('bare continue resumes only the immediately preceding explicit MEL durable job', () => {
  const latest = 'mel-goal-0123456789abcdef0123456789abcdef';
  const older = 'mel-goal-11111111111111111111111111111111';
  const oldMessage = {role:'assistant',content:'MEL — travail persistant ' + older};
  const active = {role:'assistant',content:'MEL — travail persistant ' + latest + '\nRésultats complets : /api/work/goal?id=' + latest};
  for (const input of ['continue', 'Continue !', 'poursuis', 'reprends']) {
    assert.equal(findMelWorkReference(input,[oldMessage,active]),latest,input);
  }
  assert.equal(findMelWorkReference('continue',[active,{role:'assistant',content:'Autre réponse ordinaire.'}]),null);
  assert.equal(findMelWorkReference('continue',[{role:'user',content:'MEL — travail persistant ' + latest}]),null);
  assert.equal(findMelWorkReference('bonjour',[active]),null);
});


test('durable kickoff gives repeated captures a stable event ID so HTTP retries cannot reset a running lease', async () => {
  let stored = null;
  let writes = 0;
  let now = 1000;
  const captureService = new OpenLoopService({
    get: async () => stored,
    upsert: async row => { stored = row; writes += 1; return row; },
  }, { now: () => now });
  const captures = [];
  let created = false;
  const bus = { execute: async (name, input) => {
    if (name === 'work.status') {
      if (!created) throw Error('WORK_DAG_NOT_FOUND');
      return { status: 'RUNNING', completed: false, blocked: false, node_counts: { PENDING: 4 } };
    }
    if (name === 'work.create') { created = true; return { id: input.id }; }
    if (name === 'openloop.capture') {
      captures.push(input);
      return captureService.capture({ ...input, owner: 'owner' });
    }
    if (name === 'work.run') return { status: 'RUNNING' };
    throw Error('UNEXPECTED_' + name);
  }};
  const first = await launchSubstantialMelTask({ bus, text: GOAL, conversationId: 'owner-conversation', context: {} });
  assert.equal(first.ok, true);
  assert.equal(writes, 1);
  assert.equal(captures[0].sourceEventId, first.id);
  const firstDue = stored.resumeAt;
  stored = { ...stored, status: 'resuming', leaseToken: 'active-runner', leaseUntil: 99999 };
  now += 500;
  const repeated = await launchSubstantialMelTask({ bus, text: GOAL, conversationId: 'owner-conversation', context: {} });
  assert.equal(repeated.ok, true);
  assert.equal(repeated.created, false);
  assert.equal(captures[1].sourceEventId, first.id);
  assert.equal(writes, 1, 'retry must not rewrite open-loop due time or lease');
  assert.equal(stored.leaseToken, 'active-runner');
  assert.equal(stored.resumeAt, firstDue);
});


test('a failed or unverifiable work.status never creates or overwrites a durable job', async () => {
  for (const problem of [
    Object.assign(new Error('D1 unavailable'), { code: 'D1_UNAVAILABLE' }),
    Object.assign(new Error('capability forbidden'), { code: 'CAPABILITY_FORBIDDEN' }),
    Object.assign(new Error('WORK_DAG_STORE_CORRUPT'), { code: 'WORK_DAG_STORE_CORRUPT' }),
  ]) {
    const calls = [];
    const bus = { execute: async name => {
      calls.push(name);
      if (name === 'work.status') throw problem;
      throw new Error('SHOULD_NOT_BE_CALLED_' + name);
    }};
    const result = await launchSubstantialMelTask({ bus, text: GOAL, conversationId: 'failure', context: {} });
    assert.equal(result.ok, false);
    assert.equal(result.code, problem.code);
    assert.deepEqual(calls, ['work.status']);
  }
  const calls = [];
  const bus = { execute: async name => {
    calls.push(name);
    if (name === 'work.status') return null;
    throw Error('SHOULD_NOT_CREATE');
  }};
  const result = await launchSubstantialMelTask({ bus, text: GOAL, conversationId: 'invalid-state', context: {} });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'WORK_DAG_STATUS_INVALID');
  assert.deepEqual(calls, ['work.status']);
});

test('only explicit WORK_DAG_NOT_FOUND permits creating a new durable job', async () => {
  let createCount = 0;
  let status = null;
  const bus = { execute: async (name,input) => {
    if (name === 'work.status') {
      if (!status) throw Object.assign(new Error('not found'), { code: 'WORK_DAG_NOT_FOUND' });
      return status;
    }
    if (name === 'work.create') {
      createCount++;
      status = { status:'RUNNING', completed:false, blocked:false, node_counts:{PENDING:1} };
      return { id: input.id };
    }
    if (name === 'openloop.capture') return { ok:true };
    throw Error('UNEXPECTED_' + name);
  }};
  const first = await launchSubstantialMelTask({ bus,text:GOAL,conversationId:'new-dag',context:{} });
  assert.equal(first.ok,true);
  assert.equal(first.created,true);
  const repeated = await launchSubstantialMelTask({ bus,text:GOAL,conversationId:'new-dag',context:{} });
  assert.equal(repeated.ok,true);
  assert.equal(repeated.created,false);
  assert.equal(createCount,1);
});


test('concurrent creation conflict reuses the winner and never launches a second runner', async () => {
  let reads = 0;
  let attempts = 0;
  const captured = [];
  const scheduled = [];
  const bus = { execute: async (capability, input) => {
    if (capability === 'work.status') {
      reads++;
      if (reads === 1) throw Object.assign(new Error('not found'), {code:'WORK_DAG_NOT_FOUND'});
      return {status:'RUNNING',completed:false,blocked:false,node_counts:{PENDING:1}};
    }
    if (capability === 'work.create') {
      attempts++;
      throw Object.assign(new Error('already created by another worker'), {code:'WORK_DAG_ALREADY_EXISTS'});
    }
    if (capability === 'openloop.capture') { captured.push(input); return {ok:true}; }
    if (capability === 'work.run') throw Error('DUPLICATE_WORK_EXECUTION');
    throw Error('UNEXPECTED_'+capability);
  }};
  const result = await launchSubstantialMelTask({
    bus, text:GOAL, conversationId:'concurrent-creation', context:{waitUntil:p=>scheduled.push(p)},
  });
  assert.equal(result.ok,true);
  assert.equal(result.created,false);
  assert.equal(result.started,false);
  assert.equal(attempts,1);
  assert.equal(captured.length,1);
  assert.equal(scheduled.length,0);
});

test('concurrent create conflict fails closed if winning DAG cannot be read', async () => {
  const calls=[];
  const bus={execute:async capability=>{
    calls.push(capability);
    if(capability==='work.status'&&calls.length===1)
      throw Object.assign(Error('missing'),{code:'WORK_DAG_NOT_FOUND'});
    if(capability==='work.create')
      throw Object.assign(Error('already created'),{code:'WORK_DAG_ALREADY_EXISTS'});
    if(capability==='work.status') throw Object.assign(Error('D1 offline'),{code:'D1_UNAVAILABLE'});
    throw Error('UNEXPECTED_'+capability);
  }};
  const result=await launchSubstantialMelTask({bus,text:GOAL,conversationId:'race-unreadable',context:{}});
  assert.equal(result.ok,false);
  assert.equal(result.code,'D1_UNAVAILABLE');
  assert.deepEqual(calls,['work.status','work.create','work.status']);
});


test('operational long tasks use the registered Work planner and persist executable TASK nodes', async () => {
  const goal = 'Inspecte le dépôt GitHub avec tes outils et vérifie les fichiers source, les tests et les dépendances pour trouver les anomalies avant de proposer une correction.';
  assert.equal(requiresOperationalMelWork(goal), true);
  assert.equal(requiresOperationalMelWork(GOAL), false);
  let created = null;
  const used = [];
  const bus = {
    describe(id) {
      assert.equal(id,'code.search');
      return {id,enabled:true,health:'HEALTHY',risk:'LOW',approval:null};
    },
    async execute(id, input) {
      used.push(id);
      if (id === 'work.status' && !created) throw Object.assign(new Error('WORK_DAG_NOT_FOUND'),{code:'WORK_DAG_NOT_FOUND'});
      if (id === 'work.plan.generate') {
        assert.equal(input.goal,goal);
        return {plan:{steps:[{capability:'code.search'}]},
          nodes:[{id:'inspect-code',kind:'TASK',idempotent:true,payload:{capability:'code.search',input:{query:'source'}}}]};
      }
      if (id === 'work.create') {created=input;return {id:input.id};}
      if (id === 'openloop.capture') return {ok:true};
      if (id === 'work.status') return {status:'RUNNING',node_counts:{PENDING:1,COMPLETED:0},completed:false,blocked:false};
      if (id === 'work.run') return {status:'RUNNING'};
      throw new Error('Unexpected capability '+id);
    },
  };
  const background=[];
  const result=await launchSubstantialMelTask({bus,text:goal,conversationId:'tools-work',context:{waitUntil:p=>background.push(p)}});
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(created.nodes[0].kind,'TASK');
  assert.equal(created.nodes[0].payload.capability,'code.search');
  assert.ok(used.includes('work.plan.generate'));
  assert.equal(background.length,1);
  await Promise.all(background);
  assert.ok(used.includes('work.run'));
});

test('operational work never substitutes fake echo or automatically authorizes writes', async () => {
  const goal='Corrige le code source du dépôt GitHub avec tes outils et vérifie les tests pour résoudre réellement le problème dans le projet.';
  for(const capability of ['echo','danger.write']) {
    let created=false;
    const bus={
      describe(id){return {id,enabled:true,health:'HEALTHY',risk:id==='echo'?'LOW':'HIGH',approval:null};},
      async execute(id) {
        if(id==='work.status')throw Object.assign(new Error('WORK_DAG_NOT_FOUND'),{code:'WORK_DAG_NOT_FOUND'});
        if(id==='work.plan.generate')return {plan:{steps:[{capability}]},nodes:[{id:'step-1',kind:'TASK',payload:{capability,input:{}}}]};
        if(id==='work.create'){created=true;return {};}
        throw Error('Unexpected '+id);
      },
    };
    const result=await launchSubstantialMelTask({bus,text:goal,conversationId:'blocked-'+capability,context:{}});
    assert.equal(result.ok,false);
    assert.equal(result.code,'MEL_OPERATIONAL_PLAN_REQUIRES_REAL_SAFE_TOOL');
    assert.equal(created,false);
  }
});

test('tool-dependent very long instructions fail visibly rather than dropping constraints', async () => {
  const goal='Inspecte le dépôt GitHub avec tes outils et vérifie les fichiers sources et dépendances. ' + 'Exigence opérationnelle détaillée. '.repeat(140);
  assert.ok(goal.length>4000);
  let planningCalled=false;
  const bus={async execute(id) {
    if(id==='work.status')throw Object.assign(new Error('WORK_DAG_NOT_FOUND'),{code:'WORK_DAG_NOT_FOUND'});
    if(id==='work.plan.generate')planningCalled=true;
    throw Error('UNEXPECTED_'+id);
  }};
  const result=await launchSubstantialMelTask({bus,text:goal,conversationId:'long-tool-work',context:{}});
  assert.equal(result.ok,false);
  assert.equal(result.code,'MEL_OPERATIONAL_GOAL_TOO_LONG');
  assert.equal(planningCalled,false);
});


test('confirmed owner-requested missing tool enters existing Council development queue instead of a fake Work DAG', async () => {
  const goal='Développe un outil manquant de spectrométrie infrarouge astronomique pour mes données, avec un module fiable et des tests réels, sans inventer les résultats ni activer le code sans validation.';
  assert.equal(requiresOperationalMelWork(goal),true);
  const calls=[];
  const bus={async execute(id,input) {
    calls.push(id);
    if(id==='work.status')throw Object.assign(new Error('WORK_DAG_NOT_FOUND'),{code:'WORK_DAG_NOT_FOUND'});
    if(id==='evolution.module.propose')return {decision:'PROPOSE_MODULE',gap:{classification:'POSSIBLE_GAP'}};
    if(id==='evolution.enqueue')return {ok:true,created:true,job_id:'owner-chat-new-tool-123',status:'WAITING_TEACHER',teacher:{status:'WAITING_TEACHER'}};
    throw Error('UNEXPECTED_'+id);
  }};
  const result=await launchSubstantialMelTask({bus,text:goal,conversationId:'gap-conversation',context:{}});
  assert.equal(result.ok,true);
  assert.equal(result.status,'TOOL_DEVELOPMENT_QUEUED');
  assert.equal(result.development_job_id,'owner-chat-new-tool-123');
  assert.equal(result.tool_gap_verified,true);
  assert.ok(calls.includes('evolution.enqueue'));
  assert.ok(!calls.includes('work.create'));
  assert.ok(!calls.includes('work.plan.generate'));
});

test('existing matching tool must use Work planning, not start duplicate Module Lab work', async () => {
  const goal='Développe un outil pour inspecter le code source du dépôt GitHub et vérifier les tests dans la branche candidate en utilisant les compétences déjà enregistrées.';
  let created=null;
  const calls=[];
  const bus={
    describe(id){return {id,enabled:true,health:'HEALTHY',risk:'LOW'};},
    async execute(id,input) {
      calls.push(id);
      if(id==='work.status'&&!created)throw Object.assign(new Error('WORK_DAG_NOT_FOUND'),{code:'WORK_DAG_NOT_FOUND'});
      if(id==='evolution.module.propose')return {decision:'REUSE_EXISTING',gap:{classification:'MATCHED_AVAILABLE'}};
      if(id==='work.plan.generate')return {plan:{steps:[{capability:'code.search'}]},nodes:[{id:'read',kind:'TASK',idempotent:true,payload:{capability:'code.search',input:{query:'source'}}}]};
      if(id==='work.create'){created=input;return {id:input.id};}
      if(id==='openloop.capture')return {ok:true};
      if(id==='work.status')return {status:'RUNNING',node_counts:{PENDING:1,COMPLETED:0},completed:false,blocked:false};
      throw Error('UNEXPECTED_'+id);
    },
  };
  const result=await launchSubstantialMelTask({bus,text:goal,conversationId:'reuse-conversation',context:{}});
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.ok(created);
  assert.ok(calls.includes('work.plan.generate'));
  assert.ok(!calls.includes('evolution.enqueue'));
});


test('durable status surfaces persisted TASK receipts rather than hiding results of real tools', async () => {
  const {getSubstantialMelStatus}=await import('../src/work/mel-general-kickoff.js');
  const bus={async execute(id) {
    if(id==='work.status')return {status:'COMPLETED',completed:true,blocked:false,node_counts:{COMPLETED:1}};
    if(id==='work.artifacts')return {artifacts:[],tool_results:[{
      node_id:'search',capability:'code.search',result:{matches:[{path:'src/index.js',line:12}]},
    }]};
    throw Error('UNEXPECTED_'+id);
  }};
  const state=await getSubstantialMelStatus({bus,id:'verified-task',context:{}});
  assert.equal(state.sections.length,1);
  assert.equal(state.sections[0].node_id,'search');
  assert.match(state.sections[0].text,/code.search/);
  assert.match(state.sections[0].text,/src\/index.js/);
  assert.equal(state.complete_cycle,true);
});

function workProbeFixture(t) {
  const db = sqliteD1();
  t.after(() => db.close());
  const audit = [];
  const bus = new CapabilityBus({audit: async event => audit.push(event)});
  registerWorkCapabilities(bus, {db});
  registerOpenLoopCapabilities(bus, {env:{DB:db}});
  const context = Object.freeze({owner:'work-test'});
  const run = () => launchSubstantialMelTask({bus,text:GOAL,conversationId:'probe',context});
  return {db,bus,context,run,audit};
}

test('a first Work launch and its retry produce one real durable job and no spurious failure', async t => {
  const {db,bus,context,run,audit} = workProbeFixture(t);
  const first = await run(), second = await run();
  assert.equal(first.ok,true);
  assert.equal(first.created,true);
  assert.equal(second.id,first.id);
  assert.equal(second.created,false);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM work_dags').first()).n,1);
  assert.deepEqual(audit.filter(e=>e.status==='FAILED'||e.status==='DENIED'),[]);
  assert.equal(audit.filter(e=>e.capability==='work.status'&&e.status==='SUCCEEDED').length,4);
  // The create-only observation cannot change the public contract or leak onto the reused context.
  await assert.rejects(bus.execute('work.status',{id:'absent'},context),{code:'WORK_DAG_NOT_FOUND'});
  assert.equal(audit.at(-1).status,'FAILED');
  await assert.rejects(bus.execute('work.status',{id:'absent',allowMissing:true},context));
  assert.equal(audit.at(-1).status,'DENIED');
});

test('corruption during a repeated Work launch is still a real failure and does not replace the job', async t => {
  const {db,run,audit} = workProbeFixture(t);
  const first=await run();
  await db.prepare('UPDATE work_dags SET record_json=? WHERE id=?').bind('{',first.id).run();
  const result=await run();
  assert.equal(result.ok,false);
  assert.equal(result.code,'WORK_DAG_STORE_CORRUPT');
  assert.equal(audit.at(-1).error_code,result.code);
  assert.equal(audit.filter(e=>e.capability==='work.create'&&e.status==='STARTED').length,1);
  assert.equal((await db.prepare('SELECT record_json FROM work_dags').first()).record_json,'{');
});

test('an unavailable or malformed Work read does not establish absence', async t => {
  const {run,audit,db} = workProbeFixture(t);
  const original=db.prepare.bind(db);
  db.prepare=sql=>sql.startsWith('SELECT record_json FROM work_dags')?
    {bind(){return this;},async first(){return undefined;}}:original(sql);
  const result=await run();
  assert.equal(result.ok,false);
  assert.equal(result.code,'WORK_DAG_STATUS_INVALID');
  assert.equal(audit.at(-1).status,'FAILED');
  assert.equal(audit.some(e=>e.capability==='work.create'),false);
});

test('simultaneous identical launches converge without triggering a repair for each contender', async t => {
  const {bus,run,db,audit,context} = workProbeFixture(t);
  const rows = await Promise.all(Array.from({length:24}, run));
  assert.equal(rows.filter(r=>r.created).length,1);
  assert.ok(rows.every(r=>r.ok && r.id===rows[0].id));
  assert.deepEqual(audit.filter(e=>e.status==='FAILED'||e.status==='DENIED'),[]);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM work_dags').first()).n,1);
  // A normal external command with an existing id is not an internal retry.
  await assert.rejects(bus.execute('work.create',{
    id:rows[0].id, goal:'Other goal', nodes:buildSubstantialMelNodes(GOAL)
  },context),{code:'WORK_DAG_ALREADY_EXISTS'});
  assert.equal(audit.at(-1).status,'FAILED');
});

test('a racing insertion with a different signed goal cannot become a successful retry', async t => {
  const {bus,db,run,audit} = workProbeFixture(t);
  const execute=bus.execute.bind(bus);
  let once=true;
  bus.execute=async (name,input,context)=>{
    if (once && name==='work.create') {
      once=false;
      await execute(name,{...input,goal:'Different request'},context);
    }
    return execute(name,input,context);
  };
  const result=await run();
  assert.equal(result.ok,false);
  assert.equal(result.code,'WORK_DAG_CREATE_UNVERIFIED');
  assert.equal(audit.at(-1).status,'FAILED');
  const row=await db.prepare('SELECT record_json FROM work_dags').first();
  assert.equal(JSON.parse(row.record_json).goal,'Different request');
  const retry=await run();
  assert.equal(retry.ok,false);
  assert.equal(retry.code,'WORK_DAG_GOAL_MISMATCH');
  assert.equal(audit.at(-1).status,'FAILED');
});

test('T08 tracking failure returns a durable receipt and retry repairs only the missing loop',async t=>{
  const {db,bus,context}=workProbeFixture(t);
  const input={id:'repair-tracking',goal:GOAL,conversationId:'repair',nodes:buildSubstantialMelNodes(GOAL)};
  const prepare=db.prepare.bind(db);
  let broken=true;
  db.prepare=sql=>{
    if(broken && sql.includes('INSERT INTO mel_open_loops'))throw Error('offline');
    return prepare(sql);
  };
  const first=await bus.execute('work.create',input,context);
  assert.equal(first.created,true);
  assert.equal(first.tracking,'PENDING');
  assert.equal(first.id,input.id);
  broken=false;
  await assert.rejects(bus.execute('work.create',input,{owner:'other'}),{code:'WORK_DAG_ALREADY_EXISTS'});
  await assert.rejects(bus.execute('work.create',{...input,goal:'different'},context),{code:'WORK_DAG_ALREADY_EXISTS'});
  const again=await bus.execute('work.create',input,context);
  assert.equal(again.created,false);
  assert.equal(again.tracking,'REGISTERED');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM work_dags').first()).n,1);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM mel_open_loops').first()).n,1);
});

test('C17 retries reuse a blocked job while a deliberate new turn gets its own job',async()=>{
  const jobs=new Set();
  const bus={async execute(name,input){
    if(name==='work.status'){
      if(!jobs.has(input.id))throw Object.assign(Error('missing'),{code:'WORK_DAG_NOT_FOUND'});
      return {id:input.id,status:'BLOCKED',node_counts:{BLOCKED:1}};
    }
    if(name==='work.create'){jobs.add(input.id);return {id:input.id};}
    return {};
  }};
  const send=clientMessageId=>launchSubstantialMelTask({bus,text:GOAL,conversationId:'same',clientMessageId,context:{}});
  const first=await send('first'),retry=await send('first'),next=await send('second');
  assert.equal(first.id,retry.id);
  assert.notEqual(first.id,next.id);
  assert.equal(jobs.size,2);
});
