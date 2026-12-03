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

import {tickMax2ProviderGatedLab} from '../../src/evolution/max2-provider-gated-lab.js';
import {ZERO_COST_PROOF_STORE_KEY} from '../../src/augmentio/zero-cost-proof-store.js';
import {WORKERS_AI_ZERO_COST_PROOF_SCHEMA,WORKERS_AI_ZERO_COST_PRICING_POLICY,WORKERS_FREE_STATIC_ASSET_LIMIT_KEY} from '../../src/augmentio/workers-ai-zero-cost-proof.js';
const proofAt=(patch={})=>({schema:WORKERS_AI_ZERO_COST_PROOF_SCHEMA,provider:'workers-ai',account_plan:'WORKERS_FREE',billing_path:'direct-workers-ai-binding',pricing_policy:WORKERS_AI_ZERO_COST_PRICING_POLICY,free_allocation_neurons_per_day:10000,free_overage_behavior:'FAIL_NOT_BILL',plan_evidence:{source:'cloudflare-account-entitlements-api',account_type:'standard',entitlement_key:WORKERS_FREE_STATIC_ASSET_LIMIT_KEY,entitlement_value:20000,workers_free_reference_value:20000},models:[model],verified_at:new Date(Date.now()-60000).toISOString(),expires_at:new Date(Date.now()+600000).toISOString(),...patch});
const publish=(db,p=proofAt(),status='VERIFIED')=>db.prepare("INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?) ON CONFLICT(bridge_id) DO UPDATE SET last_seen=excluded.last_seen,status=excluded.status,metadata_json=excluded.metadata_json").bind(ZERO_COST_PROOF_STORE_KEY,1,status,JSON.stringify({workers_ai:p})).run();
const providerTick=(db,patch={},optsPatch={})=>tickMax2ProviderGatedLab(db,{...snap,operation:{jobId:job.id,updatedAt:job.updated_at,status:job.status,authorizedSha:sha,phase:cloudPlan[0].phase,execution:'cloud',requestDigest:cloudPlan[0].requestDigest},...patch},{...opts,stepIndex:0,expectedOwnerVersion:42,leaseOwner:'first',...optsPatch});
const prepare=async db=>{await ready(db);await insert(db);};
const noDebit=async db=>assert.equal((await q(db)).neurons,0);
test('caller cloudAuthorized cannot replace canonical provider evidence',()=>fixture(async db=>{
 await prepare(db);assert.equal((await providerTick(db)).code,'LAB_PROVIDER_PROOF_MISSING');await noDebit(db);
}));
test('verified canonical proof permits only synthetic reserve and start',()=>fixture(async db=>{
 await prepare(db);await publish(db);assert.equal((await providerTick(db,{cloudAuthorized:false})).status,'RESERVED');assert.equal((await providerTick(db)).status,'STARTED');assert.equal((await q(db)).calls,0);
}));
test('expired proof denied using database clock not synthetic mission clock',()=>fixture(async db=>{
 await prepare(db);await publish(db,proofAt({expires_at:new Date(Date.now()-1000).toISOString()}));assert.equal((await providerTick(db)).code,'LAB_PROVIDER_PROOF_DENIED');await noDebit(db);
}));
test('proof for another model and paid overage are denied',()=>fixture(async db=>{
 await prepare(db);await publish(db,proofAt({models:['other']}));assert.equal((await providerTick(db)).code,'LAB_PROVIDER_PROOF_DENIED');
 await publish(db,proofAt({free_overage_behavior:'BILL'}));assert.equal((await providerTick(db)).code,'LAB_PROVIDER_PROOF_DENIED');await noDebit(db);
}));
test('unregistered or non-top model cannot enter provider plan',()=>fixture(async db=>{
 await prepare(db);await publish(db,proofAt({models:[model,'@cf/openai/gpt-oss-20b']}));
 assert.equal((await providerTick(db,{}, {cloudPlan:[cloudPlan[0],{...cloudPlan[1],model:'@cf/openai/gpt-oss-20b'}]})).code,'LAB_PROVIDER_MODEL_INELIGIBLE');await noDebit(db);
}));
test('revoked proof prevents START after reservation',()=>fixture(async db=>{
 await prepare(db);await publish(db);const a=await providerTick(db);assert.equal(a.status,'RESERVED');
 await publish(db,proofAt(),'REVOKED');assert.equal((await providerTick(db)).code,'LAB_PROVIDER_PROOF_MISSING');
 assert.equal((await db.prepare('SELECT status FROM max2_lab_global_receipts WHERE id=?').bind(a.id).first()).status,'RESERVED');
}));
test('proof replacement racing reserve is denied atomically even at same revision',()=>fixture(async db=>{
 await prepare(db);await publish(db);
 const race={prepare(sql){const stmt=db.prepare(sql);if(!sql.startsWith('INSERT INTO max2_lab_global_receipts'))return stmt;return {bind(...v){stmt.bind(...v);return this;},async run(){await publish(db,proofAt({models:['other']}));return stmt.run();}};}};
 assert.equal((await providerTick(race)).kind,'WAIT');await noDebit(db);
}));
test('proof deletion racing START is denied atomically',()=>fixture(async db=>{
 await prepare(db);await publish(db);const a=await providerTick(db);assert.equal(a.status,'RESERVED');
 const race={prepare(sql){const stmt=db.prepare(sql);if(!sql.startsWith('UPDATE max2_lab_global_receipts SET'))return stmt;return {bind(...v){stmt.bind(...v);return this;},async run(){await db.prepare('DELETE FROM dev_bridge_state WHERE bridge_id=?').bind(ZERO_COST_PROOF_STORE_KEY).run();return stmt.run();}};}};
 assert.equal((await providerTick(race)).kind,'WAIT');assert.equal((await db.prepare('SELECT status FROM max2_lab_global_receipts WHERE id=?').bind(a.id).first()).status,'RESERVED');
}));
