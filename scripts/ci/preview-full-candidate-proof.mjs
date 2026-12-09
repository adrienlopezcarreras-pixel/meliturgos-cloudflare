import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleepDefault } from 'node:timers/promises';

const REPO='adrienlopezcarreras-pixel/meliturgos-cloudflare';
const BRANCH='candidate/mel-clean-autonomy';
const WORKFLOW='.github/workflows/full-candidate-ci.yml';
const SHA=/^[a-f0-9]{40}$/;
const REQUIRED=['Install exact lockfile','Syntax','Full test suite','Generate SHA-bound mission test evidence','Upload mission test evidence','Runtime dependency security gate','Upload runtime supply-chain attestation'];
export const WAIT_MS=480000;
export const POLL_MS=15000;
const DISCOVERY_MS=45000;

// Read-only proof lookup. Any uncertainty falls back to the original local
// syntax + full suite. Never equate a green title, skipped test or foreign SHA
// with an actual original full-suite execution.
export async function findPreviewProof({env=process.env,fetchImpl=fetch,now=Date.now,sleep=sleepDefault}={}){
 const miss=reason=>({reuse:false,reason});
 if(env.GITHUB_REPOSITORY!==REPO||env.GITHUB_REF!=='refs/heads/'+BRANCH||
    !SHA.test(env.GITHUB_SHA||'')||!env.GH_TOKEN||
    !['push','workflow_dispatch'].includes(env.GITHUB_EVENT_NAME))
  return miss('UNSUPPORTED_CONTEXT');
 const start=now(),deadline=start+WAIT_MS;
 const get=async route=>{
  const remaining=deadline-now();
  if(remaining<=0)throw Error('deadline');
  const response=await fetchImpl('https://api.github.com/repos/'+REPO+route,{
    headers:{Authorization:'Bearer '+env.GH_TOKEN,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'},
    redirect:'error',signal:AbortSignal.timeout(Math.max(1,Math.min(10000,remaining)))
  });
  if(!response.ok)throw Error('proof read failed');
  return response.json();
 };
 const positive=x=>Number.isSafeInteger(x)&&x>0;
 const valid=r=>positive(r.id)&&positive(r.run_attempt)&&r.head_sha===env.GITHUB_SHA&&
    r.head_branch===BRANCH&&r.path===WORKFLOW&&r.repository?.full_name===REPO&&
    r.head_repository?.full_name===REPO&&['push','workflow_dispatch'].includes(r.event);
 try{
  while(now()<deadline){
   const runs=(await get('/actions/workflows/full-candidate-ci.yml/runs?branch='+encodeURIComponent(BRANCH)+'&head_sha='+env.GITHUB_SHA+'&per_page=30'))?.workflow_runs;
   if(!Array.isArray(runs))return miss('INVALID_RUN_LIST');
   const matching=runs.filter(valid);
   const completed=matching.filter(r=>r.status==='completed'&&r.conclusion==='success');
   for(const run of completed.slice(0,5)){
    const jobs=(await get('/actions/runs/'+run.id+'/attempts/'+run.run_attempt+'/jobs?per_page=100'))?.jobs;
    if(!Array.isArray(jobs))continue;
    const job=jobs.find(j=>positive(j.id)&&j.run_id===run.id&&j.head_sha===env.GITHUB_SHA&&
      j.name==='full-suite'&&j.status==='completed'&&j.conclusion==='success'&&
      REQUIRED.every(name=>j.steps?.some(s=>s.name===name&&s.status==='completed'&&s.conclusion==='success')));
    if(job)return {reuse:true,reason:'ORIGINAL_EXACT_SHA_FULL_SUITE',run_id:run.id,run_attempt:run.run_attempt,job_id:job.id};
   }
   const active=matching.some(r=>['queued','requested','waiting','pending','in_progress'].includes(r.status));
   if(!active&&(matching.length||now()-start>=DISCOVERY_MS))return miss('NO_ORIGINAL_GREEN_PROOF');
   const wait=Math.min(POLL_MS,deadline-now());
   if(wait>0)await sleep(wait);
  }
  return miss('BOUNDED_WAIT_EXPIRED');
 }catch{return miss('PROOF_LOOKUP_UNAVAILABLE');}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const result=await findPreviewProof();
 console.log('PREVIEW_CANDIDATE_PROOF '+JSON.stringify(result));
 if(process.env.GITHUB_OUTPUT)appendFileSync(process.env.GITHUB_OUTPUT,'reuse='+result.reuse+'\n');
}
