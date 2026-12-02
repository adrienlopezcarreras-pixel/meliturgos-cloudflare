// Only owner-main synchronization is batched. The Bridge's own candidate
// commits still enter full-candidate-ci immediately; no proof is bypassed.
import {execFileSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
export const QUIET_MS = 180_000;
export const MAX_WAIT_MS = 300_000;
export const POLL_MS = 15_000;
export const ADVANCED_RUN_AGE_MS = 240_000;
export const FINISH_GRACE_MS = 120_000;
const SHA = /^[a-f0-9]{40}$/;
export async function awaitStableMain({readRefs, sleep=delay, now=Date.now, quietMs=QUIET_MS, maxWaitMs=MAX_WAIT_MS, pollMs=POLL_MS, readActiveRuns=async()=>[], graceMs=FINISH_GRACE_MS, advancedAgeMs=ADVANCED_RUN_AGE_MS}){
 if(![quietMs,maxWaitMs,pollMs].every(x=>Number.isSafeInteger(x)&&x>0)||quietMs>maxWaitMs||pollMs>quietMs)throw Error('invalid coalescence bounds');
 const read=async()=>{const refs=await readRefs();if(!SHA.test(refs?.main||'')||!SHA.test(refs?.candidate||''))throw Error('candidate sync refs unavailable');return refs;};
 if(![graceMs,advancedAgeMs].every(x=>Number.isSafeInteger(x)&&x>0))throw Error('invalid grace bounds');
 const start=now();
 let graceDeadline=null, graceCandidate=null;
 let refs=await read(),last=refs.main,changedAt=start;
 while(true){
  const elapsed=now()-start;
  if(refs.main===refs.candidate)return {reason:'already-synchronized',main:refs.main,elapsed};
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
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const result=await awaitStableMain({readRefs:readRemoteRefs,readActiveRuns});
 console.log('CANDIDATE_MAIN_COALESCENCE '+JSON.stringify(result));
}
