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

import {tickMax2ProofGatedLab} from '../../src/evolution/max2-proof-gated-tick-lab.js';
const gated=(db,i,patch={})=>{const s=cloudPlan[i];return tickMax2ProofGatedLab(db,{...snap,operation:{jobId:job.id,updatedAt:job.updated_at,status:job.status,authorizedSha:sha,phase:s.phase,execution:'cloud',requestDigest:s.requestDigest},...patch},{...opts,stepIndex:i});};
const q=db=>db.prepare('SELECT neurons,calls FROM mel_ai_neuron_budget WHERE day=?').bind(day).first();
const settle=(db,id,i,actual)=>transitionGlobalQuotaLab(db,{id,day,now,type:'SETTLE',actual,evidence:proofs[i+1].evidenceDigest});
test('no reservation before checkpoint and inspection proof',()=>fixture(async db=>{
 assert.equal((await gated(db,0)).code,'SHARED_CHECKPOINT_MISSING');await init(db);
 assert.equal((await gated(db,0)).code,'LAB_CHECKPOINT_PREDECESSOR_REQUIRED');assert.equal((await q(db)).neurons,0);
}));
test('settled first receipt alone cannot start implementation',()=>fixture(async db=>{
 await init(db);await add(db,0);const a=await gated(db,0);assert.equal(a.status,'RESERVED');assert.equal((await gated(db,0)).status,'STARTED');await settle(db,a.id,0,80);
 assert.equal((await gated(db,1)).code,'LAB_CHECKPOINT_PREDECESSOR_REQUIRED');assert.equal((await q(db)).neurons,80);
}));
test('complete gated chain uses only persisted predecessors and shared quota',()=>fixture(async db=>{
 await init(db);await add(db,0);
 const a=await gated(db,0);assert.equal(a.status,'RESERVED');assert.equal((await gated(db,0)).status,'STARTED');await settle(db,a.id,0,80);await add(db,1);
 const b=await gated(db,1);assert.equal(b.status,'RESERVED');assert.equal((await gated(db,1)).status,'STARTED');await settle(db,b.id,1,70);await add(db,2);
 assert.equal((await add(db,3)).projection.kind,'SYNTHETIC_MISSION_QUALIFIED');assert.equal((await q(db)).neurons,150);assert.equal((await q(db)).calls,2);
}));
test('checkpoint change racing reservation prevents quota debit',()=>fixture(async db=>{
 await init(db);await add(db,0);
 const race={prepare(sql){const stmt=db.prepare(sql);if(!sql.startsWith('INSERT INTO max2_lab_global_receipts'))return stmt;return {bind(...v){stmt.bind(...v);return this;},async run(){await db.prepare("UPDATE dev_bridge_state SET last_seen=last_seen+1 WHERE status='MAX2_LAB_SHARED_CHECKPOINT'").run();return stmt.run();}};}};
 assert.equal((await gated(race,0)).kind,'WAIT');assert.equal((await q(db)).neurons,0);
}));
test('checkpoint change racing START leaves receipt reserved',()=>fixture(async db=>{
 await init(db);await add(db,0);const a=await gated(db,0);assert.equal(a.status,'RESERVED');
 const race={prepare(sql){const stmt=db.prepare(sql);if(!sql.startsWith('UPDATE max2_lab_global_receipts SET'))return stmt;return {bind(...v){stmt.bind(...v);return this;},async run(){await db.prepare("UPDATE dev_bridge_state SET last_seen=last_seen+1 WHERE status='MAX2_LAB_SHARED_CHECKPOINT'").run();return stmt.run();}};}};
 assert.equal((await gated(race,0)).kind,'WAIT');assert.equal((await db.prepare('SELECT status FROM max2_lab_global_receipts WHERE id=?').bind(a.id).first()).status,'RESERVED');
}));
test('owner STOP and absent lease still prevent gated START',()=>fixture(async db=>{
 await init(db);await add(db,0);assert.equal((await gated(db,0,{control:{...control,paused:true}})).kind,'WAIT');
 await gated(db,0);assert.equal((await gated(db,0,{leaseAvailable:false})).kind,'WAIT');
 assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM max2_lab_global_receipts WHERE status='STARTED'").first()).n,0);
}));
test('two competing gated starts produce at most one committed transition',()=>fixture(async db=>{
 await init(db);await add(db,0);await gated(db,0);const rs=await Promise.all([gated(db,0),gated(db,0)]);assert.equal(rs.filter(x=>x.kind==='COMMITTED').length,1);
}));
