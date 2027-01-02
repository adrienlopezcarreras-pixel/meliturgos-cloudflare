import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {flattenRoadmap} from '../src/roadmap/master-roadmap.js';
import {ROADMAP_PROOF_SOURCES} from '../src/roadmap/roadmap-truth.js';
import {ROADMAP_RECERTIFICATION_PROFILES,supplementaryDiagnostic} from '../src/roadmap/runtime-recertification.js';
import {proofRecipeRoadmapItem} from '../src/roadmap/proof-recipe-contracts.js';
import {roadmapCodeMissionGoal} from '../src/evolution/roadmap-code-missions.js';
import {decodeMax2LocalPlanJson} from '../src/evolution/max2-local-plan-json.js';
import {createMax2LocalMentorRequest as prepare, validateMax2MentorResponse} from '../src/learning/mentor-engine.js';

import {copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {sqliteD1} from './helpers/sqlite-d1.mjs';
import {D1DevJobRepository} from '../src/dev/d1-dev-job-repository.js';
import {beforeRecipe} from './helpers/max2-before-recipe.mjs';

const root = new URL('../', import.meta.url);
function isolatedRoadmap(t){
  const base=mkdtempSync(join(tmpdir(),'max2-profiles-'));
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  mkdirSync(join(base,'diagnostics'));
  for(const name of ['core-reader-sample.js','core-release-evidence.js'])
    copyFileSync(new URL('src/diagnostics/'+name,root),join(base,'diagnostics',name));
  const dir=join(base,'roadmap');
  mkdirSync(dir);
  for(const name of ['founding-manifest.js','sovereignty-evidence.js'])
    copyFileSync(new URL('src/roadmap/'+name,root),join(dir,name));
  const portability=join(base,'portability');
  mkdirSync(portability);
  for(const name of ['prevalidated-alternative-registry.js','technical-sovereignty-live.js',
    'technical-sovereignty-inventory.js','technical-sovereignty.js'])
    copyFileSync(new URL('src/portability/'+name,root),join(portability,name));
  return dir;
}
const roadmap = flattenRoadmap();
const parent = roadmap.find(row => row.id === 'MEL-UI-AUDIT-01');
function inputs(row, {initial=false}={}) {
  const item = proofRecipeRoadmapItem(row);
  const allowedPaths = [...item.code_paths, ...item.test_paths];
  const inspectedFiles = allowedPaths.map(path => {
    const file = new URL(path, root);
    const content=existsSync(file) ? (initial ? beforeRecipe(row.id,path) : readFileSync(file,'utf8')) : null;
    return content===null ? {path, content:'', absent_at_candidate:true} : {path,content};
  });
  const approvedPlan = decodeMax2LocalPlanJson(JSON.stringify({
    DECISION:'IMPLEMENT', FICHIERS:allowedPaths[0], CHANGEMENTS:'audit behavior',
    REUTILISATION:'existing bus', TESTS:'negative cases', RISQUES:'side effects',
    ROLLBACK:'revert audit', CRITERES_DE_FIN:'two cases pass', LIVE_CHECKS:''
  }), 7, inspectedFiles);
  return {goal:roadmapCodeMissionGoal(item), approvedPlan, allowedPaths, inspectedFiles, planningVersion:7};
}

test('V7 prepares the registered roadmap and protects tests and profiles already present', () => {
  for (const row of roadmap) {
    if (!proofRecipeRoadmapItem(row)) continue;
    const input = inputs(row);
    if (ROADMAP_RECERTIFICATION_PROFILES[row.id] || !input.inspectedFiles[3].absent_at_candidate) {
      assert.throws(() => prepare(input), {code:'MAX2_PROOF_SCOPE_INVALID'}, row.id);
      continue;
    }
    const request = prepare(input);
    assert.equal(request.proofTarget, row.id);
    assert.equal(request.executionPolicy, 'LOCAL_ONLY');
    assert.equal(request.allowedPaths.includes(input.allowedPaths[2]), !ROADMAP_PROOF_SOURCES[row.id]);
    assert.ok(request.prompt.includes(input.goal) && request.prompt.includes(input.approvedPlan));
    for (const part of request.messages || [{content:request.prompt}]) assert.ok(Buffer.byteLength(part.content) <= 1900);
  }
});

test('V7 rejects invented parents, rewritten contracts, missing anchors and pre-existing targets', () => {
  const input = inputs(parent);
  for(const patch of [{proofResult:'other'},{proofResult:'ok-v1',planningVersion:6}])
    assert.throws(()=>prepare({...input,...patch}),{code:'MAX2_PROOF_SCOPE_INVALID'});
  const reject = change => {
    const copy = structuredClone(input);
    change(copy);
    assert.throws(() => prepare(copy), {code:'MAX2_PROOF_SCOPE_INVALID'});
  };
  reject(x => { x.goal = x.goal.replace(parent.code_paths[0], 'src/unknown.js'); });
  reject(x => { x.inspectedFiles[2].content = 'export const ROADMAP_PROOF_SOURCES = Object.freeze({});'; });
  reject(x => { x.inspectedFiles[2].content += '\n'+x.inspectedFiles[2].content; });
  reject(x => { x.inspectedFiles[2].content += '\n// "'+parent.id+'": assigned'; });
  reject(x => { x.inspectedFiles[3].absent_at_candidate = false; });
  reject(x => { x.inspectedFiles[1].content += '\n// "'+parent.id+'": assigned'; });
  reject(x => { x.allowedPaths[2] = 'src/unrelated.js'; });
  const fictitious = inputs({...parent, id:'MEL-FICTITIOUS'});
  fictitious.inspectedFiles[2].content += "\n// 'MEL-FICTITIOUS'";
  assert.throws(() => prepare(fictitious), {code:'MAX2_PROOF_SCOPE_INVALID'});
});

test('the proposed source needs a completed verification and its matching audit on this revision', async t => {
  const request = prepare(inputs(parent));
  const capability = 'fixture.registered.verify';
  const raw = JSON.stringify({
    id: capability,
    handler: 'async input=>{if(!env?.DB)throw Error("MISSING_DB");return {ok:Boolean(env.DB)};}',
    test: `import test from 'node:test';
import assert from 'node:assert/strict';
import {createDefaultCapabilityBus} from '../src/capabilities/default-bus.js';
test('fixture',async()=>{
 const bus=createDefaultCapabilityBus({env:{DB:{}}});
 assert.equal((await bus.execute('fixture.registered.verify',{})).ok,true);
 await assert.rejects(createDefaultCapabilityBus({}).execute('fixture.registered.verify',{}),/MISSING_DB/);
});`
  });
  const result = await validateMax2MentorResponse({
    raw, request, pathExists: async path => existsSync(new URL(path, root))
  });
  assert.deepEqual(result.changes.map(c => c.path), request.allowedPaths);
  const validate = text => validateMax2MentorResponse({
    raw:text, request, pathExists: async path => existsSync(new URL(path, root))
  });
  const fence = body => '```json\r\n'+body+'\r\n```';
  assert.deepEqual((await validate(fence(raw))).changes, result.changes);
  for(const body of ['outside '+fence(raw), fence(raw)+' end', fence(raw)+'\n'+fence(raw),
    fence(raw.replace('{','{"id":"other.verify",')), fence(raw).replace('json','js')]){
    await assert.rejects(() => validate(body), {code:'MAX2_PROOF_EDITS_INVALID'});
  }
  const copy={id:'name.verify',handler:'async input=>{...}',test:'...'};
  for(const sample of [copy,...Object.entries(copy).map(([k,v])=>({...JSON.parse(raw),[k]:v}))]){
    for(const body of [JSON.stringify(sample),fence(JSON.stringify(sample))]){
      await assert.rejects(()=>validate(body), {code:'MAX2_PROOF_TEMPLATE_COPIED'});
    }
  }
  for(const body of [JSON.stringify(copy)+' trailing',JSON.stringify(copy).replace('{','{"test":"other",')]){
    await assert.rejects(()=>validate(body),{code:'MAX2_PROOF_EDITS_INVALID'});
  }
  const fake=JSON.parse(raw);
  for(const patch of [
    {handler:'async input=>{if(!env?.flag)throw Error();return {ok:"true"}}'},
    {handler:'async input=>{if(!env?.flag)throw Error();return {value:true}}'},
    {handler:'async input=>{if(!env?.flag)throw Error();return {ok:true,other:true}}'},
    {handler:'async input=>{if(!env?.flag)throw Error();return {ok:false}}'},
    {handler:'async input=>{if(!input.flag)return {ok:false};return {ok:true}}'},
    {handler:'async input=>{if(!env?.flag)throw Error();return true}'},
    {handler:'async input=>{/* if (!env.DB) throw */ return {ok:true}}'},
    {handler:'async input=>{const unused=()=>{if(!env.DB)throw Error()};return {ok:true}}'},
    {handler:'async input=>{if(true) return {ok:true};/* input */}'},
    {handler:'async input=>{const data={env:1};if(data.env)return {ok:true}}'},
    {test:fake.test.replace("test('fixture',async()=>{","test('outer',()=>test('fixture',async()=>{").replace(/}\);$/,'}));')},
    {test:fake.test.replace("await assert.rejects(createDefaultCapabilityBus({}).execute('fixture.registered.verify',{}),/MISSING_DB/);","'assert.rejects()';")},
    {test:fake.test.replace("assert.equal","//assert.equal")},
    {test:fake.test.replace("await assert.rejects","//await assert.rejects")},
    {test:fake.test.replace("await assert.rejects","assert.rejects")},
    {test:fake.test.replace("await assert.rejects","if(false)await assert.rejects")},
    {test:fake.test.replace("await assert.rejects","return; await assert.rejects")},
    {test:fake.test.replace("await assert.rejects","const unused=async()=>await assert.rejects")},
    {test:fake.test.replace("createDefaultCapabilityBus({}).execute","bus.execute")},
    {test:fake.test.replace("fixture.registered.verify","other.capability")},
    {test:fake.test.replace("node:test","./not-a-runner.js")},
    {test:fake.test.replace("node:assert/strict","./not-an-assertion.js")},
    {test:fake.test.replace("test('fixture'","test.skip('fixture'")},
    {test:fake.test.replace("'fixture',async","'fixture',{skip:true},async")},
    {test:fake.test.replace("assert.equal((await bus.execute('fixture.registered.verify',{})).ok,true);","assert.ok(true);")},
    {test:fake.test.replace("assert.equal((await bus.execute('fixture.registered.verify',{})).ok,true);","assert.equal(typeof bus.execute,'function');")},
    {test:fake.test.replace("async()=>{","async()=>{const assert={equal(){},rejects(){}};")},
    {test:fake.test.replace("createDefaultCapabilityBus({}).execute('fixture.registered.verify',{})","Promise.reject(Error('MISSING_DB'))")},
    {test:fake.test.replace("assert.equal((await bus.execute('fixture.registered.verify',{})).ok,true);","assert.notEqual((await bus.execute('fixture.registered.verify',{})).ok,true);")},
    {test:fake.test.replace("createDefaultCapabilityBus({}).execute('fixture.registered.verify',{})","createDefaultCapabilityBus({}).execute('another.handler',{})")},
    {test:fake.test.replace("const bus=createDefaultCapabilityBus({env:{DB:{}}});","const bus={execute:async()=>({ok:true})};")},
    {test:"// ../src/capabilities/default-bus.js fixture.registered.verify test( assert.ok() assert.ok()"},
  ])await assert.rejects(()=>validate(JSON.stringify({...fake,...patch})),{code:'MAX2_PROOF_EDITS_INVALID'});
  const compact = prepare(widePlan(parent));
  const other = await validateMax2MentorResponse({raw,request:compact,pathExists:async path=>existsSync(new URL(path,root))});
  assert.deepEqual(other.changes, result.changes);
  const dir=isolatedRoadmap(t);
  writeFileSync(join(dir,'package.json'), '{"type":"module"}');
  for (const name of ['proof-recipe-contracts','roadmap-code-contracts','roadmap-code-acceptance','removed-council']) {
    copyFileSync(new URL('src/roadmap/'+name+'.js', root), join(dir,name+'.js'));
  }
  // Load only the two deterministic registry edits. No generated handler or test runs here.
  const control = new URL('src/evolution/autonomy-control.js', root).href;
  for (const change of result.changes.slice(1,3)) {
    writeFileSync(join(dir,change.path.split('/').pop()), change.content.replace('../evolution/autonomy-control.js', control));
  }
  const {computeRoadmapTruth,REVISION_BOUND_RECERTIFICATIONS} = await import(pathToFileURL(join(dir,'roadmap-truth.js')));
  assert.ok(REVISION_BOUND_RECERTIFICATIONS.includes(parent.id));
  const db = sqliteD1();
  t.after(() => db.close());
  const repo = new D1DevJobRepository(db);
  await repo.init();
  const sha='a'.repeat(40), now=Date.now();
  const read = async (deployedSha=sha) => (await computeRoadmapTruth(db,[{items:[parent]}],{now:now+1000,deployedSha})).items[parent.id].truth;
  assert.equal(await read(), 'UNPROVEN');
  const event_id = crypto.randomUUID();
  const audit = status => db.prepare('INSERT INTO audit_logs(timestamp,action,details_json,created_at) VALUES(?,?,?,?)')
    .bind(now,'capability_bus',JSON.stringify({capability,status,event_id}),status==='FAILED'?now+500:now).run();
  await audit('SUCCEEDED');
  assert.notEqual(await read(), 'VERIFIED_LIVE');
  const job = await repo.create({id:'registered-test',requested_by:'mel-autonomy',goal:'verify registered parent',
    optional_context:{roadmap_id:parent.id,work_mode:'VERIFY_RUNTIME'}});
  await repo.update(job.id, {status:'COMPLETED',result_json:{runtime_recertification:{
    schema:'mel.roadmap-runtime-recertification/v1',status:'VERIFIED',revision:'2026-11-06-runtime-v1',
    roadmap_id:parent.id, capability, deployed_sha:sha,execution_id:event_id,audit_id:1,at:now,external_acceptance_verified:false
  }}});
  assert.equal(await read(), 'VERIFIED_LIVE');
  assert.notEqual(await read('b'.repeat(40)), 'VERIFIED_LIVE');
  await audit('FAILED');
  assert.equal(await read(), 'BROKEN');

  // Cross the real bus, owner checks, audit sink and recertification on a
  // separate DB. The descriptor is data. The fixture handler is authored here.
  const DB=sqliteD1({maintenanceFence:true});
  t.after(()=>DB.close());
  await DB.prepare('CREATE TABLE audit_logs(id INTEGER PRIMARY KEY,timestamp INTEGER,action TEXT,path TEXT,details_json TEXT,client_ip TEXT,user_agent TEXT,request_method TEXT,response_status INTEGER,error_message TEXT,duration_ms INTEGER,created_at INTEGER)').run();
  await DB.prepare('INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)')
    .bind('mel-autonomy-control',Date.now(),'MAX_AUTONOMY',JSON.stringify({paused:false,max_autonomy:true,owner_control_version:1})).run();
  const liveRepo=new D1DevJobRepository(DB);
  const queued=await liveRepo.create({id:'audited-check',requested_by:'mel-autonomy',goal:'verify registered parent',
    optional_context:{roadmap_id:parent.id,work_mode:'VERIFY_RUNTIME'}});
  const planning=await liveRepo.update(queued.id,{status:'PLANNING'},{expected:queued});
  const {executeRuntimeRecertification}=await import(pathToFileURL(join(dir,'runtime-recertification.js')));
  const {createGen2Runtime}=await import('../src/core/orchestrator/gen2-runtime.js');
  const env={DB,MEL_DEPLOYED_GIT_SHA:sha};
  const runtime=createGen2Runtime({env});
  const marker='bus.discover({"id":"fixture.registered.verify"';
  const descriptor=result.changes[0].content.split(marker)[1]?.split(', (async input=>')[0];
  const definition=JSON.parse('{"id":"fixture.registered.verify"'+descriptor);
  const fixture=async input=>{if(!env?.DB)throw Error("MISSING_DB");return {ok:Boolean(env.DB)};};
  assert.equal(fixture.toString(),JSON.parse(raw).handler);
  runtime.bus.discover(definition,fixture);
  const receipt=await executeRuntimeRecertification(env,liveRepo,planning,{createRuntime:async()=>runtime});
  assert.equal(receipt.status,'VERIFIED',receipt.code);
  const check=async deployedSha=>(await computeRoadmapTruth(DB,[{items:[parent]}],{deployedSha})).items[parent.id];
  assert.equal((await check(sha)).truth,'VERIFIED_LIVE');
  assert.equal((await check(sha)).proofs[0].job_id,queued.id);
  assert.notEqual((await check('b'.repeat(40))).truth,'VERIFIED_LIVE');
  await DB.prepare("UPDATE audit_logs SET details_json=json_set(details_json,'$.event_id',?) WHERE id=?")
    .bind(crypto.randomUUID(),receipt.job.result_json.runtime_recertification.audit_id).run();
  assert.notEqual((await check(sha)).truth,'VERIFIED_LIVE');
});

test('a V7 diagnostic cannot replace the original receipts or unlock dependents from its own success',async t=>{
  const row=roadmap.find(r=>r.id==='GEN2-06');
  const request=prepare({...inputs(row,{initial:true}),proofResult:'ok-v1'});
  const capability='fixture.supplementary.verify';
  const raw=JSON.stringify({
    id:capability,handler:'async input=>{if(!env?.DB)throw Error("MISSING_DB");return {ok:Boolean(env.DB)};}',
    test:`import test from 'node:test';
import assert from 'node:assert/strict';
import {createDefaultCapabilityBus} from '../src/capabilities/default-bus.js';
test('fixture',async()=>{
 const bus=createDefaultCapabilityBus({env:{DB:{}}});
 assert.equal((await bus.execute('fixture.supplementary.verify',{})).ok,true);
 await assert.rejects(createDefaultCapabilityBus({}).execute('fixture.supplementary.verify',{}),/MISSING_DB/);
});`
  });
  const result=await validateMax2MentorResponse({raw,request,pathExists:async path=>existsSync(new URL(path,root))});
  const dir=isolatedRoadmap(t);
  writeFileSync(join(dir,'package.json'),'{"type":"module"}');
  for(const name of ['proof-recipe-contracts','roadmap-code-contracts','roadmap-code-acceptance','roadmap-truth','removed-council'])
    copyFileSync(new URL('src/roadmap/'+name+'.js',root),join(dir,name+'.js'));
  // Only the deterministic profile insertion is loaded. Neither the handler
  // nor the proposed test is evaluated. An independent fixture runs the bus.
  const profile=result.changes.find(c=>c.path==='src/roadmap/runtime-recertification.js');
  const control=new URL('src/evolution/autonomy-control.js',root).href;
  writeFileSync(join(dir,'runtime-recertification.js'),profile.content.replace('../evolution/autonomy-control.js',control));
  const {computeRoadmapTruth}=await import(pathToFileURL(join(dir,'roadmap-truth.js')));
  const {isCurrentRuntimeRecertificationJob:accepted,executeRuntimeRecertification:execute,
    withRuntimeRecertification:plan,readPlannedEvolutionTruth:reload}=await import(pathToFileURL(join(dir,'runtime-recertification.js')));
  const DB=sqliteD1({maintenanceFence:true});
  t.after(()=>DB.close());
  const repo=new D1DevJobRepository(DB);
  await repo.init();
  await DB.prepare('INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)')
    .bind('mel-autonomy-control',Date.now(),'MAX_AUTONOMY',JSON.stringify({paused:false,max_autonomy:true,owner_control_version:1})).run();
  const queued=await repo.create({id:'extra-proof',requested_by:'mel-autonomy',goal:'verify registered parent',
    optional_context:{roadmap_id:row.id,work_mode:'VERIFY_RUNTIME'}});
  const planning=await repo.update(queued.id,{status:'PLANNING'},{expected:queued});
  const {createGen2Runtime}=await import('../src/core/orchestrator/gen2-runtime.js');
  const sha='a'.repeat(40),env={DB,MEL_DEPLOYED_GIT_SHA:sha};
  const runtime=createGen2Runtime({env});
  const marker='bus.discover({"id":"fixture.supplementary.verify"';
  const descriptor=result.changes[0].content.split(marker)[1]?.split(', (async input=>')[0];
  const definition=JSON.parse('{"id":"fixture.supplementary.verify"'+descriptor);
  const fixture=async input=>{if(!env?.DB)throw Error("MISSING_DB");return {ok:Boolean(env.DB)};};
  assert.equal(fixture.toString(),JSON.parse(raw).handler);
  runtime.bus.discover(definition,fixture);
  const receipt=await execute(env,repo,planning,{createRuntime:async()=>runtime});
  assert.equal(receipt.status,'VERIFIED',receipt.code);
  const read=async (deployedSha=sha)=>computeRoadmapTruth(DB,[{items:[row]}],{deployedSha});
  const pending=await read();
  assert.equal(accepted(receipt.job,pending),false,'diagnostic alone must not certify conversation access');
  assert.equal(accepted(receipt.job,null),false);
  assert.equal(pending.items[row.id].truth,'PARTIAL_LIVE');
  assert.equal(plan([row],pending)[0].status,'BLOCKED_EXTERNAL','do not replay a successful diagnostic to manufacture absent receipts');
  // Use the isolated profile in the real supervisor and activity projection.
  const load=async file=>{
    const url=new URL('src/evolution/'+file+'.js',root);
    const content=readFileSync(url,'utf8').replace(/from '(\.\.?\/[^']+)'/g,(_,name)=>
      "from '"+(name==='../roadmap/runtime-recertification.js'?'./runtime-recertification.js':new URL(name,url).href)+"'");
    const path=join(dir,file+'.js');
    writeFileSync(path,content);
    return import(pathToFileURL(path));
  };
  const {AutonomySupervisor}=await load('autonomy-supervisor');
  const {describeJob,jobPipeline}=await load('autonomy-activity');
  const before=plan([{...row,depends_on:[]}],{available:true,items:{[row.id]:{truth:'UNPROVEN'}}});
  const supervisor=new AutonomySupervisor({repository:repo,roadmap:before});
  const blocked=await supervisor.state({runtimeTruth:pending});
  assert.equal(blocked.next,null);
  assert.deepEqual(blocked.outstandingRoadmapIds,[row.id]);
  assert.ok(!blocked.completedIds.includes(row.id) && !blocked.verifiedDependencyIds.includes(row.id));
  assert.match(describeJob(receipt.job,Date.now(),pending).status_text,/Diagnostic réussi/);
  assert.equal(jobPipeline(receipt.job,pending).at(-1).state,'blocked');
  const audit=(id,status='SUCCEEDED')=>DB.prepare('INSERT INTO audit_logs(timestamp,action,details_json,created_at) VALUES(?,?,?,?)')
    .bind(Date.now(),'capability_bus',JSON.stringify({capability:id,status,event_id:crypto.randomUUID()}),Date.now()).run();
  await audit('conversation.list');
  assert.equal(accepted(receipt.job,await read()),false);
  await audit('conversation.get');
  const good=await reload(env,[{id:row.id,mode:'VERIFY_RUNTIME'}]);
  assert.equal(accepted(receipt.job,good),true);
  assert.equal(good.items[row.id].truth,'VERIFIED_LIVE');
  const verified=await supervisor.state({runtimeTruth:good});
  assert.ok(verified.completedIds.includes(row.id) && verified.verifiedDependencyIds.includes(row.id));
  assert.ok(jobPipeline(receipt.job,good).every(step=>step.done));
  assert.deepEqual(good.items[row.id].proofs.map(p=>p.id).sort(),['conversation.get','conversation.list',capability]);
  assert.equal(accepted({...receipt.job,id:'different'},good),false);
  const moved=await read('b'.repeat(40));
  assert.equal(accepted(receipt.job,moved),false);
  assert.equal(moved.items[row.id].truth,'PARTIAL_LIVE');
  assert.equal(plan([row],moved)[0].mode,'VERIFY_RUNTIME');
  assert.equal((await supervisor.state({runtimeTruth:moved})).next?.id,row.id);
  await audit('conversation.list','FAILED');
  assert.equal(accepted(receipt.job,await read()),false);
  await DB.prepare("UPDATE audit_logs SET details_json=json_set(details_json,'$.event_id',?) WHERE id=?")
    .bind(crypto.randomUUID(),receipt.job.result_json.runtime_recertification.audit_id).run();
  assert.equal(plan([row],await read())[0].mode,'VERIFY_RUNTIME');
});

test('one SQL join checks all supplementary profiles without sharing proof across parents',async t=>{
  const rows=roadmap.filter(row=>ROADMAP_PROOF_SOURCES[row.id] && proofRecipeRoadmapItem(row) &&
    (supplementaryDiagnostic(row.id) ||
    (!ROADMAP_RECERTIFICATION_PROFILES[row.id] && inputs(row).inspectedFiles[3].absent_at_candidate)));
  assert.ok(rows.some(r=>r.id==='GEN2-06'));
  const dir=isolatedRoadmap(t);
  writeFileSync(join(dir,'package.json'),'{"type":"module"}');
  for(const name of ['proof-recipe-contracts','roadmap-code-contracts','roadmap-code-acceptance','roadmap-truth','removed-council'])
    copyFileSync(new URL('src/roadmap/'+name+'.js',root),join(dir,name+'.js'));
  const control=new URL('src/evolution/autonomy-control.js',root).href;
  const file=readFileSync(new URL('src/roadmap/runtime-recertification.js',root),'utf8');
  const anchor='export const ROADMAP_RECERTIFICATION_PROFILES = Object.freeze({';
  const tools=rows.map((r,i)=>ROADMAP_RECERTIFICATION_PROFILES[r.id]||'fixture.extra.'+i+'.verify');
  const assignments=rows.map((r,i)=>ROADMAP_RECERTIFICATION_PROFILES[r.id]?'':JSON.stringify(r.id)+':'+JSON.stringify(tools[i])+',').join('\n');
  writeFileSync(join(dir,'runtime-recertification.js'),file.replace('../evolution/autonomy-control.js',control).replace(anchor,anchor+'\n'+assignments));
  const {computeRoadmapTruth}=await import(pathToFileURL(join(dir,'roadmap-truth.js')));
  const DB=sqliteD1(),repo=new D1DevJobRepository(DB);
  t.after(()=>DB.close());
  await repo.init();
  const sha='a'.repeat(40),at=Date.now();
  for(const [i,row] of rows.entries()){
    const execution_id=crypto.randomUUID(),capability=tools[i];
    const audit=await DB.prepare('INSERT INTO audit_logs(timestamp,action,details_json,created_at) VALUES(?,?,?,?)')
      .bind(at,'capability_bus',JSON.stringify({capability,status:'SUCCEEDED',event_id:execution_id}),at).run();
    const job=await repo.create({id:'extra-'+i,requested_by:'mel-autonomy',goal:'test software verification',
      optional_context:{roadmap_id:row.id,work_mode:'VERIFY_RUNTIME'}});
    const proof={schema:'mel.roadmap-runtime-recertification/v1',status:'VERIFIED',revision:'2026-11-06-runtime-v1',
      roadmap_id:row.id,capability,deployed_sha:i%4===0?'b'.repeat(40):sha,execution_id:i%4===1?crypto.randomUUID():execution_id,
      audit_id:audit.meta.last_row_id,at,external_acceptance_verified:false};
    await repo.update(job.id,{status:i%4===2?'FAILED':'COMPLETED',result_json:{runtime_recertification:proof}});
  }
  const prepare=DB.prepare.bind(DB);
  let joins=0;
  DB.prepare=sql=>{if(sql.includes('JOIN audit_logs a ON')) joins++;return prepare(sql);};
  const result=await computeRoadmapTruth(DB,[{items:rows}],{deployedSha:sha});
  assert.equal(joins,1);
  for(const [i,row] of rows.entries()){
    const item=result.items[row.id],source=ROADMAP_PROOF_SOURCES[row.id];
    // GEN2-16 is intentionally not certifiable from historical job/audit
    // records. Even a matching supplementary profile is not independent
    // evidence of actual module qualification. Keep its synthetic row in
    // the SQL join to ensure it cannot contribute proof to another parent.
    if (row.id==='GEN2-16') {
      assert.equal(item.truth,'UNPROVEN',row.id);
      assert.equal(item.reason,'MODULE_LAB_INDEPENDENT_PROOF_REQUIRED',row.id);
      assert.equal(item.last_proof_at,null,row.id);
      assert.deepEqual(item.proofs,[],row.id);
      continue;
    }
    assert.deepEqual(item.proofs.map(p=>p.id),[tools[i],...(source.capabilities||[]),
      ...(source.requiredCapabilities||[]),...(source.computerActions||[]),
      ...(source.registryProof?[source.registryProof]:[])],row.id);
    if(row.id==='MEL-SOV-01'){
      const registry=item.proofs.find(p=>p.kind==='registry');
      assert.equal(registry.id,'sovereignty.live.layers');
      assert.equal(registry.ok,0);
      assert.equal(registry.error,'SOVEREIGNTY_REGISTRY_UNAVAILABLE');
    }
    assert.equal(item.proofs[0].job_id,i%4===3?'extra-'+i:undefined,row.id);
    assert.equal(item.truth,i%4===3?'PARTIAL_LIVE':'UNPROVEN',row.id);
  }
});

function widePlan(row, letter='é') {
  const request = inputs(row);
  const fields = ['CHANGEMENTS','REUTILISATION','TESTS','RISQUES','ROLLBACK','CRITERES_DE_FIN'];
  const plan = Object.fromEntries(fields.map(key => [key,letter.repeat(48)]));
  const raw = JSON.stringify({...plan,DECISION:'IMPLEMENT',FICHIERS:request.allowedPaths[0],LIVE_CHECKS:''});
  return {...request, approvedPlan:decodeMax2LocalPlanJson(raw,7,request.inspectedFiles)};
}

test('multibyte V7 plans retain every byte of the goal, the decision and the inspected edit sites',()=>{
  let split = 0;
  for (const row of roadmap) {
    if (ROADMAP_RECERTIFICATION_PROFILES[row.id] || !proofRecipeRoadmapItem(row)) continue;
    const input = widePlan(row);
    if (!input.inspectedFiles[3].absent_at_candidate) continue;
    const request = prepare(input);
    const upgraded=prepare({...input,proofResult:'ok-v1'});
    assert.match(upgraded.prompt,/ok:boolean/);
    const parts=upgraded.messages??[{content:upgraded.prompt}];
    assert.ok(parts.every(m=>Buffer.byteLength(m.content)<=1900),row.id);
    assert.ok(parts.reduce((n,m)=>n+Buffer.byteLength(m.content),0)<=2400,row.id);
    assert.ok(upgraded.prompt.includes(input.goal)&&upgraded.prompt.includes(input.approvedPlan));
    assert.deepEqual(prepare(input),request,'historical messages must be stable');
    const messages = request.messages || [{role:'user', content:request.prompt}];
    assert.ok(messages.every(m => Buffer.byteLength(m.content) <= 1900), row.id);
    assert.ok(messages.reduce((n,m)=>n+Buffer.byteLength(m.content),0) <= 2400);
    if (messages.length === 3) split++;
    assert.equal(messages[0].role, 'system');
    assert.doesNotMatch(messages[0].content,/é|DECISION|ROADMAP-PROOF-/);
    assert.equal(messages.slice(1).map(m => m.content).join('\n'), input.goal+'\n'+input.approvedPlan);
    for(const f of request.visible.slice(0,-1)){
      assert.ok(messages[0].content.includes(f.content));
      assert.equal(request.files.find(g=>g.path===f.path).content.split(f.content).length,2);
    }
  }
  assert.ok(split>0);
});

test('V7 rejects an oversized contract and an ambiguous compact insertion point',()=>{
  assert.throws(()=>prepare(widePlan(parent,'🌐')), {code:'MAX2_LOCAL_MENTOR_CONTEXT_TOO_LARGE'});
  const request = widePlan(parent);
  request.inspectedFiles[0].content += '\n// { audit });';
  assert.throws(()=>prepare(request), {code:'MAX2_PROOF_SCOPE_INVALID'});
});

test('V7 exercises the actual proposed contract on the real bus with an authored positive and negative fixture',async()=>{
  // The only executable JS here is the test author's own function. Model
  // responses go to the parser and are never evaluated in this process.
  const {createDefaultCapabilityBus:factory}=await import('../src/capabilities/default-bus.js');
  const seen=[];
  const handlerFor=env=>async input=>{
    if(!env?.evidence)throw Error('MISSING_EVIDENCE');
    return {ok:env.evidence===true};
  };
  const createDefaultCapabilityBus=({env}={})=>{
    const bus=factory({env,audit:async event=>seen.push(event.status)});
    bus.discover(definition,handlerFor(env));
    return bus;
  };
  const check=async()=>{
    const id='fixture.case.verify';
    const hit=await createDefaultCapabilityBus({env:{evidence:true}}).execute(id,{},{owner:'max2-test',permissions:[]});
    assert.deepStrictEqual(hit,{ok:true});
    await assert.rejects(()=>createDefaultCapabilityBus().execute(id,{},{owner:'max2-test',permissions:[]}),/MISSING_EVIDENCE/);
  };
  const module="import {test} from 'node:test';import {strict as assert} from 'node:assert';"+
    "import {createDefaultCapabilityBus} from '../src/capabilities/default-bus.js';test('verify',"+check.toString()+");";
  const request=prepare(inputs(parent));
  const run=source=>validateMax2MentorResponse({
    raw:JSON.stringify({id:'fixture.case.verify',handler:handlerFor().toString(),test:source}),request,
    pathExists:async path=>existsSync(new URL(path,root))
  });
  const prepared=await run(module);
  assert.equal(prepared.changes.at(-1).content.trimStart(),module);
  const marker='bus.discover({"id":"fixture.case.verify"';
  const descriptor=prepared.changes[0].content.split(marker)[1]?.split(', (async input=>')[0];
  const definition=JSON.parse('{"id":"fixture.case.verify"'+descriptor);
  await check();
  assert.deepEqual(seen,['STARTED','SUCCEEDED','STARTED','FAILED']);
  const {validate}=await import('../src/security/validation.js');
  for(const [output,code] of [[{},'MISSING_FIELD'],[{ok:'true'},'INVALID_TYPE'],[{ok:true,other:1},'UNKNOWN_FIELD']])
    assert.throws(()=>validate(output,definition.output_schema),{code});
  await assert.rejects(()=>run(module.replace('hit,{ok:true}','hit,{ok:false}')),{code:'MAX2_PROOF_EDITS_INVALID'});
  const context="{owner:'max2-test',permissions:[]}";
  const missing=module.replaceAll(','+context,'');
  assert.equal((await run(missing)).changes.at(-1).content.trimStart(),module);
  assert.equal((await run(missing.replace("test('verify'","test('vérifié 🎯'"))).changes.at(-1).content.trimStart(),module.replace("test('verify'","test('vérifié 🎯'"));
  for(const actor of ['{}',"{owner:''}","{owner:'max2-test',permissions:['write']}","{owner:'test',...ctx}","undefined"])
    await assert.rejects(()=>run(module.replace(context,actor)),{code:'MAX2_PROOF_EDITS_INVALID'});
  await assert.rejects(()=>run(module.replace('execute(id,{}','execute(id,{extra:true}')),{code:'MAX2_PROOF_EDITS_INVALID'});
});

test('compact V7 code keeps both tests and the normal proposal validator for GEN2-06',async()=>{
 const {compactProofMessages,expandProofFixture}=await import('../src/learning/max2-compact-proof.js');
 const input=inputs(roadmap.find(r=>r.id==='GEN2-06'),{initial:true});
 const request=prepare({...input,proofResult:'ok-v1'});
 const messages=compactProofMessages(request,input.goal,input.approvedPlan);
 assert.equal(messages[1].content,input.goal);
 assert.equal(messages[2].content,input.approvedPlan);
 assert.match(messages[0].content,/two keys/);
 assert.ok(messages.reduce((n,x)=>n+Buffer.byteLength(x.content),0)<=2400);
 const model={handler:'async input=>{if(!env.history?.length)throw Error("EMPTY");return {ok:env.history.some(row=>row.id==="a")}}',
  fixture:{history:[{id:'a'}]}};
 const raw=expandProofFixture(JSON.stringify(model),request);
 const pathExists=async path=>existsSync(new URL(path,root));
 const proposal=await validateMax2MentorResponse({raw,request,pathExists});
 const regression=proposal.changes.find(x=>x.path===input.allowedPaths.at(-1)).content;
 assert.ok(regression.includes('assert.deepEqual')&&regression.includes('await assert.rejects'));
 assert.equal((regression.match(/owner:'max2-test'/g)||[]).length,2);
 for(const body of ['{}',JSON.stringify({...model,fixture:{}}),JSON.stringify({...model,edits:[]}),
    '{"handler":"x","fixture":{"__proto__":{}}}', '{"handler":"x","handler":"a","fixture":{"v":1}}']){
  assert.throws(()=>expandProofFixture(body,request),{code:'MAX2_PROOF_EDITS_INVALID'});
 }
 for(const handler of ['async input=>{return {ok:true}}','not JS']){
  await assert.rejects(validateMax2MentorResponse({
   raw:expandProofFixture(JSON.stringify({...model,handler}),request),request,pathExists
  }),{code:'MAX2_PROOF_EDITS_INVALID'});
 }
});

test('a reviewed V7 repair can provide a predicate but cannot supply test code or an unguarded success',async()=>{
 const {compactProofMessages,expandProofFixture}=await import('../src/learning/max2-compact-proof.js');
 const {validateProofSource}=await import('../src/learning/max2-proof-edits.js');
 const input=inputs(roadmap.find(r=>r.id==='GEN2-06'),{initial:true});
 const request=prepare({...input,proofResult:'ok-v1'});
 const format='check-fixture-v2';
 const messages=compactProofMessages(request,input.goal,input.approvedPlan,format);
 assert.match(messages[0].content,/Previous proposal failed validation/);
 assert.equal(messages[1].content,input.goal);
 assert.ok(messages.reduce((n,x)=>n+Buffer.byteLength(x.content),0)<=2400);
 const fixture={history:[{id:'a'}]};
 const expand=check=>expandProofFixture(JSON.stringify({check,fixture}),request,format);
 for(const check of ['env.history?.length > 0','env.history && env.history[0].id === "a"']){
  const raw=expand(check);
  const compiled=validateProofSource(raw);
  assert.match(compiled.handler,/EVIDENCE_MISSING/);
  assert.ok(compiled.handler.includes(check));
  assert.equal((compiled.regression.match(/owner:'max2-test'/g)||[]).length,2);
  assert.ok(compiled.regression.includes('assert.deepEqual')&&compiled.regression.includes('await assert.rejects'));
  const proposal=await validateMax2MentorResponse({raw,request,pathExists:async p=>existsSync(new URL(p,root))});
  assert.equal(proposal.changes.at(-1).path,input.allowedPaths.at(-1));
 }
 for(const check of ['true','env','env.history || true','env.history = 1','env.history++','env.history()',
  'env.constructor','env["__proto__"]','env.history[process.exit()]','env.history) ; throw 1; (true','env.foo;eval("test")']){
  assert.throws(()=>expand(check),{code:'MAX2_PROOF_EDITS_INVALID'});
 }
 const raw=JSON.stringify({check:'env.history',fixture});
 assert.throws(()=>expandProofFixture(raw,request),{code:'MAX2_PROOF_EDITS_INVALID'});
 assert.throws(()=>expandProofFixture(raw,request,'unknown'),{code:'MAX2_PROOF_EDITS_INVALID'});
 assert.throws(()=>expandProofFixture(JSON.stringify({check:'env.x',fixture,test:'bad'}),request,format),
  {code:'MAX2_PROOF_EDITS_INVALID'});
});

test('a second-pass pair stays scoped to its new review and preserves the exact predicate and both tests',async()=>{
 const {compactProofMessages,expandProofFixture}=await import('../src/learning/max2-compact-proof.js');
 const {validateProofSource}=await import('../src/learning/max2-proof-edits.js');
 const input=inputs(roadmap.find(r=>r.id==='GEN2-06'),{initial:true});
 const request=prepare({...input,proofResult:'ok-v1'});
 const messages=compactProofMessages(request,input.goal,input.approvedPlan,'pair-v3');
 assert.match(messages[0].content,/JSON array of length 2/);
 assert.deepEqual(messages.slice(1).map(x=>x.content),[input.goal,input.approvedPlan]);
 assert.ok(messages.reduce((n,x)=>n+Buffer.byteLength(x.content),0)<=2400);
 const check='env.history?.length > 0',fixture={history:[{id:'a'}]};
 const encode=(value,format='pair-v3')=>expandProofFixture(JSON.stringify(value),request,format);
 const raw=encode([check,fixture]);
 assert.equal(raw,encode({check,fixture},'check-fixture-v2'));
 assert.match(validateProofSource(raw).regression,/await assert.rejects/);
 for(const invalid of [{check,fixture},[check],[check,fixture,'extra'],['true',fixture],['env.history()',fixture],
    [check,{}],[null,fixture],[check,[]],[check,{constructor:1}]]){
  assert.throws(()=>encode(invalid),{code:'MAX2_PROOF_EDITS_INVALID'});
 }
 for(const old of ['handler-fixture-v1','check-fixture-v2'])
  assert.throws(()=>encode([check,fixture],old),{code:'MAX2_PROOF_EDITS_INVALID'});
});
