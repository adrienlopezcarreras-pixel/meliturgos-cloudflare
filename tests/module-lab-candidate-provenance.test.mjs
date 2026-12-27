import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir,devNull} from 'node:os';
import {join,dirname} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {collectModuleLabCandidateProvenance} from '../scripts/module-lab-candidate-provenance.mjs';

const path='src/modules/example.js',testPath='tests/example.test.mjs',other='docs/readme.md';
const before='export const x=1;\n',after='export const x=2;\n',tests='// keep original tests\n';
const owner='fixture-owner',grantId='provenance-fixture',runId='actual-git-fixture';
const hash=v=>createHash('sha256').update(v).digest('hex');
const blob=v=>createHash('sha1').update('blob '+Buffer.byteLength(v)+'\0').update(v).digest('hex');
const sql=readFileSync(new URL('../scripts/sql/module-lab-admission-ledger.sql',import.meta.url),'utf8');

function fixture(t,{edit,postStage,parentExtra=false,expectedAfter=after}={}){
  const dir=mkdtempSync(join(tmpdir(),'mel-provenance-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',['-c','user.name=MEL Fixture','-c','user.email=fixture@example.invalid',
    '-c','commit.gpgsign=false','-c','core.hooksPath='+devNull,'-C',dir,...args],{encoding:'utf8',
    env:{PATH:process.env.PATH||'',...(process.env.SystemRoot?{SystemRoot:process.env.SystemRoot}:{}),LANG:'C',
      GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:devNull,GIT_TERMINAL_PROMPT:'0'},stdio:['ignore','pipe','pipe']}).trim();
  const write=(p,v)=>{const file=join(dir,p);mkdirSync(dirname(file),{recursive:true});writeFileSync(file,v);};
  git('init','--object-format=sha1','-q');
  write(path,before);write(testPath,tests);write(other,'unreviewed unchanged\n');
  // Exercise raw Git sorting: directory "a" sorts as "a/" after "a.c".
  write('a.c','root leaf\n');write('a/item','nested leaf\n');
  git('add','.');git('commit','-qm','base');const sourceSha=git('rev-parse','HEAD');
  if(parentExtra){write('a.c','intermediate\n');git('add','.');git('commit','-qm','unrelated parent');}
  write(path,after);edit?.({write,git,dir});git('add','-A');postStage?.({git,dir});git('commit','-qm','candidate');
  const candidateSha=git('rev-parse','HEAD');
  const plan={schema:'mel.module-lab.reviewed-plan/v1',module_id:'example',source_sha:sourceSha,
    changes:[{path,blob_sha:blob(before)}],tests:[{path:testPath,blob_sha:blob(tests)}]};
  const planBytes=Buffer.from(JSON.stringify(plan)),planSha=hash(planBytes);
  const candidateDigest=hash(JSON.stringify({schema:'mel.module-lab.unverified-candidate/v1',grant_id:grantId,
    source_sha:sourceSha,plan_sha256:planSha,files:[{path,base_blob_sha:blob(before),sha256:hash(expectedAfter)}]}));
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec(sql);
  const proofSha='c'.repeat(64),keySha='d'.repeat(64),controlSha='e'.repeat(64);
  db.prepare('INSERT INTO module_lab_admission_reservations VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(grantId,proofSha,keySha,owner,sourceSha,plan.module_id,planSha,1,controlSha,1,2,'RESERVED_PENDING_EXECUTION_GATE');
  db.prepare('INSERT INTO module_lab_generation_claims VALUES(?,?,?,?,?,?,?)')
    .run(grantId,proofSha,planSha,controlSha,1,'GENERATED_UNVERIFIED',candidateDigest);
  const ledger={prepare(q){
    assert.match(q,/^SELECT /);return {bind(...args){return {first:async()=>db.prepare(q).get(...args)};}};
  }};
  let gets=0;
  const store={get:async k=>{
    assert.equal(k,'module-lab/review-plan/v1/'+planSha+'.json');gets++;
    return {size:planBytes.length,body:new Response(planBytes).body};
  }};
  const env={DB:{},MELITURGOS_USER:owner,MODULE_LAB_ADMISSION_DB:ledger,MODULE_LAB_AUTHORIZATION_STORE:store};
  const collect=(over={})=>collectModuleLabCandidateProvenance({env,actor:owner,grantId,candidateSha,repositoryDir:dir,runId,...over});
  const snapshot=()=>JSON.stringify(db.prepare('SELECT * FROM module_lab_generation_claims').all());
  return {collect,env,store,db,dir,git,write,sourceSha,candidateSha,planSha,planBytes,candidateDigest,proofSha,snapshot,gets:()=>gets};
}
test('real commits and complete tree reconstruction produce canonical exact provenance; no write',async t=>{
  const f=fixture(t),snapshot=f.snapshot(),head=f.git('rev-parse','HEAD');
  // Dirty worktree must not be used as evidence or changed by the collector.
  f.write(path,'dirty worktree ignored\n');
  const r=await f.collect();
  assert.deepEqual(r.report,{schema:'mel.module-lab.qualification-report/v1',stage:'provenance',
    candidate_sha:f.candidateSha,plan_sha256:f.planSha,run_id:runId,status:'PASS',
    details:{parent_sha:f.sourceSha,complete_diff:true,changed_paths:[path]}});
  assert.equal(r.bytes.toString(),JSON.stringify(r.report));assert.equal(r.sha256,hash(r.bytes));
  assert.equal(f.snapshot(),snapshot);assert.equal(f.git('rev-parse','HEAD'),head);
  assert.equal(readFileSync(join(f.dir,path),'utf8'),'dirty worktree ignored\n');assert.equal(f.gets(),2);
});
for(const [label,edit] of [
  ['extra file',({write})=>write('docs/new.md','not approved')],
  ['unreviewed file',({write})=>write(other,'not approved')],
  ['deleted file',({dir})=>rmSync(join(dir,other))],
  ['modified test',({write})=>write(testPath,'// easier test')],
  ['renamed unrelated file',({dir,write})=>{rmSync(join(dir,other));write('docs/renamed.md','unreviewed unchanged\n');}]
]){
  test(label+' refused even with matching reviewed candidate digest',async t=>{
    const f=fixture(t,{edit});await assert.rejects(f.collect(),{code:'MODULE_LAB_PROVENANCE_DIFF_SCOPE_MISMATCH'});
  });
}
test('approved path mode-only change is not admitted',async t=>{
  const f=fixture(t,{postStage:({git})=>git('update-index','--chmod=+x',path)});
  await assert.rejects(f.collect(),{code:'MODULE_LAB_PROVENANCE_DIFF_SCOPE_MISMATCH'});
});
test('approved path changed to symlink is not admitted',async t=>{
  const f=fixture(t,{postStage:({git})=>git('update-index','--cacheinfo','120000,'+blob(after)+','+path)});
  await assert.rejects(f.collect(),{code:'MODULE_LAB_PROVENANCE_DIFF_SCOPE_MISMATCH'});
});
test('candidate must have exactly the admitted source as parent',async t=>{
  const f=fixture(t,{parentExtra:true});await assert.rejects(f.collect(),{code:'MODULE_LAB_PROVENANCE_PARENT_MISMATCH'});
});
test('candidate bytes cannot substitute the generation receipt',async t=>{
  const f=fixture(t,{expectedAfter:'different'});
  await assert.rejects(f.collect(),{code:'MODULE_LAB_PROVENANCE_CANDIDATE_DIGEST_MISMATCH'});
});
test('revoked or unconfirmed generation cannot produce valid report',async t=>{
  const f=fixture(t);
  f.db.prepare('INSERT INTO module_lab_generation_revocations VALUES(?,?,?)').run(grantId,f.proofSha,3);
  await assert.rejects(f.collect(),{code:'MODULE_LAB_PROVENANCE_GENERATION_RECEIPT_REQUIRED'});assert.equal(f.gets(),0);
});
test('ledger mutation between reads invalidates report',async t=>{
  const f=fixture(t);const original=f.store.get;let calls=0;
  f.store.get=async k=>{const r=await original(k);if(++calls===2)f.db.prepare('UPDATE module_lab_generation_claims SET candidate_digest=?').run('f'.repeat(64));return r;};
  await assert.rejects(f.collect(),{code:'MODULE_LAB_PROVENANCE_EVIDENCE_CHANGED'});
});
test('trust rotation or plan substitution fails closed',async t=>{
  const f=fixture(t);const original=f.store.get;
  f.store.get=async k=>{const result=await original(k);f.env.MODULE_LAB_AUTHORIZATION_STORE={get:original};return result;};
  await assert.rejects(f.collect(),{code:'MODULE_LAB_PROVENANCE_TRUST_CHANGED'});
  f.env.MODULE_LAB_AUTHORIZATION_STORE=f.store;
  f.store.get=async()=>{const bytes=Buffer.concat([f.planBytes,Buffer.from(' ')]);return {size:bytes.length,body:new Response(bytes).body};};
  await assert.rejects(f.collect(),{code:'MODULE_LAB_PROVENANCE_PLAN_INVALID'});
});
test('abort at entry does not read store or Git',async t=>{
  const f=fixture(t),controller=new AbortController();controller.abort();
  await assert.rejects(f.collect({signal:controller.signal}),{name:'AbortError'});assert.equal(f.gets(),0);
});
test('actual provenance bytes accepted by existing qualification verifier under independent signature (other stages fixtures)',async t=>{
  const {generateKeyPairSync,sign}=await import('node:crypto');
  const {verifyModuleLabCandidateEvidence,candidateQualificationSigningBytes}=await import('../src/modules/module-lab-candidate-evidence.js');
  const f=fixture(t),repository='fixture/repo',branch='candidate/example';
  const key=()=>{
    const k=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
    const der=k.publicKey.export({format:'der',type:'spki'});
    return {privateKey:k.privateKey,spki:der.toString('base64'),sha:hash(der)};
  };
  const admissionKey=key(),qualificationKey=key();
  const admission=Buffer.from(JSON.stringify({grant:{grant_id:grantId,key_sha256:admissionKey.sha,owner,
    module_id:'example',source_sha:f.sourceSha,test_plan_sha256:f.planSha,repository},signature:'historical-fixture'}));
  const proofSha=hash(admission);
  f.db.prepare('UPDATE module_lab_admission_reservations SET proof_sha256=?,key_sha256=? WHERE grant_id=?').run(proofSha,admissionKey.sha,grantId);
  f.db.prepare('UPDATE module_lab_generation_claims SET proof_sha256=? WHERE grant_id=?').run(proofSha,grantId);
  const oldStore=f.store.get;f.store.get=async k=>k==='module-lab/admission/v1/'+grantId+'.json'?
    {size:admission.length,body:new Response(admission).body}:oldStore(k);
  const real=await f.collect();const records=new Map();
  const plan=JSON.parse(f.planBytes);
  const reports=[
    ['validation',{syntax_passed:true,imports_passed:true}],
    ['tests',{test_blobs:plan.tests,tests_run:1,tests_failed:0,tests_skipped:0}],
    ['sandbox',{isolated:true,production_mutation:false,external_network:false}],
    ['security',{blocking_findings:0,secrets_exposed:false}]
  ].map(([stage,details])=>{
    const bytes=Buffer.from(JSON.stringify({schema:'mel.module-lab.qualification-report/v1',stage,candidate_sha:f.candidateSha,
      plan_sha256:f.planSha,run_id:'fixture-'+stage,status:'PASS',details}));
    const sha256=hash(bytes);records.set('module-lab/qualification-report/v1/'+sha256+'.json',bytes);return {stage,sha256};
  });
  records.set('module-lab/qualification-report/v1/'+real.sha256+'.json',real.bytes);
  reports.push({stage:'provenance',sha256:real.sha256});
  const proof={grant_id:grantId,key_sha256:qualificationKey.sha,owner,module_id:'example',repository,branch,
    source_sha:f.sourceSha,candidate_sha:f.candidateSha,candidate_digest:f.candidateDigest,plan_sha256:f.planSha,reports,
    issued_at:Date.now()-1,expires_at:Date.now()+60_000};
  const signature=sign('sha256',candidateQualificationSigningBytes(proof),{key:qualificationKey.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64');
  records.set('module-lab/qualification/v1/'+grantId+'.json',Buffer.from(JSON.stringify({proof,signature})));
  const env={...f.env,MODULE_LAB_AUTHORIZATION_PUBLIC_KEY_SPKI:admissionKey.spki,
    MODULE_LAB_QUALIFICATION_PUBLIC_KEY_SPKI:qualificationKey.spki,
    MODULE_LAB_QUALIFICATION_STORE:{get:async k=>{const bytes=records.get(k);return bytes?{size:bytes.length,body:new Response(bytes).body}:null;}}};
  const reader={pinned_sha:f.candidateSha,content_ref:f.candidateSha,repository,branch,
    approvedSnapshot:async()=>({remote_verified:true,pinned:true,sha:f.candidateSha,repository,branch}),
    read:async p=>{const sha=f.git('rev-parse',f.candidateSha+':'+p);
      const content=execFileSync('git',['--no-replace-objects','-C',f.dir,'cat-file','blob',sha],{encoding:'utf8'});
      return {path:p,sha,content,repository,branch,source_ref:f.candidateSha};}};
  const snapshot=f.snapshot();
  const result=await verifyModuleLabCandidateEvidence({env,actor:owner,grantId,reader});
  assert.equal(result.status,'CANDIDATE_EVIDENCE_VERIFIED_RELEASE_UNPROVEN');
  assert.equal(result.reports.at(-1).sha256,real.sha256);
  assert.equal(result.registry_write_allowed,false);assert.equal(result.activation_allowed,false);assert.equal(result.release_allowed,false);
  assert.equal(f.snapshot(),snapshot);
});
test('a merge with the admitted source as first parent still refuses provenance',async t=>{
  const f=fixture(t);
  const tree=f.git('rev-parse',f.candidateSha+'^{tree}');
  const merge=f.git('commit-tree',tree,'-p',f.sourceSha,'-p',f.candidateSha,'-m','synthetic merge fixture');
  await assert.rejects(f.collect({candidateSha:merge}),{code:'MODULE_LAB_PROVENANCE_PARENT_MISMATCH'});
});
