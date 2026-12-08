import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeObservedBudget,proposeFromObservedMax2State} from '../../src/evolution/max2-snapshot.js';
const sha='a'.repeat(40), now=Date.parse('2026-12-03T09:00:00Z');
const budget={day:'2026-12-03',cap:5400,neurons:5299.1};
const c={paused:false,max_autonomy:true,owner_control_version:42,launch_approved_sha:sha,repair:null,repair_invalid:false};
const j={id:'job-1',requested_by:'mel-autonomy',updated_at:120,status:'TEACHER_APPROVED'};
const op={jobId:j.id,updatedAt:j.updated_at,status:j.status,authorizedSha:sha,phase:'IMPLEMENT',execution:'cloud',stepEstimate:39.1,completionReserve:59.1};
const s={control:c,canonicalJob:j,operation:op,runningSha:sha,leaseAvailable:true,cloudAuthorized:true,budget,backgroundCap:5400,now};
const cases=[
 ['fractional budget exact boundary',{},'PROPOSE_CLOUD_STEP'],
 ['fractional reserve protected',{budget:{...budget,neurons:5300.1}},'WAIT','INSUFFICIENT_COMPLETION_BUDGET'],
 ['old UTC day',{budget:{...budget,day:'2026-12-02'}},'WAIT','BUDGET_UNKNOWN'],
 ['full quota cannot replace background share',{budget:{...budget,cap:9000}},'WAIT','BUDGET_UNKNOWN'],
 ['unknown budget',{budget:null},'WAIT','BUDGET_UNKNOWN'],
 ['budget overrun',{budget:{...budget,neurons:5401}},'WAIT','INSUFFICIENT_COMPLETION_BUDGET'],
 ['negative usage',{budget:{...budget,neurons:-1}},'WAIT','BUDGET_UNKNOWN'],
 ['nonfinite usage',{budget:{...budget,neurons:Infinity}},'WAIT','BUDGET_UNKNOWN'],
 ['missing cost',{operation:{...op,stepEstimate:undefined}},'WAIT','BUDGET_UNKNOWN'],
 ['owner stop',{control:{...c,owner_stopped:true}},'WAIT','OWNER_STOP_OR_UNKNOWN'],
 ['pause',{control:{...c,paused:true}},'WAIT','OWNER_STOP_OR_UNKNOWN'],
 ['MAX disabled',{control:{...c,max_autonomy:false}},'WAIT','OWNER_STOP_OR_UNKNOWN'],
 ['owner version missing',{control:{...c,owner_control_version:null}},'WAIT','OWNER_STOP_OR_UNKNOWN'],
 ['SHA mismatch',{runningSha:'b'.repeat(40)},'WAIT','LAUNCH_NOT_QUALIFIED'],
 ['repair invalid',{control:{...c,repair_invalid:true}},'WAIT','REPAIR_SCOPE_UNKNOWN'],
 ['repair stale authority',{control:{...c,repair:{schema:'mel.autonomy-repair/v1',job_id:j.id,owner_control_version:41,started_at:1}}},'WAIT','REPAIR_SCOPE_UNKNOWN'],
 ['repair other job',{control:{...c,repair:{schema:'mel.autonomy-repair/v1',job_id:'other',owner_control_version:42,started_at:1}}},'WAIT','OUTSIDE_REPAIR_SCOPE'],
 ['repair exact authority',{control:{...c,repair:{schema:'mel.autonomy-repair/v1',job_id:j.id,owner_control_version:42,started_at:1}}},'PROPOSE_CLOUD_STEP'],
 ['no lease',{leaseAvailable:false},'WAIT','LEASE_UNAVAILABLE'],
 ['no canonical holder',{canonicalJob:null},'WAIT','CANONICAL_JOB_UNKNOWN'],
 ['foreign requester',{canonicalJob:{...j,requested_by:'owner-chat'}},'WAIT','CANONICAL_JOB_UNKNOWN'],
 ['stale job revision',{canonicalJob:{...j,updated_at:121}},'WAIT','OPERATION_STALE_OR_UNKNOWN'],
 ['changed status',{canonicalJob:{...j,status:'READY_FOR_REVIEW'}},'WAIT','OPERATION_STALE_OR_UNKNOWN'],
 ['stale operation SHA',{operation:{...op,authorizedSha:'b'.repeat(40)}},'WAIT','OPERATION_STALE_OR_UNKNOWN'],
 ['waiting dependency',{canonicalJob:{...j,status:'WAITING_DEPENDENCY'},operation:{...op,status:'WAITING_DEPENDENCY'}},'WAIT','JOB_STATUS_NOT_ACTIONABLE'],
 ['terminal mission',{canonicalJob:{...j,status:'COMPLETED'},operation:{...op,status:'COMPLETED'}},'WAIT','JOB_STATUS_NOT_ACTIONABLE'],
 ['waiting teacher cannot repeat inference',{canonicalJob:{...j,status:'WAITING_TEACHER'},operation:{...op,status:'WAITING_TEACHER'}},'WAIT','WAITING_TEACHER_NO_NEW_INFERENCE'],
 ['waiting teacher passive reconciliation',{canonicalJob:{...j,status:'WAITING_TEACHER'},operation:{...op,status:'WAITING_TEACHER',phase:'RECONCILE',execution:'deterministic'},budget:null},'PROPOSE_DETERMINISTIC_STEP'],
 ['disabled local',{operation:{...op,execution:'local'},localReady:true,localAuthorized:false},'WAIT','LOCAL_UNAVAILABLE_OR_UNAUTHORIZED'],
 ['authorized local without cloud budget',{operation:{...op,execution:'local'},localReady:true,localAuthorized:true,budget:null},'PROPOSE_LOCAL_STEP'],
 ['cloud not authorized',{cloudAuthorized:false},'WAIT','CLOUD_UNAUTHORIZED']
];
for(const [name,patch,kind,reason] of cases)test(name,()=>{
 const input={...s,...patch};const before=structuredClone(input);const out=proposeFromObservedMax2State(input);
 assert.equal(out.kind,kind);if(reason)assert.equal(out.reason,reason);
 assert.deepEqual(input,before);assert.deepEqual(proposeFromObservedMax2State(input),out);
 if(kind!=='WAIT')assert.equal(out.revision,j.updated_at);
});
test('safe rounding',()=>assert.deepEqual(normalizeObservedBudget({observed:budget,now,backgroundCap:5400,stepEstimate:39.1,completionReserve:59.1}),{remaining:100,stepEstimate:40,completionReserve:60}));
test('invalid clock fails closed',()=>assert.equal(normalizeObservedBudget({observed:budget,now:1e16,backgroundCap:5400,stepEstimate:1,completionReserve:1}),null));

test('LOCAL_ONLY is retained in the snapshot even with cloud authorization and quota',()=>{
 for(const patch of [{executionPolicy:'LOCAL_ONLY'},{operation:{...op,executionPolicy:'LOCAL_ONLY'}}]){
  assert.deepEqual(proposeFromObservedMax2State({...s,...patch}),{kind:'WAIT',reason:'LOCAL_ONLY_CLOUD_DENIED'});
 }
});
test('LOCAL_ONLY allows deterministic work and waits for unavailable Ollama',()=>{
 const local={...s,executionPolicy:'LOCAL_ONLY',operation:{...op,execution:'local'},localAuthorized:true,localReady:false};
 assert.equal(proposeFromObservedMax2State(local).reason,'LOCAL_UNAVAILABLE_OR_UNAUTHORIZED');
 assert.equal(proposeFromObservedMax2State({...local,localReady:true,budget:null}).kind,'PROPOSE_LOCAL_STEP');
 assert.equal(proposeFromObservedMax2State({...local,operation:{...op,execution:'deterministic'},budget:null}).kind,'PROPOSE_DETERMINISTIC_STEP');
});
