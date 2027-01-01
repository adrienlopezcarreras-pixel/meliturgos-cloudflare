import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { cloudReady, cloudStep } from '../src/max3/cloud.js';
import { cloudPlan, cloudCoverage } from '../src/max3/cloud-plan.js';
import { isOidcBridgeCall } from '../src/core/dev-bridge-auth.js';

const sha='a'.repeat(40);
const env={MEL_AUTONOMY_ENGINE:'MAX3_ONLY',MAX3_ASSIGNMENT_ENABLED:'false',MAX3_CLOUD_ENABLED:'true'};
const owner={source:'owner-ui-launch-gate',reason:'owner-max-autonomy',max_autonomy:true,paused:false,
  owner_control_version:4,launch_approved_sha:sha,launch_gate_digest:'b'.repeat(64),status:'MAX_AUTONOMY'};
const actor={run_id:3,sha};
const snapshot=['mel-autonomy-control',20,owner.status,owner.source,JSON.stringify(owner)];
const ids=['MEL-LIFE-01','MEL-AUDIT-02'];
const claim={action:'claim',version:4};
const finish={action:'finish',id:ids[0],version:4,outcome:'TESTED'};
function fixture(t) {
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  sql.exec('CREATE TABLE dev_bridge_state(bridge_id TEXT PRIMARY KEY,last_seen INTEGER,status TEXT,metadata_json TEXT);CREATE TABLE dev_jobs(status TEXT)');
  sql.prepare('INSERT INTO dev_bridge_state VALUES(?,?,?,?)').run(snapshot[0],20,owner.status,snapshot[4]);
  const db={prepare:q=>({bind:(...args)=>({first:async()=>sql.prepare(q).get(...args)})})};
  return {sql,step:(body=claim,run_id=3,now=100)=>cloudStep(db,{...actor,run_id},body,snapshot,ids,now)};
}
test('cloud requires owner approval for this exact revision, with no device execution',()=>{
  assert.ok(cloudReady(env,owner,sha));
  assert.ok(cloudReady(env,{...owner,source:'verified-release-restore'},sha),
    'an approved verified release may restore the exact-SHA MAX3 grant');
  const releaseOwner={...owner,source:'owner-release-command',reason:'owner-start-after-verified-release'};
  assert.ok(cloudReady(env,releaseOwner,sha),'the verified owner release command authorizes this exact SHA');
  for (const change of [{paused:true},{repair:{}},{repair_invalid:true},{owner_stopped:true},{max_autonomy:false},
    {source:'owner-ui'},{launch_gate_digest:null},{owner_control_version:0},{launch_approved_sha:'c'.repeat(40)},
    {source:'owner-release-command'},{reason:'owner-start-after-verified-release'}])
    assert.equal(cloudReady(env,{...owner,...change},sha),false);
  for (const change of [{paused:true},{owner_stopped:true},{repair:{}},{launch_gate_digest:null},
    {owner_control_version:0},{launch_approved_sha:'c'.repeat(40)},{reason:'owner-delivery-17'}])
    assert.equal(cloudReady(env,{...releaseOwner,...change},sha),false);
  for(const change of [{MAX3_ASSIGNMENT_ENABLED:'true'},{MAX3_CLOUD_ENABLED:'false'},{MEL_AUTONOMY_ENGINE:'MAX2_ONLY'}])
    assert.equal(cloudReady({...env,...change},owner,sha),false);
});
test('dedicated bridge accepts only the OIDC request shape for verification',()=>{
  const call=headers=>isOidcBridgeCall(new Request('https://example.org/api/dev-bridge/max3-cloud',{headers}));
  assert.equal(call({}),false);
  assert.equal(call({'x-mel-github-oidc':'x',authorization:'Bearer x'}),false);
  assert.equal(call({'x-mel-github-oidc':'x'}),true);
});
test('single flight, one claim per run, no forged or duplicate completion',async t=>{
  const {step}=fixture(t);
  assert.equal((await step()).id,ids[0]);
  assert.equal((await step(claim,4)).status,'IDLE');
  assert.equal((await step(finish,4)).status,'DENIED');
  for(const change of [{version:9},{outcome:'DONE_VERIFIED'},{id:'other'}])
    assert.equal((await step({...finish,...change})).status,'DENIED');
  assert.equal((await step(finish)).status,'RECORDED');
  assert.equal((await step(finish)).status,'DENIED');
  assert.equal((await step()).status,'IDLE');
  assert.equal((await step(claim,4)).id,ids[1]);
});
for(const [reason,query] of [
  ['STOP',"UPDATE dev_bridge_state SET metadata_json='{}' WHERE bridge_id='mel-autonomy-control'"],
  ['maintenance',"INSERT INTO dev_bridge_state VALUES('mel-global-maintenance-fence',1,'PAUSED','{}')"],
  ['device',"INSERT INTO dev_jobs VALUES('MAX3_ASSIGNED')"]])
  test(reason+' blocks both admission and completion',async t=>{
    const a=fixture(t),b=fixture(t);
    await a.step();
    a.sql.exec(query);b.sql.exec(query);
    assert.equal((await a.step(finish)).status,'DENIED');
    assert.deepEqual(await b.step(),{status:'IDLE',reason:query.includes('maintenance')?'MAINTENANCE':query.includes('dev_jobs')?'DEVICE_BUSY':'CONTROL_CHANGED'});
  });
test('expired claims are bounded and old receipts are rejected',async t=>{
  const {step}=fixture(t);
  for(let n=0;n<3;n++) assert.equal((await step(claim,3+n,100+n*2000000)).id,ids[0]);
  assert.equal((await step(finish,3,4000200)).status,'DENIED');
  assert.equal((await step(claim,6,6000100)).id,ids[1]);
});
test('plan only admits reviewed tests, and edits require closed dependencies',()=>{
  const plan=cloudPlan();
  assert.ok(plan.length>0);
  assert.equal(new Set(plan.map(t=>t.id)).size,plan.length);
  const uiAudit=plan.find(t=>t.id==='MEL-UI-AUDIT-03');
  assert.equal(uiAudit?.priority,'P2','MEL-UI-AUDIT-03 stays in the low-priority tail');
  const row={mode:'IMPLEMENT',id:ids[0],status:'IN_PROGRESS',contract_revision:'1',
    code_paths:['src/continuity/life-contingency.js'],test_paths:['tests/life-contingency.test.mjs'],depends_on:['P']};
  assert.equal(cloudPlan([row])[0].edit,null);
  assert.ok(cloudPlan([row,{id:'P',status:'DONE_VERIFIED'}])[0].edit);
  for (const change of [{status:'BLOCKED_HUMAN'},{proof_recipe_only:true},{test_paths:['tests/../bad.test.mjs']}])
    assert.deepEqual(cloudPlan([{...row,...change}]),[]);
});
test('the cloud endpoint refuses missing identity before accessing storage',async()=>{
  const {cloudRequest}=await import('../src/max3/cloud-api.js');
  const url='https://example.org/api/dev-bridge/max3-cloud';
  assert.equal((await cloudRequest(new Request(url),env)).status,405);
  const post=headers=>cloudRequest(new Request(url,{method:'POST',headers,body:'{}'}),env);
  assert.equal((await post({})).status,403);
  assert.equal((await post({'x-mel-github-oidc':'invalid'})).status,403);
});

import {cloudStopReason} from '../src/max3/cloud.js';
test('STOP is authoritative and diagnostics never reflect arbitrary owner data',()=>{
  assert.equal(cloudStopReason(env,owner,sha),null);
  for(const [delta,expected] of [
    [{paused:true,owner_stopped:true},'OWNER_STOP'],
    [{paused:true,reason:'NEW_RELEASE_AWAITING_OWNER_LAUNCH'},'AWAITING_OWNER_LAUNCH'],
    [{paused:true},'PAUSED'],
    [{launch_approved_sha:'c'.repeat(40)},'APPROVAL_SHA_MISMATCH'],
    [{reason:'private'},'CONTROL_NOT_READY']
  ])assert.equal(cloudStopReason(env,{...owner,...delta},sha),expected);
  assert.equal(cloudStopReason({},owner,sha),'CLOUD_DISABLED');
  assert.equal(cloudStopReason(env,owner,''),'DEPLOYMENT_UNKNOWN');
});
test('two distinct missions finish once and explicit IDLE reasons explain the queue',async t=>{
  const {step}=fixture(t);
  assert.equal((await step()).id,ids[0]);
  assert.equal((await step(claim,4)).reason,'CLOUD_BUSY');
  assert.equal((await step(finish)).status,'RECORDED');
  assert.equal((await step()).reason,'RUN_ALREADY_USED');
  assert.equal((await step(claim,4)).id,ids[1]);
  assert.equal((await step({...finish,id:ids[1],outcome:'PROPOSAL_TESTED'},4)).status,'RECORDED');
  assert.equal((await step(claim,5)).reason,'NO_ELIGIBLE_TASK');
});
test('proposal publication requires exact live receipt, owner version, lease and maintenance clearance',async t=>{
  const {sql}=fixture(t);
  const known=['MEL-AUDIT-06'];
  const run=(body,run_id=8,now=100)=>cloudStep({prepare:q=>({bind:(...args)=>({first:async()=>sql.prepare(q).get(...args)})})},
    {...actor,run_id},body,snapshot,known,now,known);
  const verify={action:'verify-proposal',id:known[0],digest:'f'.repeat(64),version:4};
  assert.equal((await run(claim)).status,'CLAIMED');
  assert.equal((await run(verify)).status,'DENIED');
  assert.equal((await run({...verify,action:'finish',outcome:'TESTED'})).status,'DENIED');
  assert.equal((await run({...verify,action:'finish',outcome:'PROPOSAL_TESTED'})).status,'RECORDED');
  assert.equal((await run(verify)).status,'VERIFIED');
  for(const body of [{digest:'0'.repeat(64)},{version:5},{id:ids[1]}])
    assert.equal((await run({...verify,...body})).status,'DENIED');
  assert.equal((await run(verify,9)).status,'DENIED');
  assert.equal((await run(verify,8,1800100)).status,'DENIED');
  sql.exec("INSERT INTO dev_bridge_state VALUES('mel-global-maintenance-fence',100,'PAUSED','{}')");
  assert.equal((await run(verify)).status,'DENIED');
});

test('full registry coverage keeps missing proofs distinct from work authorization',async()=>{
  const {flattenRoadmap}=await import('../src/roadmap/master-roadmap.js');
  const rows=flattenRoadmap(), coverage=cloudCoverage(rows);
  assert.deepEqual(coverage.map(r=>r.id),rows.map(r=>r.id));
  assert.equal(coverage.filter(r=>['BASELINE_ONLY','IMPLEMENT'].includes(r.route)).length,cloudPlan().length);
  assert.ok(coverage.every(r=>r.route!=='VERIFIED'));
  const closed=coverage.find(r=>r.route==='RECHECK');
  assert.equal(cloudCoverage(rows,{available:true,items:{[closed.id]:{truth:'VERIFIED_LIVE'}}}).find(r=>r.id===closed.id).route,'VERIFIED');
  for(const t of cloudPlan())assert.equal(t.canEdit,t.blockedBy.length===0);
});
