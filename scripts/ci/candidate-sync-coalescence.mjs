// Only owner-main synchronization is batched. The Bridge's own candidate
// commits still enter full-candidate-ci immediately; no proof is bypassed.
import {execFileSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
export const QUIET_MS = 180_000;
export const MAX_WAIT_MS = 300_000;
export const POLL_MS = 15_000;
const SHA = /^[a-f0-9]{40}$/;
export async function awaitStableMain({readRefs, sleep=delay, now=Date.now, quietMs=QUIET_MS, maxWaitMs=MAX_WAIT_MS, pollMs=POLL_MS}){
 if(![quietMs,maxWaitMs,pollMs].every(x=>Number.isSafeInteger(x)&&x>0)||quietMs>maxWaitMs||pollMs>quietMs)throw Error('invalid coalescence bounds');
 const read=async()=>{const refs=await readRefs();if(!SHA.test(refs?.main||'')||!SHA.test(refs?.candidate||''))throw Error('candidate sync refs unavailable');return refs;};
 const start=now();
 let refs=await read(),last=refs.main,changedAt=start;
 while(true){
  const elapsed=now()-start;
  if(refs.main===refs.candidate)return {reason:'already-synchronized',main:refs.main,elapsed};
  if(elapsed>=maxWaitMs)return {reason:'bounded',main:refs.main,elapsed};
  if(now()-changedAt>=quietMs)return {reason:'quiet',main:refs.main,elapsed};
  await sleep(Math.min(pollMs,maxWaitMs-elapsed,quietMs-(now()-changedAt)));
  refs=await read();
  if(refs.main!==last){last=refs.main;changedAt=now();}
 }
}
function readRemoteRefs(){
 const output=execFileSync('git',['ls-remote','--refs','origin','refs/heads/main','refs/heads/candidate/mel-clean-autonomy'],{encoding:'utf8',timeout:15000});
 const rows=new Map(output.trim().split('\n').map(line=>line.trim().split(/\s+/).reverse()));
 return {main:rows.get('refs/heads/main'),candidate:rows.get('refs/heads/candidate/mel-clean-autonomy')};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const result=await awaitStableMain({readRefs:readRemoteRefs});
 console.log('CANDIDATE_MAIN_COALESCENCE '+JSON.stringify(result));
}
