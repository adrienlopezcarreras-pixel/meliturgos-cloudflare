import test from 'node:test';
import assert from 'node:assert/strict';
import {createEngineSupervisor} from '../src/via-one/engine-supervisor.js';
const engine={id:'workbench',release_digest:'a'.repeat(64),restart_safe:true,max_restarts:2,startup_ms:500,health_ms:500,backoff_ms:100};
function fixture(spec=engine){
 let clock=1000,allowed=true,failStart=false,stopConfirmed=true,denyAfterStart=false;
 const owned=new Map(),calls={start:0,stop:0},handles=[];
 const port={
  async start(){calls.start++;if(failStart)throw Error('unknown start');const h={};handles.push(h);owned.set(h,{state:'running',health:'starting'});if(denyAfterStart)allowed=false;return h;},
  async observe(h){assert.ok(owned.has(h));return owned.get(h);},
  async stop(h){assert.ok(owned.has(h));calls.stop++;if(stopConfirmed){owned.set(h,{state:'exited',containment_confirmed:true});return owned.get(h);}return {state:'unknown'};}
 };
 const s=createEngineSupervisor({engines:[spec],port,authorize:async()=>allowed,now:()=>clock});
 return {s,calls,advance:n=>clock+=n,observe:x=>owned.set(handles.at(-1),x),deny:()=>allowed=false,denyAfterStart:()=>denyAfterStart=true,failStart:()=>failStart=true,uncertainStop:()=>stopConfirmed=false,confirmStop:()=>stopConfirmed=true};
}
test('starts once, reports readiness only after observation, stops owned handle',async()=>{
 const f=fixture();assert.equal((await f.s.start('workbench')).state,'starting');
 await assert.rejects(f.s.start('workbench'),{code:'VIA_ENGINE_ALREADY_OWNED'});
 f.observe({state:'running',health:'ready'});assert.equal((await f.s.tick())[0].state,'running');
 assert.equal((await f.s.stop('workbench')).state,'stopped');
 assert.deepEqual(f.calls,{start:1,stop:1});
});
test('timeout stops before retry, bounded backoff and retry budget',async()=>{
 const f=fixture();await f.s.start('workbench');
 f.advance(500);let r=(await f.s.tick())[0];assert.equal(r.state,'restart_wait');assert.equal(r.retry_at,1600);
 f.advance(99);await f.s.tick();assert.equal(f.calls.start,1);
 f.advance(1);await f.s.tick();assert.equal(f.calls.start,2);
 f.advance(500);r=(await f.s.tick())[0];assert.equal(r.state,'restart_wait');
 f.advance(200);await f.s.tick();assert.equal(f.calls.start,3);
 f.advance(500);r=(await f.s.tick())[0];assert.equal(r.state,'failed');assert.equal(r.restarts,2);
 f.advance(10000);await f.s.tick();assert.deepEqual(f.calls,{start:3,stop:3});
});
test('loss of ready heartbeat stops process after health deadline',async()=>{
 const f=fixture();await f.s.start('workbench');
 f.observe({state:'running',health:'ready'});await f.s.tick();
 f.observe({state:'running',health:'unhealthy'});f.advance(499);await f.s.tick();assert.equal(f.calls.stop,0);
 f.advance(1);assert.equal((await f.s.tick())[0].reason,'health_timeout');
 assert.equal(f.calls.stop,1);
});
test('revocation before start, after start and during running prevents continuation',async()=>{
 const a=fixture();a.deny();assert.equal((await a.s.start('workbench')).reason,'authorization_denied');assert.equal(a.calls.start,0);
 const b=fixture();b.denyAfterStart();assert.equal((await b.s.start('workbench')).state,'stopped');assert.equal(b.calls.stop,1);
 const c=fixture();await c.s.start('workbench');c.deny();assert.equal((await c.s.tick())[0].state,'stopped');
 c.advance(10000);await c.s.tick();assert.equal(c.calls.start,1);
});
test('ambiguous start and stop never spawn replacement or hide uncertainty',async()=>{
 const a=fixture();a.failStart();assert.equal((await a.s.start('workbench')).state,'uncertain');
 await assert.rejects(a.s.start('workbench'),{code:'VIA_ENGINE_ALREADY_OWNED'});
 const b=fixture();await b.s.start('workbench');b.uncertainStop();b.advance(500);
 assert.equal((await b.s.tick())[0].state,'uncertain');b.advance(10000);await b.s.tick();
 assert.deepEqual(b.calls,{start:1,stop:1});
 b.confirmStop();assert.equal((await b.s.stop('workbench')).state,'stopped');
});
test('unconfirmed process tree exit blocks restart; non-restartable engine remains failed',async()=>{
 const a=fixture();await a.s.start('workbench');a.observe({state:'exited',containment_confirmed:false});assert.equal((await a.s.tick())[0].state,'uncertain');
 const b=fixture({...engine,restart_safe:false,max_restarts:0});await b.s.start('workbench');b.observe({state:'exited',containment_confirmed:true});assert.equal((await b.s.tick())[0].state,'failed');
 assert.equal(b.calls.start,1);
});
test('concurrent start serialized and shutdown cancels scheduled restarts',async()=>{
 const f=fixture();const results=await Promise.allSettled([f.s.start('workbench'),f.s.start('workbench')]);
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1);assert.equal(f.calls.start,1);
 f.advance(500);await f.s.tick();await f.s.shutdown();f.advance(10000);await f.s.tick();
 assert.equal(f.calls.start,1);await assert.rejects(f.s.start('workbench'),{code:'VIA_ENGINE_SUPERVISOR_CLOSED'});
});
