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

import {tickMax2OwnerGatedLab,observeMax2OwnerControlLab} from '../../src/evolution/max2-owner-gated-lab.js';
const ownerMeta={...control,updated_at:42,source:'owner-ui'};
const writeOwner=(db,meta=ownerMeta,status='MAX_AUTONOMY',stamp=42)=>db.prepare("INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES('mel-autonomy-control',?,?,?) ON CONFLICT(bridge_id) DO UPDATE SET last_seen=excluded.last_seen,status=excluded.status,metadata_json=excluded.metadata_json").bind(stamp,status,JSON.stringify(meta)).run();
const ownerTick=(db,i=0,patch={},version=42)=>{const s=cloudPlan[i];return tickMax2OwnerGatedLab(db,{...snap,operation:{jobId:job.id,updatedAt:job.updated_at,status:job.status,authorizedSha:sha,phase:s.phase,execution:'cloud',requestDigest:s.requestDigest},...patch},{...opts,stepIndex:i,expectedOwnerVersion:version});};

import {tickMax2LeaseGatedLab} from '../../src/evolution/max2-lease-gated-lab.js';
import {tryAcquireAutonomyRuntimeLease,releaseAutonomyRuntimeLease,renewAutonomyRuntimeLease,AUTONOMY_RUNTIME_LEASE_KEY} from '../../src/evolution/autonomy-runtime-lease.js';
import {MAINTENANCE_FENCE_ID} from '../../src/maintenance/maintenance-gate.js';
const acquire=(db,owner='first')=>tryAcquireAutonomyRuntimeLease({db,owner});
const leaseTick=(db,owner='first')=>tickMax2LeaseGatedLab(db,{...snap,operation:{jobId:job.id,updatedAt:job.updated_at,status:job.status,authorizedSha:sha,phase:cloudPlan[0].phase,execution:'cloud',requestDigest:cloudPlan[0].requestDigest}},{...opts,stepIndex:0,expectedOwnerVersion:42,leaseOwner:owner});
const setup=async db=>{await init(db);await add(db,0);await writeOwner(db);};
const pause=db=>db.prepare('INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)').bind(MAINTENANCE_FENCE_ID,1,'PAUSED','{}').run();
test('caller supplied lease boolean cannot replace an acquired canonical lease',()=>fixture(async db=>{
 await setup(db);assert.equal((await leaseTick(db)).code,'LAB_RUNTIME_LEASE_OR_MAINTENANCE');assert.equal((await q(db)).neurons,0);
}));
test('canonical acquisition and renewal authorize synthetic reserve and start',()=>fixture(async db=>{
 await setup(db);assert.equal((await acquire(db)).acquired,true);assert.equal((await leaseTick(db)).status,'RESERVED');
 assert.equal(await renewAutonomyRuntimeLease({db,owner:'first'}),true);assert.equal((await leaseTick(db)).status,'STARTED');
}));
test('wrong lease holder and expired lease fail closed',()=>fixture(async db=>{
 await setup(db);await acquire(db);assert.equal((await leaseTick(db,'other')).kind,'WAIT');
 await db.prepare('UPDATE dev_bridge_state SET last_seen=0 WHERE bridge_id=?').bind(AUTONOMY_RUNTIME_LEASE_KEY).run();
 assert.equal((await leaseTick(db)).kind,'WAIT');assert.equal((await q(db)).neurons,0);
}));
test('replacement lease racing reservation prevents quota debit',()=>fixture(async db=>{
 await setup(db);await acquire(db);
 const race={prepare(sql){const stmt=db.prepare(sql);if(!sql.startsWith('INSERT INTO max2_lab_global_receipts'))return stmt;return {bind(...v){stmt.bind(...v);return this;},async run(){assert.equal(await releaseAutonomyRuntimeLease({db,owner:'first'}),true);assert.equal((await acquire(db,'second')).acquired,true);return stmt.run();}};}};
 assert.equal((await leaseTick(race)).kind,'WAIT');assert.equal((await q(db)).neurons,0);
 assert.equal((await leaseTick(db,'second')).status,'RESERVED');
}));
test('expiry racing START leaves receipt reserved',()=>fixture(async db=>{
 await setup(db);await acquire(db);const a=await leaseTick(db);assert.equal(a.status,'RESERVED');
 const race={prepare(sql){const stmt=db.prepare(sql);if(!sql.startsWith('UPDATE max2_lab_global_receipts SET'))return stmt;return {bind(...v){stmt.bind(...v);return this;},async run(){await db.prepare('UPDATE dev_bridge_state SET last_seen=0 WHERE bridge_id=?').bind(AUTONOMY_RUNTIME_LEASE_KEY).run();return stmt.run();}};}};
 assert.equal((await leaseTick(race)).kind,'WAIT');assert.equal((await db.prepare('SELECT status FROM max2_lab_global_receipts WHERE id=?').bind(a.id).first()).status,'RESERVED');
}));
test('maintenance pause racing reserve remains a fence even if expired',()=>fixture(async db=>{
 await setup(db);await acquire(db);
 const race={prepare(sql){const stmt=db.prepare(sql);if(!sql.startsWith('INSERT INTO max2_lab_global_receipts'))return stmt;return {bind(...v){stmt.bind(...v);return this;},async run(){await pause(db);return stmt.run();}};}};
 assert.equal((await leaseTick(race)).kind,'WAIT');assert.equal((await leaseTick(db)).kind,'WAIT');assert.equal((await q(db)).neurons,0);
}));
test('passive settlement survives lease release and maintenance',()=>fixture(async db=>{
 await setup(db);await acquire(db);const a=await leaseTick(db);assert.equal((await leaseTick(db)).status,'STARTED');
 await releaseAutonomyRuntimeLease({db,owner:'first'});await pause(db);assert.equal((await leaseTick(db)).kind,'WAIT');
 assert.equal((await settle(db,a.id,0,80)).kind,'COMMITTED');assert.equal((await q(db)).neurons,80);
}));
