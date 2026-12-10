import test from 'node:test';
import assert from 'node:assert/strict';
import {auditWorkflowFanout as audit} from '../scripts/ci/audit-workflow-fanout.mjs';
const a='a'.repeat(40),b='b'.repeat(40);
const run=(id,patch={})=>({id,run_attempt:1,name:'Windows',workflow_id:5,head_sha:a,head_branch:'fix/batch',head_repository:{full_name:'owner/repo'},event:'pull_request',status:'completed',conclusion:'success',created_at:'2026-12-10T17:00:00Z',...patch});
test('distinct revisions are not duplicate launches; count cancellation without inferring cost',()=>{
 const r=audit({total_count:100,workflow_runs:[run(1,{conclusion:'cancelled'}),run(2,{head_sha:b,created_at:'2026-12-10T17:01:00Z'}),run(3,{head_sha:b,name:'Linux',workflow_id:6})]});
 assert.equal(r.export_total_count,100);assert.equal(r.export_rows,3);
 const [x]=r.branches;assert.equal(x.revisions,2);assert.equal(x.run_ids,3);assert.equal(x.cancelled_attempts,1);assert.equal(x.cancelled_pct,33.33);assert.equal(x.repeated_workflow_sha_run_ids,0);assert.equal(x.elapsed_seconds,60);
});
test('rerun attempts and repeated run identities are distinct metrics',()=>{
 const r=run(1);const [x]=audit([r,r,run(1,{run_attempt:2}),run(2)]).branches;
 assert.equal(x.run_ids,2);assert.equal(x.observed_attempts,3);assert.equal(x.additional_observed_attempts,1);assert.equal(x.repeated_workflow_sha_run_ids,1);
});
test('forks, branches and manual runs are not conflated',()=>{
 const rows=[run(1),run(2,{head_repository:{full_name:'fork/repo'}}),run(3,{head_branch:'fix/other'}),{event:'workflow_dispatch'}];
 assert.equal(audit(rows).branches.length,3);assert.equal(audit(rows,{branch:'fix/batch'}).branches.length,2);
});
test('reject inconsistent observations and malformed PR identity',()=>{
 assert.throws(()=>audit([run(1),run(1,{head_sha:b})]),/INCONSISTENT_RUN_IDENTITY/);
 for(const patch of [{id:0},{head_sha:'invalid'},{created_at:'bad'},{run_attempt:0}])assert.throws(()=>audit([run(1,patch)]),/INVALID_RUN_IDENTITY/);
 assert.throws(()=>audit({}),/INVALID_RUN_EXPORT/);
});
test('queued and in-progress runs remain distinct; empty exports stay empty',()=>{
 const [x]=audit([run(1,{status:'queued',conclusion:null}),run(2,{status:'in_progress',conclusion:null})]).branches;
 assert.deepEqual(x.statuses,{in_progress:1,queued:1});assert.equal(x.cancelled_attempts,0);assert.deepEqual(audit([]).branches,[]);
});
