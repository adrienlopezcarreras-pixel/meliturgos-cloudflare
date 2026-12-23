import test from 'node:test';
import assert from 'node:assert/strict';
import {previousCoderFeedback,matchesVerifiedCoderCandidateCi,rememberVerifiedCoderOutcome,readPinnedVerifiedCoderSuccesses,matchesCoderPublication} from '../../src/learning/max2-coder-feedback.js';
import {roadmapContractRevision} from '../../src/roadmap/roadmap-code-contracts.js';

test('current mission observations do not hide earlier coder feedback', async () => {
 const id='MEL-FOUNDER-02', revision=roadmapContractRevision(id);
 const job={id:'current',requested_by:'mel-autonomy',optional_context:{roadmap_id:id,roadmap_contract_revision:revision}};
 const operationId='local-'+'a'.repeat(64);
 const evidence_json=JSON.stringify({schema:'mel.max2.coder-observation/v1',operationId,
  resultDigest:'b'.repeat(64),modelDigest:'c'.repeat(64),issue:'SYNTAX',validation:{validated:false}});
 const rows=['current','previous'].map(job_id=>({id:'max2-coder-'+operationId,job_id,evidence_json}));
 const parsed={...rows[1],job_id:'recent',evidence_json:JSON.stringify({...JSON.parse(evidence_json),issue:'PARSED'})};
 rows.splice(1,0,parsed);
 const db={prepare(sql){
  return {bind(kind,goal,outcome,excluded){
   assert.equal(goal,id+'@'+revision);
   assert.equal(outcome,'OBSERVED');
   return {first:async()=>rows.find(row=>(!sql.includes('job_id<>?')||row.job_id!==excluded)&&(!sql.includes('json_extract')||JSON.parse(row.evidence_json).issue!=='PARSED'))};
  }};
 }};
 assert.equal(await previousCoderFeedback(db,job),'SYNTAX');
 rows.pop();
 assert.equal(await previousCoderFeedback(db,job),null);
});

test('verified coder learning requires exact candidate CI identity',()=>{
 const candidate={sha:'a'.repeat(40),branch:'candidate/max2-learning'};
 const proof={verified:true,workflow:'full-candidate-ci',conclusion:'success',run_id:42,head_sha:candidate.sha,head_branch:candidate.branch};
 assert.equal(matchesVerifiedCoderCandidateCi(candidate,proof),true);
 for(const change of [{verified:false},{workflow:'other'},{conclusion:'failure'},{run_id:0},{run_id:'42'},{head_sha:'b'.repeat(40)},{head_branch:'candidate/other'}]){
  assert.equal(matchesVerifiedCoderCandidateCi(candidate,{...proof,...change}),false);
 }
 assert.equal(matchesVerifiedCoderCandidateCi(candidate,null),false);
 assert.equal(matchesVerifiedCoderCandidateCi({...candidate,branch:'main'},{...proof,head_branch:'main'}),false);
});

import {LOCAL_PC_MODEL} from '../../src/models/local-pc-model.js';
test('verified outcomes require independent verification and are idempotent',async()=>{
 const id='MEL-FOUNDER-02',revision=roadmapContractRevision(id),operationId='local-'+'a'.repeat(64);
 const job={id:'job',requested_by:'mel-autonomy',optional_context:{roadmap_id:id,roadmap_contract_revision:revision}};
 const candidate={sha:'b'.repeat(40),branch:'candidate/learning'};
 const proof={verified:true,workflow:'full-candidate-ci',conclusion:'success',run_id:42,head_sha:candidate.sha,head_branch:candidate.branch};
 const e={schema:'mel.max2.coder-observation/v1',operationId,model:LOCAL_PC_MODEL,modelDigest:'c'.repeat(64),resultDigest:'d'.repeat(64),baseCandidateSha:'e'.repeat(40),issue:'PARSED',validation:{validated:false}};
 let rawObservation;
 let stored=null, observationPresent=true, observationJob=job.id, observationGoal=id+'@'+revision;
 const db={prepare(sql){return {bind(...args){return {
  first:async()=>sql.startsWith('SELECT id FROM')?(stored?{id:stored[0]}:null):(observationPresent?{job_id:observationJob,goal:observationGoal,evidence_json:rawObservation===undefined?JSON.stringify(e):rawObservation}:null),
  run:async()=>{assert.match(sql,/INSERT OR IGNORE/);if(stored)return {meta:{changes:0}};stored=args;return {meta:{changes:1}};}
 };}};}};
 const input={db,job,operationId,candidate,proof};
 let forbiddenVerificationCalls=0;
 const forbiddenVerifier=async()=>{forbiddenVerificationCalls++;return false;};
 observationPresent=false;
 assert.equal(await rememberVerifiedCoderOutcome({...input,verify:forbiddenVerifier}),false);
 assert.equal(stored,null);
 observationPresent=true;
 for(const invalid of [[JSON.stringify(e)],null,123,'{broken']){
  rawObservation=invalid;
  let calls=0;
  assert.equal(await rememberVerifiedCoderOutcome({...input,verify:async()=>{calls++;return true;}}),false);
  assert.equal(calls,0);
 }
 assert.equal(stored,null);
 rawObservation=undefined;
 observationJob='other-job';
 assert.equal(await rememberVerifiedCoderOutcome({...input,verify:forbiddenVerifier}),false);
 observationJob=job.id;
 observationGoal='other-contract';
 assert.equal(await rememberVerifiedCoderOutcome({...input,verify:forbiddenVerifier}),false);
 observationGoal=id+'@'+revision;
 assert.equal(stored,null);
 const originalOperation=e.operationId;
 e.operationId='local-'+'f'.repeat(64);
 assert.equal(await rememberVerifiedCoderOutcome({...input,verify:forbiddenVerifier}),false);
 e.operationId=originalOperation;
 assert.equal(stored,null);
 for(const field of ['modelDigest','resultDigest']){
  const original=e[field];
  e[field]='invalid';
  assert.equal(await rememberVerifiedCoderOutcome({...input,verify:forbiddenVerifier}),false);
  e[field]=original;
 }
 assert.equal(stored,null);
 assert.equal(await rememberVerifiedCoderOutcome({...input,verify:async()=>false}),false);
 assert.equal(stored,null);
 e.issue='SYNTAX';
 assert.equal(await rememberVerifiedCoderOutcome({...input,verify:async()=>true}),false);
 e.issue='PARSED';
 const originalModel=e.model;
 e.model='unapproved-model';
 assert.equal(await rememberVerifiedCoderOutcome({...input,verify:forbiddenVerifier}),false);
 e.model=originalModel;
 assert.equal(stored,null);
 let verifiedEvidence;
 const verify=async evidence=>{
  verifiedEvidence=evidence;
  assert.equal(Object.isFrozen(evidence),true);
  assert.equal(Object.getPrototypeOf(evidence),null);
  assert.equal(evidence.toJSON,undefined);
  assert.throws(()=>{evidence.runId=999;},TypeError);
  assert.equal(evidence.runId,proof.run_id);
  assert.equal(evidence.operationId,operationId);
  assert.equal(evidence.model,e.model);
  assert.equal(evidence.modelDigest,e.modelDigest);
  assert.equal(evidence.candidateBranch,candidate.branch);
  assert.equal(evidence.runId,proof.run_id);
  return evidence.candidateSha===candidate.sha&&evidence.resultDigest===e.resultDigest&&evidence.baseCandidateSha===e.baseCandidateSha;
 };
 const base=e.baseCandidateSha;
 for(const invalid of [undefined,'invalid',candidate.sha]){
  e.baseCandidateSha=invalid;
  assert.equal(await rememberVerifiedCoderOutcome({...input,verify}),false);
  assert.equal(stored,null);
 }
 e.baseCandidateSha=base;
 const originalJobId=job.id;
 assert.equal(await rememberVerifiedCoderOutcome({...input,verify:async()=>{job.id='changed';return true;}}),false);
 job.id=originalJobId;
 assert.equal(stored,null);
 assert.equal(await rememberVerifiedCoderOutcome({...input,verify:async()=>{job.optional_context.roadmap_contract_revision='changed';return true;}}),false);
 job.optional_context.roadmap_contract_revision=revision;
 assert.equal(stored,null);
 for(const [target,field,value] of [[proof,'run_id',43],[proof,'verified',false],[candidate,'sha','9'.repeat(40)],[candidate,'branch','candidate/changed']]){
  const original=target[field];
  assert.equal(await rememberVerifiedCoderOutcome({...input,verify:async()=>{target[field]=value;return true;}}),false);
  target[field]=original;
  assert.equal(stored,null);
 }
 assert.equal(await rememberVerifiedCoderOutcome({...input,verify:async()=>({verified:true})}),false);
 for(const verify of [()=>{throw new Error('sync failure');},async()=>{throw new Error('async failure');}]){
  assert.equal(await rememberVerifiedCoderOutcome({...input,verify}),false);
  assert.equal(stored,null);
 }
 assert.equal(stored,null);
 assert.equal(await rememberVerifiedCoderOutcome({...input,verify}),true);
 assert.equal(stored[0],'max2-verified-'+operationId);
 assert.equal(forbiddenVerificationCalls,0);
 assert.equal(stored[6],'VERIFIED_CI');
 assert.equal(stored[5],JSON.stringify(verifiedEvidence));
 assert.equal(stored[1],job.id);
 assert.equal(stored[2],id+'@'+revision);
 assert.equal(stored[3],'MAX2_CODER_OBSERVATION');
 assert.equal(stored[4],'VERIFIED_CI');
 assert.equal(stored[7],0);
 assert.deepEqual(JSON.parse(stored[8]),[]);
 assert.ok(Number.isSafeInteger(stored[9])&&stored[9]>0);
 assert.deepEqual(JSON.parse(stored[5]),{schema:'mel.max2.verified-coder-outcome/v1',operationId,model:e.model,modelDigest:e.modelDigest,resultDigest:e.resultDigest,baseCandidateSha:e.baseCandidateSha,candidateSha:candidate.sha,candidateBranch:candidate.branch,runId:proof.run_id});
 assert.equal(await rememberVerifiedCoderOutcome({...input,verify:forbiddenVerifier}),false);
 assert.equal(forbiddenVerificationCalls,0);
});

test('verified history excludes duplicate, unchanged and unpinned outcomes',async()=>{
 const operationId='local-'+'a'.repeat(64),modelDigest='b'.repeat(64);
 const evidence={schema:'mel.max2.verified-coder-outcome/v1',operationId,model:LOCAL_PC_MODEL,modelDigest,
  resultDigest:'c'.repeat(64),baseCandidateSha:'d'.repeat(40),candidateSha:'e'.repeat(40),candidateBranch:'candidate/learning',runId:42};
 const row=(e)=>({id:'max2-verified-'+e.operationId,evidence_json:JSON.stringify(e)});
 const rows=[row(evidence),row(evidence),row({...evidence,operationId:'local-'+'9'.repeat(64),candidateSha:'7'.repeat(40)}),row({...evidence,operationId:'local-'+'8'.repeat(64),runId:43}),row({...evidence,operationId:'local-'+'f'.repeat(64),baseCandidateSha:evidence.candidateSha}),
  row({...evidence,operationId:'local-'+'1'.repeat(64),modelDigest:'2'.repeat(64)}),
  row({...evidence,operationId:'local-'+'3'.repeat(64),baseCandidateSha:undefined}),
  row({...evidence,operationId:'local-'+'6'.repeat(64),candidateSha:['7'.repeat(40)],runId:44}),
  row({...evidence,operationId:['local-'+'a'.repeat(64)],candidateSha:'8'.repeat(40),runId:45})];
 const db={prepare(sql){assert.match(sql,/LIMIT 200/);return {bind(kind,outcome){assert.equal(outcome,'VERIFIED_CI');return {all:async()=>({results:rows})};}};}};
 const specs=[{model:LOCAL_PC_MODEL,modelDigest}];
 assert.deepEqual(await readPinnedVerifiedCoderSuccesses(db,specs),new Map([[LOCAL_PC_MODEL,1]]));
 assert.equal((await readPinnedVerifiedCoderSuccesses(db,[])).size,0);
});

test('learning attribution requires the exact local publication provenance',()=>{
 const evidence={operationId:'local-'+'a'.repeat(64),model:LOCAL_PC_MODEL,modelDigest:'b'.repeat(64),resultDigest:'c'.repeat(64),baseCandidateSha:'d'.repeat(40),candidateBranch:'candidate/learning'};
 const planDigest='e'.repeat(64),packageDigest='f'.repeat(64);
 const job={result_json:{max2_implementation_intent:{schema:'mel.max2.implementation-intent/v1',executionPolicy:'LOCAL_ONLY',receiptId:evidence.operationId,model:evidence.model,modelDigest:evidence.modelDigest,planDigest},bridge_preparation:{status:'READY',candidate_sha:evidence.baseCandidateSha,candidate_branch:evidence.candidateBranch,mentor:{provenance:{source:'max2-receipt-code',executionPolicy:'LOCAL_ONLY',model:evidence.model,receiptId:evidence.operationId,resultDigest:evidence.resultDigest,modelDigest:evidence.modelDigest,package_sha256:packageDigest}},max2_receipt_proof:{schema:'mel.max2.bridge-publication/v1',planDigest,packageDigest,publicationDigest:'1'.repeat(64)}}}};
 assert.equal(matchesCoderPublication(job,evidence),true);
 for(const mutate of [j=>j.max2_implementation_intent.receiptId='other',j=>j.max2_implementation_intent.executionPolicy='CLOUD',j=>j.bridge_preparation.mentor.provenance.model='different-model',j=>j.bridge_preparation.mentor.provenance.resultDigest='2'.repeat(64),j=>j.bridge_preparation.max2_receipt_proof.packageDigest='3'.repeat(64),j=>j.bridge_preparation.candidate_sha='4'.repeat(40),j=>delete j.bridge_preparation.max2_receipt_proof]){
  const copy=structuredClone(job);mutate(copy.result_json);assert.equal(matchesCoderPublication(copy,evidence),false);
 }
});

import {selectAdaptiveLocalModel} from '../../src/evolution/max2-adaptive-model-selector.js';
import {LOCAL_PC_CODER_MODEL} from '../../src/models/local-pc-model.js';
test('persisted verified history can influence the next local implementation recommendation',async()=>{
 const modelDigest='b'.repeat(64);
 const rows=Array.from({length:4},(_,i)=>{
  const operationId='local-'+String(i+1).repeat(64);
  return {id:'max2-verified-'+operationId,evidence_json:JSON.stringify({schema:'mel.max2.verified-coder-outcome/v1',operationId,model:LOCAL_PC_MODEL,modelDigest,resultDigest:'c'.repeat(64),baseCandidateSha:'d'.repeat(40),candidateSha:(i+1).toString(16).padStart(40,'0'),candidateBranch:'candidate/learning',runId:i+1})};
 });
 const db={prepare(){return {bind(){return {all:async()=>({results:rows})};}};}};
 const verifiedCoderSuccesses=await readPinnedVerifiedCoderSuccesses(db,[{model:LOCAL_PC_MODEL,modelDigest}]);
 const coderIssueStats=new Map([[LOCAL_PC_MODEL,{observations:8,rejections:1}],[LOCAL_PC_CODER_MODEL,{observations:8,rejections:1}]]);
 const input={phase:'IMPLEMENT',telemetry:{cpu_percent:10},coderIssueStats};
 assert.equal((await selectAdaptiveLocalModel(input)).model,LOCAL_PC_CODER_MODEL);
 const learned=await selectAdaptiveLocalModel({...input,verifiedCoderSuccesses});
 assert.equal(learned.model,LOCAL_PC_CODER_MODEL);
 assert.equal(learned.activationAuthorized,false);
});

import {sqliteD1} from '../helpers/sqlite-d1.mjs';
test('real SQLite ignores corrupt and parsed history before selecting actionable feedback',async()=>{
 const db=sqliteD1();
 try{
  await db.prepare('CREATE TABLE mentor_lessons (id TEXT PRIMARY KEY, job_id TEXT, goal TEXT, kind TEXT, outcome TEXT, evidence_json TEXT, created_at INTEGER)').run();
  const id='MEL-FOUNDER-02',revision=roadmapContractRevision(id),operationId='local-'+'a'.repeat(64);
  const job={id:'current',requested_by:'mel-autonomy',optional_context:{roadmap_id:id,roadmap_contract_revision:revision}};
  const e={schema:'mel.max2.coder-observation/v1',operationId,resultDigest:'b'.repeat(64),modelDigest:'c'.repeat(64),issue:'SYNTAX',validation:{validated:false}};
  const insert=(rowId,jobId,evidence,created)=>db.prepare('INSERT INTO mentor_lessons VALUES (?,?,?,?,?,?,?)').bind(rowId,jobId,id+'@'+revision,'MAX2_CODER_OBSERVATION','OBSERVED',evidence,created).run();
  await insert('max2-coder-'+operationId,'previous',JSON.stringify(e),1);
  await insert('max2-coder-local-'+'4'.repeat(64),'other',JSON.stringify({...e,operationId:'local-'+'4'.repeat(64),issue:'PARSED'}),2);
  await insert('max2-coder-local-'+'c'.repeat(64),'other','{broken',3);
  await insert('max2-coder-local-'+'5'.repeat(64),'current',JSON.stringify({...e,operationId:'local-'+'5'.repeat(64)}),4);
  await insert('max2-coder-local-'+'6'.repeat(64),'other',JSON.stringify({...e,operationId:'local-'+'6'.repeat(64),schema:'unknown/v2'}),5);
  await insert('max2-coder-local-'+'7'.repeat(64),'',JSON.stringify({...e,operationId:'local-'+'7'.repeat(64)}),6);
  await insert('max2-coder-local-'+'8'.repeat(64),'other',JSON.stringify({...e,operationId:'local-'+'8'.repeat(64),validation:{validated:true}}),7);
  await insert('max2-coder-local-'+'9'.repeat(64),'other',JSON.stringify({...e,operationId:'local-'+'9'.repeat(64),validation:undefined}),8);
  await insert('max2-coder-local-'+'b'.repeat(64),'other',JSON.stringify({...e,operationId:'local-'+'b'.repeat(64),validation:{validated:0}}),9);
  await insert('max2-coder-local-'+'f'.repeat(64),'other',JSON.stringify(e),10);
  await insert('max2-coder-local-'+'e'.repeat(64),'other',JSON.stringify({...e,operationId:['local-'+'e'.repeat(64)]}),19);
  for(const [i,invalid] of ['local-short','local-'+'G'.repeat(64),'local-'+'a'.repeat(63)].entries()){
   await insert('max2-coder-'+invalid,'other',JSON.stringify({...e,operationId:invalid}),11+i);
  }
  for(const [i,patch] of [{modelDigest:'bad'},{resultDigest:'G'.repeat(64)},{resultDigest:null},{modelDigest:123},{resultDigest:['a'.repeat(60)]}].entries()){
   const operationId='local-'+(i+12).toString(16).padStart(64,'0');
   await insert('max2-coder-'+operationId,'other',JSON.stringify({...e,...patch,operationId}),20+i);
  }
  assert.equal(await previousCoderFeedback(db,job),'SYNTAX');
  await db.prepare('DELETE FROM mentor_lessons WHERE id=?').bind('max2-coder-'+operationId).run();
  assert.equal(await previousCoderFeedback(db,job),null);
 }finally{db.close();}
});

test('real SQLite verified learning insertion requires unchanged observation at write time',async()=>{
 const db=sqliteD1();
 try{
  await db.prepare('CREATE TABLE mentor_lessons (id TEXT PRIMARY KEY,job_id TEXT,goal TEXT,kind TEXT,lesson TEXT,evidence_json TEXT,outcome TEXT,score INTEGER,tags_json TEXT,created_at INTEGER)').run();
  const id='MEL-FOUNDER-02',revision=roadmapContractRevision(id),operationId='local-'+'a'.repeat(64);
  const job={id:'job',requested_by:'mel-autonomy',optional_context:{roadmap_id:id,roadmap_contract_revision:revision}};
  const candidate={sha:'b'.repeat(40),branch:'candidate/learning'};
  const proof={verified:true,workflow:'full-candidate-ci',conclusion:'success',run_id:42,head_sha:candidate.sha,head_branch:candidate.branch};
  const e={schema:'mel.max2.coder-observation/v1',operationId,model:LOCAL_PC_MODEL,modelDigest:'c'.repeat(64),resultDigest:'d'.repeat(64),baseCandidateSha:'e'.repeat(40),issue:'PARSED',validation:{validated:false}};
  const observationId='max2-coder-'+operationId;
  await db.prepare('INSERT INTO mentor_lessons (id,job_id,goal,kind,outcome,evidence_json) VALUES (?,?,?,?,?,?)').bind(observationId,job.id,id+'@'+revision,'MAX2_CODER_OBSERVATION','OBSERVED',JSON.stringify(e)).run();
  for(const [prefix,mutate,restore] of [
   ['SELECT id FROM',()=>{job.id='changed';},()=>{job.id='job';}],
   ['SELECT id FROM',()=>{proof.run_id=43;},()=>{proof.run_id=42;}],
   ['SELECT job_id,goal,evidence_json',()=>{candidate.sha='9'.repeat(40);proof.head_sha=candidate.sha;},()=>{candidate.sha='b'.repeat(40);proof.head_sha=candidate.sha;}],
   ['SELECT job_id,goal,evidence_json',()=>{candidate.branch='candidate/changed';proof.head_branch=candidate.branch;},()=>{candidate.branch='candidate/learning';proof.head_branch=candidate.branch;}],
   ['SELECT job_id,goal,evidence_json',()=>{job.optional_context.roadmap_contract_revision='changed';},()=>{job.optional_context.roadmap_contract_revision=revision;}]
  ]){
   let observationReads=0;
   const changingDb={prepare(sql){if(sql.startsWith('SELECT job_id,goal,evidence_json'))observationReads++;const stmt=db.prepare(sql);if(!sql.startsWith(prefix))return stmt;return {bind(...args){stmt.bind(...args);return {async first(){const row=await stmt.first();mutate();return row;}};}};}};
   let verificationCalls=0;
   try{assert.equal(await rememberVerifiedCoderOutcome({db:changingDb,job,operationId,candidate,proof,verify:async()=>{verificationCalls++;return false;}}),false);assert.equal(verificationCalls,0);}
   finally{restore();}
   assert.equal(observationReads,prefix==='SELECT id FROM'?0:1);
  }
  let reads=0;
  const mutatingDb={prepare(sql){const stmt=db.prepare(sql);if(!sql.startsWith('SELECT job_id,goal,evidence_json'))return stmt;return {bind(...args){stmt.bind(...args);return {async first(){const row=await stmt.first();if(++reads===2)proof.run_id=43;return row;}};}};}};
  assert.equal(await rememberVerifiedCoderOutcome({db:mutatingDb,job,operationId,candidate,proof,verify:async()=>true}),false);
  assert.equal(reads,2);
  proof.run_id=42;
  const racingDb={prepare(sql){const stmt=db.prepare(sql);if(!sql.startsWith('INSERT OR IGNORE'))return stmt;return {bind(...args){stmt.bind(...args);return {async run(){await db.prepare('DELETE FROM mentor_lessons WHERE id=?').bind(observationId).run();return stmt.run();}};}};}};
  assert.equal(await rememberVerifiedCoderOutcome({db:racingDb,job,operationId,candidate,proof,verify:async()=>true}),false);
  assert.equal(await db.prepare('SELECT id FROM mentor_lessons WHERE id=?').bind('max2-verified-'+operationId).first(),null);
  await db.prepare('INSERT INTO mentor_lessons (id,job_id,goal,kind,outcome,evidence_json) VALUES (?,?,?,?,?,?)').bind(observationId,job.id,id+'@'+revision,'MAX2_CODER_OBSERVATION','OBSERVED',JSON.stringify(e)).run();
  assert.equal(await rememberVerifiedCoderOutcome({db,job,operationId,candidate,proof,verify:async()=>true}),true);
  assert.equal(await rememberVerifiedCoderOutcome({db,job,operationId,candidate,proof,verify:async()=>true}),false);
  assert.equal((await db.prepare('SELECT outcome FROM mentor_lessons WHERE id=?').bind('max2-verified-'+operationId).first()).outcome,'VERIFIED_CI');
  assert.deepEqual(await readPinnedVerifiedCoderSuccesses(db,[{model:LOCAL_PC_MODEL,modelDigest:e.modelDigest}]),new Map([[LOCAL_PC_MODEL,1]]));
  assert.equal((await readPinnedVerifiedCoderSuccesses(db,[{model:LOCAL_PC_MODEL,modelDigest:e.modelDigest},{model:LOCAL_PC_MODEL,modelDigest:'f'.repeat(64)}])).size,0);
  assert.equal((await readPinnedVerifiedCoderSuccesses(db,[{model:LOCAL_PC_MODEL,modelDigest:'f'.repeat(64)}])).size,0);
 }finally{db.close();}
});

test('coder observation persists metrics from hashed command bytes, not caller metrics',async()=>{
 const {rememberCoderResult}=await import('../../src/learning/max2-coder-feedback.js');
 const {planSha256}=await import('../../src/portability/atomic-dispatch.mjs');
 const db=sqliteD1();try{
  await db.prepare('CREATE TABLE IF NOT EXISTS mentor_lessons (id TEXT PRIMARY KEY,job_id TEXT,goal TEXT,kind TEXT,lesson TEXT,evidence_json TEXT,outcome TEXT,score INTEGER,tags_json TEXT,created_at INTEGER)').run();
  const {MentorMemoryRepository}=await import('../../src/learning/mentor-memory.js');
  await new MentorMemoryRepository(db).init();
  const id='MEL-FOUNDER-02',job={id:'job-metrics',requested_by:'mel-autonomy',optional_context:{roadmap_id:id,roadmap_contract_revision:roadmapContractRevision(id)},result_json:{teacher_bridge:{request:{spec:{local_coder_prompt_version:2}}}}};
  const operation={jobId:job.id,nodeId:'max2-implement-1',phase:'IMPLEMENT',policy:'LOCAL_ONLY',operationId:'local-'+'a'.repeat(64),model:LOCAL_PC_MODEL,modelDigest:'b'.repeat(64),deviceId:'pc',candidateSha:'c'.repeat(40)};
  const metrics={output_tokens:24,eval_duration_ns:1200000000,tokens_per_second:20,gpu_evidence:'UNVERIFIED',gpu_vram_bytes:null};
  const bytes=JSON.stringify({outputs:[{model:operation.model,model_digest:operation.modelDigest,inference_metrics:metrics}]});
  await db.prepare('INSERT INTO computer_commands (id,device_id,session_id,plan_json,status,created_at,result_json) VALUES (?,?,?,?,?,?,?)').bind('metrics-command','pc','metrics-session','{}','SUCCEEDED',Date.now(),bytes).run();
  const result={kind:'MAX2_LOCAL_RESULT_OBSERVED',replayAllowed:false,cloudFallbackAllowed:false,operationId:operation.operationId,model:operation.model,modelDigest:operation.modelDigest,commandId:'metrics-command',resultDigest:await planSha256(bytes),performance:{tokens_per_second:999}};
  assert.equal(await rememberCoderResult({db,job,operation,result,verify:async()=>true}),true);
  const row=await db.prepare('SELECT evidence_json,outcome FROM mentor_lessons WHERE id=?').bind('max2-coder-'+operation.operationId).first();
  const evidence=JSON.parse(row.evidence_json);
  assert.deepEqual(evidence.performance,metrics);
  assert.equal(evidence.modelDigest,operation.modelDigest);
  assert.equal(evidence.resultDigest,result.resultDigest);
  assert.equal(row.outcome,'OBSERVED');
 }finally{db.close();}
});
