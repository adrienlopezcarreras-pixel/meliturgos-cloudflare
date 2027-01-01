import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { computeRoadmapTruth, classifyRoadmapItem, ROADMAP_PROOF_SOURCES } from '../src/roadmap/roadmap-truth.js';
import { MASTER_ROADMAP, flattenRoadmap } from '../src/roadmap/master-roadmap.js';

async function db() {
  const d = sqliteD1();
  await d.prepare('CREATE TABLE audit_logs(id INTEGER PRIMARY KEY, action TEXT, details_json TEXT, created_at INTEGER, timestamp INTEGER, path TEXT, client_ip TEXT, user_agent TEXT, request_method TEXT, response_status INTEGER, error_message TEXT, duration_ms INTEGER)').run();
  await d.prepare('CREATE TABLE computer_commands(id TEXT PRIMARY KEY,device_id TEXT,session_id TEXT,plan_json TEXT,status TEXT,created_at INTEGER,claimed_at INTEGER,finished_at INTEGER,result_json TEXT,error_code TEXT)').run();
  return d;
}
const now = Date.parse('2026-10-17T12:00:00Z');
async function exec(d, capability, status, ageMs = 3600_000, error = null, baseTime = now) {
  await d.prepare('INSERT INTO audit_logs(action,details_json,created_at) VALUES(?,?,?)').bind('capability_bus', JSON.stringify({ capability, status, error_code: error }), baseTime - ageMs).run();
}

test('roadmap status comes from real production executions, not from the declared label', async () => {
  const d = await db();
  await exec(d, 'code.read', 'SUCCEEDED');
  await exec(d, 'gmail.messages.search', 'SUCCEEDED');
  await exec(d, 'calendar.events.read', 'FAILED', 3600_000, 'GOOGLE_CALENDAR_REAUTH_REQUIRED');
  await exec(d, 'augmentio.fanout', 'FAILED', 3600_000, 'NO_ZERO_COST_PROVIDER_AVAILABLE');
  await exec(d, 'model.council', 'SUCCEEDED', 10 * 86_400_000); // older than 7 days: not a current proof
  await d.prepare('INSERT INTO computer_commands VALUES(?,?,?,?,?,?,?,?,?,?)').bind('c1', 'pc', 's', JSON.stringify({ steps: [{ action: 'cursor.move' }, { action: 'pointer.click' }] }), 'SUCCEEDED', now - 1000, null, now - 900, '{}', null).run();
  const truth = await computeRoadmapTruth(d, MASTER_ROADMAP, { now });
  assert.equal(truth.available, true);
  assert.equal(truth.total, flattenRoadmap().length);
  assert.equal(truth.items['MEL-CODE-01'].truth, 'VERIFIED_LIVE');
  assert.equal(truth.items['GEN2-33'].truth, 'PARTIAL_LIVE', 'Gmail works, calendar fails, tasks/drive never ran');
  assert.equal(truth.items['MEL-AUG-01'].truth, 'BROKEN');
  assert.equal(truth.items['MEL-AUG-01'].proofs[0].error, 'NO_ZERO_COST_PROVIDER_AVAILABLE');
  assert.equal(truth.items['GEN2-05'].truth, 'UNPROVEN', 'retired Council cannot be current proof');
  assert.equal(truth.items['GEN2-05'].reason,'COUNCIL_RETIRED');
  assert.equal(truth.items['GEN2-02'].truth, 'UNPROVEN', 'registered verifier without production run is not certification');
  assert.equal(truth.items['GEN2-30'].proofs.find(p => p.id === 'pointer.click').ok, 1, 'second step of a multi-step PC command counts');
  assert.ok(truth.verified_live_percent < 100, 'the real percentage is no longer 100 %');
  assert.equal(truth.counts.VERIFIED_LIVE + truth.counts.PARTIAL_LIVE + truth.counts.BROKEN + truth.counts.UNPROVEN + truth.counts.DECLARED, truth.total);
  d.close();
});

test('every proof source points to a real roadmap item', () => {
  const ids = new Set(flattenRoadmap().map(i => i.id));
  for (const id of Object.keys(ROADMAP_PROOF_SOURCES)) assert.ok(ids.has(id), id);
});

test('without a database the roadmap says so instead of inventing a status', async () => {
  assert.deepEqual(await computeRoadmapTruth(null, MASTER_ROADMAP), { available: false, reason: 'ROADMAP_TRUTH_DB_UNAVAILABLE' });
  const empty = classifyRoadmapItem('MEL-CODE-01', { capabilities: new Map(), computer: new Map() });
  assert.equal(empty.truth, 'UNPROVEN');
});

test('Teacher diagnostic and historical Council receipts cannot certify a real external round-trip', () => {
  const success = { ok: 1, ko: 0, last_ok: now, last_ko: null, error: null };
  const evidence = { capabilities: new Map([['council.teacher-escalation.verify', success]]), computer: new Map() };
  assert.equal(classifyRoadmapItem('MEL-COUNCIL-03', evidence).truth, 'UNPROVEN');
  evidence.capabilities.set('teacher.escalation.verify', success);
  const result = classifyRoadmapItem('MEL-COUNCIL-03', evidence);
  assert.equal(result.truth, 'PARTIAL_LIVE');
  assert.deepEqual(result.proofs.map(proof => proof.id), ['teacher.escalation.verify', 'teacher.external-roundtrip']);
  assert.equal(result.proofs[1].ok, 0);
});

test('roadmap.read returns the real truth next to the declared roadmap', async () => {
  const { createDefaultCapabilityBus } = await import('../src/capabilities/default-bus.js');
  const d = await db();
  // Runtime bus uses the real clock; keep the fixture inside its proof window.
  await exec(d, 'code.read', 'SUCCEEDED', 60_000, null, Date.now());
  const bus = createDefaultCapabilityBus({ env: { DB: d } });
  const payload = await bus.execute('roadmap.read', {}, { owner: 'test', permissions: [] });
  assert.equal(payload.summary.complete, 133, 'historical certifications remain unchanged');
  assert.ok(payload.summary.percent_complete < 100, 'founder, manifesto, weekly audits and chat acceptance goals remain open');
  const founder = payload.phases.find(phase => phase.id === 'P16');
  const manifesto = payload.phases.find(phase => phase.id === 'P17');
  assert.equal(founder.items.length, 7);
  assert.equal(founder.items.some(item => item.id === 'MEL-FOUNDER-04'), false, 'retired Council objective is not an active founder goal');
  assert.equal(founder.items.some(item => item.status === 'DONE_VERIFIED'), false);
  assert.equal(manifesto.items.length, 6);
  assert.equal(manifesto.items.some(item => item.status === 'DONE_VERIFIED'), false);
  assert.equal(payload.truth.available, true);
  assert.equal(payload.truth.items['MEL-CODE-01'].truth, 'VERIFIED_LIVE');
  d.close();
});

// 30/10: FOUNDER-01 was delivered by MAX with a verified code receipt yet the
// roadmap kept « Déclaré, sans preuve »: only runtime capabilities were read.
test('a MAX-delivered objective with a verified acceptance receipt is proven; an unaccepted one is not', async () => {
  const { ROADMAP_CODE_CONTRACT_REVISION } = await import('../src/roadmap/roadmap-code-contracts.js');
  const d = await db();
  await d.prepare('CREATE TABLE dev_jobs(id TEXT PRIMARY KEY,status TEXT,requested_by TEXT,files_json TEXT,optional_context TEXT,result_json TEXT,updated_at INTEGER)').run();
  const sha = 'f'.repeat(40), branch = 'candidate/mel-clean-autonomy';
  const ci = { verified: true, workflow: 'full-candidate-ci', run_id: 41076058090, head_sha: sha, head_branch: branch, conclusion: 'success' };
  const contract = { code_paths: ['src/api/agent-tools.js', 'src/api/connected-data-intent.js', 'src/capabilities/google-workspace-capabilities.js'], test_paths: ['tests/native-chat-connected-replay.test.mjs'] };
  const result = {
    roadmap_code_acceptance: { schema: 'mel.roadmap-code-acceptance/v1', status: 'VERIFIED', roadmap_id: 'MEL-FOUNDER-01', contract_revision: ROADMAP_CODE_CONTRACT_REVISION,
      candidate_sha: sha, candidate_branch: branch, ci_run_id: ci.run_id, ...contract, verification: 'VERIFY_EXISTING', external_acceptance_verified: false },
    autonomy_completion: { status: 'VERIFIED', candidate_sha: sha, candidate_branch: branch, ci, mel_implementation: { verified: true, providers_attempted: 2 } },
    verify_existing: { status: 'VERIFIED', candidate_sha: sha },
  };
  const insert = (id, roadmapId, res) => d.prepare('INSERT INTO dev_jobs VALUES(?,?,?,?,?,?,?)').bind(id, 'COMPLETED', 'mel-autonomy', '[]',
    JSON.stringify({ roadmap_id: roadmapId, roadmap_contract_revision: ROADMAP_CODE_CONTRACT_REVISION }), JSON.stringify(res), now - 1000).run();
  await insert('founder-01', 'MEL-FOUNDER-01', result);
  // Same receipt, but the verification was never recorded: not accepted.
  await insert('founder-04', 'MEL-FOUNDER-04', { ...result, roadmap_code_acceptance: { ...result.roadmap_code_acceptance, roadmap_id: 'MEL-FOUNDER-04' }, verify_existing: { status: 'WAITING_VERIFICATION', candidate_sha: sha } });
  const phases = [{ items: [{ id: 'MEL-FOUNDER-01' }, { id: 'MEL-FOUNDER-04' }] }];
  const truth = await computeRoadmapTruth(d, phases, { now });
  assert.equal(truth.items['MEL-FOUNDER-01'].truth, 'VERIFIED_LIVE');
  assert.equal(truth.items['MEL-FOUNDER-01'].proofs[0].id, 'full-candidate-ci#41076058090');
  assert.notEqual(truth.items['MEL-FOUNDER-04'].truth, 'VERIFIED_LIVE');
  // An accepted CI receipt remains history after seven days, but is not
  // present-tense LIVE proof of the current deployment.
  await d.prepare('UPDATE dev_jobs SET updated_at = ? WHERE id = ?').bind(now - 8 * 86_400_000, 'founder-01').run();
  const expired = await computeRoadmapTruth(d, phases, { now });
  assert.notEqual(expired.items['MEL-FOUNDER-01'].truth, 'VERIFIED_LIVE');
});

test('a code receipt never certifies an objective that has a runtime proof source', async () => {
  const { ROADMAP_CODE_CONTRACT_REVISION } = await import('../src/roadmap/roadmap-code-contracts.js');
  const d = await db();
  await d.prepare('CREATE TABLE dev_jobs(id TEXT PRIMARY KEY,status TEXT,requested_by TEXT,files_json TEXT,optional_context TEXT,result_json TEXT,updated_at INTEGER)').run();
  const sha = 'a'.repeat(40);
  const result = {
    roadmap_code_acceptance: { schema: 'mel.roadmap-code-acceptance/v1', status: 'VERIFIED', roadmap_id: 'MEL-CODE-01', contract_revision: ROADMAP_CODE_CONTRACT_REVISION,
      candidate_sha: sha, candidate_branch: 'candidate/mel-clean-autonomy', ci_run_id: 9, code_paths: ['src/api/agent-tools.js'], test_paths: ['tests/native-chat-connected-replay.test.mjs'], external_acceptance_verified: false },
    autonomy_completion: { status: 'VERIFIED', candidate_sha: sha, candidate_branch: 'candidate/mel-clean-autonomy', ci: { verified: true, workflow: 'full-candidate-ci', run_id: 9, head_sha: sha, head_branch: 'candidate/mel-clean-autonomy', conclusion: 'success' }, mel_implementation: { verified: true, providers_attempted: 2 } },
    verify_existing: { status: 'VERIFIED', candidate_sha: sha },
  };
  await d.prepare('INSERT INTO dev_jobs VALUES(?,?,?,?,?,?,?)').bind('code-01', 'COMPLETED', 'mel-autonomy', '[]',
    JSON.stringify({ roadmap_id: 'MEL-CODE-01', roadmap_contract_revision: ROADMAP_CODE_CONTRACT_REVISION }), JSON.stringify(result), now - 1000).run();
  const hidden = await computeRoadmapTruth(d, [{ items: [{ id: 'MEL-CODE-01' }] }], { now });
  assert.notEqual(hidden.items['MEL-CODE-01'].truth, 'VERIFIED_LIVE');
  await exec(d, 'code.read', 'FAILED', 1000, 'CODE_READ_RUNTIME_FAILURE');
  const broken = await computeRoadmapTruth(d, [{ items: [{ id: 'MEL-CODE-01' }] }], { now });
  assert.equal(broken.items['MEL-CODE-01'].truth, 'BROKEN');
  d.close();
});

// 01/11: 85 DONE_VERIFIED items had no proof source, so they read
// « Déclaré, sans preuve » for ever and MEL could not rely on them.
test('every proof source names a real roadmap item and real registered capabilities', async () => {
  const { ROADMAP_PROOF_SOURCES } = await import('../src/roadmap/roadmap-truth.js');
  const { flattenRoadmap } = await import('../src/roadmap/master-roadmap.js');
  const { readdir, readFile } = await import('node:fs/promises');
  const ids = new Set(flattenRoadmap().map(item => item.id));
  // Capabilities are registered across src/, not only in src/capabilities.
  const registered = new Set();
  const walk = async dir => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = dir + '/' + entry.name;
      if (entry.isDirectory()) { await walk(path); continue; }
      if (!entry.name.endsWith('.js')) continue;
      for (const match of (await readFile(path, 'utf8')).matchAll(/id: *'([a-z][a-z0-9._-]+)'/g)) registered.add(match[1]);
    }
  };
  await walk('src');
  for (const [itemId, source] of Object.entries(ROADMAP_PROOF_SOURCES)) {
    assert.ok(ids.has(itemId), `${itemId} n'existe pas dans la feuille de route`);
    for (const capability of source.capabilities || []) {
      // An invented capability would be a proof that can never run: worse than no proof.
      assert.ok(registered.has(capability), `${itemId} cite une capacité inexistante : ${capability}`);
    }
  }
});

test('unmapped historical DONE_VERIFIED items are exactly the explicitly retired Council objectives', async () => {
  const { ROADMAP_PROOF_SOURCES } = await import('../src/roadmap/roadmap-truth.js');
  const { flattenRoadmap } = await import('../src/roadmap/master-roadmap.js');
  const unproven = flattenRoadmap().filter(item => !ROADMAP_PROOF_SOURCES[item.id] && item.status === 'DONE_VERIFIED');
  assert.deepEqual(unproven.map(item => item.id).sort(), ['GEN2-05','MEL-COUNCIL-01','MEL-COUNCIL-02']);
});

test('a newer execution failure revokes an older VERIFIED_LIVE proof',async()=>{
 const d=await db();
 await exec(d,'code.read','SUCCEEDED',3600_000);
 await exec(d,'code.read','FAILED',60000,'CODE_READ_RUNTIME_FAILURE');
 let truth=await computeRoadmapTruth(d,MASTER_ROADMAP,{now});
 assert.equal(truth.items['MEL-CODE-01'].truth,'BROKEN');
 await exec(d,'code.read','SUCCEEDED',1000);
 truth=await computeRoadmapTruth(d,MASTER_ROADMAP,{now});
 assert.equal(truth.items['MEL-CODE-01'].truth,'VERIFIED_LIVE');
 d.close();
});

test('D1 counts more than 500 successful multi-step computer commands without dropping late actions', async () => {
  const d = await db();
  const plan = JSON.stringify({steps:[{action:'cursor.move'},{action:'pointer.click'}]});
  for(let i=0;i<505;i++){
    await d.prepare('INSERT INTO computer_commands VALUES(?,?,?,?,?,?,?,?,?,?)')
      .bind('all-steps-'+i,'pc','session',plan,'SUCCEEDED',now-3000-i,null,now-1000-i,'{}',null).run();
  }
  const truth = await computeRoadmapTruth(d,[{items:[{id:'GEN2-30'}]}],{now});
  const pointer = truth.items['GEN2-30'].proofs.find(p=>p.id==='pointer.click');
  assert.equal(pointer.ok,505,'all 505 successful secondary steps must be counted');
  d.close();
});

test('a failed multi-step computer command does not falsely mark later planned steps as executed', async () => {
  const d = await db();
  const plan = JSON.stringify({steps:[{action:'keyboard.type'},{action:'pointer.click'}]});
  await d.prepare('INSERT INTO computer_commands VALUES(?,?,?,?,?,?,?,?,?,?)')
    .bind('failed-sequence','pc','session',plan,'FAILED',now-3000,null,now-1000,'{}','PC_COMMAND_FAILED').run();
  const truth = await computeRoadmapTruth(d,[{items:[{id:'GEN2-30'}]}],{now});
  const pointer = truth.items['GEN2-30'].proofs.find(p=>p.id==='pointer.click');
  const firstAction = truth.items['GEN2-30'].proofs.find(p=>p.id==='keyboard.type');
  assert.equal(pointer?.ok ?? 0,0);
  assert.equal(pointer?.ko ?? 0,0,'unreached second step must not be treated as a failure');
  assert.equal(firstAction.ko,1);
  d.close();
});


test('even recent Council successes or accepted legacy code receipts cannot recertify retired objectives',()=>{
  const success={ok:1,ko:0,last_ok:now,last_ko:null};
  const ids=['GEN2-05','MEL-COUNCIL-01','MEL-COUNCIL-02'];
  const evidence={capabilities:new Map([['model.council',success],['council.state-of-play',success]]),computer:new Map(),delivered:new Map(ids.map(id=>[id,success]))};
  for(const id of ids){
    assert.equal(ROADMAP_PROOF_SOURCES[id],undefined);
    assert.deepEqual(classifyRoadmapItem(id,evidence),{truth:'UNPROVEN',reason:'COUNCIL_RETIRED',last_proof_at:null,proofs:[]});
  }
});

test('latest failures carry their own error and future or malformed rows cannot certify work', async t => {
  const d = await db();
  t.after(() => d.close());
  await exec(d, 'augmentio.fanout', 'FAILED', 200, 'ZZ_OLD');
  await exec(d, 'augmentio.fanout', 'FAILED', 100, 'AA_NEW');
  await exec(d, 'augmentio.fanout', 'SUCCEEDED', -5);
  await d.prepare("INSERT INTO audit_logs(action,details_json,created_at) VALUES('capability_bus','bad',?)").bind(now).run();
  for (const [age, error] of [[200,'ZZ_OLD'],[100,'AA_NEW'],[-1,null]]) {
    await d.prepare('INSERT INTO computer_commands(id,plan_json,status,created_at,finished_at,error_code) VALUES(?,?,?,?,?,?)')
      .bind(String(age),JSON.stringify({steps:[{action:'ui.snapshot'}]}),error?'FAILED':'SUCCEEDED',now-300,now-age,error).run();
  }
  const {items} = await computeRoadmapTruth(d, MASTER_ROADMAP, {now});
  for (const id of ['MEL-AUG-01','GEN2-30']) {
    assert.equal(items[id].truth, 'BROKEN');
    const proof = items[id].proofs.find(p => p.ko);
    assert.deepEqual([proof.ok,proof.ko,proof.error,proof.last_ko],[0,2,'AA_NEW',now-100]);
  }
  await exec(d,'augmentio.fanout','FAILED',1,null);
  assert.equal((await computeRoadmapTruth(d,MASTER_ROADMAP,{now})).items['MEL-AUG-01'].proofs[0].error,null);
});

test('roadmap snapshot reads existing evidence without running proofs or caching', async t => {
  const router = (await import('../src/router.js')).default;
  const d = await db();
  t.after(() => d.close());
  const env = { DB:d, MELITURGOS_USER:'fixture', MELITURGOS_PASSWORD:'isolated', MEL_DEPLOYED_GIT_SHA:'a'.repeat(40) };
  const read = () => router.fetch(new Request('https://mel.test/api/gen2/roadmap?snapshot=1',
    {headers:{authorization:'Basic '+btoa('fixture:isolated')}}),env,{});
  const response = await read();
  assert.equal(response.status,200);
  assert.match(response.headers.get('cache-control'),/no-store/);
  const payload = await response.json();
  assert.equal(payload.source.deployed_sha,env.MEL_DEPLOYED_GIT_SHA);
  assert.equal(payload.truth.total,flattenRoadmap().length);
  assert.equal(payload.truth.counts.VERIFIED_LIVE,0);
  const second = await (await read()).json();
  assert.equal(second.truth.items['GEN2-60'].truth,'UNPROVEN');
  assert.equal(second.truth.counts.VERIFIED_LIVE,0);
  const events=(await d.prepare('SELECT action,details_json FROM audit_logs').all()).results;
  assert.deepEqual(events.map(event=>JSON.parse(event.details_json).status),['SUCCEEDED','SUCCEEDED']);
  for(const event of events){
    assert.equal(event.action,'capability_bus');
    assert.equal(JSON.parse(event.details_json).capability,'roadmap.snapshot.read');
  }
  env.DB = null;
  assert.equal((await read()).status,503);
});
