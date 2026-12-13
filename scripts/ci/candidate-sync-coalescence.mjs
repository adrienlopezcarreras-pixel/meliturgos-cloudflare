// Only owner-main synchronization is batched. The Bridge's own candidate
// commits still enter full-candidate-ci immediately; no proof is bypassed.
import {execFileSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {appendFileSync} from 'node:fs';
import {readAuthOnlyReleaseIds} from '../mel-autonomous-release-dispatch.mjs';
export const QUIET_MS = 180_000;
export const MAX_WAIT_MS = 300_000;
export const POLL_MS = 15_000;
export const ADVANCED_RUN_AGE_MS = 240_000;
export const FINISH_GRACE_MS = 120_000;
export const MAX_RELATION_CHECKS = 3;
const SHA = /^[a-f0-9]{40}$/;
export async function awaitStableMain({readRefs, sleep=delay, now=Date.now, quietMs=QUIET_MS, maxWaitMs=MAX_WAIT_MS, pollMs=POLL_MS, readActiveRuns=async()=>[], readRelation=async()=>null, graceMs=FINISH_GRACE_MS, advancedAgeMs=ADVANCED_RUN_AGE_MS}){
 if(![quietMs,maxWaitMs,pollMs].every(x=>Number.isSafeInteger(x)&&x>0)||quietMs>maxWaitMs||pollMs>quietMs)throw Error('invalid coalescence bounds');
 const read=async()=>{const refs=await readRefs();if(!SHA.test(refs?.main||'')||!SHA.test(refs?.candidate||''))throw Error('candidate sync refs unavailable');return refs;};
 if(![graceMs,advancedAgeMs].every(x=>Number.isSafeInteger(x)&&x>0))throw Error('invalid grace bounds');
 const start=now();
 let graceDeadline=null, graceCandidate=null;
 let relationCandidate=null,relationChecks=0;
 let refs=await read(),last=refs.main,changedAt=start;
 while(true){
  const elapsed=now()-start;
  if(refs.main===refs.candidate)return {reason:'already-synchronized',main:refs.main,candidate:refs.candidate,elapsed};
  // Advisory optimization only. Verify both remote refs again before
  // returning early; the actual writer rechecks ancestry independently.
  // A candidate update can make the pending fast-forward unnecessary.
  // Recheck only on candidate movement, with a fixed budget: a main-only
  // merge storm must never cause unbounded fetches or extend the debounce.
  if(refs.candidate!==relationCandidate&&relationChecks<MAX_RELATION_CHECKS){
   relationCandidate=refs.candidate;
   relationChecks++;
   let relation=null;
   try{relation=await readRelation(refs);}catch{}
   if(relation==='contains-main'||relation==='diverged'){
    const confirmed=await read();
    if(confirmed.main===refs.main&&confirmed.candidate===refs.candidate)return {reason:'proven-noop-'+relation,main:refs.main,candidate:refs.candidate,elapsed:now()-start};
    refs=confirmed;last=refs.main;changedAt=now();continue;
   }
  }
  const ready=elapsed>=maxWaitMs||now()-changedAt>=quietMs;
  if(ready||graceDeadline!==null){
   const reason=elapsed>=maxWaitMs?'bounded':'quiet';
   if(graceDeadline!==null&&(now()>=graceDeadline||refs.candidate!==graceCandidate)){
    return {reason:'qualification-grace-ended',main:refs.main,elapsed};
   }
   let active=false;
   try{active=hasAdvancedQualification(await readActiveRuns(refs.candidate),refs.candidate,now(),advancedAgeMs);}
   catch{/* Advisory lookup failure never blocks the original synchronization. */}
   if(!active)return {reason:graceDeadline===null?reason:'qualification-finished',main:refs.main,elapsed};
   if(graceDeadline===null){
    graceDeadline=Math.min(start+maxWaitMs+graceMs,now()+graceMs);
    graceCandidate=refs.candidate;
   }
   const remaining=graceDeadline-now();
   if(remaining<=0)return {reason:'qualification-grace-ended',main:refs.main,elapsed:now()-start};
   await sleep(Math.min(pollMs,remaining));
  }else await sleep(Math.min(pollMs,maxWaitMs-elapsed,quietMs-(now()-changedAt)));
  refs=await read();
  if(refs.main!==last){last=refs.main;changedAt=now();}
 }
}
// Advisory only: never treats a run as successful or authorizes a release.
export function hasAdvancedQualification(runs,sha,now,ageMs=ADVANCED_RUN_AGE_MS){
 if(!Array.isArray(runs))return false;
 return runs.some(run=>{
  const started=Date.parse(run.run_started_at);
  return run.head_branch==='candidate/mel-clean-autonomy'&&run.head_sha===sha&&
    run.status==='in_progress'&&Number.isFinite(started)&&now-started>=ageMs;
 });
}
function readActiveRuns(sha){
 const result=execFileSync('gh',['api','repos/'+process.env.GITHUB_REPOSITORY+'/actions/workflows/full-candidate-ci.yml/runs?branch=candidate%2Fmel-clean-autonomy&head_sha='+sha+'&status=in_progress&per_page=20'],{encoding:'utf8',timeout:10000});
 return JSON.parse(result).workflow_runs;
}
function readRemoteRefs(){
 const output=execFileSync('git',['ls-remote','--refs','origin','refs/heads/main','refs/heads/candidate/mel-clean-autonomy'],{encoding:'utf8',timeout:15000});
 const rows=new Map(output.trim().split('\n').map(line=>line.trim().split(/\s+/).reverse()));
 return {main:rows.get('refs/heads/main'),candidate:rows.get('refs/heads/candidate/mel-clean-autonomy')};
}
function readVerifiedRelation(refs){
 execFileSync('git',['fetch','--quiet','origin','main','candidate/mel-clean-autonomy'],{encoding:'utf8',timeout:30000});
 const rev=name=>execFileSync('git',['rev-parse',name],{encoding:'utf8',timeout:10000}).trim();
 if(rev('origin/main')!==refs.main||rev('origin/candidate/mel-clean-autonomy')!==refs.candidate)return null;
 const ancestor=(a,b)=>{try{execFileSync('git',['merge-base','--is-ancestor',a,b],{stdio:'ignore',timeout:10000});return true;}catch(error){if(error.status===1)return false;throw error;}};
 if(ancestor(refs.main,refs.candidate))return 'contains-main';
 if(ancestor(refs.candidate,refs.main))return 'fast-forward';
 return 'diverged';
}
// All early exits, including equality, must bind both refs for the writer's
// existing stale-proof check. Otherwise a main push in the gap bypasses batching.
export function noopSnapshot(result){
 if(!result||!SHA.test(result.main||'')||!SHA.test(result.candidate||''))return '';
 const equal=result.reason==='already-synchronized'&&result.main===result.candidate;
 const ancestry=['proven-noop-contains-main','proven-noop-diverged'].includes(result.reason)&&result.main!==result.candidate;
 return equal||ancestry?'noop_main='+result.main+'\nnoop_candidate='+result.candidate+'\n':'';
}

// Read-only routing decision. Never moves refs or authorizes production.
// The reusable release workflow rechecks all release guards independently.
const RELEASE_POINTER='release/mel-hardware-v0.1.0';
const RELEASE_REPOSITORY='adrienlopezcarreras-pixel/meliturgos-cloudflare';
export function readReleaseIgnorePatterns(source){
 try{
  const policy=JSON.parse(source);
  const patterns=policy?.ignore;
  if(policy?.schema!=='mel.main-release-path-policy/v1'||!Array.isArray(patterns)||!patterns.length||new Set(patterns).size!==patterns.length||patterns.some(p=>typeof p!=='string'||!/^[-A-Za-z0-9_./*]+$/.test(p)))return null;
  return patterns;
 }catch{return null;}
}
function releasePathMatches(pattern,path){
 return new RegExp('^'+pattern.split(/(\*\*|\*)/).map(x=>x==='**'?'.*':x==='*'?'[^/]*':x.replace(/[.]/g,'\\.')).join('')+'$').test(path);
}
export function planMainReleaseRequest({main,release,runs,patterns,comparison,now=Date.now(),batchMs=3600000}={}){
 const result=(request,reason)=>({request,reason,main_sha:main,release_sha:release});
 if(!SHA.test(main||'')||!SHA.test(release||'')||!Array.isArray(runs)||!Number.isFinite(now)||!Number.isSafeInteger(batchMs)||batchMs<=0)return result(true,'UNVERIFIED_REQUEST_CONTEXT');
 const activeStatuses=new Set(['queued','in_progress','waiting','pending','requested']);
 if(runs.some(r=>activeStatuses.has(r?.status)))return result(false,'ACTIVE_PRODUCTION_RELEASE');
 if(runs.some(r=>r?.status!=='completed'||!Number.isFinite(Date.parse(r.created_at||''))))return result(true,'UNVERIFIED_RELEASE_HISTORY');
 if(runs.some(r=>now-Date.parse(r.created_at)<batchMs))return result(false,'RELEASE_BATCH_WINDOW');
 if(runs.some(r=>r.head_sha===main&&r.status==='completed'))return result(false,'EXACT_MAIN_ALREADY_ATTEMPTED');
 if(main===release)return result(true,'POINTER_WITHOUT_EXACT_ATTEMPT');
 if(!Array.isArray(patterns)||!patterns.length||patterns.some(p=>typeof p!=='string'||!/^[-A-Za-z0-9_./*]+$/.test(p)))return result(true,'UNVERIFIED_PATH_POLICY');
 if(comparison?.status!=='ahead'||comparison.base_commit?.sha!==release||comparison.merge_base_commit?.sha!==release||!Array.isArray(comparison.files)||!comparison.files.length||comparison.files.length>=300)return result(true,'UNVERIFIED_OR_TRUNCATED_DIFF');
 const paths=[];
 for(const file of comparison.files){
  if(typeof file?.filename!=='string'||!file.filename||!['added','removed','modified','renamed','copied','changed','unchanged'].includes(file.status))return result(true,'UNVERIFIED_CHANGED_PATH');
  paths.push(file.filename);
  if(file.status==='renamed'||file.status==='copied'){
   if(typeof file.previous_filename!=='string'||!file.previous_filename)return result(true,'UNVERIFIED_RENAME_SOURCE');
   paths.push(file.previous_filename);
  }
 }
 return paths.every(path=>patterns.some(pattern=>releasePathMatches(pattern,path)))?result(false,'CI_ONLY_DIFF'):result(true,'PRODUCT_OR_RELEASE_INPUT_CHANGED');
}
export async function inspectMainReleaseRequest({repository,token,fetchImpl=fetch,now=Date.now()}={}){
 const fallback=reason=>({request:true,reason});
 if(repository!==RELEASE_REPOSITORY||!token)return fallback('UNVERIFIED_REPOSITORY_CONTEXT');
 const root='https://api.github.com/repos/'+repository;
 async function get(route){
  const res=await fetchImpl(root+route,{headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'},redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!res?.ok)throw Error('READ_FAILED');
  return res.json();
 }
 try{
  const [m,r,h]=await Promise.all([get('/branches/main'),get('/branches/'+RELEASE_POINTER),get('/actions/workflows/deploy-cloudflare-release.yml/runs?per_page=100')]);
  const main=m?.commit?.sha,release=r?.commit?.sha;
  let runs=h?.workflow_runs;
  let preliminary=planMainReleaseRequest({main,release,runs,now});
  // A read-only early exit must use the same positively identified OAuth-only
  // exclusions as the authoritative release dispatcher. Never exclude active
  // jobs or incomplete history, and never authorize a deployment here.
  if(['RELEASE_BATCH_WINDOW','EXACT_MAIN_ALREADY_ATTEMPTED'].includes(preliminary.reason)){
   const authOnlyIds=await readAuthOnlyReleaseIds(runs,get,{mainSha:main,now,window:3600000});
   runs=runs.filter(row=>!authOnlyIds.has(String(row.id)));
   preliminary=planMainReleaseRequest({main,release,runs,now});
  }
  if(!preliminary.request||preliminary.reason!=='UNVERIFIED_PATH_POLICY')return preliminary;
  const [policy,diff]=await Promise.all([get('/contents/scripts/ci/main-release-path-policy.json?ref='+main),get('/compare/'+release+'...'+main+'?per_page=1')]);
  const patterns=policy?.encoding==='base64'&&typeof policy.content==='string'?readReleaseIgnorePatterns(Buffer.from(policy.content,'base64').toString('utf8')):null;
  const latest=(await get('/branches/main'))?.commit?.sha;
  if(latest!==main)return fallback('MAIN_MOVED_DURING_OBSERVATION');
  return planMainReleaseRequest({main,release,runs,patterns,comparison:diff,now});
 }catch{return fallback('RELEASE_OBSERVATION_UNAVAILABLE');}
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url&&process.argv[2]==='--route-release-request'){
 const plan=await inspectMainReleaseRequest({repository:process.env.GITHUB_REPOSITORY,token:process.env.GH_TOKEN});
 console.log('MAIN_RELEASE_REQUEST_ROUTE '+JSON.stringify(plan));
 if(process.env.GITHUB_OUTPUT)appendFileSync(process.env.GITHUB_OUTPUT,'request='+String(plan.request)+'\n');
 if(process.env.GITHUB_STEP_SUMMARY)appendFileSync(process.env.GITHUB_STEP_SUMMARY,'## Main release routing decision\n\n'+JSON.stringify(plan)+'\n');
}else if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const result=await awaitStableMain({readRefs:readRemoteRefs,readActiveRuns,readRelation:process.env.CANDIDATE_FORCE_DEBOUNCE==='1'?async()=>null:readVerifiedRelation});
 console.log('CANDIDATE_MAIN_COALESCENCE '+JSON.stringify(result));
 const snapshot=noopSnapshot(result);
 if(process.env.GITHUB_OUTPUT&&snapshot)appendFileSync(process.env.GITHUB_OUTPUT,snapshot);
}
