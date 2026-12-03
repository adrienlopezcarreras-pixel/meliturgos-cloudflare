import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from '../helpers/sqlite-d1.mjs';
import {installGlobalQuotaLab,transitionGlobalQuotaLab,cancelGlobalQuotaChainLab} from '../../src/evolution/max2-global-quota-lab.js';
import {tickMax2SharedQuotaLab} from '../../src/evolution/max2-shared-quota-tick-lab.js';
import {readMax2SharedMissionProofLab} from '../../src/evolution/max2-shared-mission-proof-lab.js';
const now=Date.parse('2026-12-03T09:00:00Z'),day='2026-12-03',sha='a'.repeat(40),candidate='b'.repeat(40);
const dg=i=>i.toString(16).padStart(64,'0'),model='@cf/openai/gpt-oss-120b',bound={schema:'mel.max2.synthetic-token-bound/v1',inputTokens:1000,outputTokens:1000};
const cloudPlan=[{phase:'PLAN',requestDigest:dg(3),model,bound},{phase:'IMPLEMENT',requestDigest:dg(4),model,bound}];
const job={id:'job-1',updated_at:120,requested_by:'mel-autonomy',status:'TEACHER_APPROVED'};
const control={paused:false,max_autonomy:true,owner_control_version:42,launch_approved_sha:sha,repair:null,repair_invalid:false};
const snap={now,runningSha:sha,canonicalJob:job,control,leaseAvailable:true,cloudAuthorized:true};
const plan={schema:'mel.max2.synthetic-mission/v1',jobId:job.id,jobRevision:job.updated_at,authorizedSha:sha,inputDigest:dg(1),steps:[
 {phase:'INSPECT',execution:'deterministic',requestDigest:dg(2),estimate:0},
 ...cloudPlan.map(s=>({phase:s.phase,execution:'cloud',requestDigest:s.requestDigest,estimate:100})),
 {phase:'QUALIFY',execution:'deterministic',requestDigest:dg(5),estimate:0}]};
const proofs=plan.steps.map((s,i)=>({schema:'mel.max2.synthetic-phase-proof/v1',jobId:job.id,jobRevision:job.updated_at,authorizedSha:sha,phase:s.phase,requestDigest:s.requestDigest,inputDigest:i?dg(10+i-1):plan.inputDigest,outputDigest:dg(10+i),evidenceDigest:dg(20+i),passed:true,
 ...(i===2?{candidateSha:candidate,teacherApprovedPlanDigest:dg(11)}:{}),...(i===3?{candidateSha:candidate,testedSha:candidate,councilApprovedSha:candidate,testsPassed:true,qualificationDigest:dg(30)}:{})}));
const fixture=async fn=>{const db=sqliteD1();try{await installGlobalQuotaLab(db);await db.prepare('INSERT INTO mel_ai_neuron_budget(day) VALUES(?)').bind(day).run();await fn(db);}finally{db.close();}};
const read=(db,pr=proofs,patch={})=>readMax2SharedMissionProofLab(db,snap,{plan,proofs:pr,cloudPlan,configuredCap:400,...patch});
const run=async(db,i,actual)=>{const s=cloudPlan[i],snapshot={...snap,operation:{jobId:job.id,updatedAt:job.updated_at,status:job.status,authorizedSha:sha,phase:s.phase,execution:'cloud',requestDigest:s.requestDigest}};const tick=()=>tickMax2SharedQuotaLab(db,snapshot,{plan:cloudPlan,stepIndex:i,configuredCap:400});const a=await tick();assert.equal(a.kind,'COMMITTED');assert.equal((await tick()).status,'STARTED');if(actual!==null)assert.equal((await transitionGlobalQuotaLab(db,{id:a.id,day,now,type:'SETTLE',actual,evidence:proofs[i+1].evidenceDigest})).kind,'COMMITTED');return a;};
const full=async db=>{await run(db,0,80);await run(db,1,70);};
test('complete shared mission verifies both settled receipts without another meter',()=>fixture(async db=>{
 await full(db);assert.deepEqual(await read(db),{kind:'SYNTHETIC_MISSION_QUALIFIED',jobId:job.id,candidateSha:candidate,actualNeurons:150,proofCount:4});
 const row=await db.prepare('SELECT neurons,calls FROM mel_ai_neuron_budget WHERE day=?').bind(day).first();assert.equal(row.neurons,150);assert.equal(row.calls,2);
}));
test('deterministic prefix advances without a receipt',()=>fixture(async db=>{
 assert.equal((await read(db,[])).nextPhase,'INSPECT');assert.equal((await read(db,proofs.slice(0,1))).nextPhase,'PLAN');
}));
test('missing or started receipt cannot prove a cloud phase',()=>fixture(async db=>{
 assert.equal((await read(db,proofs.slice(0,2))).code,'SETTLED_RECEIPT_REQUIRED');await run(db,0,null);
 assert.equal((await read(db,proofs.slice(0,2))).code,'SETTLED_RECEIPT_REQUIRED');
}));
test('only observed cost and matching evidence count toward prefix',()=>fixture(async db=>{
 await run(db,0,80);const p=await read(db,proofs.slice(0,2));assert.equal(p.actualNeurons,80);assert.equal(p.nextPhase,'IMPLEMENT');
 assert.equal((await read(db,[proofs[0],{...proofs[1],evidenceDigest:dg(99)}])).code,'SETTLED_RECEIPT_REQUIRED');
}));
test('wrong revision, request or canonical estimate cannot adopt receipt',()=>fixture(async db=>{
 await full(db);assert.equal((await read(db,proofs,{plan:{...plan,jobRevision:121}})).code,'MISSION_CONTEXT_INVALID');
 assert.equal((await read(db,proofs,{plan:{...plan,steps:plan.steps.map((s,i)=>i===1?{...s,estimate:99}:s)}})).code,'MISSION_COST_OR_REQUEST_CHANGED');
 assert.equal((await read(db,proofs,{cloudPlan:[cloudPlan[0],{...cloudPlan[1],requestDigest:dg(99)}]})).code,'MISSION_COST_OR_REQUEST_CHANGED');
}));
test('cancelled chain cannot certify even a previously settled prefix',()=>fixture(async db=>{
 const a=await run(db,0,80);assert.equal((await cancelGlobalQuotaChainLab(db,{missionId:a.missionId,tailId:a.id,day,now,expectedStatus:'SETTLED',evidence:dg(99)})).kind,'COMMITTED');
 assert.equal((await read(db,proofs.slice(0,2))).code,'SHARED_RECEIPT_CONTEXT_CHANGED');
}));
test('teacher and exact candidate Council/test proof remain mandatory',()=>fixture(async db=>{
 await full(db);assert.equal((await read(db,[...proofs.slice(0,2),{...proofs[2],teacherApprovedPlanDigest:dg(99)},proofs[3]])).code,'IMPLEMENTATION_GATE_REQUIRED');
 assert.equal((await read(db,[...proofs.slice(0,3),{...proofs[3],testedSha:sha}])).code,'EXACT_CANDIDATE_QUALIFICATION_REQUIRED');
}));
