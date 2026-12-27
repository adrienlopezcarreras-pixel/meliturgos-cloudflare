import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { onRequestGet } from '../../src/pages/mvp-interface-v3.js';
import {
  AVATAR_LIPSYNC_SOURCE,
  MEL_LIPSYNC_LEVELS,
  MEL_LIPSYNC_SCHEMA,
  normalizeLipSyncLevel,
} from '../../src/pages/avatar-lipsync-runtime.js';
import { AVATAR_MOTION_SOURCE } from '../../src/pages/avatar-motion-runtime.js';

test('MEL-AVATAR-02 exposes bounded lip-sync levels and provider-neutral schema', () => {
  assert.equal(MEL_LIPSYNC_SCHEMA,'mel.avatar-lipsync.v1');
  assert.deepEqual(MEL_LIPSYNC_LEVELS,[0,1,2,3]);
  assert.equal(normalizeLipSyncLevel(-4),0);
  assert.equal(normalizeLipSyncLevel(1.6),2);
  assert.equal(normalizeLipSyncLevel(99),3);
});

test('MEL-AVATAR-02 runtime supports interchangeable provider and explicit zero-cost fallback', () => {
  assert.match(AVATAR_LIPSYNC_SOURCE,/attachProvider/);
  assert.match(AVATAR_LIPSYNC_SOURCE,/provider\.start/);
  assert.match(AVATAR_LIPSYNC_SOURCE,/onLevel:value=>current\(\)\?melSetLipSyncLevel/);
  assert.match(AVATAR_LIPSYNC_SOURCE,/zero-cost-fallback/);
  assert.match(AVATAR_LIPSYNC_SOURCE,/setTimeout\(tick,95\)/);
  assert.doesNotMatch(AVATAR_LIPSYNC_SOURCE,/requestAnimationFrame\s*\(/);
  assert.doesNotMatch(AVATAR_LIPSYNC_SOURCE,/setInterval\s*\(/);
  assert.doesNotMatch(AVATAR_LIPSYNC_SOURCE,/fetch\s*\(/);
});

test('MEL-AVATAR-02 lip-sync follows speaking state and stops outside speaking', () => {
  assert.match(AVATAR_LIPSYNC_SOURCE,/state==='speaking'.*melStartLipSync/s);
  assert.match(AVATAR_LIPSYNC_SOURCE,/else melStopLipSync/);
  assert.match(AVATAR_LIPSYNC_SOURCE,/melSetLipSyncLevel\(0,'stopped'\)/);
  assert.match(AVATAR_MOTION_SOURCE,/window\.melAvatarLipSync/);
});

test('MEL-AVATAR-02 normal UI exposes lip-sync level without altering image crop contract', async () => {
  const html=await (await onRequestGet()).text();
  assert.match(html,/data-lipsync-level="0"/);
  assert.match(html,/data-lipsync-level="1"/);
  assert.match(html,/data-lipsync-level="2"/);
  assert.match(html,/data-lipsync-level="3"/);
  assert.match(html,/\.avatar::after/);
  assert.match(html,/object-fit:cover/);
  assert.match(html,/object-position:var\(--avatar-pos\)/);
  assert.match(html,/\.avatar img[^}]*transform:none/);
  assert.match(html,/prefers-reduced-motion:reduce/);
});

// Execute the actual browser runtime against a minimal local DOM/event/timer
// harness. Providers are controlled doubles, never live provider calls.
function lipSyncHarness() {
  const window = new EventTarget();
  const attrs = new Map();
  const node = {dataset:{},classList:{toggle(){}},setAttribute(name,value){attrs.set(name,value);}};
  const timers = new Map(); let serial=0;
  runInNewContext(AVATAR_MOTION_SOURCE,{window,document:{getElementById:()=>node},
    CustomEvent,setTimeout(fn){timers.set(++serial,fn);return serial;},clearTimeout(id){timers.delete(id);}});
  return {motion:window.melAvatarMotion,lip:window.melAvatarLipSync,node,attrs,timers};
}

test('late provider callback after idle cannot reopen the mouth', async()=>{
  const {motion,lip,node,attrs}=lipSyncHarness();let deliver;
  lip.attachProvider({id:'local-provider',start({onLevel}){deliver=onLevel;}});
  motion.setState('speaking');await new Promise(setImmediate);
  deliver(2);assert.equal(node.dataset.lipsyncLevel,'2');
  motion.setState('idle');assert.equal(lip.getLevel(),0);
  deliver(3);assert.equal(lip.getLevel(),0);
  assert.equal(attrs.get('data-lipsync-source'),'stopped');
});

test('replaced provider cannot publish or restart fallback after new speaking generation', async()=>{
  const {motion,lip,node,timers}=lipSyncHarness();let oldDeliver,rejectOld,newDeliver;
  lip.attachProvider({id:'old',start({onLevel}){oldDeliver=onLevel;return new Promise((_,reject)=>{rejectOld=reject;});}});
  motion.setState('speaking');
  motion.setState('idle');
  lip.attachProvider({id:'new',start({onLevel}){newDeliver=onLevel;}});
  motion.setState('speaking');await new Promise(setImmediate);
  newDeliver(2);
  assert.doesNotThrow(()=>oldDeliver(3));
  assert.equal(node.dataset.lipsyncLevel,'2');
  rejectOld(new Error('old provider rejected'));await new Promise(setImmediate);
  assert.equal(node.dataset.lipsyncLevel,'2');assert.equal(timers.size,0);
});

test('rejecting the current provider uses fallback and invalidates its callbacks', async()=>{
  const {motion,lip,attrs,timers}=lipSyncHarness();let deliver,reject;
  lip.attachProvider({id:'broken',start({onLevel}){deliver=onLevel;return new Promise((_,r)=>{reject=r;});}});
  motion.setState('speaking');reject(new Error('provider failed'));
  await new Promise(setImmediate);
  assert.equal(lip.getLevel(),1);assert.equal(attrs.get('data-lipsync-source'),'zero-cost-fallback');
  deliver(3);assert.equal(lip.getLevel(),1);
  const staleTick=[...timers.values()][0];
  motion.setState('idle');motion.setState('speaking');lip.setLevel(2,'new-receipt');
  staleTick();assert.equal(lip.getLevel(),2);
});

test('a provider rejection after idle does not start fallback or change the stopped receipt', async()=>{
  const {motion,lip,attrs,timers}=lipSyncHarness();let reject;
  lip.attachProvider({id:'pending',start(){return new Promise((_,r)=>{reject=r;});}});
  motion.setState('speaking');motion.setState('idle');reject(new Error('late failure'));
  await new Promise(setImmediate);
  assert.equal(lip.getLevel(),0);assert.equal(attrs.get('data-lipsync-source'),'stopped');assert.equal(timers.size,0);
});
