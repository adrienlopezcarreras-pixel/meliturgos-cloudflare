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

const job=(id,run_id,patch={})=>({id,run_id,run_attempt:1,name:'package',status:'completed',conclusion:'success',runner_name:'GitHub Actions 1',labels:['windows-latest'],started_at:'2026-12-10T17:00:00Z',completed_at:'2026-12-10T17:02:00Z',...patch});
const page=(run_id,jobs,patch={})=>({run_id,run_attempt:1,total_count:jobs.length,jobs,...patch});
test('sum measured runner time, including completed jobs of a cancelled workflow, without billing inference',()=>{
 const rows=[run(1,{conclusion:'cancelled'}),run(2,{head_sha:b})];
 const jobExports=[page(1,[job(11,1),job(12,1,{conclusion:'cancelled',completed_at:'2026-12-10T17:01:00Z'})]),page(2,[job(21,2,{labels:['ubuntu-latest']})])];
 const x=audit(rows,{jobExports}).branches[0].runner_usage;
 assert.equal(x.runner_seconds,300);assert.equal(x.cancelled_job_seconds,60);assert.equal(x.runner_seconds_on_cancelled_runs,180);
 assert.equal(x.measured_jobs,3);assert.equal(x.complete_coverage,true);assert.equal(x.by_runner_label[0].label,'windows-latest');assert.equal(x.by_runner_label[0].runner_seconds,180);
 assert.equal(x.by_workflow[0].runner_seconds,300);
});
test('mark partial pages, missing attempts, skipped jobs and unknown runner intervals without fabricating time',()=>{
 const rows=[run(1),run(2,{run_attempt:2}),run(3)];
 const jobExports=[page(1,[job(11,1,{conclusion:'skipped',runner_name:null}),job(12,1,{runner_name:null}),job(13,1,{completed_at:null})],{total_count:4}),page(3,[job(31,3,{status:'in_progress',conclusion:null})])];
 const x=audit(rows,{jobExports}).branches[0].runner_usage;
 assert.equal(x.runner_seconds,0);assert.equal(x.skipped_jobs,1);assert.equal(x.unmeasured_jobs,3);assert.equal(x.partial_job_pages,1);assert.equal(x.missing_job_pages,1);assert.equal(x.complete_job_pages,1);assert.equal(x.complete_coverage,false);
});
test('match exact run attempt, never double count or accept foreign jobs',()=>{
 const rows=[run(1,{run_attempt:2})];
 const p=page(1,[job(11,1)]);
 assert.equal(audit(rows,{jobExports:[p]}).branches[0].runner_usage.missing_job_pages,1);
 const q=page(1,[job(12,1,{run_attempt:2})],{run_attempt:2});
 assert.equal(audit(rows,{jobExports:[p,q]}).branches[0].runner_usage.runner_seconds,120);
 assert.throws(()=>audit(rows,{jobExports:[p,p]}),/DUPLICATE_JOB_PAGE/);
 assert.throws(()=>audit(rows,{jobExports:[page(1,[job(11,2)])]}),/INVALID_JOB_IDENTITY/);
 assert.throws(()=>audit(rows,{jobExports:[page(1,[job(11,1),job(11,1)])]}),/INVALID_JOB_IDENTITY/);
});
test('job metrics are opt-in and branch-filtered',()=>{
 const rows=[run(1),run(2,{head_branch:'fix/other'})];
 assert.equal('runner_usage' in audit(rows).branches[0],false);
 const x=audit(rows,{branch:'fix/batch',jobExports:[page(1,[job(11,1)]),page(2,[job(21,2)])]}).branches[0].runner_usage;
 assert.equal(x.runner_seconds,120);assert.equal(x.attempts,1);
});
