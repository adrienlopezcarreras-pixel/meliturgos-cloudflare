import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {verifyModuleLabCandidateEvidence} from '../src/modules/module-lab-candidate-evidence.js';

const h=(s,a='sha256')=>createHash(a).update(s).digest('hex');
const json=v=>JSON.stringify(v);
const blob=s=>h(Buffer.concat([Buffer.from('blob '+Buffer.byteLength(s)+'\0'),Buffer.from(s)]),'sha1');
const source='a'.repeat(40),sha='b'.repeat(40),owner='owner',id='g-1',moduleId='example';
const repository='owner/repo',branch='candidate/example',path='src/modules/example.js',testPath='tests/example.test.mjs';
const before='export const x=1;\n',after='export const x=2;\n',tests='// original tests\n';
const schema=readFileSync(new URL('../scripts/sql/module-lab-admission-ledger.sql',import.meta.url),'utf8');
const stageNames=['validation','tests','sandbox','security','provenance'];
function keypair(){
  const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const der=publicKey.export({format:'der',type:'spki'});
  return {privateKey,spki:der.toString('base64'),sha:h(der)};
}
function fixture(t){
  const admissionKey=keypair(),qualificationKey=keypair();
  const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());sql.exec(schema);
  const db={prepare(q){return {bind(...args){return {first:async()=>sql.prepare(q).get(...args)}}}}};
  const storeMap=new Map(),admissionMap=new Map();
  const store=map=>({get:async k=>{
    const value=map.get(k);return value===undefined?null:{size:Buffer.byteLength(value),body:new Response(value).body};
  }});
  const plan={schema:'mel.module-lab.reviewed-plan/v1',module_id:moduleId,source_sha:source,
    changes:[{path,blob_sha:blob(before)}],tests:[{path:testPath,blob_sha:blob(tests)}]};
  const planSha=h(json(plan));admissionMap.set('module-lab/review-plan/v1/'+planSha+'.json',json(plan));
  const grant={grant_id:id,key_sha256:admissionKey.sha,owner,module_id:moduleId,source_sha:source,
    test_plan_sha256:planSha,repository};
  const original=json({grant,signature:'historical-ledger-fixture'});
  admissionMap.set('module-lab/admission/v1/'+id+'.json',original);
  const proofSha=h(original);
  const candidateDigest=h(json({schema:'mel.module-lab.unverified-candidate/v1',grant_id:id,source_sha:source,
    plan_sha256:planSha,files:[{path,base_blob_sha:blob(before),sha256:h(after)}]}));
  sql.prepare('INSERT INTO module_lab_admission_reservations VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id,proofSha,admissionKey.sha,owner,source,moduleId,planSha,1,'c'.repeat(64),1,2,'RESERVED_PENDING_EXECUTION_GATE');
  sql.prepare('INSERT INTO module_lab_generation_claims VALUES(?,?,?,?,?,?,?)')
    .run(id,proofSha,planSha,'c'.repeat(64),1,'GENERATED_UNVERIFIED',candidateDigest);
  const files=new Map([[path,after],[testPath,tests]]);
  const reader={pinned_sha:sha,content_ref:sha,repository,branch,
    approvedSnapshot:async()=>({remote_verified:true,pinned:true,sha,repository,branch}),
    read:async p=>({path:p,repository,branch,source_ref:sha,content:files.get(p),sha:blob(files.get(p))})};
  const makeReport=(stage,details,overrides={})=>({schema:'mel.module-lab.qualification-report/v1',
    stage,candidate_sha:sha,plan_sha256:planSha,run_id:'run-'+stage,status:'PASS',details,...overrides});
  const reports=[
    makeReport('validation',{syntax_passed:true,imports_passed:true}),
    makeReport('tests',{test_blobs:plan.tests,tests_run:3,tests_failed:0,tests_skipped:0}),
    makeReport('sandbox',{isolated:true,production_mutation:false,external_network:false}),
    makeReport('security',{blocking_findings:0,secrets_exposed:false}),
    makeReport('provenance',{parent_sha:source,complete_diff:true,changed_paths:[path]})
  ];
  const proof={grant_id:id,key_sha256:qualificationKey.sha,owner,module_id:moduleId,repository,branch,
    source_sha:source,candidate_sha:sha,candidate_digest:candidateDigest,plan_sha256:planSha,
    reports:[],issued_at:Date.now()-1,expires_at:Date.now()+60_000};
  const put=(key=qualificationKey,overrides={})=>{
    proof.reports=reports.map(r=>{const bytes=json(r),sha256=h(bytes);
      storeMap.set('module-lab/qualification-report/v1/'+sha256+'.json',bytes);return {stage:r.stage,sha256};});
    const p={...proof,...overrides};
    // Independent Node signer with exact documented ordered tuple, not verifier helper.
    const msg=json(['mel.module-lab.candidate-qualification.v1',p.grant_id,p.key_sha256,p.owner,
      p.module_id,p.repository,p.branch,p.source_sha,p.candidate_sha,p.candidate_digest,p.plan_sha256,
      p.reports,p.issued_at,p.expires_at]);
    const signature=sign('sha256',Buffer.from(msg),{key:key.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64');
    storeMap.set('module-lab/qualification/v1/'+id+'.json',json({proof:p,signature}));
  };
  put();
  const env={DB:{},MODULE_LAB_ADMISSION_DB:db,MODULE_LAB_QUALIFICATION_STORE:store(storeMap),
    MODULE_LAB_AUTHORIZATION_STORE:store(admissionMap),MODULE_LAB_AUTHORIZATION_PUBLIC_KEY_SPKI:admissionKey.spki,
    MODULE_LAB_QUALIFICATION_PUBLIC_KEY_SPKI:qualificationKey.spki,MELITURGOS_USER:owner};
  const verify=(overrides={})=>verifyModuleLabCandidateEvidence({env,actor:owner,grantId:id,reader,...overrides});
  const snapshot=()=>json(sql.prepare('SELECT * FROM module_lab_generation_claims').all());
  return {verify,env,sql,reader,files,storeMap,admissionMap,proof,reports,put,admissionKey,qualificationKey,snapshot};
}

test('independent evidence binds actual candidate bytes, test blobs and all five reports to the durable receipt; no authority or state mutation',async t=>{
  const f=fixture(t),before=f.snapshot();
  const r=await f.verify();
  assert.equal(r.status,'CANDIDATE_EVIDENCE_VERIFIED_RELEASE_UNPROVEN');
  assert.equal(r.candidate_sha,sha);
  assert.deepEqual(r.reports.map(x=>x.stage),stageNames);
  assert.equal(r.activation_allowed,false);assert.equal(r.registry_write_allowed,false);assert.equal(r.release_allowed,false);
  assert.equal(f.snapshot(),before);
});
test('refuses missing independent trust, same key, same store, production ledger and non-owner',async t=>{
  const f=fixture(t);
  for(const env of [{...f.env,MODULE_LAB_QUALIFICATION_PUBLIC_KEY_SPKI:null},
    {...f.env,MODULE_LAB_QUALIFICATION_STORE:f.env.MODULE_LAB_AUTHORIZATION_STORE},
    {...f.env,DB:f.env.MODULE_LAB_ADMISSION_DB}]){
    await assert.rejects(f.verify({env}),{code:'MODULE_LAB_QUALIFICATION_TRUST_NOT_CONFIGURED'});
  }
  await assert.rejects(f.verify({env:{...f.env,MODULE_LAB_QUALIFICATION_PUBLIC_KEY_SPKI:f.admissionKey.spki}}),{code:'MODULE_LAB_QUALIFICATION_KEY_NOT_INDEPENDENT'});
  await assert.rejects(f.verify({actor:'other'}),{code:'MODULE_LAB_QUALIFICATION_TRUST_NOT_CONFIGURED'});
});
test('rejects invalid signature, same admission key, duplicate JSON and stale evidence',async t=>{
  const f=fixture(t),record='module-lab/qualification/v1/'+id+'.json';
  f.put(f.admissionKey);
  await assert.rejects(f.verify(),{code:'MODULE_LAB_QUALIFICATION_SIGNATURE_INVALID'});
  f.put();let text=f.storeMap.get(record);
  f.storeMap.set(record,text.replace('"grant_id":"g-1"','"grant_id":"g-1","grant_id":"g-1"'));
  await assert.rejects(f.verify(),{code:'MODULE_LAB_QUALIFICATION_NON_CANONICAL'});
  f.put(f.qualificationKey,{issued_at:1,expires_at:2});
  await assert.rejects(f.verify(),{code:'MODULE_LAB_QUALIFICATION_TIME_INVALID'});
});
test('signed substitution of candidate digest, plan, commit, repository, or owner is not sufficient',async t=>{
  const f=fixture(t);
  for(const overrides of [{candidate_digest:'e'.repeat(64)},{plan_sha256:'e'.repeat(64)},{owner:'other'}]){
    f.put(f.qualificationKey,overrides);await assert.rejects(f.verify(),{code:'MODULE_LAB_QUALIFICATION_SCOPE_MISMATCH'});
  }
  f.put(f.qualificationKey,{repository:'other/repo'});
  await assert.rejects(f.verify(),{code:'MODULE_LAB_QUALIFICATION_ADMISSION_RECEIPT_MISMATCH'});
  f.put(f.qualificationKey,{candidate_sha:'f'.repeat(40)});
  await assert.rejects(f.verify(),{code:'MODULE_LAB_QUALIFICATION_CANDIDATE_PIN_REQUIRED'});
});
test('actual changed bytes, test substitution, source receipt and plan tampering are refused',async t=>{
  const f=fixture(t);
  f.files.set(path,'export const x=3;');
  await assert.rejects(f.verify(),{code:'MODULE_LAB_QUALIFICATION_CANDIDATE_DIGEST_MISMATCH'});
  f.files.set(path,after);f.files.set(testPath,'// easier test');
  await assert.rejects(f.verify(),{code:'MODULE_LAB_QUALIFICATION_TEST_BLOB_CHANGED'});
  f.files.set(testPath,tests);
  let k='module-lab/review-plan/v1/'+f.proof.plan_sha256+'.json',v=f.admissionMap.get(k);
  f.admissionMap.set(k,v+' ');
  await assert.rejects(f.verify(),{code:'MODULE_LAB_QUALIFICATION_PLAN_INVALID'});
  f.admissionMap.set(k,v);f.admissionMap.set('module-lab/admission/v1/'+id+'.json','{}');
  await assert.rejects(f.verify(),{code:'MODULE_LAB_QUALIFICATION_ADMISSION_RECEIPT_MISMATCH'});
});
test('missing, falsified, failed or mismatched stage reports never verify, even under a valid aggregate signature',async t=>{
  const f=fixture(t);
  const reportKey='module-lab/qualification-report/v1/'+f.proof.reports[0].sha256+'.json';
  f.storeMap.delete(reportKey);await assert.rejects(f.verify(),{code:'MODULE_LAB_QUALIFICATION_RECORD_INVALID'});
  f.put();f.storeMap.set(reportKey,'{}');await assert.rejects(f.verify(),{code:'MODULE_LAB_QUALIFICATION_REPORT_INVALID'});
  f.put();
  const modifications=[
    [0,{syntax_passed:false,imports_passed:true}],
    [1,{...f.reports[1].details,tests_skipped:1}],
    [2,{...f.reports[2].details,production_mutation:true}],
    [3,{...f.reports[3].details,blocking_findings:1}],
    [4,{...f.reports[4].details,changed_paths:[path,'extra.js']}]
  ];
  for(const [i,details] of modifications){
    const old=f.reports[i];f.reports[i]={...old,details};f.put();
    await assert.rejects(f.verify(),{code:'MODULE_LAB_QUALIFICATION_REPORT_INVALID'});f.reports[i]=old;
  }
  f.put();f.reports[0].candidate_sha='f'.repeat(40);f.put();
  await assert.rejects(f.verify(),{code:'MODULE_LAB_QUALIFICATION_REPORT_INVALID'});
});
test('generation must be durable and unchanged throughout verification, abort never returns a proof',async t=>{
  const f=fixture(t);
  const controller=new AbortController();controller.abort();
  await assert.rejects(f.verify({signal:controller.signal}),{name:'AbortError'});
  const reader={...f.reader,read:async p=>{
    const r=await f.reader.read(p);
    f.sql.prepare('UPDATE module_lab_generation_claims SET candidate_digest=?').run('d'.repeat(64));
    return r;
  }};
  await assert.rejects(f.verify({reader}),{code:'MODULE_LAB_QUALIFICATION_GENERATION_RECEIPT_CHANGED'});
  f.sql.exec("UPDATE module_lab_generation_claims SET state='DISPATCHED_NON_REPLAYABLE',candidate_digest=NULL");
  await assert.rejects(f.verify(),{code:'MODULE_LAB_QUALIFICATION_GENERATION_RECEIPT_REQUIRED'});
});
