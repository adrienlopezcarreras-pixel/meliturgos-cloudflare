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
test('missing owner row fails closed despite caller supplied enabled control',()=>fixture(async db=>{
 await init(db);await add(db,0);assert.equal((await ownerTick(db)).code,'LAB_OWNER_STOP_OR_UNKNOWN');assert.equal((await q(db)).neurons,0);
}));
test('canonical enabled owner UI row authorizes synthetic reservation and start',()=>fixture(async db=>{
 await init(db);await add(db,0);await writeOwner(db);
 assert.equal((await ownerTick(db)).status,'RESERVED');assert.equal((await ownerTick(db)).status,'STARTED');
}));
test('canonical STOP or invalid repair beats caller authority',()=>fixture(async db=>{
 await init(db);await add(db,0);
 await writeOwner(db,{...ownerMeta,owner_stopped:true});assert.equal((await ownerTick(db)).code,'LAB_OWNER_STOP_OR_UNKNOWN');
 await writeOwner(db,{...ownerMeta,repair:{schema:'mel.autonomy-repair/v1',job_id:'other',owner_control_version:42,started_at:1}});
 assert.equal((await ownerTick(db)).code,'LAB_OWNER_REPAIR_SCOPE_MISMATCH');
 await writeOwner(db,{...ownerMeta,repair:{schema:'bad'}});assert.equal((await ownerTick(db)).code,'LAB_OWNER_STOP_OR_UNKNOWN');
 assert.equal((await q(db)).neurons,0);
}));
test('changed owner version and SHA refuse operation',()=>fixture(async db=>{
 await init(db);await add(db,0);await writeOwner(db);
 assert.equal((await ownerTick(db,0,{},43)).code,'LAB_OWNER_AUTHORITY_CHANGED');
 await writeOwner(db,{...ownerMeta,launch_approved_sha:'b'.repeat(40)});
 assert.equal((await ownerTick(db)).code,'LAB_OWNER_AUTHORITY_CHANGED');
}));
test('owner STOP racing reservation prevents debit in same SQL statement',()=>fixture(async db=>{
 await init(db);await add(db,0);await writeOwner(db);
 const race={prepare(sql){const stmt=db.prepare(sql);if(!sql.startsWith('INSERT INTO max2_lab_global_receipts'))return stmt;return {bind(...v){stmt.bind(...v);return this;},async run(){await writeOwner(db,{...ownerMeta,owner_stopped:true},'PAUSED',43);return stmt.run();}};}};
 assert.equal((await ownerTick(race)).kind,'WAIT');assert.equal((await q(db)).neurons,0);
}));
test('owner metadata change with same stamp races START and is fenced',()=>fixture(async db=>{
 await init(db);await add(db,0);await writeOwner(db);const a=await ownerTick(db);
 assert.equal(a.status,'RESERVED');
 const race={prepare(sql){const stmt=db.prepare(sql);if(!sql.startsWith('UPDATE max2_lab_global_receipts SET'))return stmt;return {bind(...v){stmt.bind(...v);return this;},async run(){await writeOwner(db,{...ownerMeta,owner_stopped:true});return stmt.run();}};}};
 assert.equal((await ownerTick(race)).kind,'WAIT');assert.equal((await db.prepare('SELECT status FROM max2_lab_global_receipts WHERE id=?').bind(a.id).first()).status,'RESERVED');
}));
test('passive settlement remains possible after STOP',()=>fixture(async db=>{
 await init(db);await add(db,0);await writeOwner(db);const a=await ownerTick(db);assert.equal((await ownerTick(db)).status,'STARTED');
 await writeOwner(db,{...ownerMeta,owner_stopped:true},'PAUSED',43);assert.equal((await ownerTick(db)).kind,'WAIT');
 assert.equal((await settle(db,a.id,0,80)).kind,'COMMITTED');assert.equal((await q(db)).neurons,80);
}));
