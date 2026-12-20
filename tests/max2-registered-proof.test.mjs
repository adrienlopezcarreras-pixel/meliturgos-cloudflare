import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {flattenRoadmap} from '../src/roadmap/master-roadmap.js';
import {ROADMAP_PROOF_SOURCES} from '../src/roadmap/roadmap-truth.js';
import {ROADMAP_RECERTIFICATION_PROFILES} from '../src/roadmap/runtime-recertification.js';
import {proofRecipeRoadmapItem} from '../src/roadmap/proof-recipe-contracts.js';
import {roadmapCodeMissionGoal} from '../src/evolution/roadmap-code-missions.js';
import {decodeMax2LocalPlanJson} from '../src/evolution/max2-local-plan-json.js';
import {createMax2LocalMentorRequest as prepare, validateMax2MentorResponse} from '../src/learning/mentor-engine.js';

import {copyFileSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {sqliteD1} from './helpers/sqlite-d1.mjs';
import {D1DevJobRepository} from '../src/dev/d1-dev-job-repository.js';

const root = new URL('../', import.meta.url);
const roadmap = flattenRoadmap();
const parent = roadmap.find(row => row.id === 'MEL-UI-AUDIT-01');
function inputs(row) {
  const item = proofRecipeRoadmapItem(row);
  const allowedPaths = [...item.code_paths, ...item.test_paths];
  const inspectedFiles = allowedPaths.map(path => {
    const file = new URL(path, root);
    return existsSync(file) ? {path, content:readFileSync(file, 'utf8')} : {path, content:'', absent_at_candidate:true};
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
    handler: 'async input=>{if(!env.DB)throw Error("MISSING_DB");return {ok:Boolean(env.DB)};}',
    test: `import test from 'node:test';
import assert from 'node:assert/strict';
import {createDefaultCapabilityBus} from '../src/capabilities/default-bus.js';
test('fixture',async()=>{
 const bus=createDefaultCapabilityBus({});
 assert.notEqual((await bus.execute('fixture.registered.verify',{})).ok,true);
 assert.equal(typeof bus.execute,'function');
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
    {handler:'async input=>{/* if (!env.DB) throw */ return {ok:true}}'},
    {handler:'async input=>{const unused=()=>{if(!env.DB)throw Error()};return {ok:true}}'},
    {handler:'async input=>{if(true) return {ok:true};/* input */}'},
    {handler:'async input=>{const data={env:1};if(data.env)return {ok:true}}'},
    {test:fake.test.replace("assert.equal(typeof bus.execute,'function');","").replace("test('fixture',async()=>{","test('outer',()=>test('fixture',async()=>{").replace(/}\);$/,'}));')},
    {test:"// ../src/capabilities/default-bus.js fixture.registered.verify test( assert.ok() assert.ok()"},
    {test:fake.test.replace('assert.notEqual','//assert.notEqual')},
    {test:fake.test.replace("assert.equal(typeof bus.execute,'function');","'assert.equal()';")},
  ])await assert.rejects(()=>validate(JSON.stringify({...fake,...patch})),{code:'MAX2_PROOF_EDITS_INVALID'});
  const compact = prepare(widePlan(parent));
  const other = await validateMax2MentorResponse({raw,request:compact,pathExists:async path=>existsSync(new URL(path,root))});
  assert.deepEqual(other.changes, result.changes);
  const dir = mkdtempSync(join(tmpdir(), 'max2-parent-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  writeFileSync(join(dir,'package.json'), '{"type":"module"}');
  for (const name of ['proof-recipe-contracts','roadmap-code-contracts','roadmap-code-acceptance']) {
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
