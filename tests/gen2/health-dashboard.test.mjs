import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHealthDashboard, readSupervisionHealth, readMissionQueueHealth, readCoordinationHealth, readRoutingHealth } from '../../src/diagnostics/health-dashboard.js';

const NOW = '2026-09-16T10:15:00.000Z';

function healthyInput(overrides = {}) {
  return {
    readiness: { state: 'READY', percent: 100, critical_ready: 3, critical_total: 3 },
    bindings: { ai: true, db: true, media_bucket: true, owner: true, github_repository: true, github_branch: 'candidate/mel-clean-autonomy' },
    selfCode: { branch_known: true, commit_known: true, exact_identity_known: true },
    critical: { conversation: true, memory_db: true, ai: true },
    capabilities: { total: 4, health: { HEALTHY: 4 } },
    models: {
      configured: 3,
      explicit_zero_cost: 2,
      runtime_zero_cost: {
        status: 'ONLINE',
        minimum: 2,
        authorized_zero_cost_count: 2,
        reason: 'ZERO_EURO_QUORUM_READY',
      },
    },
    blockers: [],
    now: NOW,
    ...overrides,
  };
}

test('health dashboard is OK when all observed components are healthy', () => {
  const result = buildHealthDashboard(healthyInput());
  assert.equal(result.ok, true);
  assert.equal(result.state, 'OK');
  assert.equal(result.generated_at, NOW);
  assert.equal(result.summary.ERROR, 0);
  assert.equal(result.summary.WARN, 0);
  assert.deepEqual(result.alerts, []);
});

test('catalog zero-cost labels without runtime authorization remain WARN', () => {
  const input = healthyInput();
  input.models.runtime_zero_cost = {
    status: 'DEGRADED',
    minimum: 2,
    authorized_zero_cost_count: 0,
    reason: 'NO_VERIFIED_ZERO_COST_PROVIDER',
  };
  const result = buildHealthDashboard(input);
  const models = result.components.find(x => x.id === 'models');
  assert.equal(result.state, 'WARN');
  assert.equal(models.status, 'WARN');
  assert.equal(models.evidence.authorized_zero_cost_runtime, 0);
  assert.equal(models.evidence.explicit_zero_cost_catalog, 2);
});

test('critical readiness and capability failures become ERROR alerts', () => {
  const result = buildHealthDashboard(healthyInput({
    readiness: { state: 'DEGRADED', percent: 45, critical_ready: 1, critical_total: 3 },
    critical: { conversation: true, memory_db: false, ai: false },
    capabilities: { total: 5, health: { HEALTHY: 3, FAILED: 2 } },
  }));
  assert.equal(result.ok, false);
  assert.equal(result.state, 'ERROR');
  assert.deepEqual(result.alerts[0], { severity: 'ERROR', code: 'CRITICAL_NOT_READY', items: ['ai', 'memory_db'] });
  assert.deepEqual(result.alerts[1], { severity: 'ERROR', code: 'CAPABILITY_FAILURES', count: 2 });
});

test('unknown capability health, missing bindings and deployment identity degrade to WARN', () => {
  const input = healthyInput();
  input.readiness = { state: 'PARTIAL', percent: 82, critical_ready: 2, critical_total: 3 };
  input.bindings.ai = false;
  input.selfCode = { branch_known: true, commit_known: false, exact_identity_known: false };
  input.capabilities = { total: 4, health: { HEALTHY: 3, UNKNOWN: 1 } };
  const result = buildHealthDashboard(input);
  assert.equal(result.ok, true);
  assert.equal(result.state, 'WARN');
  assert.ok(result.alerts.some(x => x.code === 'MISSING_BINDINGS'));
  assert.ok(result.alerts.some(x => x.code === 'CAPABILITY_HEALTH_UNKNOWN'));
  assert.ok(result.alerts.some(x => x.code === 'DEPLOYMENT_IDENTITY_INCOMPLETE'));
});

test('roadmap blockers are surfaced as informational evidence without becoming ERROR', () => {
  const result = buildHealthDashboard(healthyInput({ blockers: [{ id: 'GEN2-33' }, { id: 'GEN2-35' }] }));
  assert.equal(result.state, 'WARN');
  assert.deepEqual(result.alerts.at(-1), { severity: 'INFO', code: 'ROADMAP_BLOCKERS', count: 2 });
  assert.equal(result.components.find(x => x.id === 'roadmap').evidence.count, 2);
});

test('dashboard output exposes health facts but never echoes arbitrary environment or secret values', () => {
  const input = healthyInput({
    bindings: { ai: true, db: true, media_bucket: true, owner: true, github_repository: true, github_branch: 'candidate/mel-clean-autonomy', API_TOKEN: 'secret-value' },
  });
  const serialized = JSON.stringify(buildHealthDashboard(input));
  assert.equal(serialized.includes('secret-value'), false);
  assert.equal(serialized.includes('API_TOKEN'), true); // only the missing/presence key can appear if false; never the value
});

test('dashboard exposes only aggregate persistent supervision evidence, without writes', async () => {
  const { sqliteD1 } = await import('../helpers/sqlite-d1.mjs');
  const db = sqliteD1();
  try {
    const now = Date.parse(NOW);
    await db.prepare('CREATE TABLE mel_self_audit_state(id TEXT PRIMARY KEY,state_json TEXT NOT NULL,updated_at INTEGER NOT NULL)').run();
    const state = {last_runs:{HEARTBEAT:now-1000,WEEKLY:now-1000},
      outcome_repairs:{FINDING:{job_id:'private-job-payload'}},
      last_report:{generated_at:NOW,task_failure_count:1,repair:{goal:'private-goal'}}};
    await db.prepare('INSERT INTO mel_self_audit_state VALUES(?,?,?)').bind('mel-self-audit-supervisor',JSON.stringify(state),now).run();
    const supervision = await readSupervisionHealth(db,{now});
    assert.equal(supervision.tracked_repairs,1);
    assert.equal(supervision.heartbeat_overdue,false);
    const dashboard = buildHealthDashboard(healthyInput({supervision}));
    assert.equal(dashboard.state,'WARN');
    assert.ok(dashboard.alerts.some(row=>row.code==='SELF_AUDIT_REPAIRS_TRACKED'));
    assert.doesNotMatch(JSON.stringify(dashboard),/private-job-payload|private-goal/);
    const later = await readSupervisionHealth(db,{now:now+15*86400000});
    assert.equal(later.heartbeat_overdue,true);
    assert.equal(later.weekly_overdue,true);
    const saved = await db.prepare('SELECT state_json FROM mel_self_audit_state').first();
    assert.equal(saved.state_json,JSON.stringify(state));
  } finally { db.close(); }
});

test('missing or malformed supervision evidence is never healthy', async () => {
  const missing = await readSupervisionHealth(null);
  const dashboard = buildHealthDashboard(healthyInput({supervision:missing}));
  assert.equal(dashboard.state,'WARN');
  assert.equal(dashboard.components.find(row=>row.id==='self_audit_supervision').status,'UNKNOWN');
  const malformed = await readSupervisionHealth({prepare(){throw Error('private-error');}});
  assert.equal(malformed.observed,false);
  assert.doesNotMatch(JSON.stringify(malformed),/private-error/);
});

test('shared dashboard distinguishes Companion presence from independent VIA proof', () => {
  const result = buildHealthDashboard(healthyInput({companion:{
    observed:true,state:'ONLINE',counts:{windows:1,engine_online:1},
    via:{state:'ONLINE'},device_id:'private-device',name:'private-name',
  }}));
  const pc = result.components.find(row=>row.id==='companion_supervision');
  const via = result.components.find(row=>row.id==='via_supervision');
  assert.equal(pc.status,'OK');
  assert.equal(pc.evidence.authorization_verified,false);
  assert.equal(via.status,'UNKNOWN');
  assert.equal(via.evidence.state,'UNVERIFIED');
  assert.equal(result.state,'WARN');
  assert.doesNotMatch(JSON.stringify(result),/private-device|private-name/);
});
test('shared dashboard respects a voluntary Companion halt without declaring a cloud failure', () => {
  for (const state of ['HALTED','OFFLINE','PARTIAL','UNKNOWN','UNVERIFIED']) {
    const result = buildHealthDashboard(healthyInput({companion:{observed:state!=='UNKNOWN',state}}));
    assert.equal(result.ok,true);
    assert.equal(result.state,'WARN');
    assert.notEqual(result.components.find(row=>row.id==='companion_supervision').status,'OK');
    assert.equal(result.components.find(row=>row.id==='via_supervision').status,'UNKNOWN');
    if(state==='HALTED') assert.ok(result.alerts.some(row=>row.code==='COMPANION_OWNER_HALTED'&&row.severity==='INFO'));
  }
});

test('mission queue aggregates canonical admission predicates without exposing payloads', async () => {
  const { sqliteD1 } = await import('../helpers/sqlite-d1.mjs');
  const db = sqliteD1();
  try {
    await db.prepare('CREATE TABLE dev_jobs(id TEXT PRIMARY KEY,requested_by TEXT,status TEXT,result_json TEXT,candidate_branch TEXT)').run();
    const rows = [
      ['private-terminal','mel-autonomy','COMPLETED',null],
      ['private-dependency','mel-autonomy','WAITING_DEPENDENCY',null],
      ['private-passive','mel-autonomy','QUEUED',null],
      ['private-deferred','mel-autonomy','TEACHER_APPROVED',{autonomy_deferral:{phase:'bridge',attempts:1,max_attempts:3,code:'BRIDGE_PREPARATION_KILLED'}}],
      ['private-teacher','mel-autonomy','QUEUED',{teacher_bridge:{status:'WAITING_TEACHER'}}],
      ['private-running','mel-autonomy','CLAIMED',null],
      ['private-owner','owner-chat','CLAIMED',null],
    ];
    for (const [id,requester,status,result] of rows)
      await db.prepare('INSERT INTO dev_jobs VALUES(?,?,?,?,NULL)').bind(id,requester,status,result===null?null:JSON.stringify(result)).run();
    const missionQueue=await readMissionQueueHealth(db);
    assert.deepEqual(missionQueue,{observed:true,total:6,terminal:1,dependency:1,deferred:1,passive:1,lane_candidates:2});
    const dashboard=buildHealthDashboard(healthyInput({missionQueue}));
    assert.ok(dashboard.alerts.some(x=>x.code==='MAX_SINGLE_FLIGHT_CONTENTION'&&x.count===2));
    assert.equal(dashboard.components.find(x=>x.id==='max_mission_queue').evidence.concurrent_execution_verified,false);
    assert.doesNotMatch(JSON.stringify(dashboard),/private-/);
    assert.equal((await db.prepare('SELECT count(*) AS n FROM dev_jobs').first()).n,7);
    await db.prepare("UPDATE dev_jobs SET result_json='invalid' WHERE id='private-teacher'").run();
    assert.equal((await readMissionQueueHealth(db)).observed,false);
  } finally { db.close(); }
});

test('missing queue data is not an empty healthy queue', async () => {
  const missionQueue=await readMissionQueueHealth(null);
  const dashboard=buildHealthDashboard(healthyInput({missionQueue}));
  assert.equal(dashboard.components.find(x=>x.id==='max_mission_queue').status,'UNKNOWN');
  assert.ok(dashboard.alerts.some(x=>x.code==='MAX_QUEUE_UNMEASURED'));
});

test('dashboard counts deferred findings and expiry without leaking their content', async () => {
  const {sqliteD1}=await import('../helpers/sqlite-d1.mjs');
  const db=sqliteD1();
  try {
    const now=Date.parse(NOW);
    await db.prepare('CREATE TABLE mel_self_audit_state(id TEXT PRIMARY KEY,state_json TEXT NOT NULL)').run();
    const state={last_runs:{HEARTBEAT:now,WEEKLY:now},outcome_repairs:{},
      pending_outcome_findings:{
        'domain-audit':{observed_at:now-1000,needs_refresh:false,findings:[{code:'private-anomaly',detail:'private-detail'}]},
        'development-audit':{observed_at:now-8*86400000,needs_refresh:false,truncated:true,findings:[{code:'private-old'}]},
      },last_report:{generated_at:NOW,task_failure_count:0}};
    await db.prepare('INSERT INTO mel_self_audit_state VALUES(?,?)').bind('mel-self-audit-supervisor',JSON.stringify(state)).run();
    const supervision=await readSupervisionHealth(db,{now});
    assert.equal(supervision.pending_findings,2);
    assert.equal(supervision.pending_refresh,1);
    assert.equal(supervision.pending_truncated,true);
    const dashboard=buildHealthDashboard(healthyInput({supervision}));
    assert.equal(dashboard.state,'WARN');
    assert.ok(dashboard.alerts.some(x=>x.code==='SELF_AUDIT_FINDINGS_PENDING'&&x.count===2));
    assert.ok(dashboard.alerts.some(x=>x.code==='SELF_AUDIT_PENDING_REFRESH_REQUIRED'&&x.count===1));
    assert.ok(dashboard.alerts.some(x=>x.code==='SELF_AUDIT_PENDING_TRUNCATED'));
    assert.doesNotMatch(JSON.stringify(dashboard),/private-/);
    state.pending_outcome_findings={};
    await db.prepare('UPDATE mel_self_audit_state SET state_json=?').bind(JSON.stringify(state)).run();
    assert.equal((await readSupervisionHealth(db,{now})).pending_findings,0);
    delete state.pending_outcome_findings;
    await db.prepare('UPDATE mel_self_audit_state SET state_json=?').bind(JSON.stringify(state)).run();
    assert.equal((await readSupervisionHealth(db,{now})).pending_findings,null);
    state.pending_outcome_findings={'domain-audit':{observed_at:now+1,needs_refresh:false,findings:[]}};
    await db.prepare('UPDATE mel_self_audit_state SET state_json=?').bind(JSON.stringify(state)).run();
    assert.equal((await readSupervisionHealth(db,{now})).pending_findings,null);
  } finally {db.close();}
});

test('healthy heartbeat cannot conceal persistent audit failures or missing cadence evidence', async()=>{
  const {sqliteD1}=await import('../helpers/sqlite-d1.mjs');
  const db=sqliteD1();
  try{
    const now=Date.parse(NOW);
    await db.prepare('CREATE TABLE mel_self_audit_state(id TEXT PRIMARY KEY,state_json TEXT NOT NULL)').run();
    const state={last_runs:{HEARTBEAT:now,DAILY:now-8*86400000,WEEKLY:now,MONTHLY:now-61*86400000},
      failure_streaks:{'private-monthly-task':3,'private-daily-task':1,heartbeat:0},
      outcome_repairs:{},pending_outcome_findings:{},
      last_report:{generated_at:NOW,task_failure_count:0,unresolved_failure_count:2}};
    await db.prepare('INSERT INTO mel_self_audit_state VALUES(?,?)').bind('mel-self-audit-supervisor',JSON.stringify(state)).run();
    const supervision=await readSupervisionHealth(db,{now});
    assert.equal(supervision.daily_overdue,false); // actual DAILY default is weekly
    assert.equal(supervision.monthly_overdue,true);
    assert.equal(supervision.persistent_failures,2);
    assert.equal(supervision.recurring_failures,1);
    const dashboard=buildHealthDashboard(healthyInput({supervision}));
    assert.equal(dashboard.state,'WARN');
    assert.ok(dashboard.alerts.some(x=>x.code==='SELF_AUDIT_PERSISTENT_FAILURES'&&x.count===2));
    assert.ok(dashboard.alerts.some(x=>x.code==='SELF_AUDIT_UNRESOLVED_FAILURES'&&x.count===2));
    assert.doesNotMatch(JSON.stringify(dashboard),/private-/);
    const custom=await readSupervisionHealth(db,{now,env:{MEL_SELF_AUDIT_DAILY_MS:86400000}});
    assert.equal(custom.daily_overdue,true);
    state.failure_streaks={'invalid':-1};
    await db.prepare('UPDATE mel_self_audit_state SET state_json=?').bind(JSON.stringify(state)).run();
    assert.equal((await readSupervisionHealth(db,{now})).persistent_failures,null);
    state.failure_streaks={};
    state.last_runs.DAILY=now;state.last_runs.MONTHLY=now;
    state.last_report.unresolved_failure_count=0;
    await db.prepare('UPDATE mel_self_audit_state SET state_json=?').bind(JSON.stringify(state)).run();
    const clear=await readSupervisionHealth(db,{now});
    assert.equal(buildHealthDashboard(healthyInput({supervision:clear})).components.find(x=>x.id==='self_audit_supervision').status,'OK');
  }finally{db.close();}
});


test('dedicated mel.work.v1 leases remain separate from DAGs and never prove live permission',async()=>{
  const {sqliteD1}=await import('../helpers/sqlite-d1.mjs');
  const db=sqliteD1();
  try{
    const now=Date.parse(NOW);
    await db.prepare('CREATE TABLE dev_jobs(id TEXT PRIMARY KEY,requested_by TEXT,status TEXT,result_json TEXT)').run();
    const lease={schema:'mel.work.v1',agent_id:'private-agent',idempotency_key:'private-key',issued_at:now-60000,expires_at:now+60000,grant_id:'private-grant'};
    const wrap=lease=>JSON.stringify({mel_work:{lease}});
    const rows=[
      ['a','mel-work','QUEUED',wrap(lease)],
      ['b','mel-work','CLAIMED',wrap({...lease,expires_at:now})],
      ['c','mel-work','QUEUED','{}'],
      ['d','mel-work','QUEUED',wrap({...lease,issued_at:now+1})],
      ['e','mel-work','COMPLETED',wrap(lease)],
      ['f','mel-work','QUEUED','invalid JSON'],
      ['g','mel-work','WAITING_DEPENDENCY','{}'],
      ['h','mel-autonomy','QUEUED',wrap(lease)],
    ];
    for(const row of rows)await db.prepare('INSERT INTO dev_jobs VALUES(?,?,?,?)').bind(...row).run();
    const coordination=await readCoordinationHealth(db,{now});
    assert.equal(coordination.work.observed,false);
    assert.deepEqual(coordination.delegated_work,{observed:true,total:7,terminal:1,other_status:1,unleased:1,invalid_lease:2,expired:1,leased:1});
    const dashboard=buildHealthDashboard(healthyInput({coordination}));
    const component=dashboard.components.find(x=>x.id==='delegated_work_coordination');
    assert.equal(component.status,'WARN');
    assert.equal(component.evidence.execution_authorized,false);
    assert.ok(dashboard.alerts.some(x=>x.code==='DELEGATED_WORK_REGISTER_ATTENTION'));
    assert.doesNotMatch(JSON.stringify(dashboard),/private-/);
  }finally{db.close();}
});

test('coordination observes canonical work leases and Companion commands without exporting payloads', async()=>{
  const {sqliteD1}=await import('../helpers/sqlite-d1.mjs');
  const db=sqliteD1();
  try {
    const now=Date.parse(NOW);
    await db.prepare('CREATE TABLE work_dags(id TEXT PRIMARY KEY,status TEXT,record_json TEXT)').run();
    await db.prepare('CREATE TABLE work_dag_run_leases(dag_id TEXT PRIMARY KEY,lease_until INTEGER,lease_token TEXT)').run();
    await db.prepare('CREATE TABLE computer_devices(id TEXT PRIMARY KEY,halted INTEGER)').run();
    await db.prepare('CREATE TABLE computer_commands(id TEXT PRIMARY KEY,device_id TEXT,status TEXT,plan_json TEXT)').run();
    for(const [id,status] of [['a','RUNNING'],['b','RUNNING'],['c','RUNNING'],['d','WAITING'],['e','COMPLETED']])
      await db.prepare('INSERT INTO work_dags VALUES(?,?,?)').bind(id,status,'private-work').run();
    await db.prepare('INSERT INTO work_dag_run_leases VALUES(?,?,?)').bind('a',now+1000,'private-lease').run();
    await db.prepare('INSERT INTO work_dag_run_leases VALUES(?,?,?)').bind('b',now,'private-expired').run();
    await db.prepare("INSERT INTO computer_devices VALUES('active',0),('halted',1)").run();
    for(const [id,device,status] of [['a','active','RUNNING'],['b','halted','PENDING'],['c','missing','RUNNING'],['d','active','SUCCEEDED']])
      await db.prepare('INSERT INTO computer_commands VALUES(?,?,?,?)').bind(id,device,status,'private-command').run();
    const coordination=await readCoordinationHealth(db,{now});
    assert.equal(coordination.work.running_with_lease,1);
    assert.equal(coordination.work.running_without_lease,2);
    assert.equal(coordination.companion_commands.active_on_halted_device,1);
    assert.equal(coordination.companion_commands.active_without_device,1);
    assert.equal(coordination.via.observed,false);
    const dashboard=buildHealthDashboard(healthyInput({coordination}));
    assert.ok(dashboard.alerts.some(x=>x.code==='MEL_WORK_REGISTER_ATTENTION'));
    assert.ok(dashboard.alerts.some(x=>x.code==='COMPANION_COMMAND_REGISTER_ATTENTION'));
    assert.doesNotMatch(JSON.stringify(dashboard),/private-/);
    await db.prepare('DROP TABLE work_dag_run_leases').run();
    const partial=await readCoordinationHealth(db,{now});
    assert.equal(partial.work.observed,false);
    assert.equal(partial.companion_commands.observed,true);
  } finally {db.close();}
});

test('cloud routing distinguishes fresh matching receipts from stale, orphan and inactive records without granting execution',async()=>{
  const {sqliteD1}=await import('../helpers/sqlite-d1.mjs');
  const db=sqliteD1();
  try{
    const now=Date.parse(NOW);
    await db.prepare('CREATE TABLE dev_bridge_state(bridge_id TEXT PRIMARY KEY,status TEXT,last_seen INTEGER,metadata_json TEXT)').run();
    await db.prepare('CREATE TABLE dev_jobs(id TEXT PRIMARY KEY,status TEXT,result_json TEXT)').run();
    const prep={created_at:NOW,candidate_sha:'a'.repeat(40)};
    for(const id of ['a','b','c','d','e','f']){
      await db.prepare('INSERT INTO dev_jobs VALUES(?,?,?)').bind(id,id==='e'?'COMPLETED':'TEACHER_APPROVED',JSON.stringify({bridge_preparation:prep,private:'forbidden-payload'})).run();
    }
    for(const [id,status,at,sha] of [['a','QUEUED',now,prep.candidate_sha],['b','CLOUD_UNAVAILABLE',now,prep.candidate_sha],['c','DISPATCHING',now-1800000,prep.candidate_sha],['d','QUEUED',now,'other-sha'],['e','QUEUED',now,prep.candidate_sha],['missing','QUEUED',now,prep.candidate_sha],['f','DISPATCHING',now,prep.candidate_sha]])
      await db.prepare('INSERT INTO dev_bridge_state VALUES(?,?,?,?)').bind('cloud-bridge-dispatch:'+id,status,at,JSON.stringify({job_id:id,package_created_at:NOW,candidate_sha:sha,private:'forbidden-receipt'})).run();
    const routing=await readRoutingHealth({DB:db,MEL_COMPANION_FALLBACK_ALLOWED:'true'},{now});
    assert.equal(routing.observed,true);
    assert.equal(routing.total,7);
    assert.equal(routing.queued,1);
    assert.equal(routing.cloud_unavailable,1);
    assert.equal(routing.stale,1);
    assert.equal(routing.unmatched,2);
    assert.equal(routing.inactive,1);
    assert.equal(routing.dispatching,1);
    const dashboard=buildHealthDashboard(healthyInput({routing}));
    const proof=dashboard.components.find(x=>x.id==='cloud_routing').evidence;
    assert.equal(proof.companion_fallback_configured,true);
    assert.equal(proof.fallback_execution_authorized,false);
    assert.equal(proof.execution_verified,false);
    assert.equal(proof.via_execution_verified,false);
    assert.doesNotMatch(JSON.stringify(dashboard),/forbidden-/);
    await db.prepare('DROP TABLE dev_jobs').run();
    assert.equal((await readRoutingHealth({DB:db},{now})).observed,false);
  }finally{db.close();}
});
