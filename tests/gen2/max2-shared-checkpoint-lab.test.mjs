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
const fixture=async fn=>{const db=sqliteD1({maintenanceFence:true});try{await installGlobalQuotaLab(db);await db.prepare('INSERT INTO mel_ai_neuron_budget(day) VALUES(?)').bind(day).run();await fn(db);}finally{db.close();}};
const read=(db,pr=proofs,patch={})=>readMax2SharedMissionProofLab(db,snap,{plan,proofs:pr,cloudPlan,configuredCap:400,...patch});
const run=async(db,i,actual)=>{const s=cloudPlan[i],snapshot={...snap,operation:{jobId:job.id,updatedAt:job.updated_at,status:job.status,authorizedSha:sha,phase:s.phase,execution:'cloud',requestDigest:s.requestDigest}};const tick=()=>tickMax2SharedQuotaLab(db,snapshot,{plan:cloudPlan,stepIndex:i,configuredCap:400});const a=await tick();assert.equal(a.kind,'COMMITTED');assert.equal((await tick()).status,'STARTED');if(actual!==null)assert.equal((await transitionGlobalQuotaLab(db,{id:a.id,day,now,type:'SETTLE',actual,evidence:proofs[i+1].evidenceDigest})).kind,'COMMITTED');return a;};
const full=async db=>{await run(db,0,80);await run(db,1,70);};

import {initializeMax2SharedCheckpointLab,readMax2SharedCheckpointLab,appendMax2SharedCheckpointLab} from '../../src/evolution/max2-shared-checkpoint-lab.js';
const opts={plan,cloudPlan,configuredCap:400};
const init=db=>initializeMax2SharedCheckpointLab(db,snap,opts);
const cp=db=>readMax2SharedCheckpointLab(db,snap,opts);
const add=(db,i,proof=proofs[i])=>appendMax2SharedCheckpointLab(db,snap,opts,{expectedRevision:i,proof});
test('persist complete mission against shared SQL receipts only',()=>fixture(async db=>{
 assert.equal((await init(db)).kind,'INITIALIZED');assert.equal((await add(db,0)).kind,'COMMITTED');
 await run(db,0,80);assert.equal((await add(db,1)).kind,'COMMITTED');
 await run(db,1,70);assert.equal((await add(db,2)).kind,'COMMITTED');
 assert.equal((await add(db,3)).projection.kind,'SYNTHETIC_MISSION_QUALIFIED');
 const out=await cp(db);assert.equal(out.state.revision,4);assert.equal(out.projection.actualNeurons,150);
 assert.equal(await db.prepare("SELECT bridge_id FROM dev_bridge_state WHERE bridge_id='max2-lab:reservation-v1'").first(),null);
}));
test('missing checkpoint and out of order or stale proof fail closed',()=>fixture(async db=>{
 assert.equal((await add(db,0)).code,'SHARED_CHECKPOINT_MISSING');await init(db);
 assert.equal((await add(db,0,proofs[1])).code,'PHASE_PROOF_INVALID');await add(db,0);
 assert.equal((await add(db,0)).code,'SHARED_CHECKPOINT_STALE');
 assert.equal((await add(db,1)).code,'SETTLED_RECEIPT_REQUIRED');
}));
test('restart and identical replay do not append duplicate proof',()=>fixture(async db=>{
 await init(db);await add(db,0);assert.equal((await init(db)).state.revision,1);
 assert.equal((await add(db,1,proofs[0])).kind,'REPLAY');
 assert.equal((await add(db,1,{...proofs[0],outputDigest:dg(99)})).code,'SHARED_CHECKPOINT_PROOF_CONFLICT');
}));
test('different deterministic plan cannot reuse same checkpoint identity',()=>fixture(async db=>{
 await init(db);const changed={...opts,plan:{...plan,inputDigest:dg(99)}};
 assert.equal((await initializeMax2SharedCheckpointLab(db,snap,changed)).code,'SHARED_CHECKPOINT_CONTEXT_CHANGED');
}));
test('concurrent appends allow one durable write',()=>fixture(async db=>{
 await init(db);const out=await Promise.all([add(db,0),add(db,0)]);
 assert.equal(out.filter(x=>x.kind==='COMMITTED').length,1);assert.equal((await cp(db)).state.revision,1);
}));
test('cancellation racing append invalidates the atomic proof fence',()=>fixture(async db=>{
 await init(db);await add(db,0);const a=await run(db,0,80);
 const race={prepare(sql){const stmt=db.prepare(sql);if(!sql.startsWith('UPDATE dev_bridge_state SET'))return stmt;
  return {bind(...v){stmt.bind(...v);return this;},async run(){assert.equal((await cancelGlobalQuotaChainLab(db,{missionId:a.missionId,tailId:a.id,day,now,expectedStatus:'SETTLED',evidence:dg(99)})).kind,'COMMITTED');return stmt.run();}};}};
 assert.equal((await add(race,1)).code,'SHARED_CHECKPOINT_CAS_NOT_CONFIRMED');
 const raw=await db.prepare('SELECT metadata_json FROM dev_bridge_state WHERE bridge_id=?').bind('max2-lab:shared-proof:'+a.missionId).first();
 assert.equal(JSON.parse(raw.metadata_json).revision,1);
}));
test('lost acknowledgement is recovered by reading the durable prefix',()=>fixture(async db=>{
 await init(db);
 const lost={prepare(sql){const stmt=db.prepare(sql);if(!sql.startsWith('UPDATE dev_bridge_state SET'))return stmt;return {bind(...v){stmt.bind(...v);return this;},async run(){await stmt.run();throw Error('lost');}};}};
 assert.equal((await add(lost,0)).code,'SHARED_CHECKPOINT_WRITE_UNCONFIRMED');
 assert.equal((await cp(db)).state.revision,1);assert.equal((await add(db,1,proofs[0])).kind,'REPLAY');
}));
