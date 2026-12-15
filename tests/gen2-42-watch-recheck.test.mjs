import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldRecheckDiscovery } from '../.github/scripts/gen2-42-watch-recheck.mjs';
const fixture=()=>[
 {ok:true,result:{status:'RAN',discoveries:{handoff:{status:'FAILED',code:'AUTONOMY_OBJECTIVE_ALREADY_ACTIVE',created:false,job_id:null,teacher_request_id:null}}}},
 {ok:true,tick:{ok:true,advanced:true,job:{status:'COMPLETED'}}},
 {pending:[]}
];
test('explicit admission refusal followed by completion allows a single fresh watch',()=>assert.equal(shouldRecheckDiscovery(...fixture()),true));
test('never recheck an ambiguous admission, linked mission or pending Teacher',()=>{
 for(const mutate of [
  ([w])=>{w.ok=false},([w])=>{w.result.discoveries.handoff.created=true},
  ([w])=>{w.result.discoveries.handoff.job_id='job'},
  ([w])=>{w.result.discoveries.handoff.teacher_request_id='req'},
  ([w])=>{w.result.discoveries.handoff.code='TRANSPORT_UNKNOWN'},
  ([,t])=>{t.tick.advanced=false},([,t])=>{t.tick.job.status='QUEUED'},
  ([,t])=>{t.tick.ok=false},([,,p])=>{p.pending=[{}]},([,,p])=>{delete p.pending}
 ]) {const args=fixture();mutate(args);assert.equal(shouldRecheckDiscovery(...args),false);}
});