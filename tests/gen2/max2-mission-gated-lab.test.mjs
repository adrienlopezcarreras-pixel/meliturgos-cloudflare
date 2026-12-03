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

import {tickMax2MissionGatedLab} from '../../src/evolution/max2-mission-gated-lab.js';
const registry=async db=>db.prepare('CREATE TABLE dev_jobs(id TEXT PRIMARY KEY,created_at INTEGER,updated_at INTEGER,status TEXT,requested_by TEXT,goal TEXT,optional_context TEXT,plan_json TEXT,files_json TEXT,patch_json TEXT,tests_json TEXT,result_json TEXT,candidate_branch TEXT,approval_status TEXT,error TEXT)').run();
const insert=(db,id=job.id,status=job.status,created=100,revision=120)=>db.prepare("INSERT INTO dev_jobs(id,created_at,updated_at,status,requested_by,goal,plan_json,result_json) VALUES(?,?,?,?,'mel-autonomy','fixture','{}','{}')").bind(id,created,revision,status).run();
const missionTick=(db,patch={})=>tickMax2MissionGatedLab(db,{...snap,operation:{jobId:job.id,updatedAt:job.updated_at,status:job.status,authorizedSha:sha,phase:cloudPlan[0].phase,execution:'cloud',requestDigest:cloudPlan[0].requestDigest},...patch},{...opts,stepIndex:0,expectedOwnerVersion:42,leaseOwner:'first'});
const ready=async db=>{await setup(db);await acquire(db);await registry(db);};
test('missing canonical mission cannot be replaced by caller snapshot',()=>fixture(async db=>{
 await ready(db);assert.equal((await missionTick(db)).code,'LAB_CANONICAL_MISSION_CHANGED_OR_PASSIVE');assert.equal((await q(db)).neurons,0);
}));
test('canonical registry holder can reserve and start synthetic operation',()=>fixture(async db=>{
 await ready(db);await insert(db);assert.equal((await missionTick(db,{canonicalJob:{id:'forged'}})).status,'RESERVED');assert.equal((await missionTick(db)).status,'STARTED');
}));
test('passive queue and dependency wait never authorize cloud work',()=>fixture(async db=>{
 await ready(db);await insert(db,job.id,'QUEUED');assert.equal((await missionTick(db)).kind,'WAIT');
 await db.prepare("UPDATE dev_jobs SET status='WAITING_DEPENDENCY' WHERE id=?").bind(job.id).run();assert.equal((await missionTick(db)).kind,'WAIT');assert.equal((await q(db)).neurons,0);
}));
test('older canonical holder prevents admission of requested job',()=>fixture(async db=>{
 await ready(db);await insert(db);await insert(db,'older','PLANNING',1,5);
 assert.equal((await missionTick(db)).code,'LAB_CANONICAL_MISSION_CHANGED_OR_PASSIVE');assert.equal((await q(db)).neurons,0);
}));
test('mission revision change before START refuses old operation',()=>fixture(async db=>{
 await ready(db);await insert(db);const a=await missionTick(db);assert.equal(a.status,'RESERVED');
 await db.prepare('UPDATE dev_jobs SET updated_at=121 WHERE id=?').bind(job.id).run();
 assert.equal((await missionTick(db)).kind,'WAIT');assert.equal((await db.prepare('SELECT status FROM max2_lab_global_receipts WHERE id=?').bind(a.id).first()).status,'RESERVED');
}));
test('changed result with unchanged timestamp races reservation and prevents debit',()=>fixture(async db=>{
 await ready(db);await insert(db);
 const race={prepare(sql){const stmt=db.prepare(sql);if(!sql.startsWith('INSERT INTO max2_lab_global_receipts'))return stmt;return {bind(...v){stmt.bind(...v);return this;},async run(){await db.prepare("UPDATE dev_jobs SET result_json=? WHERE id=?").bind('{"changed":true}',job.id).run();return stmt.run();}};}};
 assert.equal((await missionTick(race)).kind,'WAIT');assert.equal((await q(db)).neurons,0);
}));
test('new older canonical holder racing START blocks the old job',()=>fixture(async db=>{
 await ready(db);await insert(db);const a=await missionTick(db);assert.equal(a.status,'RESERVED');
 const race={prepare(sql){const stmt=db.prepare(sql);if(!sql.startsWith('UPDATE max2_lab_global_receipts SET'))return stmt;return {bind(...v){stmt.bind(...v);return this;},async run(){await insert(db,'older','PLANNING',1,5);return stmt.run();}};}};
 assert.equal((await missionTick(race)).kind,'WAIT');assert.equal((await db.prepare('SELECT status FROM max2_lab_global_receipts WHERE id=?').bind(a.id).first()).status,'RESERVED');
}));
