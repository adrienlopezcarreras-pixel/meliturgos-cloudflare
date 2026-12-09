import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const WORKFLOW='.github/workflows/full-candidate-ci.yml';
const BRANCH='candidate/mel-clean-autonomy';
const REPOSITORY='adrienlopezcarreras-pixel/meliturgos-cloudflare';
const REQUIRED_STEPS=['Install exact lockfile','Syntax','Full test suite','Generate SHA-bound mission test evidence','Upload mission test evidence','Runtime dependency security gate','Upload runtime supply-chain attestation'];
const REQUIRED_ARTIFACTS=['founder-mission-test-evidence','runtime-supply-chain-attestation'];
const positive=n=>Number.isSafeInteger(n)&&n>0;
const success=v=>v?.status==='completed'&&v?.conclusion==='success';
const wholePage=(v,key)=>Array.isArray(v?.[key])&&Number.isSafeInteger(v.total_count)&&v.total_count===v[key].length;

export async function findReusableCandidateTests({token,repository,sha,fetchImpl=fetch}={}){
 const no=reason=>({reused:false,reason});
 if(repository!==REPOSITORY||!token||!(/^[a-f0-9]{40}$/.test(sha||'')))return no('CONTEXT_INVALID');
 const base='https://api.github.com/repos/'+repository;
 const headers={Authorization:'Bearer '+token,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'};
 async function get(path){
  const response=await fetchImpl(base+path,{headers,redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!response?.ok)throw Error('GITHUB_READ_FAILED');
  return response.json();
 }
 try{
  // Restrict evidence to the repository-owned canonical workflow, not a check
  // with a similar display name, a PR head, or an adjacent commit.
  const list=await get('/actions/workflows/full-candidate-ci.yml/runs?branch='+encodeURIComponent(BRANCH)+'&head_sha='+sha+'&per_page=100');
  if(!wholePage(list,'workflow_runs'))return no('RUN_LIST_INCOMPLETE');
  const runs=list.workflow_runs.filter(run=>run?.head_sha===sha&&run?.head_branch===BRANCH&&
   run?.path===WORKFLOW&&run?.repository?.full_name===repository&&run?.head_repository?.full_name===repository&&
   ['push','workflow_dispatch'].includes(run.event)&&success(run)&&positive(run.id)&&positive(run.run_attempt));
  // Only latest successful exact candidate evidence. Missing evidence falls back
  // to the normal local suite; never infer pass from workflow name alone.
  const run=runs.sort((a,b)=>b.id-a.id)[0];
  if(!run)return no('EXACT_CANDIDATE_NOT_QUALIFIED');
  const jobs=await get('/actions/runs/'+run.id+'/attempts/'+run.run_attempt+'/jobs?per_page=100');
  if(!wholePage(jobs,'jobs'))return no('JOB_LIST_INCOMPLETE');
  const candidates=jobs.jobs.filter(job=>job.name==='full-suite');
  if(candidates.length!==1)return no('FULL_SUITE_JOB_UNVERIFIED');
  const job=candidates[0];
  if(!success(job)||job.run_id!==run.id||job.head_sha!==sha||!Array.isArray(job.steps)||
     !REQUIRED_STEPS.every(name=>{
      const matches=job.steps.filter(step=>step.name===name);
      return matches.length===1&&success(matches[0]);
     }))return no('FULL_SUITE_STEPS_UNVERIFIED');
  const artifacts=await get('/actions/runs/'+run.id+'/artifacts?per_page=100');
  if(!wholePage(artifacts,'artifacts'))return no('ARTIFACT_LIST_INCOMPLETE');
  if(!REQUIRED_ARTIFACTS.every(name=>artifacts.artifacts.some(a=>a.name===name&&a.expired===false&&positive(a.size_in_bytes))))return no('EVIDENCE_UNAVAILABLE');
  return {reused:true,reason:'EXACT_CANDIDATE_SUITE_VERIFIED',sha,run_id:run.id,run_attempt:run.run_attempt};
 }catch{return no('GITHUB_EVIDENCE_UNAVAILABLE');}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const result=await findReusableCandidateTests({token:process.env.GH_TOKEN,repository:process.env.GITHUB_REPOSITORY,sha:process.env.EXPECTED_SHA});
 // This is an optimization only. Missing evidence selects the original tests.
 appendFileSync(process.env.GITHUB_OUTPUT,'reused='+String(result.reused)+'\n');
 console.log(JSON.stringify(result));
}
