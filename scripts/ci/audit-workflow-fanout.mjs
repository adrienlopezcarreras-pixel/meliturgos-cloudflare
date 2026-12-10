// Offline, read-only accounting. Never cancels, dispatches or calls an API.
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
const pos=n=>Number.isSafeInteger(n)&&n>0;
const str=v=>typeof v==='string'&&v.length>0;
const sha=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v)&&!/^0+$/.test(v);
function normalise(r){
 if(!r||!pos(r.id)||!pos(r.run_attempt??1)||!str(r.name)||!str(r.head_branch)||!sha(r.head_sha)||!str(r.status)||!str(r.created_at)||!Number.isFinite(Date.parse(r.created_at)))throw Error('INVALID_RUN_IDENTITY');
 if(r.conclusion!=null&&!str(r.conclusion))throw Error('INVALID_CONCLUSION');
 const repo=r.head_repository?.full_name??null;
 if(repo!==null&&!str(repo))throw Error('INVALID_HEAD_REPOSITORY');
 const workflow=r.workflow_id??r.path??r.name;
 if(!(pos(workflow)||str(workflow)))throw Error('INVALID_WORKFLOW_IDENTITY');
 return {id:r.id,attempt:r.run_attempt??1,name:r.name,workflow,branch:r.head_branch,repository:repo,sha:r.head_sha,status:r.status,conclusion:r.conclusion??null,created_at:new Date(r.created_at).toISOString()};
}
const group=(rows,key)=>rows.reduce((m,r)=>{const k=key(r);if(!m.has(k))m.set(k,[]);m.get(k).push(r);return m;},new Map());
const count=(rows,key)=>Object.fromEntries([...group(rows,key)].map(([k,g])=>[k,g.length]).sort(([a],[b])=>String(a).localeCompare(String(b))));
// Each entry is one exact GitHub /actions/runs/{id}/attempts/{attempt}/jobs
// export, wrapped with the requested run_id and run_attempt. No inferred billing.
function indexJobExports(exports){
 if(!Array.isArray(exports))throw Error('INVALID_JOB_EXPORT');
 const byAttempt=new Map(),jobIds=new Set();
 for(const page of exports){
  if(!pos(page?.run_id)||!pos(page.run_attempt)||!Array.isArray(page.jobs)||!Number.isSafeInteger(page.total_count)||page.total_count<page.jobs.length)throw Error('INVALID_JOB_PAGE');
  const key=page.run_id+':'+page.run_attempt;
  if(byAttempt.has(key))throw Error('DUPLICATE_JOB_PAGE');
  const jobs=[];
  for(const j of page.jobs){
   if(!pos(j?.id)||j.run_id!==page.run_id||j.run_attempt!==page.run_attempt||!str(j.name)||!str(j.status)||jobIds.has(j.id))throw Error('INVALID_JOB_IDENTITY');
   jobIds.add(j.id);jobs.push(j);
  }
  byAttempt.set(key,{jobs,complete:page.total_count===jobs.length});
 }
 return byAttempt;
}
function measureJobs(rows,index){
 const result={attempts:rows.length,complete_job_pages:0,partial_job_pages:0,missing_job_pages:0,measured_jobs:0,skipped_jobs:0,unmeasured_jobs:0,runner_seconds:0,cancelled_job_seconds:0,runner_seconds_on_cancelled_runs:0,by_runner_label:[],by_workflow:[]};
 const labels=new Map(),families=new Map();
 function add(map,key,seconds,j,r){
  const v=map.get(key)||{label:key,runner_seconds:0,cancelled_job_seconds:0,runner_seconds_on_cancelled_runs:0};
  v.runner_seconds+=seconds;
  if(j.conclusion==='cancelled')v.cancelled_job_seconds+=seconds;
  if(r.conclusion==='cancelled')v.runner_seconds_on_cancelled_runs+=seconds;
  map.set(key,v);
 }
 for(const r of rows){
  const page=index.get(r.id+':'+r.attempt);
  if(!page){result.missing_job_pages++;continue;}
  result[page.complete?'complete_job_pages':'partial_job_pages']++;
  for(const j of page.jobs){
   if(j.conclusion==='skipped'){result.skipped_jobs++;continue;}
   const start=str(j.started_at)?Date.parse(j.started_at):NaN,end=str(j.completed_at)?Date.parse(j.completed_at):NaN;
   if(j.status!=='completed'||!str(j.conclusion)||!str(j.runner_name)||!Number.isFinite(start)||!Number.isFinite(end)||end<start){result.unmeasured_jobs++;continue;}
   const seconds=(end-start)/1000;
   result.measured_jobs++;result.runner_seconds+=seconds;
   if(j.conclusion==='cancelled')result.cancelled_job_seconds+=seconds;
   if(r.conclusion==='cancelled')result.runner_seconds_on_cancelled_runs+=seconds;
   const label=Array.isArray(j.labels)&&j.labels.length&&j.labels.every(str)?[...new Set(j.labels)].sort().join(','):'unknown';
   add(labels,label,seconds,j,r);add(families,r.name,seconds,j,r);
  }
 }
 const sorted=m=>[...m.values()].sort((a,b)=>b.runner_seconds-a.runner_seconds||a.label.localeCompare(b.label));
 result.by_runner_label=sorted(labels);result.by_workflow=sorted(families);
 result.complete_coverage=result.missing_job_pages===0&&result.partial_job_pages===0&&result.unmeasured_jobs===0;
 return result;
}
export function auditWorkflowFanout(payload,{branch,jobExports}={}){
 const jobs=jobExports===undefined?null:indexJobExports(jobExports);
 const raw=Array.isArray(payload)?payload:payload?.workflow_runs;
 if(!Array.isArray(raw))throw Error('INVALID_RUN_EXPORT');
 if(branch!==undefined&&!str(branch))throw Error('INVALID_BRANCH_FILTER');
 const unique=new Map();
 for(const input of raw){
  if(input?.event!=='pull_request')continue;
  const r=normalise(input),key=r.id+':'+r.attempt;
  if(unique.has(key)&&JSON.stringify(unique.get(key))!==JSON.stringify(r))throw Error('INCONSISTENT_RUN_IDENTITY');
  unique.set(key,r);
 }
 const rows=[...unique.values()].filter(r=>branch===undefined||r.branch===branch),reports=[];
 for(const rr of group(rows,r=>JSON.stringify([r.repository,r.branch])).values()){
  rr.sort((a,b)=>a.created_at.localeCompare(b.created_at)||a.id-b.id||a.attempt-b.attempt);
  const revisions=[...group(rr,r=>r.sha).values()],cancelled=rr.filter(r=>r.conclusion==='cancelled').length,runs=group(rr,r=>r.id);
  // A repeated launch is not proof of waste: rerun policies and user intent need evidence.
  const repeated=[...group(rr,r=>JSON.stringify([r.workflow,r.sha])).values()].reduce((n,g)=>n+Math.max(0,new Set(g.map(r=>r.id)).size-1),0);
  reports.push({...(jobs?{runner_usage:measureJobs(rr,jobs)}:{}),repository:rr[0].repository,branch:rr[0].branch,revisions:revisions.length,run_ids:runs.size,observed_attempts:rr.length,additional_observed_attempts:rr.length-runs.size,cancelled_attempts:cancelled,cancelled_pct:Math.round(10000*cancelled/rr.length)/100,repeated_workflow_sha_run_ids:repeated,elapsed_seconds:(Date.parse(rr.at(-1).created_at)-Date.parse(rr[0].created_at))/1000,statuses:count(rr,r=>r.conclusion??r.status),families:count(rr,r=>r.name),per_revision:revisions.map(g=>({sha:g[0].sha,run_ids:new Set(g.map(r=>r.id)).size,observed_attempts:g.length,statuses:count(g,r=>r.conclusion??r.status)}))});
 }
 reports.sort((a,b)=>JSON.stringify([a.repository,a.branch]).localeCompare(JSON.stringify([b.repository,b.branch])));
 return {scope:'supplied PR snapshot only; not billed minutes or proven duplicate work',export_total_count:!Array.isArray(payload)&&Number.isSafeInteger(payload.total_count)?payload.total_count:null,export_rows:raw.length,branches:reports};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 try{
  const args=process.argv.slice(2);
  if(!args.length||(args.length-1)%2!==0)throw Error('USAGE: audit-workflow-fanout.mjs runs.json [--branch branch] [--jobs jobs.json]');
  const opts={},seen=new Set();
  for(let i=1;i<args.length;i+=2){
   const flag=args[i];if(seen.has(flag)||!['--branch','--jobs'].includes(flag)||!str(args[i+1]))throw Error('INVALID_AUDIT_OPTION');
   seen.add(flag);
   if(flag==='--branch')opts.branch=args[i+1];else opts.jobExports=JSON.parse(readFileSync(args[i+1],'utf8'));
  }
  console.log(JSON.stringify(auditWorkflowFanout(JSON.parse(readFileSync(args[0],'utf8')),opts),null,2));
 }catch(e){console.error('AUDIT_FAILED: '+e.message);process.exitCode=1;}
}
