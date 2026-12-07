import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from '../helpers/sqlite-d1.mjs';
import {installGlobalQuotaLab,transitionGlobalQuotaLab,cancelGlobalQuotaChainLab} from '../../src/evolution/max2-global-quota-lab.js';
import {tickMax2SharedQuotaLab} from '../../src/evolution/max2-shared-quota-tick-lab.js';
import {readMax2SharedMissionProofLab} from '../../src/evolution/max2-shared-mission-proof-lab.js';
const now=Date.parse('2026-12-03T09:00:00Z'),day='2026-12-03',sha='a'.repeat(40),candidate='b'.repeat(40);
const dg=i=>i.toString(16).padStart(64,'0'),model='@cf/openai/gpt-oss-120b',bound={schema:'mel.max2.synthetic-token-bound/v1',inputTokens:1000,outputTokens:1000};
const messages=[{role:'user',content:'lab plan'}];
const cloudPlan=[{phase:'PLAN',model,bound},{phase:'IMPLEMENT',model,bound}];
for(const step of cloudPlan)step.requestDigest=await max2MeasuredFixtureRequestDigest(step,messages);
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
const q=async db=>{const row=await db.prepare('SELECT neurons,calls FROM mel_ai_neuron_budget WHERE day=?').bind(day).first();assert.ok(row,'budget row must exist');return {...row};};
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

import {max2MeasuredFixtureRequestDigest} from '../../src/evolution/max2-measured-result-lab.js';
import {tickMax2MockDispatchLab,recoverMax2MockDispatchLab} from '../../src/evolution/max2-mock-dispatch-lab.js';
import {readMax2ReceiptReconciliationLab} from '../../src/evolution/max2-receipt-reconciliation-lab.js';
const options={...opts,stepIndex:0,expectedOwnerVersion:42,leaseOwner:'first',messages,now};
const snapshot={...snap,operation:{jobId:job.id,updatedAt:job.updated_at,status:job.status,authorizedSha:sha,phase:cloudPlan[0].phase,execution:'cloud',requestDigest:cloudPlan[0].requestDigest}};
const boot=async db=>{await prepare(db);await publish(db);};
const result={response:'lab response',usage:{prompt_tokens:1000,completion_tokens:500}};
const dispatch=(db,fn,patch={})=>tickMax2MockDispatchLab(db,snapshot,{...options,mockInvoke:fn,...patch});
test('only START winner invokes mock; replay uses journal and never charges twice',()=>fixture(async db=>{
 await boot(db);let calls=0;const fn=async()=>{calls++;return result;};
 assert.equal((await dispatch(db,fn)).status,'RESERVED');assert.equal(calls,0);
 const a=await Promise.all([dispatch(db,fn),dispatch(db,fn)]);
 assert.equal(a.filter(x=>x.kind==='MEASURED_FIXTURE_SETTLED').length,1);assert.equal(calls,1);
 assert.equal((await dispatch(db,fn)).kind,'OBSERVED_SETTLED');assert.equal(calls,1);assert.deepEqual(await q(db),{neurons:66,calls:1});
}));
test('ambiguous invocation failure retains hold and prevents retries',()=>fixture(async db=>{
 await boot(db);let calls=0;const fn=async()=>{calls++;throw Error('lost response');};
 assert.equal((await dispatch(db,fn)).status,'RESERVED');assert.equal((await dispatch(db,fn)).code,'LAB_DISPATCH_OUTCOME_UNKNOWN');
 assert.equal((await dispatch(db,fn)).code,'LAB_AWAITING_SYNTHETIC_RESULT');assert.equal(calls,1);assert.deepEqual(await q(db),{neurons:100,calls:0});
}));
test('owner stop before START prevents mock invocation',()=>fixture(async db=>{
 await boot(db);let calls=0;const fn=async()=>{calls++;return result;};
 assert.equal((await dispatch(db,fn)).status,'RESERVED');await pause(db);
 assert.equal((await dispatch(db,fn)).kind,'WAIT');assert.equal(calls,0);
}));
test('lost settlement acknowledgement recovers persisted response without calling mock again',()=>fixture(async db=>{
 await boot(db);let calls=0;const fn=async()=>{calls++;return result;};
 assert.equal((await dispatch(db,fn)).status,'RESERVED');
 const race={prepare(sql){const stmt=db.prepare(sql);if(!sql.startsWith('UPDATE max2_lab_global_receipts SET'))return stmt;return {bind(...v){stmt.bind(...v);this.to=v[0];return this;},async run(){if(this.to==='SETTLED')throw Error('storage interrupted');return stmt.run();}};}};
 assert.equal((await dispatch(race,fn)).kind,'WAIT');assert.equal(calls,1);
 const reconciliation=await readMax2ReceiptReconciliationLab(db,snap,{plan:cloudPlan,configuredCap:400});
 assert.equal(reconciliation.kind,'RECEIPT_RECONCILIATION_OBSERVED');
 assert.equal(reconciliation.steps[0].status,'STARTED');
 assert.equal(reconciliation.steps[0].journalState,'PRESENT_VALIDATED');
 assert.equal(reconciliation.steps[0].reconciliation,'SYNTHETIC_RESULT_JOURNALED_NOT_SETTLED');
 assert.equal(reconciliation.journaledUnsettledCount,1);
 assert.equal(reconciliation.automaticRetryAllowed,false);
 assert.equal(reconciliation.automaticSettlementAllowed,false);
 assert.equal(reconciliation.providerDispatchAllowed,false);
 await pause(db);assert.equal((await recoverMax2MockDispatchLab(db,snapshot,options)).kind,'MEASURED_FIXTURE_SETTLED');
 assert.equal((await dispatch(db,fn)).kind,'OBSERVED_SETTLED');assert.equal(calls,1);assert.deepEqual(await q(db),{neurons:66,calls:1});
}));
test('journal write failure never authorizes a second invocation',()=>fixture(async db=>{
 await boot(db);let calls=0;const fn=async()=>{calls++;return result;};
 assert.equal((await dispatch(db,fn)).status,'RESERVED');
 const race={prepare(sql){const stmt=db.prepare(sql);if(!sql.startsWith('INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) SELECT'))return stmt;return {bind(){return this;},async run(){throw Error('journal lost');}};}};
 assert.equal((await dispatch(race,fn)).kind,'WAIT');assert.equal(calls,1);
 const reconciliation=await readMax2ReceiptReconciliationLab(db,snap,{plan:cloudPlan,configuredCap:400});
 assert.equal(reconciliation.steps[0].status,'STARTED');
 assert.equal(reconciliation.steps[0].journalState,'ABSENT');
 assert.equal(reconciliation.steps[0].reconciliation,'SYNTHETIC_START_OUTCOME_UNRESOLVED');
 assert.equal(reconciliation.unresolvedStartCount,1);
 assert.equal((await dispatch(db,fn)).code,'LAB_AWAITING_SYNTHETIC_RESULT');assert.equal(calls,1);
}));
test('request mismatch refuses before reservation or invocation',()=>fixture(async db=>{
 await boot(db);let calls=0;const fn=async()=>{calls++;return result;};
 assert.equal((await dispatch(db,fn,{messages:[{role:'user',content:'changed'}]})).code,'LAB_DISPATCH_CONTEXT_INVALID');assert.equal(calls,0);await noDebit(db);
}));

test('lost START acknowledgement cannot invoke mock or retry after restart',()=>fixture(async db=>{
 await boot(db);let calls=0;const fn=async()=>{calls++;return result;};
 const reserved=await dispatch(db,fn);assert.equal(reserved.status,'RESERVED');
 const race={prepare(sql){const stmt=db.prepare(sql);if(!sql.startsWith('UPDATE max2_lab_global_receipts SET'))return stmt;return {bind(...v){stmt.bind(...v);this.to=v[0];return this;},async run(){const x=await stmt.run();if(this.to==='STARTED')throw Error('START ack lost');return x;}};}};
 assert.equal((await dispatch(race,fn)).kind,'WAIT');assert.equal(calls,0);
 assert.equal((await db.prepare('SELECT status FROM max2_lab_global_receipts WHERE id=?').bind(reserved.id).first()).status,'STARTED');
 assert.equal((await dispatch(db,fn)).code,'LAB_AWAITING_SYNTHETIC_RESULT');assert.equal(calls,0);assert.deepEqual(await q(db),{neurons:100,calls:0});
}));
test('malformed durable journal blocks recovery and new invocation',()=>fixture(async db=>{
 await boot(db);let calls=0;const fn=async()=>{calls++;return result;};
 const a=await dispatch(db,fn);assert.equal(a.status,'RESERVED');
 await db.prepare("INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)").bind('max2-lab:mock-result:'+a.id,now,'MAX2_LAB_MOCK_RESULT','{}').run();
 assert.equal((await dispatch(db,fn)).code,'LAB_DISPATCH_JOURNAL_INVALID');assert.equal(calls,0);
 const reconciliation=await readMax2ReceiptReconciliationLab(db,snap,{plan:cloudPlan,configuredCap:400});
 assert.equal(reconciliation.kind,'WAIT');assert.equal(reconciliation.code,'RECEIPT_JOURNAL_INVALID');
 assert.deepEqual(await q(db),{neurons:100,calls:0});
}));

import {readMax2MeasuredMissionProofLab} from '../../src/evolution/max2-measured-mission-proof-lab.js';
import {readMax2MockDispatchEvidenceLab} from '../../src/evolution/max2-mock-dispatch-lab.js';
const measuredProof=(x,patch={})=>({...proofs[1],outputDigest:x.outputDigest,evidenceDigest:x.evidenceDigest,...patch});
const qualify=(db,pr,patch={})=>readMax2MeasuredMissionProofLab(db,snapshot,{...options,proofs:pr,messagesByStep:[messages,messages],...patch});
const completed=async(db,res=result)=>{await boot(db);const fn=async()=>res;assert.equal((await dispatch(db,fn)).status,'RESERVED');const x=await dispatch(db,fn);assert.equal(x.kind,'MEASURED_FIXTURE_SETTLED');return x;};
test('measured prefix requires exact journal-backed output and receipt',()=>fixture(async db=>{
 const x=await completed(db);
 assert.equal((await qualify(db,[proofs[0],measuredProof(x)])).kind,'MEASURED_LAB_PREFIX_VERIFIED');
 assert.deepEqual(await q(db),{neurons:66,calls:1});
}));
test('settled bound overrun is billed but cannot qualify',()=>fixture(async db=>{
 const x=await completed(db,{response:'too large',usage:{prompt_tokens:1000,completion_tokens:2000}});
 assert.equal((await qualify(db,[proofs[0],measuredProof(x)])).code,'LAB_MEASURED_PROOF_OUTPUT_UNUSABLE');
 assert.deepEqual(await q(db),{neurons:169,calls:1});
}));
test('empty answer is billed but cannot qualify',()=>fixture(async db=>{
 const x=await completed(db,{response:'',usage:{prompt_tokens:1000,completion_tokens:0}});
 assert.equal((await qualify(db,[proofs[0],measuredProof(x)])).code,'LAB_MEASURED_PROOF_OUTPUT_UNUSABLE');
 assert.deepEqual(await q(db),{neurons:32,calls:1});
}));
test('forged output digest with correct accounting evidence cannot qualify',()=>fixture(async db=>{
 const x=await completed(db);
 assert.equal((await qualify(db,[proofs[0],measuredProof(x,{outputDigest:dg(99)})])).code,'LAB_MEASURED_PROOF_DIGEST_MISMATCH');
}));
test('missing journal or different messages cannot qualify a settled receipt',()=>fixture(async db=>{
 const x=await completed(db);
 assert.equal((await qualify(db,[proofs[0],measuredProof(x)],{messagesByStep:[[{role:'user',content:'other'}],messages]})).code,'LAB_MEASURED_PROOF_RESULT_REQUIRED');
 await db.prepare('DELETE FROM dev_bridge_state WHERE bridge_id=?').bind('max2-lab:mock-result:'+x.id).run();
 assert.equal((await qualify(db,[proofs[0],measuredProof(x)])).code,'LAB_MEASURED_PROOF_RESULT_REQUIRED');
}));
test('read-only evidence lookup cannot settle a journal after storage interruption',()=>fixture(async db=>{
 await boot(db);const fn=async()=>result;const a=await dispatch(db,fn);assert.equal(a.status,'RESERVED');
 const race={prepare(sql){const stmt=db.prepare(sql);if(!sql.startsWith('UPDATE max2_lab_global_receipts SET'))return stmt;return {bind(...v){stmt.bind(...v);this.to=v[0];return this;},async run(){if(this.to==='SETTLED')throw Error('interrupted');return stmt.run();}};}};
 assert.equal((await dispatch(race,fn)).kind,'WAIT');
 assert.equal((await readMax2MockDispatchEvidenceLab(db,snapshot,options)).code,'LAB_MEASURED_NOT_SETTLED');
 assert.deepEqual(await q(db),{neurons:100,calls:0});
}));

const strictOpts={...options,messagesByStep:[messages,messages]};
const appendMeasured=(db,proof)=>appendMax2SharedCheckpointLab(db,snapshot,strictOpts,{expectedRevision:1,proof});
const secondSnapshot={...snapshot,operation:{...snapshot.operation,phase:'IMPLEMENT',requestDigest:cloudPlan[1].requestDigest}};
const secondDispatch=(db,fn)=>tickMax2MockDispatchLab(db,secondSnapshot,{...strictOpts,stepIndex:1,mockInvoke:fn});
test('strict checkpoint rejects overrun before advancing proof prefix',()=>fixture(async db=>{
 const x=await completed(db,{response:'too large',usage:{prompt_tokens:1000,completion_tokens:2000}});
 assert.equal((await appendMeasured(db,measuredProof(x))).code,'LAB_MEASURED_PROOF_OUTPUT_UNUSABLE');
 assert.equal((await cp(db)).state.revision,1);
}));
test('strict dispatch refuses legacy checkpoint with forged plan output',()=>fixture(async db=>{
 const x=await completed(db);
 assert.equal((await add(db,1,measuredProof(x,{outputDigest:dg(99)}))).kind,'COMMITTED');
 let calls=0;assert.equal((await secondDispatch(db,async()=>{calls++;return result;})).code,'LAB_MEASURED_PROOF_DIGEST_MISMATCH');assert.equal(calls,0);
}));
test('valid measured checkpoint allows next phase and exact second receipt',()=>fixture(async db=>{
 const x=await completed(db);assert.equal((await appendMeasured(db,measuredProof(x))).kind,'COMMITTED');
 let calls=0;const fn=async()=>{calls++;return result;};
 assert.equal((await secondDispatch(db,fn)).status,'RESERVED');const y=await secondDispatch(db,fn);
 assert.equal(y.kind,'MEASURED_FIXTURE_SETTLED');assert.equal(calls,1);assert.deepEqual(await q(db),{neurons:132,calls:2});
}));
test('journal deletion racing checkpoint append prevents CAS',()=>fixture(async db=>{
 const x=await completed(db);
 const race={prepare(sql){const stmt=db.prepare(sql);if(!sql.startsWith('UPDATE dev_bridge_state SET last_seen='))return stmt;return {bind(...v){stmt.bind(...v);return this;},async run(){await db.prepare('DELETE FROM dev_bridge_state WHERE bridge_id=?').bind('max2-lab:mock-result:'+x.id).run();return stmt.run();}};}};
 assert.equal((await appendMeasured(race,measuredProof(x))).kind,'WAIT');assert.equal((await cp(db)).state.revision,1);
}));
test('journal deletion racing next reservation prevents debit',()=>fixture(async db=>{
 const x=await completed(db);assert.equal((await appendMeasured(db,measuredProof(x))).kind,'COMMITTED');
 const race={prepare(sql){const stmt=db.prepare(sql);if(!sql.startsWith('INSERT INTO max2_lab_global_receipts'))return stmt;return {bind(...v){stmt.bind(...v);return this;},async run(){await db.prepare('DELETE FROM dev_bridge_state WHERE bridge_id=?').bind('max2-lab:mock-result:'+x.id).run();return stmt.run();}};}};
 let calls=0;assert.equal((await secondDispatch(race,async()=>{calls++;return result;})).kind,'WAIT');assert.equal(calls,0);assert.deepEqual(await q(db),{neurons:66,calls:1});
}));
test('journal deletion racing next START prevents invocation',()=>fixture(async db=>{
 const x=await completed(db);assert.equal((await appendMeasured(db,measuredProof(x))).kind,'COMMITTED');
 let calls=0;const fn=async()=>{calls++;return result;};assert.equal((await secondDispatch(db,fn)).status,'RESERVED');
 const race={prepare(sql){const stmt=db.prepare(sql);if(!sql.startsWith('UPDATE max2_lab_global_receipts SET'))return stmt;return {bind(...v){stmt.bind(...v);return this;},async run(){await db.prepare('DELETE FROM dev_bridge_state WHERE bridge_id=?').bind('max2-lab:mock-result:'+x.id).run();return stmt.run();}};}};
 assert.equal((await secondDispatch(race,fn)).kind,'WAIT');assert.equal(calls,0);assert.deepEqual(await q(db),{neurons:166,calls:1});
}));

import {tickMax2CanonicalAdapterLab} from '../../src/evolution/max2-canonical-adapter-lab.js';
const canonicalDispatch=(db,fn,patch={})=>tickMax2CanonicalAdapterLab(db,snapshot,{...options,mockTransport:fn,...patch});
test('canonical adapter receives exact model and bounded messages; one shared debit',()=>fixture(async db=>{
 await boot(db);let calls=0;const fn=async(m,p)=>{calls++;assert.equal(m,model);assert.deepEqual(p,{messages,max_tokens:1000});return result;};
 assert.equal((await canonicalDispatch(db,fn)).status,'RESERVED');const x=await canonicalDispatch(db,fn);
 assert.equal(x.kind,'MEASURED_FIXTURE_SETTLED');assert.equal(x.usableOutput,true);
 assert.equal((await canonicalDispatch(db,fn)).kind,'OBSERVED_SETTLED');assert.equal(calls,1);assert.deepEqual(await q(db),{neurons:66,calls:1});
}));
test('canonical adapter empty response still settles usage without qualifying output',()=>fixture(async db=>{
 await boot(db);const fn=async()=>({response:'',usage:{prompt_tokens:1000,completion_tokens:0}});
 assert.equal((await canonicalDispatch(db,fn)).status,'RESERVED');
 const x=await canonicalDispatch(db,fn);assert.equal(x.kind,'MEASURED_FIXTURE_SETTLED');assert.equal(x.usableOutput,false);assert.deepEqual(await q(db),{neurons:32,calls:1});
}));
test('canonical adapter transport failure does not retry or charge an invented measure',()=>fixture(async db=>{
 await boot(db);let calls=0;const fn=async()=>{calls++;throw Error('transport disconnected');};
 assert.equal((await canonicalDispatch(db,fn)).status,'RESERVED');
 assert.equal((await canonicalDispatch(db,fn)).code,'LAB_DISPATCH_OUTCOME_UNKNOWN');
 assert.equal((await canonicalDispatch(db,fn)).code,'LAB_AWAITING_SYNTHETIC_RESULT');
 assert.equal(calls,1);assert.deepEqual(await q(db),{neurons:100,calls:0});
}));
test('canonical adapter requires explicit fake transport and never accepts env binding',()=>fixture(async db=>{
 await boot(db);let calls=0;
 const x=await canonicalDispatch(db,undefined,{env:{AI:{run:async()=>{calls++;return result;}}}});
 assert.equal(x.code,'LAB_MOCK_TRANSPORT_REQUIRED');assert.equal(calls,0);await noDebit(db);
}));

test('canonical adapter rejects unsupported output bounds before reserving or starting',()=>fixture(async db=>{
 await boot(db);let calls=0;const fn=async()=>{calls++;return result;};
 for(const i of [0,1]){
  const invalid=cloudPlan.map((p,j)=>j===i?{...p,bound:{...p.bound,outputTokens:8193}}:p);
  assert.equal((await canonicalDispatch(db,fn,{cloudPlan:invalid})).code,'LAB_ADAPTER_OUTPUT_LIMIT_INVALID');
 }
 assert.equal(calls,0);await noDebit(db);
}));
