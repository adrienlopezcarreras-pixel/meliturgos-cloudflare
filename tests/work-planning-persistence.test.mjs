import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultCapabilityBus } from '../src/capabilities/default-bus.js';
import { D1PlanningStore } from '../src/work/d1-planning-store.js';
import { createWorkPlan } from '../src/work/planning-engine.js';

test('D1 planning schema initializes sequentially and retries after transient failures', async () => {
  const started = [];
  let failOnce = true;
  const db = { prepare(sql) {
    const name = sql.includes('work_plan_events') ? 'events' : 'plans';
    return { run: async () => {
      started.push(name);
      if (name === 'plans' && failOnce) { failOnce = false; throw new Error('D1_TRANSIENT'); }
      return { success: true };
    } };
  } };
  const store = new D1PlanningStore(db);
  await assert.rejects(store.init(), /D1_TRANSIENT/);
  await store.init();
  assert.deepEqual(started, ['plans', 'plans', 'events']);
});

class Statement {
  constructor(db, sql) { this.db = db; this.sql = String(sql).trim(); this.args = []; }
  bind(...args) { this.args = args; return this; }
  async run() {
    if (this.sql.startsWith('CREATE TABLE')) return { success: true };
    if (this.sql.startsWith('INSERT INTO work_plans')) {
      const [id,status,goal,work_dag_id,record_json,created_at,updated_at] = this.args;
      this.db.plans.set(id,{ id,status,goal,work_dag_id,record_json,created_at,updated_at });
      return { success:true };
    }
    if (this.sql.startsWith('INSERT INTO work_plan_events')) {
      const [event_id,plan_id,event_type,detail_json,created_at] = this.args;
      this.db.events.push({ event_id,plan_id,event_type,detail_json,created_at });
      return { success:true };
    }
    if (this.sql.startsWith('UPDATE work_plans SET status=')) {
      const [status,record_json,updated_at,work_dag_id,id] = this.args;
      const row=this.db.plans.get(id); Object.assign(row,{status,record_json,updated_at,work_dag_id}); return { success:true };
    }
    if (this.sql.startsWith('UPDATE work_plans SET work_dag_id=')) {
      const [work_dag_id,record_json,updated_at,id] = this.args;
      const row=this.db.plans.get(id); Object.assign(row,{work_dag_id,record_json,updated_at}); return { success:true };
    }
    if (this.sql.startsWith('INSERT INTO work_dag_run_leases')) {
      const [id,token,until,now] = this.args;
      const previous = this.db.leases.get(id);
      if (previous && previous.until > now) return { success:true, meta:{changes:0} };
      this.db.leases.set(id,{token,until});
      return { success:true, meta:{changes:1} };
    }
    if (this.sql.startsWith('DELETE FROM work_dag_run_leases')) {
      const [id,token] = this.args;
      if (this.db.leases.get(id)?.token !== token) return {success:true,meta:{changes:0}};
      this.db.leases.delete(id);
      return {success:true,meta:{changes:1}};
    }

    if (this.sql.startsWith('UPDATE work_dags SET')) {
      const [job_id, status, record_json, updated_at, id, leaseId, token, now] = this.args;
      const current = this.db.leases.get(leaseId);
      const row = this.db.dags.get(id);
      if (!row || !current || current.token !== token || current.until <= now)
        return { success: true, meta: { changes: 0 } };
      this.db.dags.set(id, { ...row, job_id, status, record_json, updated_at });
      return { success: true, meta: { changes: 1 } };
    }
    if (this.sql.startsWith('INSERT OR IGNORE INTO work_dags')) {
      const [id,job_id,status,record_json,created_at,updated_at] = this.args;
      if (this.db.dags.has(id)) return { success:true, meta:{changes:0} };
      this.db.dags.set(id,{id,job_id,status,record_json,created_at,updated_at});
      return { success:true, meta:{changes:1} };
    }
    if (this.sql.startsWith('INSERT INTO work_dags')) {
      const [id,job_id,status,record_json,created_at,updated_at] = this.args;
      this.db.dags.set(id,{id,job_id,status,record_json,created_at,updated_at}); return { success:true };
    }
    throw new Error(`UNEXPECTED_RUN:${this.sql}`);
  }
  async first() {
    if (this.sql.startsWith('SELECT record_json FROM work_plans WHERE id=')) {
      const row=this.db.plans.get(this.args[0]); return row ? {record_json:row.record_json}:null;
    }
    if (this.sql.startsWith('SELECT record_json FROM work_dags WHERE id=')) {
      const row=this.db.dags.get(this.args[0]); return row ? {record_json:row.record_json}:null;
    }
    throw new Error(`UNEXPECTED_FIRST:${this.sql}`);
  }
  async all() {
    if (this.sql.startsWith('SELECT event_id,event_type')) {
      const [planId,limit] = this.args;
      return {results:this.db.events.filter(e=>e.plan_id===planId).sort((a,b)=>a.created_at-b.created_at).slice(0,limit)};
    }
    if (this.sql.startsWith('SELECT id,status,goal,work_dag_id')) {
      let rows=[...this.db.plans.values()];
      let limit;
      if (this.sql.includes(' WHERE status=?')) {
        const [status,bounded]=this.args; rows=rows.filter(r=>r.status===status); limit=bounded;
      } else {
        [limit]=this.args;
      }
      rows.sort((a,b)=>b.updated_at-a.updated_at);
      return {results:rows.slice(0,limit)};
    }
    throw new Error(`UNEXPECTED_ALL:${this.sql}`);
  }
}

class FakeD1 {
  async batch(statements){
    const results=[];
    for(const stmt of statements) results.push({...await stmt.run(),meta:{changes:1}});
    return results;
  }
  constructor(){ this.plans=new Map(); this.events=[]; this.dags=new Map(); this.leases=new Map(); }
  prepare(sql){ return new Statement(this,sql); }
}

test('GEN2-38 durable planning persists Goal, Tasks and append-only history', async () => {
  const db=new FakeD1();
  const store=new D1PlanningStore(db);
  const plan=createWorkPlan({
    id:'durable-plan',
    goal:'Finir un travail multi-étapes',
    steps:[
      {id:'a',capability:'echo',input:{value:'a'},idempotent:true},
      {id:'b',capability:'echo',input:{value:'b'},dependsOn:['a'],idempotent:true},
    ],
  });

  const created=await store.create(plan);
  assert.equal(created.status,'PLANNED');
  assert.equal(created.tasks.length,2);
  assert.equal(created.tasks[0].status,'PENDING');

  let history=await store.history('durable-plan');
  assert.deepEqual(history.map(e=>e.event_type),['PLAN_CREATED']);

  const active=await store.updateTask('durable-plan','a','RUNNING',{reason:'start',token:'must-not-persist',note:'Bearer abcdefghijklmnop'});
  assert.equal(active.status,'ACTIVE');
  const afterA=await store.updateTask('durable-plan','a','COMPLETED');
  assert.equal(afterA.status,'ACTIVE');
  await store.updateTask('durable-plan','b','RUNNING');
  const done=await store.updateTask('durable-plan','b','COMPLETED');
  assert.equal(done.status,'COMPLETED');

  history=await store.history('durable-plan');
  assert.deepEqual(history.map(e=>e.event_type),[
    'PLAN_CREATED','TASK_STATUS_CHANGED','TASK_STATUS_CHANGED','TASK_STATUS_CHANGED','TASK_STATUS_CHANGED'
  ]);
  assert.equal(Object.hasOwn(history[1].detail.detail,'token'),false);
  assert.equal(history[1].detail.detail.note,'[REDACTED]');
  assert.equal((await store.list({status:'COMPLETED'}))[0].id,'durable-plan');
});

test('GEN2-38 durable planning rejects illegal task rewinds', async () => {
  const db=new FakeD1();
  const store=new D1PlanningStore(db);
  await store.create(createWorkPlan({
    id:'no-rewind',
    goal:'No invalid rewind',
    steps:[{id:'a',capability:'echo',input:{value:'a'},idempotent:true}],
  }));
  await store.updateTask('no-rewind','a','RUNNING');
  await store.updateTask('no-rewind','a','COMPLETED');
  await assert.rejects(()=>store.updateTask('no-rewind','a','RUNNING'),error=>error.code==='WORK_TASK_TRANSITION_INVALID');
});

test('CapabilityBus can save a plan, materialize it into persistent Work, and recover after restart', async () => {
  const db=new FakeD1();
  const first=createDefaultCapabilityBus({env:{DB:db}});
  const saved=await first.execute('work.plan.save',{
    id:'cap-plan',
    goal:'Persist then materialize',
    steps:[
      {id:'one',capability:'echo',input:{value:'1'},idempotent:true},
      {id:'two',capability:'echo',input:{value:'2'},dependsOn:['one'],idempotent:true},
    ],
  },{owner:'adrien',requestId:'plan-save',permissions:[]});
  assert.equal(saved.status,'PLANNED');

  const materialized=await first.execute('work.plan.materialize',{id:'cap-plan'},{
    owner:'adrien',requestId:'plan-materialize',permissions:[]
  });
  assert.equal(materialized.plan.work_dag_id,'work-cap-plan');
  assert.equal(materialized.work.status,'RUNNING');

  await assert.rejects(
    ()=>new D1PlanningStore(db).updateTask('cap-plan','one','RUNNING'),
    error=>error.code==='WORK_TASK_MANUAL_UPDATE_DENIED_AFTER_MATERIALIZATION'
  );

  const executed=await first.execute('work.run',{id:'work-cap-plan'},{
    owner:'adrien',requestId:'plan-run',permissions:[]
  });
  assert.equal(executed.status,'COMPLETED');

  const synced=await first.execute('work.plan.sync',{id:'cap-plan'},{
    owner:'adrien',requestId:'plan-sync',permissions:[]
  });
  assert.equal(synced.plan.status,'COMPLETED');
  assert.deepEqual(synced.plan.tasks.map(task=>task.status),['COMPLETED','COMPLETED']);

  const second=createDefaultCapabilityBus({env:{DB:db}});
  const recovered=await second.execute('work.plan.get',{id:'cap-plan'},{
    owner:'adrien',requestId:'plan-get',permissions:[]
  });
  assert.equal(recovered.work_dag_id,'work-cap-plan');
  assert.equal(recovered.status,'COMPLETED');
  assert.equal((await second.execute('work.plan.history',{id:'cap-plan'},{
    owner:'adrien',requestId:'plan-history',permissions:[]
  })).events.at(-1).event_type,'WORK_DAG_SYNCED');
});


test('work.plan.materialize rejects a persisted plan that references an unknown capability', async () => {
  const db=new FakeD1();
  const bus=createDefaultCapabilityBus({env:{DB:db}});
  await bus.execute('work.plan.save',{
    id:'unknown-cap-plan',
    goal:'Must fail closed before Work DAG creation',
    steps:[{id:'x',capability:'imaginary.capability',input:{},idempotent:true}],
  },{owner:'adrien',requestId:'unknown-save',permissions:[]});

  await assert.rejects(
    ()=>bus.execute('work.plan.materialize',{id:'unknown-cap-plan'},{
      owner:'adrien',requestId:'unknown-materialize',permissions:[]
    }),
    error=>error.code==='WORK_PLAN_CAPABILITY_NOT_FOUND'
  );
  assert.equal(db.dags.size,0);
});

test('concurrent plan materialization never replaces the winning DAG', async () => {
  const db = new FakeD1();
  const bus = createDefaultCapabilityBus({env:{DB:db}});
  const ctx = {owner:'adrien',requestId:'race-save',permissions:[]};
  await bus.execute('work.plan.save',{
    id:'race-plan',goal:'Preserve winning DAG',
    steps:[{id:'one',capability:'echo',input:{value:'one'},idempotent:true}],
  },ctx);
  let reads = 0;
  let release;
  const barrier = new Promise(resolve => { release = resolve; });
  const prepare = db.prepare.bind(db);
  let writes = 0;
  db.prepare = sql => {
    const stmt = prepare(sql);
    if (sql.startsWith('SELECT record_json FROM work_dags WHERE id=')) {
      const first = stmt.first.bind(stmt);
      stmt.first = async () => {
        if (++reads <= 2) {
          if (reads === 2) release();
          await barrier;
          return null;
        }
        return first();
      };
    }
    if (/^INSERT (?:OR IGNORE )?INTO work_dags/.test(sql)) {
      const run = stmt.run.bind(stmt);
      stmt.run = async () => {
        const before = db.dags.get('work-race-plan');
        const result = await run();
        if (db.dags.get('work-race-plan') !== before) writes++;
        return result;
      };
    }
    return stmt;
  };
  const results = await Promise.all(['a','b'].map(id =>
    bus.execute('work.plan.materialize',{id:'race-plan'},{...ctx,requestId:id})));
  assert.equal(writes,1);
  assert.equal(db.dags.size,1);
  for (const result of results) assert.equal(result.plan.work_dag_id,'work-race-plan');
});

test('P01 plans with 195 shared characters retain separate DAGs and inputs',async()=>{
  const db=new FakeD1();
  const bus=createDefaultCapabilityBus({env:{DB:db}});
  const ids=new Set();
  for(const value of ['A','B']){
    const id='a'.repeat(195)+value;
    const context={owner:'adrien',requestId:value,permissions:[]};
    await bus.execute('work.plan.save',{id,goal:'Shared description',steps:[
      {id:'step',capability:'echo',input:{value},idempotent:true},
    ]},context);
    const result=await bus.execute('work.plan.materialize',{id},{...context,requestId:'materialize-'+value});
    ids.add(result.plan.work_dag_id);
  }
  assert.equal(ids.size,2);
});
