import test from 'node:test';
import assert from 'node:assert/strict';
import { ResilienceManager } from '../src/resilience/resilience-manager.js';
import { runSurvivalMode, shouldResumeForSurvival, ensureSurvivalSeal, SURVIVAL_EXIT_RULE } from '../src/legacy/survival-mode.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { setAutonomyControl, getAutonomyControl } from '../src/evolution/autonomy-control.js';

const running = { paused: false, max_autonomy: true };
const stopped = { paused: true, owner_stopped: true, max_autonomy: false };
const active = { active: true, status: 'SURVIVAL' };
const seal = { ok: true, seal: { exit_rule: SURVIVAL_EXIT_RULE, memory_sha256: 'a'.repeat(64) } };

test('critical incident or degraded notification after HALT cannot reopen writes or schedule recovery', async () => {
  const m = new ResilienceManager({ verifyIntegrity: () => false });
  m.ownerHalt();
  const report = await m.handleIncident({ severity: 'critical', allowAuthorizedRollback: true });
  assert.equal(report.autoRestoreEligible, false);
  for (const change of ['enterDegraded','enterReadOnly','enterRecovery']) {
    assert.equal(m.survival[change](), 'HALTED');
    assert.equal(m.survival.canWrite(), false);
    assert.equal(m.survival.canUseExternalActions(), false);
  }
  assert.equal((await m.recover({approved:true})).code, 'OWNER_HALT_ACTIVE');
});

test('1000 interleavings of HALT during restore or verification never report recovery', async () => {
  for (let i=0; i<1000; i++) {
    const gate = Promise.withResolvers();
    const entered = Promise.withResolvers();
    const wait = async value => { entered.resolve(); await gate.promise; return value; };
    let checks = 0;
    const m = new ResilienceManager({
      restoreLastKnownGood: () => i%2 ? wait({ok:true}) : {ok:true},
      verifyIntegrity: () => { checks++; return wait(i%4 < 2); },
    });
    const recovery = m.recover({approved:true});
    await entered.promise;
    m.ownerHalt();
    gate.resolve();
    const result = await recovery;
    assert.equal(result.code,'OWNER_HALT_ACTIVE');
    assert.equal(checks, i%2 ? 0 : 1);
    assert.equal(m.survival.canWrite(),false);
    assert.equal(m.survival.state,'HALTED');
  }
});

test('a concurrent recovery is refused and a newer critical incident wins', async () => {
  let starts=0;
  const gate = Promise.withResolvers();
  const m = new ResilienceManager({
    restoreLastKnownGood: () => { starts++; return gate.promise; },
    verifyIntegrity: () => true,
  });
  const first = m.recover({approved:true});
  const second = m.recover({approved:true});
  await m.handleIncident({severity:'critical'});
  gate.resolve({restored:true});
  assert.equal((await second).code,'RECOVERY_IN_PROGRESS');
  assert.equal((await first).ok,false);
  assert.equal(starts,1);
  assert.equal(m.survival.state,'READ_ONLY');
  assert.equal(m.survival.enterDegraded(),'READ_ONLY');
});

test('neither missing adapter nor rejected restore nor exception counts as restored', async () => {
  for (const adapter of [undefined,()=>undefined,()=>false,()=>({ok:false}),()=>({ok:true,restored:false}),()=>{throw Error('private');}]) {
    const m = new ResilienceManager({restoreLastKnownGood:adapter, verifyIntegrity:()=>true});
    m.survival.enterReadOnly();
    const result = await m.recover({approved:true});
    assert.equal(result.ok,false);
    assert.equal(m.survival.canWrite(),false);
    assert.doesNotMatch(JSON.stringify(result),/private/);
  }
  const m = new ResilienceManager({restoreLastKnownGood:()=>({restored:true}), verifyIntegrity:()=>{throw Error('private');}});
  assert.equal((await m.recover({approved:true})).ok,false);
  assert.equal(m.survival.state,'READ_ONLY');
});

function fixture(overrides={}) {
  const calls=[];
  const deps={
    readSurvivalState:async()=>active,
    readControl:async()=>running,
    ensureSurvivalSeal:async()=>seal,
    setMaxAutonomy:async()=>{ calls.push('max'); return running; },
    getWatchStatus:async()=>({discoveries:{items:[{fingerprint:'a'},{fingerprint:'b'}]}}),
    approveProposal:async(_,fingerprint)=>{ calls.push(fingerprint); return {ok:true}; },
    installRevenue:async()=>{ calls.push('install'); return {ok:true}; },
    ...overrides,
  };
  return {calls, run:()=>runSurvivalMode({DB:{}},deps)};
}

test('historical absence cannot override owner stop, deployment or repair holds, or missing control', async () => {
  for (const control of [null,{},stopped,{...running,owner_stopped:true},
    {paused:false,max_autonomy:false,source:'owner-ui'},
    {paused:true,source:'bridge-repair-pause'}, {paused:true,max2_release_reauthorization_required:true},
    {paused:true,source:'default-d1-fail-closed',reason:'OWNER_ENABLE_REQUIRED'},
    {paused:true,source:'release-predeploy-binder',reason:'predeploy-release-safety'}]) {
    assert.equal(shouldResumeForSurvival(control,active),false);
    const f=fixture({readControl:async()=>control});
    await f.run(); assert.deepEqual(f.calls,[]);
  }
  const f=fixture({max2Only:true,readControl:async()=>({paused:true,max_autonomy:false})});
  await f.run(); assert.deepEqual(f.calls,[]);
});

test('refused MAX, missing confirmation and a corrupt or unavailable seal stop the daily cycle', async () => {
  for (const reply of [stopped,{ok:false},undefined,{paused:true},new Error('unavailable')]) {
    const f=fixture({readControl:async()=>({paused:true,max_autonomy:false}),setMaxAutonomy:async()=>{ if(reply instanceof Error) throw reply; return reply; }});
    assert.equal((await f.run()).ok,false);
    assert.deepEqual(f.calls,[]);
  }
  for(const proof of [{ok:false},{ok:true,seal:null},undefined,{ok:true,seal:{memory_sha256:'invalid'}}]) {
    const f=fixture({ensureSurvivalSeal:async()=>proof});
    assert.equal((await f.run()).ok,false);
    assert.deepEqual(f.calls,[]);
  }
});

test('owner message or STOP during the first decision cancels the rest including installations', async () => {
  for (const mode of ['owner','stop','error']) {
    let present=false;
    const f=fixture({
      approveProposal: async (_,name)=>{ present=true; f.calls.push(name); return {ok:true}; },
      readSurvivalState:async()=>mode==='owner' && present ? {active:false,status:'OWNER_PRESENT'} : active,
      readControl:async()=>{ if (mode==='error' && present) throw Error('private'); return mode==='stop' && present ? stopped : running; },
    });
    const report=await f.run();
    assert.deepEqual(f.calls,['a']);
    assert.doesNotMatch(JSON.stringify(report),/private/);
    if (mode==='owner') assert.equal(report.active,false);
    else assert.equal(report.ok,false);
  }
});

test('real D1 stop suspends the daily policy and a failed memory read cannot seal an empty snapshot', async t=>{
  const db=sqliteD1(); t.after(()=>db.close());
  await setAutonomyControl(db,{paused:true,max_autonomy:false,source:'owner-ui',reason:'owner-stop'});
  const calls=[];
  await runSurvivalMode({DB:db},{readSurvivalState:async()=>active,readControl:()=>getAutonomyControl(db),
    ensureSurvivalSeal:async()=>seal,setMaxAutonomy:async()=>{calls.push('max');return running;},
    getWatchStatus:async()=>({}),installRevenue:async()=>calls.push('install')});
  assert.deepEqual(calls,[]);
  assert.equal((await getAutonomyControl(db)).owner_stopped,true);
  const empty=sqliteD1();t.after(()=>empty.close());
  await assert.rejects(ensureSurvivalSeal(empty),{code:'SURVIVAL_MEMORY_READ_FAILED'});
  assert.equal((await empty.prepare("SELECT count(*) n FROM dev_bridge_state WHERE bridge_id='mel-survival-seal'").first()).n,0);
});

test('queue guard interrupts a batch between the database read and enqueue', async t=>{
  const { installAllRevenueSources } = await import('../src/revenue/revenue-watch.js');
  const db=sqliteD1(); t.after(()=>db.close());
  await db.prepare("CREATE TABLE revenue_watch (url TEXT PRIMARY KEY, first_seen TEXT, last_seen TEXT, data TEXT, status TEXT)").run();
  for (const id of ['one','two']) await db.prepare("INSERT INTO revenue_watch VALUES (?, 'day','day',?, 'NEW')")
    .bind('https://tasks.example/'+id,JSON.stringify({title:'Nettoyage CSV'})).run();
  let reads = 0, queued = 0;
  await assert.rejects(installAllRevenueSources({DB:db},{
    assertActive:()=>{ if(++reads===2) throw Error('stop'); },
    enqueue:async()=>({job_id:'j'+(++queued)}),
  }), /stop/);
  assert.equal(queued,0);
  assert.equal(reads,2);
  assert.equal((await db.prepare("SELECT count(*) AS n FROM revenue_watch WHERE status='NEW'").first()).n,2);
});

test('same-day D1 owner message interrupts the cycle, preserving the existing MAX state',async t=>{
  const db=sqliteD1();t.after(()=>db.close());
  const now=Date.now();
  await setAutonomyControl(db,{paused:false,max_autonomy:true,source:'owner-ui',reason:'owner-max-autonomy'});
  await db.prepare('CREATE TABLE IF NOT EXISTS archive_messages (id TEXT, conversation_id TEXT, role TEXT, content TEXT, timestamp INTEGER)').run();
  const post=at=>db.prepare("INSERT INTO archive_messages (id,conversation_id,role,content,timestamp) VALUES (?, 'c','user','test',?)").bind(String(at),at).run();
  await post(now-370*86400000);
  const calls=[];
  const report=await runSurvivalMode({DB:db},{
    readControl:()=>getAutonomyControl(db), ensureSurvivalSeal:async()=>seal,
    getWatchStatus:async()=>{await post(now);return {discoveries:{items:[{fingerprint:'a'}]}};},
    approveProposal:async()=>calls.push('a'), installRevenue:async()=>calls.push('install'),
  },{now});
  assert.equal(report.status,'OWNER_PRESENT');
  assert.equal(report.active,false);
  assert.deepEqual(calls,[]);
});
