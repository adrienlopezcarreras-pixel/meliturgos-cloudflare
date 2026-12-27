import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {verifyModuleLabCandidateEvidence} from '../src/modules/module-lab-candidate-evidence.js';
import {activateModuleLabProductionCandidate,inspectModuleLabActivationContext} from '../src/modules/module-lab-activation.js';
import {CapabilityBus} from '../src/capabilities/capability-bus.js';
import {registerModuleLabProductionCandidate} from '../src/modules/module-lab-production-registry.js';
import {restoreD1SkillRegistry} from '../src/evolution/d1-skill-registry-store.js';
import {verifyModuleLabRegistryManifest} from '../src/modules/module-lab-registry-manifest.js';
import {verifyModuleLabReleaseEvidence} from '../src/modules/module-lab-release-evidence.js';
import {registerModuleLabInertReceipt} from '../src/modules/module-lab-registry-admission.js';
import {ownerControlIdentity} from '../src/modules/module-lab-admission-reservation.js';
import {sqliteD1} from './helpers/sqlite-d1.mjs';

const h=(s,a='sha256')=>createHash(a).update(s).digest('hex');
const json=v=>JSON.stringify(v);
const blob=s=>h(Buffer.concat([Buffer.from('blob '+Buffer.byteLength(s)+'\0'),Buffer.from(s)]),'sha1');
const source='a'.repeat(40),sha='b'.repeat(40),owner='owner',id='g-1',moduleId='example';
const repository='owner/repo',branch='candidate/example',path='src/modules/example.js',testPath='tests/example.test.mjs';
const before='export const x=1;\n',after='export const x=2;\n',tests='// original tests\n';
const manifestPath='src/modules/example.registry.json';
const manifest={schema:'mel.module-lab.registry-manifest/v1',module_id:moduleId,skill_id:'module.example',
  name:'Example module',version:'1.0.0',capabilities:['module.example.read','module.example.run']};
const schema=readFileSync(new URL('../scripts/sql/module-lab-admission-ledger.sql',import.meta.url),'utf8');
const stageNames=['validation','tests','sandbox','security','provenance'];
function keypair(){
  const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const der=publicKey.export({format:'der',type:'spki'});
  return {privateKey,spki:der.toString('base64'),sha:h(der)};
}
function fixture(t,{manifestBytes,manifestBefore='{}'}={}){
  const admissionKey=keypair(),qualificationKey=keypair();
  const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());sql.exec(schema);
  const db={prepare(q){return {bind(...args){return {first:async()=>sql.prepare(q).get(...args),run:async()=>({success:true,meta:{changes:Number(sql.prepare(q).run(...args).changes)}})}}}}};
  const storeMap=new Map(),admissionMap=new Map();
  const store=map=>({get:async k=>{
    const value=map.get(k);return value===undefined?null:{size:Buffer.byteLength(value),body:new Response(value).body};
  }});
  const plan={schema:'mel.module-lab.reviewed-plan/v1',module_id:moduleId,source_sha:source,
    changes:[{path,blob_sha:blob(before)},...(manifestBytes===undefined?[]:[{path:manifestPath,blob_sha:blob(manifestBefore)}])],tests:[{path:testPath,blob_sha:blob(tests)}]};
  const planSha=h(json(plan));admissionMap.set('module-lab/review-plan/v1/'+planSha+'.json',json(plan));
  const grant={grant_id:id,key_sha256:admissionKey.sha,owner,module_id:moduleId,source_sha:source,
    test_plan_sha256:planSha,repository};
  const original=json({grant,signature:'historical-ledger-fixture'});
  admissionMap.set('module-lab/admission/v1/'+id+'.json',original);
  const proofSha=h(original);
  const candidateDigest=h(json({schema:'mel.module-lab.unverified-candidate/v1',grant_id:id,source_sha:source,
    plan_sha256:planSha,files:[{path,base_blob_sha:blob(before),sha256:h(after)},...(manifestBytes===undefined?[]:[{path:manifestPath,base_blob_sha:blob(manifestBefore),sha256:h(manifestBytes)}])]}));
  sql.prepare('INSERT INTO module_lab_admission_reservations VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id,proofSha,admissionKey.sha,owner,source,moduleId,planSha,1,'c'.repeat(64),1,2,'RESERVED_PENDING_EXECUTION_GATE');
  sql.prepare('INSERT INTO module_lab_generation_claims VALUES(?,?,?,?,?,?,?)')
    .run(id,proofSha,planSha,'c'.repeat(64),1,'GENERATED_UNVERIFIED',candidateDigest);
  const files=new Map([[path,after],[testPath,tests],...(manifestBytes===undefined?[]:[[manifestPath,manifestBytes]])]);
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
    makeReport('provenance',{parent_sha:source,complete_diff:true,changed_paths:[path,...(manifestBytes!==undefined&&manifestBytes!==manifestBefore?[manifestPath]:[])]})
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

const releasePath='module-lab/release/v1/'+id+'.json';
async function releaseFixture(t,options){
  const f=fixture(t,options),releaseKey=keypair(),q=await f.verify();
  const proof={grant_id:id,key_sha256:releaseKey.sha,owner,module_id:moduleId,repository,source_sha:source,
    candidate_sha:sha,candidate_digest:q.candidate_digest,plan_sha256:q.plan_sha256,qualification_sha256:q.proof_sha256,
    release_branch:'release/fixture',workflow_sha:'d'.repeat(40),run_id:12345,run_attempt:1,
    owner_plan_id:'owner-plan-1',registry_intent:'REGISTER_ONLY',issued_at:Date.now()-1,expires_at:Date.now()+60_000};
  const releaseMap=new Map();
  const releaseStore={get:async k=>{
    const v=releaseMap.get(k);return v===undefined?null:{size:Buffer.byteLength(v),body:new Response(v).body};
  }};
  const put=(overrides={},key=releaseKey)=>{
    const p={...proof,...overrides};
    // Independent Node signer, documented tuple, not the verifier's signing helper.
    const msg=json(['mel.module-lab.registry-release-evidence.v1',p.grant_id,p.key_sha256,p.owner,p.module_id,
      p.repository,p.source_sha,p.candidate_sha,p.candidate_digest,p.plan_sha256,p.qualification_sha256,
      p.release_branch,p.workflow_sha,p.run_id,p.run_attempt,p.owner_plan_id,p.registry_intent,p.issued_at,p.expires_at]);
    releaseMap.set(releasePath,json({proof:p,signature:sign('sha256',Buffer.from(msg),
      {key:key.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64')}));
  };
  put();
  const run={id:proof.run_id,run_attempt:1,repository:{full_name:repository},head_repository:{full_name:repository},
    head_branch:'main',head_sha:proof.workflow_sha,path:'.github/workflows/deploy-cloudflare-release.yml',
    event:'workflow_dispatch',display_title:'MEL owner owner-plan-1 '+sha+' release/fixture d0a0s0b0m0o0p1',
    actor:{login:'owner'},triggering_actor:{login:'owner'},status:'completed',conclusion:'success'};
  const names=['Require explicit production approval','Capture current production rollback target',
    'Create verified pre-deploy production backup','Deploy exact approved SHA to production',
    'Verify production HTTP','Prepare and prove production autonomy launch evidence'];
  const job=(id,name,steps)=>({id,name,run_id:run.id,run_attempt:1,head_sha:proof.workflow_sha,
    status:'completed',conclusion:'success',steps});
  const steps=names.map((name,i)=>({name,number:i+1,status:'completed',conclusion:'success'}));
  steps.push({name:'Automatic rollback on failed production verification',number:7,status:'completed',conclusion:'skipped'});
  const jobs={total_count:2,jobs:[job(31,'deploy',steps),job(32,'post-release-health-gate / summary',
    [{name:'Report exact post-release proof outcomes',number:1,status:'completed',conclusion:'success'}])]};
  const calls=[];
  const fetchImpl=async(url,init)=>{
    calls.push({url,method:init.method,redirect:init.redirect});
    assert.equal(init.method,'GET');assert.equal(init.redirect,'manual');
    assert.equal(init.headers.Authorization,'Bearer fixture-read-token');
    if(url==='https://api.github.com/repos/owner/repo/actions/runs/12345')return Response.json(run);
    if(url==='https://api.github.com/repos/owner/repo/actions/runs/12345/attempts/1/jobs?per_page=100')return Response.json(jobs);
    throw new Error('unexpected URL '+url);
  };
  const env={...f.env,MODULE_LAB_RELEASE_STORE:releaseStore,MODULE_LAB_RELEASE_PUBLIC_KEY_SPKI:releaseKey.spki,
    MODULE_LAB_RELEASE_REPOSITORY:repository,MODULE_LAB_RELEASE_GITHUB_TOKEN:'fixture-read-token',MEL_DEPLOYED_GIT_SHA:sha};
  const verify=(overrides={})=>verifyModuleLabReleaseEvidence({env,actor:owner,grantId:id,reader:f.reader,fetchImpl,...overrides});
  return {f,verify,env,put,run,jobs,calls,fetchImpl,releaseMap,releaseKey,proof};
}
test('real signed release evidence requires exact serving SHA and canonical read-only run and step metadata; never grants writes',async t=>{
  const r=await releaseFixture(t),before=r.f.snapshot();
  const result=await r.verify();
  assert.equal(result.status,'RELEASE_EVIDENCE_VERIFIED_AWAITING_ATOMIC_REGISTRY_GATE');
  assert.equal(result.candidate_sha,sha);
  assert.equal(result.run_id,12345);assert.equal(result.deploy_job_id,31);assert.equal(result.post_release_job_id,32);
  assert.equal(result.registry_write_allowed,false);assert.equal(result.activation_allowed,false);assert.equal(result.release_allowed,false);
  assert.equal(r.calls.length,2);assert.equal(r.f.snapshot(),before);
});
test('release rejects unavailable trust, wrong serving SHA and registry activation intent before GitHub reads',async t=>{
  const r=await releaseFixture(t);
  await assert.rejects(r.verify({env:{...r.env,MODULE_LAB_RELEASE_GITHUB_TOKEN:''}}),{code:'MODULE_LAB_RELEASE_TRUST_NOT_CONFIGURED'});
  await assert.rejects(r.verify({env:{...r.env,MODULE_LAB_RELEASE_STORE:r.env.MODULE_LAB_QUALIFICATION_STORE}}),{code:'MODULE_LAB_RELEASE_TRUST_NOT_CONFIGURED'});
  await assert.rejects(r.verify({env:{...r.env,MEL_DEPLOYED_GIT_SHA:'f'.repeat(40)}}),{code:'MODULE_LAB_RELEASE_SCOPE_MISMATCH'});
  r.put({registry_intent:'ACTIVATE'});await assert.rejects(r.verify(),{code:'MODULE_LAB_RELEASE_SCOPE_MISMATCH'});
  assert.equal(r.calls.length,0);
});
test('release proof rejects signer reuse, altered qualification and invalid signature, even with a current candidate',async t=>{
  const r=await releaseFixture(t);
  for(const key of [r.f.admissionKey,r.f.qualificationKey]){
    r.put({key_sha256:key.sha},key);
    await assert.rejects(r.verify({env:{...r.env,MODULE_LAB_RELEASE_PUBLIC_KEY_SPKI:key.spki}}),{code:'MODULE_LAB_RELEASE_KEY_NOT_INDEPENDENT'});
  }
  r.put({qualification_sha256:'a'.repeat(64)});
  await assert.rejects(r.verify(),{code:'MODULE_LAB_RELEASE_QUALIFICATION_MISMATCH'});
  r.put({},r.f.qualificationKey);
  await assert.rejects(r.verify(),{code:'MODULE_LAB_RELEASE_SIGNATURE_INVALID'});
  r.put({issued_at:1,expires_at:2});
  await assert.rejects(r.verify(),{code:'MODULE_LAB_RELEASE_TIME_INVALID'});
  r.put();r.releaseMap.set(releasePath,r.releaseMap.get(releasePath).replace('"grant_id":"g-1"','"grant_id":"g-1","grant_id":"g-1"'));
  await assert.rejects(r.verify(),{code:'MODULE_LAB_RELEASE_NON_CANONICAL'});
  assert.equal(r.calls.length,0);
});
test('a green workflow is insufficient without matching canonical ref, workflow SHA, attempt, owner and exact input title',async t=>{
  const r=await releaseFixture(t);
  const patches=[{head_sha:sha},{run_attempt:2},{head_branch:'candidate/example'},{path:'.github/workflows/other.yml'},
    {event:'push'},{display_title:r.run.display_title.replace('p1','p0')},
    {display_title:r.run.display_title.replace('d0a0','d1a0')},{actor:{login:'other'}},
    {triggering_actor:{login:'other'}},{conclusion:'failure'},{head_repository:{full_name:'other/repo'}}];
  for(const patch of patches){
    const old={...r.run};Object.assign(r.run,patch);
    await assert.rejects(r.verify(),{code:'MODULE_LAB_RELEASE_RUN_NOT_PROVEN'});
    Object.assign(r.run,old);
  }
  assert.equal(r.calls.length,patches.length);
});
test('requires complete exact attempt job page, mandatory deploy steps and post-release success, rollback skipped',async t=>{
  const r=await releaseFixture(t),d=r.jobs.jobs[0],post=r.jobs.jobs[1];
  r.jobs.total_count=3;await assert.rejects(r.verify(),{code:'MODULE_LAB_RELEASE_JOB_PAGE_UNVERIFIED'});r.jobs.total_count=2;
  d.head_sha=sha;await assert.rejects(r.verify(),{code:'MODULE_LAB_RELEASE_JOB_PAGE_UNVERIFIED'});d.head_sha=r.proof.workflow_sha;
  d.run_attempt=2;await assert.rejects(r.verify(),{code:'MODULE_LAB_RELEASE_JOB_PAGE_UNVERIFIED'});d.run_attempt=1;
  for(const s of d.steps.slice(0,-1)){s.conclusion='skipped';await assert.rejects(r.verify(),{code:'MODULE_LAB_RELEASE_STEP_NOT_PROVEN'});s.conclusion='success';}
  d.steps[2].number=1;await assert.rejects(r.verify(),{code:'MODULE_LAB_RELEASE_STEP_ORDER_UNVERIFIED'});d.steps[2].number=3;
  d.steps.at(-1).conclusion='success';await assert.rejects(r.verify(),{code:'MODULE_LAB_RELEASE_STEP_NOT_PROVEN'});d.steps.at(-1).conclusion='skipped';
  post.conclusion='skipped';await assert.rejects(r.verify(),{code:'MODULE_LAB_RELEASE_JOB_NOT_PROVEN'});post.conclusion='success';
  post.steps[0].conclusion='failure';await assert.rejects(r.verify(),{code:'MODULE_LAB_RELEASE_STEP_NOT_PROVEN'});
});
test('rejects redirects, malformed/oversize API bodies, abort, and evidence changed after remote reads',async t=>{
  const r=await releaseFixture(t);
  await assert.rejects(r.verify({fetchImpl:async()=>new Response(null,{status:302,headers:{Location:'https://other.invalid'}})}),
    {code:'MODULE_LAB_RELEASE_GITHUB_READ_UNVERIFIED'});
  await assert.rejects(r.verify({fetchImpl:async()=>new Response('x'.repeat(512001))}),{code:'MODULE_LAB_RELEASE_RECORD_INVALID'});
  const c=new AbortController();c.abort();
  await assert.rejects(r.verify({signal:c.signal}),{name:'AbortError'});
  const fetchImpl=async(url,init)=>{const response=await r.fetchImpl(url,init);
    if(url.includes('/jobs?'))r.put({owner_plan_id:'changed'});return response;};
  await assert.rejects(r.verify({fetchImpl}),{code:'MODULE_LAB_RELEASE_EVIDENCE_CHANGED'});
  r.put();
  const fetchChanged=async(url,init)=>{const response=await r.fetchImpl(url,init);
    if(url.includes('/jobs?'))r.f.sql.prepare('UPDATE module_lab_generation_claims SET candidate_digest=?').run('c'.repeat(64));
    return response;};
  await assert.rejects(r.verify({fetchImpl:fetchChanged}),{code:'MODULE_LAB_QUALIFICATION_SCOPE_MISMATCH'});
});

async function registryFixture(t,options){
  const r=await releaseFixture(t,options),ownerDb=sqliteD1({maintenanceFence:true});
  t.after(()=>ownerDb.close());
  const metadata={source:'runtime',paused:false,owner_stopped:false,owner_control_version:42,updated_at:42};
  await ownerDb.prepare('INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)')
    .bind('mel-autonomy-control',42,'RUNNING',json(metadata)).run();
  const control=await ownerControlIdentity(ownerDb);
  r.f.sql.prepare('INSERT INTO module_lab_registry_control VALUES(1,?,?,?,?,?,?,?)')
    .run(owner,sha,control.version,control.sha256,1,0,0);
  const env={...r.env,DB:ownerDb,MODULE_LAB_REGISTRY_ADMISSION_ENABLED:'true'};
  const register=(overrides={})=>registerModuleLabInertReceipt({env,actor:owner,grantId:id,reader:r.f.reader,fetchImpl:r.fetchImpl,...overrides});
  const rows=()=>r.f.sql.prepare('SELECT * FROM module_lab_registry_receipts').all();
  return {...r,env,ownerDb,metadata,control,register,rows};
}
test('one inert registry receipt is committed under concurrent valid requests; no activation, no generation mutations',async t=>{
  const r=await registryFixture(t),before=r.f.snapshot();
  const results=await Promise.allSettled([r.register(),r.register()]);
  const ok=results.filter(x=>x.status==='fulfilled'),bad=results.filter(x=>x.status==='rejected');
  assert.equal(ok.length,1);assert.equal(bad.length,1);
  assert.equal(bad[0].reason.code,'MODULE_LAB_REGISTRY_ALREADY_REGISTERED_OR_CONTROL_OR_RECEIPT_BLOCKED');
  assert.equal(ok[0].value.status,'REGISTERED_INERT');assert.equal(ok[0].value.activation_allowed,false);
  assert.equal(ok[0].value.production_registry_written,false);assert.equal(ok[0].value.registry_write_allowed,false);
  const [row]=r.rows();assert.equal(r.rows().length,1);assert.equal(row.candidate_sha,sha);
  assert.equal(row.release_proof_sha256,ok[0].value.release_proof_sha256);assert.equal(row.owner_control_version,42);
  assert.equal(r.f.snapshot(),before);
});
test('registry has no default authority without explicit isolated ledger, owner and valid independent release',async t=>{
  const r=await registryFixture(t);
  for(const env of [{...r.env,MODULE_LAB_REGISTRY_ADMISSION_ENABLED:undefined},{...r.env,MODULE_LAB_ADMISSION_DB:r.ownerDb}])
    await assert.rejects(r.register({env}),{code:'MODULE_LAB_REGISTRY_LEDGER_NOT_CONFIGURED'});
  await assert.rejects(r.register({actor:'other'}),{code:'MODULE_LAB_REGISTRY_OWNER_REQUIRED'});
  assert.equal(r.calls.length,0);
  r.put({registry_intent:'ACTIVATE'});await assert.rejects(r.register(),{code:'MODULE_LAB_RELEASE_SCOPE_MISMATCH'});
  assert.equal(r.rows().length,0);
});
test('registry STOP and exact control fences reject the SQL insert even after remote proof succeeds',async t=>{
  const r=await registryFixture(t);
  const patches=['owner_stopped=1','owner_stopped=0,paused=1','paused=0,enabled=0',
    'enabled=1,owner_control_version=43',"owner_control_version=42,owner_control_sha256='"+'f'.repeat(64)+"'",
    "owner_control_sha256='"+r.control.sha256+"',candidate_sha='"+source+"'", "candidate_sha='"+sha+"',owner='other'"];
  for(const patch of patches){
    r.f.sql.exec('UPDATE module_lab_registry_control SET '+patch);
    await assert.rejects(r.register(),{code:'MODULE_LAB_REGISTRY_ALREADY_REGISTERED_OR_CONTROL_OR_RECEIPT_BLOCKED'});
  }
  r.f.sql.exec('DELETE FROM module_lab_registry_control');
  await assert.rejects(r.register(),{code:'MODULE_LAB_REGISTRY_ALREADY_REGISTERED_OR_CONTROL_OR_RECEIPT_BLOCKED'});
  assert.equal(r.rows().length,0);
});
test('production owner change during release evidence loading blocks before any insert',async t=>{
  const r=await registryFixture(t);
  const fetchImpl=async(url,init)=>{
    const response=await r.fetchImpl(url,init);
    if(url.includes('/jobs?'))await r.ownerDb.prepare('UPDATE dev_bridge_state SET metadata_json=? WHERE bridge_id=?')
      .bind(json({...r.metadata,reason:'changed without version advance'}),'mel-autonomy-control').run();
    return response;
  };
  await assert.rejects(r.register({fetchImpl}),{code:'MODULE_LAB_REGISTRY_OWNER_CONTROL_CHANGED'});
  assert.equal(r.rows().length,0);
  await r.ownerDb.prepare("UPDATE dev_bridge_state SET status='PAUSED' WHERE bridge_id=?").bind('mel-autonomy-control').run();
  await assert.rejects(r.register(),{code:'MODULE_LAB_ADMISSION_OWNER_CONTROL_BLOCKED'});
});
test('generation receipt mutation at actual SQL boundary is refused atomically',async t=>{
  const r=await registryFixture(t),base=r.env.MODULE_LAB_ADMISSION_DB;
  const db={prepare(q){
    const statement=base.prepare(q);
    if(!q.startsWith('INSERT INTO module_lab_registry_receipts'))return statement;
    return {bind(...args){const bound=statement.bind(...args);
      return {run:async()=>{r.f.sql.prepare("UPDATE module_lab_generation_claims SET candidate_digest=?").run('f'.repeat(64));
        return bound.run();}};}};
  }};
  await assert.rejects(r.register({env:{...r.env,MODULE_LAB_ADMISSION_DB:db}}),{code:'MODULE_LAB_REGISTRY_ALREADY_REGISTERED_OR_CONTROL_OR_RECEIPT_BLOCKED'});
  assert.equal(r.rows().length,0);
});
test('lost registry commit acknowledgement consumes receipt and cannot be replayed',async t=>{
  const r=await registryFixture(t),base=r.env.MODULE_LAB_ADMISSION_DB;
  let attempts=0;
  const db={prepare(q){const statement=base.prepare(q);
    if(!q.startsWith('INSERT INTO module_lab_registry_receipts'))return statement;
    return {bind(...args){const bound=statement.bind(...args);
      return {run:async()=>{attempts++;await bound.run();throw Error('response lost');}};}};
  }};
  await assert.rejects(r.register({env:{...r.env,MODULE_LAB_ADMISSION_DB:db}}),{code:'MODULE_LAB_REGISTRY_INSERT_UNCONFIRMED_DO_NOT_RETRY'});
  assert.equal(attempts,1);assert.equal(r.rows().length,1);
  await assert.rejects(r.register(),{code:'MODULE_LAB_REGISTRY_ALREADY_REGISTERED_OR_CONTROL_OR_RECEIPT_BLOCKED'});
  assert.equal(r.rows().length,1);
});
test('expired qualification at commit boundary is blocked even with unexpired release',async t=>{
  const r=await registryFixture(t),base=r.env.MODULE_LAB_ADMISSION_DB;
  // Simulate database clock crossing eligibility horizon without sleeping.
  // Change only the SQL clock expression in the fixture, not the bound expiry.
  const db={prepare(q){return base.prepare(q.startsWith('INSERT INTO module_lab_registry_receipts')?
    q.replace("CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)",String(r.f.proof.expires_at+1)):q);}};
  r.put({expires_at:r.f.proof.expires_at+30000});
  await assert.rejects(r.register({env:{...r.env,MODULE_LAB_ADMISSION_DB:db}}),{code:'MODULE_LAB_REGISTRY_ALREADY_REGISTERED_OR_CONTROL_OR_RECEIPT_BLOCKED'});
  assert.equal(r.rows().length,0);
});

const verifyManifest=(r,overrides={})=>verifyModuleLabRegistryManifest({env:r.env,actor:owner,grantId:id,
  reader:r.f.reader,fetchImpl:r.fetchImpl,...overrides});
test('reviewed signed release binds actual changed manifest bytes, not caller metadata, to exact skill and capabilities',async t=>{
  const r=await releaseFixture(t,{manifestBytes:json(manifest)});
  const result=await verifyManifest(r,{manifest:{...manifest,capabilities:['admin.run']}});
  assert.equal(result.status,'REGISTRY_MANIFEST_VERIFIED_AWAITING_PRODUCTION_GATE');
  assert.deepEqual(result.manifest,manifest);assert.equal(result.manifest_sha256,h(json(manifest)));
  assert.equal(result.manifest_blob_sha,blob(json(manifest)));assert.equal(result.registry_write_allowed,false);
  assert.equal(result.activation_allowed,false);
});
test('manifest must be in the changed reviewed candidate set, not just present in the repository',async t=>{
  const absent=await releaseFixture(t);
  absent.f.files.set(manifestPath,json(manifest));
  await assert.rejects(verifyManifest(absent),{code:'MODULE_LAB_MANIFEST_REVIEWED_MANIFEST_REQUIRED'});
  const unchanged=await releaseFixture(t,{manifestBytes:json(manifest),manifestBefore:json(manifest)});
  await assert.rejects(verifyManifest(unchanged),{code:'MODULE_LAB_MANIFEST_REVIEWED_MANIFEST_REQUIRED'});
});
test('even a reviewed signed manifest may not claim unrelated skills, foreign capabilities, activation or inconsistent versions',async t=>{
  for(const change of [{skill_id:'system.admin'},{name:' x '},{version:'latest'},{version:'01.0.0'},
    {capabilities:['memory.search']},{capabilities:['module.example.run','module.example.read']},
    {capabilities:['module.example.run','module.example.run']},{capabilities:[]},{activate:true},{name:'unsafe\u202e'}]){
    const r=await releaseFixture(t,{manifestBytes:json({...manifest,...change})});
    await assert.rejects(verifyManifest(r),{code:'MODULE_LAB_MANIFEST_INVALID'});
  }
});
test('canonical manifest rejects duplicate keys, alternate key order and whitespace even under signed digest',async t=>{
  for(const bytes of [json(manifest).replace('"name":"Example module"','"name":"Wrong","name":"Example module"'),
    JSON.stringify(manifest,null,2)]){
    const r=await releaseFixture(t,{manifestBytes:bytes});
    await assert.rejects(verifyManifest(r),{code:'MODULE_LAB_MANIFEST_NON_CANONICAL'});
  }
});
test('manifest reread must match qualified candidate hash, Git blob and exact ref',async t=>{
  const r=await releaseFixture(t,{manifestBytes:json(manifest)});
  const base=r.f.reader;
  let reads=0;
  const reader={...base,read:async p=>{
    const f=await base.read(p);
    if(p===manifestPath&&++reads===3)return {...f,content:json({...manifest,name:'changed'})};
    return f;
  }};
  await assert.rejects(verifyManifest(r,{reader}),{code:'MODULE_LAB_MANIFEST_BLOB_INVALID'});
  reads=0;
  const wrongRef={...base,read:async p=>{
    const f=await base.read(p);return p===manifestPath&&++reads===3?{...f,source_ref:source}:f;
  }};
  await assert.rejects(verifyManifest(r,{reader:wrongRef}),{code:'MODULE_LAB_MANIFEST_BLOB_INVALID'});
});

async function productionFixture(t,{admit=true}={}){
  const r=await registryFixture(t,{manifestBytes:json(manifest)});
  if(admit)await r.register();
  const env={...r.env,MODULE_LAB_PRODUCTION_REGISTRY_ENABLED:'true'};
  const registerProduction=(overrides={})=>registerModuleLabProductionCandidate({env,actor:owner,grantId:id,
    reader:r.f.reader,fetchImpl:r.fetchImpl,...overrides});
  return {...r,env,registerProduction};
}
test('production candidate write uses reviewed metadata only, preserves prior active skill and never activates',async t=>{
  const r=await productionFixture(t);
  const registry=await restoreD1SkillRegistry(r.ownerDb);
  registry.register({skillId:'other',name:'Existing',version:'1',capabilities:['other.run'],state:'verified',evidence:[{id:'proof',status:'pass'}]});
  registry.activate('other','1');await registry.persist();
  const before=registry.exportSnapshot();
  const outcome=await r.registerProduction({manifest:{...manifest,skill_id:'other',capabilities:['admin.run']}});
  assert.equal(outcome.status,'PRODUCTION_CANDIDATE_REGISTERED_INACTIVE');assert.equal(outcome.production_registry_written,true);
  const restored=await restoreD1SkillRegistry(r.ownerDb),candidate=restored.resolve(manifest.skill_id,manifest.version);
  assert.equal(candidate.state,'candidate');assert.deepEqual(candidate.capabilities,manifest.capabilities);
  assert.equal(candidate.metadata.manifest_sha256,h(json(manifest)));
  assert.deepEqual(restored.exportSnapshot().active,before.active);
  assert.deepEqual(restored.exportSnapshot().activation_history,before.activation_history);
  assert.throws(()=>restored.resolve(manifest.skill_id),/SKILL_REGISTRY_NO_ACTIVE_VERSION/);
  assert.throws(()=>restored.activate(manifest.skill_id,manifest.version),/SKILL_REGISTRY_VERSION_NOT_VERIFIED/);
  await assert.rejects(r.registerProduction(),{code:'MODULE_LAB_PRODUCTION_REGISTRY_SKILL_CONFLICT_OR_REPLAY'});
});
test('production registry requires separate explicit flag and exact isolated receipt before persistence',async t=>{
  const r=await productionFixture(t,{admit:false});
  await assert.rejects(r.registerProduction({env:{...r.env,MODULE_LAB_PRODUCTION_REGISTRY_ENABLED:undefined}}),
    {code:'MODULE_LAB_PRODUCTION_REGISTRY_NOT_CONFIGURED'});
  await assert.rejects(r.registerProduction(),{code:'MODULE_LAB_PRODUCTION_REGISTRY_INERT_RECEIPT_REQUIRED'});
  assert.equal((await restoreD1SkillRegistry(r.ownerDb)).list().length,0);
});
test('production candidate refuses changed isolated receipt or isolated STOP',async t=>{
  const r=await productionFixture(t);
  r.f.sql.prepare("UPDATE module_lab_registry_receipts SET release_proof_sha256=?").run('f'.repeat(64));
  await assert.rejects(r.registerProduction(),{code:'MODULE_LAB_PRODUCTION_REGISTRY_INERT_RECEIPT_REQUIRED'});
  const release=await r.verify();
  r.f.sql.prepare("UPDATE module_lab_registry_receipts SET release_proof_sha256=?").run(release.release_proof_sha256);
  r.f.sql.exec('UPDATE module_lab_registry_control SET owner_stopped=1');
  await assert.rejects(r.registerProduction(),{code:'MODULE_LAB_PRODUCTION_REGISTRY_INERT_RECEIPT_REQUIRED'});
  assert.equal((await restoreD1SkillRegistry(r.ownerDb)).list().length,0);
});
test('production STOP changed at exact SQL boundary defeats candidate insertion and update',async t=>{
  for(const existing of [false,true]){
    const r=await productionFixture(t);
    if(existing){const registry=await restoreD1SkillRegistry(r.ownerDb);
      registry.register({skillId:'other',name:'Existing',version:'1',capabilities:['other.run']});await registry.persist();}
    const base=r.ownerDb;
    const wrapped={prepare(q){
      const statement=base.prepare(q);
      if(!/^(INSERT INTO|UPDATE) mel_skill_registry_snapshots/.test(q))return statement;
      return {bind(...args){statement.bind(...args);
        return {run:async()=>{await base.prepare("UPDATE dev_bridge_state SET status='PAUSED' WHERE bridge_id=?")
          .bind('mel-autonomy-control').run();return statement.run();}};}};
    }};
    await assert.rejects(r.registerProduction({env:{...r.env,DB:wrapped}}),/SKILL_REGISTRY_STORE_CONFLICT_RESTORE_REQUIRED/);
    const registry=await restoreD1SkillRegistry(base);
    assert.equal(registry.history(manifest.skill_id).length,0);assert.equal(registry.list().length,existing?1:0);
  }
});
test('two production writers cannot both register the same release; a candidate remains nonactivatable',async t=>{
  const r=await productionFixture(t);
  const results=await Promise.allSettled([r.registerProduction(),r.registerProduction()]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(results.filter(x=>x.status==='rejected').length,1);
  const registry=await restoreD1SkillRegistry(r.ownerDb);
  assert.equal(registry.history(manifest.skill_id).length,1);
  assert.equal(registry.resolve(manifest.skill_id,manifest.version).state,'candidate');
  assert.equal(registry.list({activeOnly:true}).length,0);
});
test('production registry refuses an occupied foreign skill namespace without changing any record',async t=>{
  const r=await productionFixture(t);
  const registry=await restoreD1SkillRegistry(r.ownerDb);
  registry.register({skillId:manifest.skill_id,name:'Foreign',version:'0.0.1',capabilities:['foreign.run']});
  await registry.persist();const before=registry.exportSnapshot();
  await assert.rejects(r.registerProduction(),{code:'MODULE_LAB_PRODUCTION_REGISTRY_SKILL_CONFLICT_OR_REPLAY'});
  assert.deepEqual((await restoreD1SkillRegistry(r.ownerDb)).exportSnapshot(),before);
});
test('production commit acknowledgement loss never returns success or rewrites candidate on replay',async t=>{
  const r=await productionFixture(t),base=r.ownerDb;
  let writes=0;
  const wrapped={prepare(q){
    const statement=base.prepare(q);
    if(!q.startsWith('INSERT INTO mel_skill_registry_snapshots'))return statement;
    return {bind(...args){statement.bind(...args);
      return {run:async()=>{writes++;await statement.run();throw Error('lost acknowledgement');}};}};
  }};
  await assert.rejects(r.registerProduction({env:{...r.env,DB:wrapped}}),/SKILL_REGISTRY_STORE_WRITE_UNCONFIRMED_DO_NOT_RETRY/);
  assert.equal(writes,1);
  await assert.rejects(r.registerProduction(),{code:'MODULE_LAB_PRODUCTION_REGISTRY_SKILL_CONFLICT_OR_REPLAY'});
  assert.equal((await restoreD1SkillRegistry(base)).history(manifest.skill_id).length,1);
});
test('production commit SQL checks combined evidence expiry at database time',async t=>{
  const r=await productionFixture(t),base=r.ownerDb;
  const expiredAt=r.rows()[0].expires_at+1;
  const wrapped={prepare(q){return base.prepare(q.startsWith('INSERT INTO mel_skill_registry_snapshots')?
    q.replace("CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)",String(expiredAt)):q);}};
  await assert.rejects(r.registerProduction({env:{...r.env,DB:wrapped}}),/SKILL_REGISTRY_STORE_CONFLICT_RESTORE_REQUIRED/);
  assert.equal((await restoreD1SkillRegistry(base)).list().length,0);
});

async function activationFixture(t,{register=true}={}){
  const r=await productionFixture(t);
  if(register)await r.registerProduction();
  const key=keypair(),bus=new CapabilityBus(),calls=[];
  for(const id of manifest.capabilities)bus.discover({id,name:id,category:'module',version:manifest.version,provider:'fixture',
    description:'Fixture capability',input_schema:{type:'object'},output_schema:{type:'object'},risk:'LOW',permissions:[],
    enabled:true,health:'HEALTHY'},async()=>{calls.push(id);return {};});
  const map=new Map(),store={get:async k=>{
    const value=map.get(k);return value===undefined?null:{size:Buffer.byteLength(value),body:new Response(value).body};
  }};
  const env={...r.env,MODULE_LAB_ACTIVATION_STORE:store,MODULE_LAB_ACTIVATION_PUBLIC_KEY_SPKI:key.spki,MODULE_LAB_ACTIVATION_ENABLED:'true'};
  const options={env,actor:owner,grantId:id,reader:r.f.reader,bus,fetchImpl:r.fetchImpl};
  const inspect=(overrides={})=>inspectModuleLabActivationContext({...options,...overrides});
  const activate=(overrides={})=>activateModuleLabProductionCandidate({...options,...overrides});
  const scope=register?(await inspect()).scope:null;
  const activationPath='module-lab/activation/v1/'+id+'.json';
  const put=(overrides={},signer=key)=>{
    const p={...scope,issued_at:Date.now()-1,expires_at:Date.now()+45_000,...overrides};
    const msg=json(['mel.module-lab.registry-activation.v1',p.grant_id,p.key_sha256,p.owner,p.repository,p.module_id,
      p.candidate_sha,p.manifest_sha256,p.release_proof_sha256,p.candidate_record_sha256,p.runtime_contracts_sha256,
      p.verified_version,p.expected_active_version,p.owner_control_version,p.owner_control_sha256,p.intent,p.issued_at,p.expires_at]);
    map.set(activationPath,json({proof:p,signature:sign('sha256',Buffer.from(msg),{key:signer.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64')}));
  };
  return {...r,env,bus,calls,key,map,store,scope,activationPath,put,activate,inspect};
}

test('independent activation signature alone creates a distinct verified active version under exact candidate and runtime contracts',async t=>{
  const r=await activationFixture(t);
  const old=await restoreD1SkillRegistry(r.ownerDb),before=old.exportSnapshot();
  assert.equal((await r.inspect()).activation_allowed,false);
  await assert.rejects(r.activate(),{code:'MODULE_LAB_ACTIVATION_RECORD_INVALID'});
  assert.deepEqual((await restoreD1SkillRegistry(r.ownerDb)).exportSnapshot(),before);
  r.put();const result=await r.activate();
  assert.equal(result.status,'MODULE_LAB_REGISTRY_VERSION_ACTIVATED');assert.equal(result.capability_dispatched,false);
  assert.equal(result.deployment_performed,false);assert.equal(r.calls.length,0);
  const registry=await restoreD1SkillRegistry(r.ownerDb);
  assert.equal(registry.resolve(manifest.skill_id).version,manifest.version+'-verified');
  assert.equal(registry.resolve(manifest.skill_id).state,'verified');
  assert.deepEqual(registry.resolve(manifest.skill_id,manifest.version),before.entries.find(x=>x.skill_id===manifest.skill_id));
  assert.equal(registry.resolve(manifest.skill_id).metadata.activation_proof_sha256,result.activation_proof_sha256);
  await assert.rejects(r.activate(),{code:'MODULE_LAB_ACTIVATION_REPLAY_OR_VERSION_CONFLICT'});
});
test('activation is separately disabled, requires independently configured store/key and existing production candidate',async t=>{
  const r=await activationFixture(t,{register:false});
  for(const env of [{...r.env,MODULE_LAB_ACTIVATION_ENABLED:undefined},{...r.env,MODULE_LAB_ACTIVATION_STORE:r.env.MODULE_LAB_RELEASE_STORE}])
    await assert.rejects(r.activate({env}),{code:'MODULE_LAB_ACTIVATION_NOT_CONFIGURED'});
  await assert.rejects(r.activate(),{code:'MODULE_LAB_ACTIVATION_CANDIDATE_REQUIRED'});
  assert.equal(r.calls.length,0);
  assert.equal((await restoreD1SkillRegistry(r.ownerDb)).list().length,0);
});
test('activation grant rejects previous signer keys, wrong scope, forged signature and expired authorization',async t=>{
  const r=await activationFixture(t);
  for(const key of [r.releaseKey,r.f.admissionKey,r.f.qualificationKey])
    await assert.rejects(r.activate({env:{...r.env,MODULE_LAB_ACTIVATION_PUBLIC_KEY_SPKI:key.spki}}),{code:'MODULE_LAB_ACTIVATION_KEY_NOT_INDEPENDENT'});
  for(const change of [{candidate_sha:source},{manifest_sha256:'f'.repeat(64)},{candidate_record_sha256:'f'.repeat(64)},
    {runtime_contracts_sha256:'f'.repeat(64)},{expected_active_version:'old'},{intent:'REGISTER_ONLY'},{owner_control_version:43}]){
    r.put(change);await assert.rejects(r.activate(),{code:'MODULE_LAB_ACTIVATION_SCOPE_MISMATCH'});
  }
  r.put({},r.releaseKey);await assert.rejects(r.activate(),{code:'MODULE_LAB_ACTIVATION_SIGNATURE_INVALID'});
  r.put({issued_at:1,expires_at:2});await assert.rejects(r.activate(),{code:'MODULE_LAB_ACTIVATION_TIME_INVALID'});
  r.put();r.map.set(r.activationPath,r.map.get(r.activationPath).replace('"intent":"VERIFY_AND_ACTIVATE"','"intent":"REGISTER_ONLY","intent":"VERIFY_AND_ACTIVATE"'));
  await assert.rejects(r.activate(),{code:'MODULE_LAB_ACTIVATION_NON_CANONICAL'});
  assert.equal(r.calls.length,0);assert.equal((await restoreD1SkillRegistry(r.ownerDb)).list({activeOnly:true}).length,0);
});
test('activation requires healthy exact-version registered capabilities and signed full contracts, not only names',async t=>{
  const r=await activationFixture(t);r.put();
  const entry=r.bus.records.get(manifest.capabilities[0]);
  entry.record.enabled=false;
  await assert.rejects(r.activate(),{code:'MODULE_LAB_ACTIVATION_RUNTIME_CAPABILITY_UNAVAILABLE'});
  entry.record.enabled=true;entry.record.health='UNAVAILABLE';
  await assert.rejects(r.activate(),{code:'MODULE_LAB_ACTIVATION_RUNTIME_CAPABILITY_UNAVAILABLE'});
  entry.record.health='HEALTHY';entry.record.version='2.0.0';
  await assert.rejects(r.activate(),{code:'MODULE_LAB_ACTIVATION_RUNTIME_CAPABILITY_UNAVAILABLE'});
  entry.record.version=manifest.version;entry.record.permissions=['different.permission'];
  await assert.rejects(r.activate(),{code:'MODULE_LAB_ACTIVATION_SCOPE_MISMATCH'});
  entry.record.permissions=[];r.bus.records.delete(manifest.capabilities[0]);
  await assert.rejects(r.activate(),{code:'MODULE_LAB_ACTIVATION_RUNTIME_CAPABILITY_MISSING'});
  assert.equal(r.calls.length,0);
});
test('activation refuses signer revocation and runtime handler replacement during evidence reread',async t=>{
  const r=await activationFixture(t);r.put();
  const original=r.store.get;let reads=0;
  r.store.get=async k=>{const output=await original(k);if(++reads===2)r.put({expires_at:Date.now()+20_000});return reads===2?original(k):output;};
  await assert.rejects(r.activate(),{code:'MODULE_LAB_ACTIVATION_AUTHORIZATION_CHANGED'});
  r.put();reads=0;
  r.store.get=async k=>{if(++reads===2)r.bus.records.get(manifest.capabilities[0]).execute=async()=>({});return original(k);};
  await assert.rejects(r.activate(),{code:'MODULE_LAB_ACTIVATION_RUNTIME_CONTRACT_CHANGED'});
  assert.equal((await restoreD1SkillRegistry(r.ownerDb)).list({activeOnly:true}).length,0);
});
test('owner STOP wins at SQL activation commit; concurrent valid activation produces exactly one verified version',async t=>{
  const r=await activationFixture(t);r.put();
  const base=r.ownerDb;
  const wrapped={prepare(q){
    const statement=base.prepare(q);
    if(!q.startsWith('UPDATE mel_skill_registry_snapshots'))return statement;
    return {bind(...args){statement.bind(...args);
      return {run:async()=>{await base.prepare("UPDATE dev_bridge_state SET status='PAUSED' WHERE bridge_id=?")
        .bind('mel-autonomy-control').run();return statement.run();}};}};
  }};
  await assert.rejects(r.activate({env:{...r.env,DB:wrapped}}),/SKILL_REGISTRY_STORE_CONFLICT_RESTORE_REQUIRED/);
  assert.equal((await restoreD1SkillRegistry(base)).list({activeOnly:true}).length,0);
  await base.prepare("UPDATE dev_bridge_state SET status='RUNNING' WHERE bridge_id=?").bind('mel-autonomy-control').run();
  const results=await Promise.allSettled([r.activate(),r.activate()]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(results.filter(x=>x.status==='rejected').length,1);
  const registry=await restoreD1SkillRegistry(base);
  assert.equal(registry.history(manifest.skill_id).length,2);
  assert.equal(registry.list({activeOnly:true}).length,1);
});
test('candidate tampering after registration cannot be accepted by a newly signed scope',async t=>{
  const r=await activationFixture(t);r.put();
  const registry=await restoreD1SkillRegistry(r.ownerDb),snapshot=registry.exportSnapshot();
  const edited=structuredClone(snapshot);
  edited.entries.find(e=>e.skill_id===manifest.skill_id).capabilities=['module.example.injected'];
  await registry.store.save(edited);
  await assert.rejects(r.inspect(),{code:'MODULE_LAB_ACTIVATION_CANDIDATE_MISMATCH'});
  await assert.rejects(r.activate(),{code:'MODULE_LAB_ACTIVATION_CANDIDATE_MISMATCH'});
  assert.equal((await restoreD1SkillRegistry(r.ownerDb)).list({activeOnly:true}).length,0);
});
test('activation expiration at database time and lost commit acknowledgement are fail-closed',async t=>{
  const r=await activationFixture(t);r.put();
  const base=r.ownerDb;
  const expiredAt=r.rows()[0].expires_at+1;
  const expired={prepare(q){return base.prepare(q.startsWith('UPDATE mel_skill_registry_snapshots')?
    q.replace("CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)",String(expiredAt)):q);}};
  await assert.rejects(r.activate({env:{...r.env,DB:expired}}),/SKILL_REGISTRY_STORE_CONFLICT_RESTORE_REQUIRED/);
  assert.equal((await restoreD1SkillRegistry(base)).list({activeOnly:true}).length,0);
  let writes=0;
  const lost={prepare(q){const statement=base.prepare(q);
    if(!q.startsWith('UPDATE mel_skill_registry_snapshots'))return statement;
    return {bind(...args){statement.bind(...args);
      return {run:async()=>{writes++;await statement.run();throw Error('lost acknowledgement');}};}};
  }};
  await assert.rejects(r.activate({env:{...r.env,DB:lost}}),/SKILL_REGISTRY_STORE_WRITE_UNCONFIRMED_DO_NOT_RETRY/);
  assert.equal(writes,1);
  await assert.rejects(r.activate(),{code:'MODULE_LAB_ACTIVATION_REPLAY_OR_VERSION_CONFLICT'});
  assert.equal((await restoreD1SkillRegistry(base)).list({activeOnly:true}).length,1);
  assert.equal(r.calls.length,0);
});
test('candidate proof withdrawn while reading candidate is rejected instead of certifying stale evidence',async t=>{
  const f=fixture(t),before=f.snapshot(),record='module-lab/qualification/v1/'+id+'.json';
  const reader={...f.reader,read:async p=>{
    const file=await f.reader.read(p);
    f.storeMap.delete(record);
    return file;
  }};
  await assert.rejects(f.verify({reader}),{code:'MODULE_LAB_QUALIFICATION_RECORD_INVALID'});
  assert.equal(f.snapshot(),before);
});
test('candidate proof replaced while reading candidate is rejected even with a valid new signature',async t=>{
  const f=fixture(t),before=f.snapshot();
  const reader={...f.reader,read:async p=>{
    const file=await f.reader.read(p);
    f.put(f.qualificationKey,{expires_at:f.proof.expires_at+1000});
    return file;
  }};
  await assert.rejects(f.verify({reader}),{code:'MODULE_LAB_QUALIFICATION_EVIDENCE_CHANGED'});
  assert.equal(f.snapshot(),before);
});
test('candidate qualification refuses zero-length stream chunks even before otherwise valid proof bytes',async t=>{
  const f=fixture(t),before=f.snapshot(),record='module-lab/qualification/v1/'+id+'.json';
  const store=f.env.MODULE_LAB_QUALIFICATION_STORE;
  const get=store.get;
  store.get=async k=>{
    if(k!==record)return get(k);
    const bytes=new TextEncoder().encode(f.storeMap.get(k));
    return {size:bytes.length,body:new ReadableStream({start(c){c.enqueue(new Uint8Array(0));c.enqueue(bytes);c.close();}})};
  };
  await assert.rejects(f.verify(),{code:'MODULE_LAB_QUALIFICATION_RECORD_INVALID'});
  assert.equal(f.snapshot(),before);
});
test('candidate qualification refuses a trust key rotation during candidate reading',async t=>{
  const f=fixture(t),before=f.snapshot(),replacement=keypair();
  const reader={...f.reader,read:async p=>{
    const file=await f.reader.read(p);
    f.env.MODULE_LAB_QUALIFICATION_PUBLIC_KEY_SPKI=replacement.spki;
    return file;
  }};
  await assert.rejects(f.verify({reader}),{code:'MODULE_LAB_QUALIFICATION_EVIDENCE_CHANGED'});
  assert.equal(f.snapshot(),before);
});

test('release rejects revoked or rotated trust during remote evidence reads before returning authority',async t=>{
  for(const field of ['MODULE_LAB_RELEASE_PUBLIC_KEY_SPKI','MODULE_LAB_RELEASE_STORE',
    'MODULE_LAB_RELEASE_REPOSITORY','MODULE_LAB_RELEASE_GITHUB_TOKEN']){
    const r=await releaseFixture(t),before=r.f.snapshot();
    const existing=r.env[field],replacement={
      MODULE_LAB_RELEASE_PUBLIC_KEY_SPKI:keypair().spki,
      MODULE_LAB_RELEASE_STORE:{get:(...args)=>existing.get(...args)},
      MODULE_LAB_RELEASE_REPOSITORY:'other/repo',
      MODULE_LAB_RELEASE_GITHUB_TOKEN:'replacement-read-token'
    }[field];
    try{
      await assert.rejects(r.verify({fetchImpl:async(url,init)=>{
        const response=await r.fetchImpl(url,init);
        if(url.includes('/jobs?'))r.env[field]=replacement;
        return response;
      }}),{code:'MODULE_LAB_RELEASE_EVIDENCE_CHANGED'},field);
      assert.equal(r.f.snapshot(),before);
    }finally{r.env[field]=existing;}
  }
});
test('release does not use a replacement credential between the two independent GitHub reads',async t=>{
  const r=await releaseFixture(t);
  let calls=0;
  await assert.rejects(r.verify({fetchImpl:async(url,init)=>{
    ++calls;
    const response=await r.fetchImpl(url,init);
    r.env.MODULE_LAB_RELEASE_GITHUB_TOKEN='revoked-during-run';
    return response;
  }}),{code:'MODULE_LAB_RELEASE_EVIDENCE_CHANGED'});
  assert.equal(calls,1);
});

for(const [field,changed] of [
  ['MODULE_LAB_RELEASE_PUBLIC_KEY_SPKI',()=>keypair().spki],
  ['MODULE_LAB_QUALIFICATION_PUBLIC_KEY_SPKI',()=>keypair().spki],
  ['MODULE_LAB_AUTHORIZATION_PUBLIC_KEY_SPKI',()=>keypair().spki],
  ['MELITURGOS_USER',()=> 'other-owner'],
  ['MODULE_LAB_RELEASE_STORE',()=>({get:async()=>null})],
  ['MODULE_LAB_RELEASE_GITHUB_TOKEN',()=> 'revoked-token'],
])test('activation refuses upstream context change during final evidence reread: '+field,async t=>{
  const r=await activationFixture(t);r.put();
  const original=r.store.get;let reads=0;
  r.store.get=async k=>{const output=await original(k);if(++reads===2)r.env[field]=changed();return output};
  await assert.rejects(r.activate(),{code:'MODULE_LAB_ACTIVATION_PROOF_STALE'});
  assert.equal((await restoreD1SkillRegistry(r.ownerDb)).list({activeOnly:true}).length,0);
  assert.equal(r.calls.length,0);
});

function revokeGenerationFixture(f){
  const row=f.sql.prepare('SELECT proof_sha256 FROM module_lab_generation_claims WHERE grant_id=?').get(id);
  f.sql.prepare('INSERT INTO module_lab_generation_revocations VALUES(?,?,?)').run(id,row.proof_sha256,Date.now());
}
test('revocation veto: generated candidate with durable veto is never qualified',async t=>{
  const f=fixture(t),before=f.snapshot();revokeGenerationFixture(f);
  await assert.rejects(f.verify(),{code:'MODULE_LAB_QUALIFICATION_GENERATION_RECEIPT_REQUIRED'});
  assert.equal(f.snapshot(),before);
});
test('revocation veto: veto during candidate read invalidates pending qualification',async t=>{
  const f=fixture(t);let revoked=false;
  const reader={...f.reader,read:async p=>{const result=await f.reader.read(p);
    if(!revoked){revoked=true;revokeGenerationFixture(f);}return result;}};
  await assert.rejects(f.verify({reader}),{code:'MODULE_LAB_QUALIFICATION_GENERATION_RECEIPT_CHANGED'});
});
test('revocation veto: veto at inert registry CAS defeats insertion after valid release verification',async t=>{
  const r=await registryFixture(t),base=r.env.MODULE_LAB_ADMISSION_DB;
  const db={prepare(q){
    const statement=base.prepare(q);
    if(!q.startsWith('INSERT INTO module_lab_registry_receipts'))return statement;
    return {bind(...args){const bound=statement.bind(...args);
      return {run:async()=>{revokeGenerationFixture(r.f);return bound.run();}};}};
  }};
  await assert.rejects(r.register({env:{...r.env,MODULE_LAB_ADMISSION_DB:db}}),{code:'MODULE_LAB_REGISTRY_ALREADY_REGISTERED_OR_CONTROL_OR_RECEIPT_BLOCKED'});
  assert.equal(r.rows().length,0);
});
test('revocation veto: veto at final isolated receipt read refuses production candidate write',async t=>{
  const r=await productionFixture(t),base=r.env.MODULE_LAB_ADMISSION_DB;
  let reads=0;
  const db={prepare(q){
    const statement=base.prepare(q);
    if(!q.startsWith('SELECT r.* FROM module_lab_registry_receipts'))return statement;
    return {bind(...args){const bound=statement.bind(...args);
      return {first:async()=>{if(++reads===2)revokeGenerationFixture(r.f);return bound.first();}};}};
  }};
  await assert.rejects(r.registerProduction({env:{...r.env,MODULE_LAB_ADMISSION_DB:db}}),{code:'MODULE_LAB_PRODUCTION_REGISTRY_INERT_RECEIPT_REQUIRED'});
  assert.equal(reads,2);assert.equal((await restoreD1SkillRegistry(r.ownerDb)).list().length,0);
});
test('revocation veto: signed activation cannot use vetoed inert receipt after authorization read',async t=>{
  const r=await activationFixture(t);r.put();const original=r.store.get;let revoked=false;
  r.store.get=async k=>{const output=await original(k);if(!revoked){revoked=true;revokeGenerationFixture(r.f);}return output;};
  await assert.rejects(r.activate(),{code:'MODULE_LAB_PRODUCTION_REGISTRY_INERT_RECEIPT_REQUIRED'});
  assert.equal((await restoreD1SkillRegistry(r.ownerDb)).list({activeOnly:true}).length,0);
  assert.equal(r.calls.length,0);
});

test('every candidate module and original test read must cite the exact pinned commit',async t=>{
  const f=fixture(t),base=f.reader.read,snapshot=f.snapshot();
  for(const target of [path,testPath]){
    for(const source_ref of [undefined,null,'',source]){
      f.reader.read=async p=>{
        const file=await base(p);
        if(p!==target)return file;
        if(source_ref===undefined){delete file.source_ref;return file;}
        return {...file,source_ref};
      };
      await assert.rejects(f.verify(),{code:'MODULE_LAB_QUALIFICATION_CANDIDATE_BLOB_INVALID'},JSON.stringify({target,source_ref}));
      assert.equal(f.snapshot(),snapshot);
    }
  }
  f.reader.read=base;
  assert.equal((await f.verify()).candidate_sha,sha);
});

test('qualification expiry during the last asynchronous proof digest is denied before any receipt',async t=>{
  const f=fixture(t),snapshot=f.snapshot(),envelope=f.storeMap.get('module-lab/qualification/v1/'+id+'.json');
  const digest=crypto.subtle.digest.bind(crypto.subtle);
  let clock=Date.now(),seen=0;
  t.mock.method(Date,'now',()=>clock);
  t.mock.method(crypto.subtle,'digest',async (algorithm,data)=>{
    if(Buffer.from(data).toString('utf8')===envelope){
      seen++;
      clock=f.proof.expires_at;
    }
    return digest(algorithm,data);
  });
  await assert.rejects(f.verify(),{code:'MODULE_LAB_QUALIFICATION_TIME_INVALID'});
  assert.equal(seen,1);
  assert.equal(f.snapshot(),snapshot);
});
