import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultCapabilityBus } from '../src/capabilities/default-bus.js';
import { D1WorkDagStore } from '../src/work/d1-work-dag-store.js';

class FakeD1Statement {
  constructor(db, sql) { this.db = db; this.sql = String(sql).trim(); this.args = []; }
  bind(...args) { this.args = args; return this; }
  async run() {
    if (this.sql.startsWith('CREATE TABLE')) return { success: true, meta: { changes: 0 } };
    if (this.sql.startsWith('INSERT INTO work_dag_run_leases')) {
      const [id, token, until, _maintenanceFenceId, now] = this.args;
      const previous = this.db.leases.get(id);
      if (previous && previous.until > now) return { success: true, meta: { changes: 0 } };
      this.db.leases.set(id, { token, until });
      return { success: true, meta: { changes: 1 } };
    }
    if (this.sql.startsWith('DELETE FROM work_dag_run_leases')) {
      const [id, token] = this.args;
      if (this.db.leases.get(id)?.token !== token) return { success: true, meta: { changes: 0 } };
      this.db.leases.delete(id);
      return { success: true, meta: { changes: 1 } };
    }
    if (this.sql.startsWith('INSERT OR IGNORE INTO work_dags')) {
      const [id,job_id,status,record_json,created_at,updated_at] = this.args;
      if (this.db.rows.has(id)) return { success:true, meta:{changes:0} };
      this.db.rows.set(id,{id,job_id,status,record_json,created_at,updated_at});
      return { success:true, meta:{changes:1} };
    }

    if (this.sql.startsWith('UPDATE work_dags SET')) {
      const [job_id, status, record_json, updated_at, id, leaseId, token, now] = this.args;
      const current = this.db.leases.get(leaseId);
      const row = this.db.rows.get(id);
      if (!row || !current || current.token !== token || current.until <= now)
        return { success: true, meta: { changes: 0 } };
      this.db.rows.set(id, { ...row, job_id, status, record_json, updated_at });
      return { success: true, meta: { changes: 1 } };
    }
    if (this.sql.startsWith('INSERT INTO work_dags')) {
      const [id, job_id, status, record_json, created_at, updated_at] = this.args;
      this.db.rows.set(id, { id, job_id, status, record_json, created_at, updated_at });
      return { success: true, meta: { changes: 1 } };
    }
    throw new Error(`UNEXPECTED_SQL_RUN:${this.sql}`);
  }
  async first() {
    if (this.sql.startsWith('SELECT record_json FROM work_dags WHERE id=')) {
      const row = this.db.rows.get(this.args[0]);
      return row ? { record_json: row.record_json } : null;
    }
    throw new Error(`UNEXPECTED_SQL_FIRST:${this.sql}`);
  }
}

class FakeD1 {
  constructor() { this.rows = new Map(); this.leases = new Map(); }
  prepare(sql) { return new FakeD1Statement(this, sql); }
}

const context = { owner: 'adrien', requestId: 'work-test', permissions: [] };

function addArtifactCapability(bus) {
  bus.discover({
    id: 'fixture.artifact', name: 'Artifact fixture', category: 'test', version: '1.0.0', provider: 'test',
    description: 'Produces one harmless artifact for Work persistence tests.',
    input_schema: { type: 'object', properties: { value: { type: 'string', minLength: 1, maxLength: 100 } }, required: ['value'], additionalProperties: false },
    output_schema: { type: 'object', additionalProperties: true },
    risk: 'LOW', permissions: [], health: 'HEALTHY', enabled: true,
  }, async input => ({ ok: true, artifacts: [{ kind: 'text', name: 'proof.txt', value: input.value }] }));
}

test('default bus exposes truthful persistent Work capabilities', () => {
  const unavailable = createDefaultCapabilityBus({ env: {} });
  for (const id of ['work.create', 'work.run', 'work.status', 'work.artifacts']) {
    assert.equal(unavailable.describe(id).health, 'UNAVAILABLE');
  }
  assert.equal(unavailable.describe('work.status').risk, 'LOW');
  assert.equal(unavailable.describe('work.create').risk, 'MEDIUM');
  assert.equal(unavailable.describe('work.run').risk, 'MEDIUM');

  const db = new FakeD1();
  const available = createDefaultCapabilityBus({ env: { DB: db } });
  for (const id of ['work.create', 'work.run', 'work.status', 'work.artifacts']) {
    assert.equal(available.describe(id).health, 'HEALTHY');
  }
});

test('Work survives a new bus instance with state, checkpoints and artifacts intact', async () => {
  const db = new FakeD1();
  const firstBus = createDefaultCapabilityBus({ env: { DB: db } });
  addArtifactCapability(firstBus);

  const created = await firstBus.execute('work.create', {
    id: 'durable-work-1',
    goal: 'Prove durable multi-step work',
    nodes: [
      { id: 'one', kind: 'TASK', idempotent: true, payload: { capability: 'fixture.artifact', input: { value: 'persisted' } } },
      { id: 'two', kind: 'TASK', depends_on: ['one'], idempotent: true, payload: { capability: 'echo', input: { value: 'done' } } },
    ],
  }, context);
  assert.equal(created.status, 'RUNNING');
  assert.equal(created.completed, false);
  assert.ok(created.checkpoint_count >= 1);

  const completed = await firstBus.execute('work.run', { id: 'durable-work-1' }, context);
  assert.equal(completed.status, 'COMPLETED');
  assert.equal(completed.completed, true);
  assert.equal(completed.artifact_count, 1);
  assert.ok(completed.checkpoint_count >= 5);

  const secondBus = createDefaultCapabilityBus({ env: { DB: db } });
  const restored = await secondBus.execute('work.status', { id: 'durable-work-1' }, context);
  assert.equal(restored.status, 'COMPLETED');
  assert.equal(restored.completed, true);
  assert.equal(restored.artifact_count, 1);

  const artifacts = await secondBus.execute('work.artifacts', { id: 'durable-work-1' }, context);
  assert.equal(artifacts.artifacts.length, 1);
  assert.equal(artifacts.artifacts[0].node_id, 'one');
  assert.equal(artifacts.artifacts[0].artifact.name, 'proof.txt');
  assert.equal(artifacts.artifacts[0].artifact.value, 'persisted');
  assert.deepEqual(artifacts.tool_results.map(row => [row.node_id, row.capability]), [
    ['one', 'fixture.artifact'], ['two', 'echo'],
  ]);
  assert.equal(artifacts.tool_results[1].result.value, 'done');
});

test('persistent Work keeps recursive work execution fail-closed', async () => {
  const db = new FakeD1();
  const bus = createDefaultCapabilityBus({ env: { DB: db } });
  await bus.execute('work.create', {
    id: 'recursive-work', goal: 'Must not recurse',
    nodes: [{ id: 'loop', kind: 'TASK', idempotent: true, payload: { capability: 'work.status', input: { id: 'recursive-work' } } }],
  }, context);
  const result = await bus.execute('work.run', { id: 'recursive-work' }, context);
  assert.equal(result.status, 'BLOCKED');
  assert.equal(result.blocked, true);
});

test('D1 Work store detects corrupt persisted state instead of guessing', async () => {
  const db = new FakeD1();
  db.rows.set('broken', { record_json: '{not-json' });
  const store = new D1WorkDagStore(db, 'broken');
  await assert.rejects(() => store.load(), error => error.code === 'WORK_DAG_STORE_CORRUPT');
});

test('Work execution fails closed when durable D1 is unavailable', async () => {
  const bus = createDefaultCapabilityBus({ env: {} });
  await assert.rejects(
    () => bus.execute('work.status', { id: 'missing' }, context),
    error => error.code === 'CAPABILITY_UNAVAILABLE'
  );
});


function addDestructiveCapability(bus, calls) {
  bus.discover({
    id: 'fixture.destructive',
    name: 'Destructive fixture',
    category: 'test',
    version: '1.0.0',
    provider: 'test',
    description: 'Mutating fixture protected by central explicit approval.',
    input_schema: {
      type: 'object',
      properties: {
        value: { type:'string', minLength:1, maxLength:100 },
        confirm: { type:'boolean' },
      },
      required: ['value'],
      additionalProperties: false,
    },
    output_schema: { type:'object', additionalProperties:true },
    risk: 'HIGH',
    permissions: [],
    approval: { required:true, scope:'fixture.destructive', reason:'TEST_MUTATION' },
    health: 'HEALTHY',
    enabled: true,
  }, async input => {
    calls.push(input.value);
    return { ok:true, value:input.value };
  });
}

test('MEL-WORK-03 Work DAG cannot self-approve a destructive child through payload input', async () => {
  const db = new FakeD1();
  const bus = createDefaultCapabilityBus({ env:{ DB:db } });
  const calls = [];
  addDestructiveCapability(bus, calls);

  await bus.execute('work.create', {
    id:'destructive-work-denied',
    goal:'Must require fresh owner approval',
    nodes:[{
      id:'mutate',
      kind:'TASK',
      idempotent:false,
      payload:{
        capability:'fixture.destructive',
        input:{ value:'must-not-run', confirm:true },
      },
    }],
  }, context);

  const result = await bus.execute('work.run', { id:'destructive-work-denied' }, context);
  assert.equal(result.status, 'BLOCKED');
  assert.equal(result.blocked, true);
  assert.deepEqual(calls, []);

  const stored = await new D1WorkDagStore(db, 'destructive-work-denied').load();
  assert.equal(stored.nodes[0].status, 'FAILED');
  assert.equal(stored.nodes[0].error, 'EXPLICIT_APPROVAL_REQUIRED');
});

test('MEL-WORK-03 Work DAG inherits exact trusted approval context for destructive child capability', async () => {
  const db = new FakeD1();
  const bus = createDefaultCapabilityBus({ env:{ DB:db } });
  const calls = [];
  addDestructiveCapability(bus, calls);

  await bus.execute('work.create', {
    id:'destructive-work-approved',
    goal:'Run only after explicit owner approval',
    nodes:[{
      id:'mutate',
      kind:'TASK',
      idempotent:false,
      payload:{
        capability:'fixture.destructive',
        input:{ value:'approved-run', confirm:false },
      },
    }],
  }, context);

  const result = await bus.execute('work.run', { id:'destructive-work-approved' }, {
    ...context,
    requestId:'work-approved',
    approvedCapabilities:['fixture.destructive'],
  });
  assert.equal(result.status, 'COMPLETED');
  assert.equal(result.completed, true);
  assert.deepEqual(calls, ['approved-run']);
});


test('concurrent work.run calls cannot execute the same DAG node twice', async () => {
  const db = new FakeD1();
  const bus = createDefaultCapabilityBus({ env: { DB: db } });
  let entered;
  let release;
  const started = new Promise(resolve => { entered = resolve; });
  const wait = new Promise(resolve => { release = resolve; });
  let executions = 0;
  bus.discover({
    id: 'fixture.slow', name: 'Slow fixture', category: 'test', version: '1.0.0', provider: 'test',
    description: 'Emulates a slow but authorized work node',
    input_schema: {type:'object',properties:{},additionalProperties:false},
    output_schema: {type:'object',additionalProperties:true},
    risk:'LOW',permissions:[],health:'HEALTHY',enabled:true,
  }, async () => {
    executions += 1;
    entered();
    await wait;
    return { text:'finished' };
  });
  await bus.execute('work.create',{
    id:'concurrent-run',goal:'one execution only',
    nodes:[{id:'slow',kind:'TASK',idempotent:true,payload:{capability:'fixture.slow',input:{}}}],
  },context);
  const first=bus.execute('work.run',{id:'concurrent-run'},context);
  await started;
  const second=await bus.execute('work.run',{id:'concurrent-run'},context);
  assert.equal(second.lease_busy,true);
  assert.equal(second.execution_started,false);
  assert.equal(executions,1);
  release();
  const done=await first;
  assert.equal(done.status,'COMPLETED');
  assert.equal(done.lease_busy,false);
  assert.equal(db.leases.size,0);
});


test('a duplicate Work create cannot overwrite a completed persistent DAG', async () => {
  const db = new FakeD1();
  const bus = createDefaultCapabilityBus({ env: { DB: db } });
  const id = 'immutable-created-work';
  const input = {
    id, goal: 'preserve existing checkpoint',
    nodes:[{id:'one',kind:'TASK',idempotent:true,payload:{capability:'echo',input:{value:'original'}}}],
  };
  await bus.execute('work.create', input, context);
  const done = await bus.execute('work.run', { id }, context);
  assert.equal(done.status,'COMPLETED');
  const original = await new D1WorkDagStore(db,id).load();
  await assert.rejects(
    () => bus.execute('work.create', { ...input, goal:'malicious overwrite' }, context),
    error => error?.code === 'WORK_DAG_ALREADY_EXISTS',
  );
  const after = await new D1WorkDagStore(db,id).load();
  assert.deepEqual(after, original);
});

test('three independent work pages retain distinct checkpoints and artifacts across fresh runtime instances on SQLite', async t => {
  const { sqliteD1 } = await import('./helpers/sqlite-d1.mjs');
  const DB = sqliteD1({maintenanceFence:true});
  t.after(() => DB.close());
  function page() {
    const bus = createDefaultCapabilityBus({env:{DB}});
    addArtifactCapability(bus);
    return bus;
  }
  const ids = ['page-a','page-b','page-c'];
  await Promise.all(ids.map(async id => {
    const bus = page();
    await bus.execute('work.create', { id, conversationId:id, goal:'Isolate '+id, nodes:[
      {id:'one',kind:'TASK',idempotent:true,payload:{capability:'fixture.artifact',input:{value:id}}},
      {id:'two',kind:'TASK',idempotent:true,depends_on:['one'],payload:{capability:'echo',input:{value:id}}},
    ]},context);
    await bus.execute('work.run',{id,maxSteps:1},context);
  }));
  for (const id of ids.reverse()) {
    const bus = page();
    const before = await bus.execute('work.status',{id},context);
    assert.equal(before.completed,false);
    assert.equal(before.artifact_count,1);
    const after = await bus.execute('work.run',{id},context);
    assert.equal(after.completed,true);
    const saved = await bus.execute('work.artifacts',{id},context);
    assert.deepEqual(saved.artifacts.map(row => row.artifact.value),[id]);
  }
});

async function goalPages(t) {
  const { sqliteD1 } = await import('./helpers/sqlite-d1.mjs');
  const { createWorkDag, WorkDagRunner } = await import('../src/work/work-dag.js');
  const { default: worker } = await import('../src/index.js');
  const DB = sqliteD1({ maintenanceFence:true });
  t.after(() => DB.close());
  const id = 'mel-goal-' + '3'.repeat(32);
  const env = { DB, MELITURGOS_USER:'fixture', MELITURGOS_PASSWORD:crypto.randomUUID() };
  const authorization = 'Basic ' + Buffer.from('fixture:' + env.MELITURGOS_PASSWORD).toString('base64');
  const read = (page, auth = true) => worker.fetch(new Request(
    'http://localhost/api/work/goal?id=' + id + '&' + page,
    { headers: auth ? { authorization } : {} },
  ), env);
  const store = new D1WorkDagStore(DB, id);
  await store.createNew(createWorkDag({ id, jobId:id, goal:'Lire toutes les sections', nodes:[
    {id:'first'}, {id:'second',depends_on:['first']}, {id:'last',depends_on:['second']},
  ] }));
  const calls = [];
  const execute = async node => {
    calls.push(node.id);
    const articles = Array.from({length:37}, (_, i) => ({
      kind:'work_draft_section', text:node.id + '-' + i,
    }));
    return {ok:true, artifacts:[{kind:'internal', text:'not-for-sections'}, ...articles], private_note:'not-for-sections'};
  };
  const run = maxSteps => new WorkDagRunner({store,executors:{TASK:execute}}).run(null,{maxSteps});
  return { id, env, read, store, run, calls };
}

test('the authenticated goal API pages all drafts beyond 100 stored artifacts without replay', async t => {
  const {id, env, read, store, run, calls} = await goalPages(t);
  assert.equal((await read('offset=0', false)).status,401);
  await run(1);
  const pending = await (await read('offset=35&limit=5')).json();
  assert.equal(pending.complete_cycle,false);
  assert.equal(pending.total_sections,37);
  assert.deepEqual(pending.sections.map(x => x.text), ['first-35','first-36']);
  await run(2);
  const snapshot = await store.load();
  const bus = createDefaultCapabilityBus({env});
  const bounded = await bus.execute('work.artifacts',{id},context);
  assert.equal(bounded.artifacts.length,100);
  const all = [];
  for(let offset=0;offset!==null;){
    const response = await read('offset='+offset+'&limit=5');
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'no-store');
    const page = await response.json();
    assert.equal(page.complete_cycle,true);
    assert.equal(page.total_sections,111);
    assert.equal(page.node_counts.COMPLETED,3);
    assert.equal(page.offset,offset);
    assert.ok(page.sections.length>0 && page.sections.length<=5);
    assert.equal(JSON.stringify(page).includes('not-for-sections'),false);
    all.push(...page.sections);
    assert.equal(page.next_offset,all.length<111?all.length:null);
    offset=page.next_offset;
  }
  assert.deepEqual(all, ['first','second','last'].flatMap(step=>Array.from({length:37},(_,i)=>({step,text:step+'-'+i}))));
  assert.deepEqual(await store.load(),snapshot);
  assert.deepEqual(calls,['first','second','last']);
});

test('the goal API never acknowledges a fractional cursor or a malformed page size', async t => {
  const {read,run,calls} = await goalPages(t);
  await run(1);
  for(const page of ['offset=0.5','offset=1e2','offset=-1','offset=no','limit=2.5','limit=0','limit=NaN','limit=1&limit=2']){
    const response = await read(page);
    assert.equal(response.status,400,page);
    assert.equal((await response.json()).code,'MEL_GOAL_PAGE_INVALID');
  }
  const last = await (await read('offset=500&limit=10')).json();
  assert.equal(last.offset,37);
  assert.deepEqual(last.sections,[]);
  assert.equal(last.next_offset,null);
  assert.deepEqual(calls,['first']);
});

test('a WORK draft page cannot certify a previous queued result, even when the snapshot is intact', async t => {
  const {read, store, run, calls} = await goalPages(t);
  await run(3);
  const before = await store.load();
  before.nodes[0].result.status = 'QUEUED';
  const queued = await store.save(before);
  const response = await read('offset=0&limit=5');
  assert.equal(response.status,200);
  const page = await response.json();
  assert.equal(page.complete_cycle,false);
  assert.equal(page.blocked,true);
  assert.equal(page.status,'BLOCKED');
  assert.deepEqual(page.sections,[]);
  assert.equal(page.next_offset,null);
  assert.deepEqual(await store.load(),queued);
  assert.equal(calls.length,3);
});

test('WORK draft pages come from a single checkpoint and preserve the response size cap',async t=>{
  const {env,read,run} = await goalPages(t);
  await run(1);
  let loads = 0;
  const prepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = sql => {
    if (/SELECT record_json FROM work_dags WHERE id=/i.test(sql)) loads++;
    return prepare(sql);
  };
  const response = await read('offset=7&limit=1000');
  const page = await response.json();
  assert.equal(response.status,200);
  assert.equal(loads,1);
  assert.equal(page.sections.length,10);
  assert.equal(page.sections.at(-1).text,'first-16');
  assert.equal(page.next_offset,17);
  assert.equal(page.total_sections,37);
  assert.equal(page.node_counts.COMPLETED,1);
});
