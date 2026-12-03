import test from 'node:test';
import assert from 'node:assert/strict';
import {createReservationLedger,transitionReservationLedger} from '../../src/evolution/max2-reservation-lab.js';
import {projectMax2SyntheticMission} from '../../src/evolution/max2-mission-projection-lab.js';
const d='2026-12-03',sha='a'.repeat(40),candidate='b'.repeat(40);
const dg=i=>i.toString(16).padStart(64,'0');
const plan={schema:'mel.max2.synthetic-mission/v1',jobId:'job-1',jobRevision:12,authorizedSha:sha,inputDigest:dg(1),steps:[
 {phase:'INSPECT',execution:'deterministic',requestDigest:dg(2),estimate:0},
 {phase:'PLAN',execution:'cloud',requestDigest:dg(3),estimate:20},
 {phase:'IMPLEMENT',execution:'cloud',requestDigest:dg(4),estimate:40},
 {phase:'QUALIFY',execution:'deterministic',requestDigest:dg(5),estimate:0}
]};
const identity=s=>({jobId:plan.jobId,jobRevision:plan.jobRevision,authorizedSha:sha,phase:s.phase,requestDigest:s.requestDigest});
const proofs=plan.steps.map((s,i)=>({schema:'mel.max2.synthetic-phase-proof/v1',...identity(s),inputDigest:i?dg(10+i-1):plan.inputDigest,outputDigest:dg(10+i),evidenceDigest:dg(20+i),passed:true,
 ...(i===2?{candidateSha:candidate,teacherApprovedPlanDigest:dg(11)}:{}),
 ...(i===3?{candidateSha:candidate,testedSha:candidate,councilApprovedSha:candidate,testsPassed:true,qualificationDigest:dg(30)}:{})}));
const init=(cap=100)=>createReservationLedger({utcDay:d,cap});
const cmd=(l,type,extra)=>transitionReservationLedger(l,{type,ledgerDay:d,currentDay:d,expectedRevision:l.revision,...extra});
const req=i=>({...identity(plan.steps[i]),estimate:plan.steps[i].estimate,completionReserve:plan.steps.slice(i+1).reduce((n,s)=>n+s.estimate,0)});
const start=(l,i)=>{const a=cmd(l,'RESERVE',{request:req(i)});assert.equal(a.kind,'CHANGE');const b=cmd(a.state,'START',{request:req(i)});assert.equal(b.kind,'CHANGE');return b.state;};
const settle=(l,i,cost)=>{const a=cmd(l,'SETTLE',{key:l.receipts.at(-1).key,actualCost:cost,evidenceDigest:proofs[i].evidenceDigest});assert.equal(a.kind,'CHANGE');return a.state;};
const first=()=>settle(start(init(),1),1,15);
const all=()=>settle(start(first(),2),2,35);
const p=(pr=[],l=init(),pl=plan)=>projectMax2SyntheticMission(pl,pr,l);
const expect=(x,k,c)=>{assert.equal(x.kind,k);if(c)assert.equal(x.code,c);};
test('full synthetic mission consumes two cloud receipts and qualifies exact candidate',()=>{
 const l=all();const out=p(proofs,l);expect(out,'SYNTHETIC_MISSION_QUALIFIED');assert.equal(out.actualNeurons,50);assert.equal(out.candidateSha,candidate);assert.equal(out.proofCount,4);
});
test('inspection first without neuron reservation',()=>{const out=p();expect(out,'NEXT_SYNTHETIC_STEP');assert.equal(out.phase,'INSPECT');assert.equal(out.execution,'deterministic');});
test('plan reserves implementation cost',()=>{const out=p(proofs.slice(0,1));assert.equal(out.request.estimate,20);assert.equal(out.request.completionReserve,40);});
test('insufficient total completion budget refuses cloud step',()=>expect(p(proofs.slice(0,1),init(59)),'WAIT','COMPLETION_BUDGET_OR_SLOT_UNAVAILABLE'));
test('started receipt cannot advance proof prefix',()=>{const l=start(init(),1);expect(p(proofs.slice(0,2),l),'WAIT','SETTLED_RECEIPT_REQUIRED');const out=p(proofs.slice(0,1),l);expect(out,'AWAIT_SYNTHETIC_PROOF');assert.equal(out.receiptStatus,'STARTED');});
test('settled receipt awaits phase proof instead of another cloud call',()=>{const out=p(proofs.slice(0,1),first());expect(out,'AWAIT_SYNTHETIC_PROOF');assert.equal(out.receiptStatus,'SETTLED');});
test('replay after serialized restart advances to implementation',()=>{const out=p(JSON.parse(JSON.stringify(proofs.slice(0,2))),JSON.parse(JSON.stringify(first())));expect(out,'NEXT_SYNTHETIC_STEP');assert.equal(out.phase,'IMPLEMENT');assert.equal(out.request.completionReserve,0);});
test('no qualification before all proofs',()=>{const out=p(proofs.slice(0,3),all());expect(out,'NEXT_SYNTHETIC_STEP');assert.equal(out.phase,'QUALIFY');});
test('skipped phase rejected',()=>expect(p([proofs[1]],first()),'WAIT','PHASE_PROOF_INVALID'));
test('foreign job, revision, sha, request or input digest rejected',()=>{for(const patch of [{jobId:'other'},{jobRevision:13},{authorizedSha:'c'.repeat(40)},{requestDigest:dg(99)},{inputDigest:dg(99)}])expect(p([{...proofs[0],...patch}]),'WAIT','PHASE_PROOF_INVALID');});
test('unsettled or conflicting evidence cannot be counted',()=>expect(p([proofs[0],{...proofs[1],evidenceDigest:dg(99)}],first()),'WAIT','SETTLED_RECEIPT_REQUIRED'));
test('teacher approval bound to plan output',()=>expect(p([proofs[0],proofs[1],{...proofs[2],teacherApprovedPlanDigest:dg(99)}],all()),'WAIT','IMPLEMENTATION_GATE_REQUIRED'));
test('qualification requires exact tests and council candidate',()=>{for(const patch of [{testedSha:sha},{councilApprovedSha:sha},{candidateSha:sha},{testsPassed:false},{qualificationDigest:null}])expect(p([...proofs.slice(0,3),{...proofs[3],...patch}],all()),'WAIT','EXACT_CANDIDATE_QUALIFICATION_REQUIRED');});
test('failed proof never completes mission',()=>expect(p([...proofs.slice(0,3),{...proofs[3],passed:false}],all()),'WAIT','PHASE_PROOF_INVALID'));
test('duplicate digest or reordered plan fails closed',()=>{for(const steps of [[plan.steps[0],{...plan.steps[1],requestDigest:plan.steps[0].requestDigest},...plan.steps.slice(2)],[plan.steps[1],plan.steps[0],...plan.steps.slice(2)]])expect(p([],init(),{...plan,steps}),'WAIT','MISSION_PLAN_INVALID');});
test('over-budget implementation is refused before new reservation',()=>{const l=settle(start(init(60),1),1,25);expect(p(proofs.slice(0,2),l),'WAIT','COMPLETION_BUDGET_OR_SLOT_UNAVAILABLE');});
test('pure projection leaves durable inputs unchanged',()=>{const l=all(),before=JSON.stringify([plan,proofs,l]);p(proofs,l);assert.equal(JSON.stringify([plan,proofs,l]),before);});
