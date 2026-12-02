import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {awaitStableMain,QUIET_MS,MAX_WAIT_MS,POLL_MS} from '../scripts/ci/candidate-sync-coalescence.mjs';
const a='a'.repeat(40),b='b'.repeat(40),c='c'.repeat(40),d='d'.repeat(40);
async function simulate(readRefs,opts={}){
 let time=0;const sleeps=[];
 const result=await awaitStableMain({readRefs:()=>readRefs(time),now:()=>time,sleep:async ms=>{assert.ok(ms>0);sleeps.push(ms);time+=ms;},...opts});
 return {...result,sleeps};
}
test('already synchronized refs consume no debounce runner time',async()=>{
 const p=await simulate(()=>({main:a,candidate:a}));
 assert.equal(p.reason,'already-synchronized');assert.equal(p.elapsed,0);assert.deepEqual(p.sleeps,[]);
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
