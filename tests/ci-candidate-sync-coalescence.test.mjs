import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {awaitStableMain,QUIET_MS,MAX_WAIT_MS,POLL_MS,FINISH_GRACE_MS,MAX_RELATION_CHECKS,hasAdvancedQualification,noopSnapshot} from '../scripts/ci/candidate-sync-coalescence.mjs';
const a='a'.repeat(40),b='b'.repeat(40),c='c'.repeat(40),d='d'.repeat(40);
async function simulate(readRefs,opts={}){
 let time=0;const sleeps=[];
 const result=await awaitStableMain({readRefs:()=>readRefs(time),now:()=>time,sleep:async ms=>{assert.ok(ms>0);sleeps.push(ms);time+=ms;},...opts});
 return {...result,sleeps};
}
test('already synchronized refs consume no debounce runner time',async()=>{
 const p=await simulate(()=>({main:a,candidate:a}));
 assert.equal(p.reason,'already-synchronized');assert.equal(p.elapsed,0);assert.deepEqual(p.sleeps,[]);
 assert.equal(noopSnapshot(p),'noop_main='+a+'\nnoop_candidate='+a+'\n');
});
test('single merge waits only the configured quiet window',async()=>{
 const p=await simulate(()=>({main:b,candidate:a}));
 assert.equal(p.reason,'quiet');assert.equal(p.main,b);assert.equal(p.elapsed,QUIET_MS);
});
test('successive merges reset the quiet window but qualify only the latest main',async()=>{
 const p=await simulate(t=>({main:t<60_000?b:t<120_000?c:d,candidate:a}));
 assert.equal(p.reason,'bounded');assert.equal(p.main,d);assert.equal(p.elapsed,MAX_WAIT_MS);
});
test('a sustained merge storm cannot starve the synchronizer',async()=>{
 const p=await simulate(t=>({main:Math.floor(t/POLL_MS)%2?b:c,candidate:a}));
 assert.equal(p.reason,'bounded');assert.equal(p.elapsed,MAX_WAIT_MS);
});
test('concurrent sync exits early, missing refs fail closed',async()=>{
 const p=await simulate(t=>({main:b,candidate:t<45_000?a:b}));
 assert.equal(p.reason,'already-synchronized');assert.equal(p.elapsed,45_000);
 await assert.rejects(simulate(()=>({main:b,candidate:'missing'})),/refs unavailable/);
 await assert.rejects(simulate(()=>({main:b,candidate:a}),{quietMs:10,maxWaitMs:1,pollMs:1}),/bounds/);
});
test('only automatic main synchronization waits and every real candidate change still receives exact full CI',()=>{
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
 const sync=read('.github/workflows/candidate-fast-forward.yml');
 const full=read('.github/workflows/full-candidate-ci.yml');
 assert.match(sync,/name: Coalesce successive main pushes\n        if: github\.event_name == 'push'\n        run: node scripts\/ci\/candidate-sync-coalescence\.mjs/);
 assert.ok(sync.indexOf('run: node scripts/ci/candidate-sync-coalescence.mjs')<sync.indexOf('git fetch --quiet origin main'));
 assert.match(sync,/cancel-in-progress: false/);
 assert.match(sync,/git push origin origin\/main:refs\/heads\/candidate\/mel-clean-autonomy/);
 assert.match(full,/push:\n    branches:\n      - candidate\/mel-clean-autonomy/);
 assert.match(full,/npm test 2>&1/);
 assert.match(full,/name: founder-mission-test-evidence/);
 assert.match(full,/name: Runtime dependency security gate/);
});

test('only an advanced active run on the exact candidate SHA receives bounded finish grace',async()=>{
 const row={head_branch:'candidate/mel-clean-autonomy',head_sha:a,status:'in_progress',run_started_at:new Date(-120_000).toISOString()};
 assert.equal(hasAdvancedQualification([row],a,180_000),true);
 assert.equal(hasAdvancedQualification([{...row,status:'queued'}],a,180_000),false);
 assert.equal(hasAdvancedQualification([{...row,head_sha:b}],a,180_000),false);
 assert.equal(hasAdvancedQualification([{...row,run_started_at:new Date(100_000).toISOString()}],a,180_000),false);
 assert.equal(hasAdvancedQualification([{...row,run_started_at:'invalid'}],a,180_000),false);
 let polls=0;
 const completed=await simulate(()=>({main:b,candidate:a}),{readActiveRuns:async()=>++polls<=2?[row]:[]});
 assert.equal(completed.reason,'qualification-finished');
 assert.equal(completed.elapsed,QUIET_MS+2*POLL_MS);
 const stuck=await simulate(()=>({main:b,candidate:a}),{readActiveRuns:async()=>[row]});
 assert.equal(stuck.reason,'qualification-grace-ended');
 assert.equal(stuck.elapsed,QUIET_MS+FINISH_GRACE_MS);
 const storm=await simulate(time=>({main:Math.floor(time/POLL_MS)%2?b:c,candidate:a}),{readActiveRuns:async()=>[row]});
 assert.equal(storm.elapsed,MAX_WAIT_MS+FINISH_GRACE_MS);
 const unavailable=await simulate(()=>({main:b,candidate:a}),{readActiveRuns:async()=>{throw Error('API unavailable');}});
 assert.equal(unavailable.elapsed,QUIET_MS);
 const moved=await simulate(time=>({main:b,candidate:time<=QUIET_MS?a:c}),{readActiveRuns:async()=>[row]});
 assert.equal(moved.elapsed,QUIET_MS+POLL_MS);
 const synchronized=await simulate(time=>({main:b,candidate:time<=QUIET_MS?a:b}),{readActiveRuns:async()=>[row]});
 assert.equal(synchronized.reason,'already-synchronized');
 assert.equal(synchronized.elapsed,QUIET_MS+POLL_MS);
});


test('verified no-op ancestry avoids quiet wait without affecting actual fast-forwards',async()=>{
 for(const relation of ['contains-main','diverged']){
  const p=await simulate(()=>({main:b,candidate:a}),{readRelation:async()=>relation});
  assert.equal(p.reason,'proven-noop-'+relation);
  assert.equal(p.elapsed,0);assert.equal(p.main,b);assert.equal(p.candidate,a);assert.deepEqual(p.sleeps,[]);
 }
 const ff=await simulate(()=>({main:b,candidate:a}),{readRelation:async()=>'fast-forward'});
 assert.equal(ff.elapsed,QUIET_MS);
 const unavailable=await simulate(()=>({main:b,candidate:a}),{readRelation:async()=>{throw Error('fetch unavailable')}});
 assert.equal(unavailable.elapsed,QUIET_MS);
 let reads=0,relations=0;
 const changed=await simulate(()=>({main:++reads===1?b:c,candidate:a}),{readRelation:async()=>++relations===1?'diverged':'fast-forward'});
 assert.equal(changed.reason,'quiet');assert.equal(changed.main,c);assert.equal(changed.elapsed,QUIET_MS);
});
test('writer rechecks no-op shortcut snapshot before existing ancestry and proof gates',()=>{
 const w=readFileSync(new URL('../.github/workflows/candidate-fast-forward.yml',import.meta.url),'utf8');
 assert.match(w,/NOOP_MAIN: .*steps\.coalesce\.outputs\.noop_main/);
 assert.match(w,/NOOP_CANDIDATE: .*steps\.coalesce\.outputs\.noop_candidate/);
 assert.ok(w.indexOf('CANDIDATE_NOOP_PROOF_SUPERSEDED')<w.indexOf('git merge-base --is-ancestor'));
 assert.match(w,/CANDIDATE_NOOP_PROOF_SUPERSEDED; restoring coalescence"\n            CANDIDATE_FORCE_DEBOUNCE=1 node scripts\/ci\/candidate-sync-coalescence\.mjs/);
 assert.match(w,/git push origin origin\/main:refs\/heads\/candidate\/mel-clean-autonomy/);
});


test('initial ancestry proof still runs when the first remote read consumes time',async()=>{
 let time=0;
 const result=await awaitStableMain({readRefs:async()=>{time+=300;return {main:b,candidate:a};},now:()=>time,sleep:async ms=>{time+=ms;},readRelation:async()=>{time+=100;return 'diverged';}});
 assert.equal(result.reason,'proven-noop-diverged');assert.equal(result.elapsed,700);
});


test('candidate movement during coalescence can prove a no-op immediately',async()=>{
 let checks=0;
 const result=await simulate(time=>({main:b,candidate:time<45_000?a:c}),{
  readRelation:async refs=>{checks++;return refs.candidate===a?'fast-forward':'diverged';}
 });
 assert.equal(result.reason,'proven-noop-diverged');
 assert.equal(result.main,b);assert.equal(result.candidate,c);
 assert.equal(result.elapsed,45_000);assert.equal(checks,2);
});
test('candidate movement rechecks ancestry with a fixed fetch budget',async()=>{
 let checks=0;
 const result=await simulate(time=>({main:b,candidate:Math.floor(time/POLL_MS)%2?a:c}),{
  readRelation:async()=>{checks++;return 'fast-forward';}
 });
 assert.equal(result.reason,'quiet');assert.equal(result.elapsed,QUIET_MS);
 assert.equal(checks,MAX_RELATION_CHECKS);
 let mainChecks=0;
 const storm=await simulate(time=>({main:Math.floor(time/POLL_MS)%2?b:c,candidate:a}),{
  readRelation:async()=>{mainChecks++;return 'fast-forward';}
 });
 assert.equal(storm.reason,'bounded');assert.equal(storm.elapsed,MAX_WAIT_MS);assert.equal(mainChecks,1);
});

test('equal-ref shortcut carries both refs to the existing writer revalidation',async()=>{
 const p=await simulate(time=>({main:b,candidate:time<45_000?a:b}));
 assert.equal(noopSnapshot(p),'noop_main='+b+'\nnoop_candidate='+b+'\n');
 const changed=await simulate(()=>({main:c,candidate:b}));
 assert.equal(changed.elapsed,QUIET_MS);assert.equal(noopSnapshot(changed),'');
});
test('only valid early exit snapshots generate writer proof outputs',()=>{
 for(const reason of ['proven-noop-contains-main','proven-noop-diverged']){
  assert.equal(noopSnapshot({reason,main:b,candidate:a}),'noop_main='+b+'\nnoop_candidate='+a+'\n');
 }
 for(const p of [{reason:'already-synchronized',main:a,candidate:b},{reason:'already-synchronized',main:a},{reason:'quiet',main:a,candidate:b},{reason:'proven-noop-other',main:a,candidate:b},{reason:'proven-noop-diverged',main:a,candidate:a}]){
  assert.equal(noopSnapshot(p),'');
 }
 const source=readFileSync(new URL('../scripts/ci/candidate-sync-coalescence.mjs',import.meta.url),'utf8');
 assert.match(source,/const snapshot=noopSnapshot\(result\);/);
 assert.match(source,/if\(process\.env\.GITHUB_OUTPUT&&snapshot\)appendFileSync\(process\.env\.GITHUB_OUTPUT,snapshot\)/);
});
