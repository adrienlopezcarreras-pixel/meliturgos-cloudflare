import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { LocalDevBridge } from '../../src/dev/dev-bridge.js';
import { parseSearchPaths } from '../../src/dev/search-paths.js';
import { runStructuredBridgeJob } from '../../src/dev/bridge-job-runner.js';
const root = name => `/tmp/${name}-${crypto.randomUUID()}`;

test('search paths remain separate and code.read accepts one path', async()=>{const paths=parseSearchPaths('./src/conversations/conversation.js:1:x\n./src/pages/mvp-interface.js:2:y');assert.deepEqual(paths,['src/conversations/conversation.js','src/pages/mvp-interface.js']);assert.ok(!paths.some(p=>p.includes(',')));const b=new LocalDevBridge({repoRoot:process.cwd(),candidateRoot:root('mel-path-test')});await assert.rejects(()=>b.readFile(paths),e=>e.code==='SINGLE_PATH_REQUIRED');});
test('LocalDevBridge enforces repository and command boundaries', async()=>{const b=new LocalDevBridge({repoRoot:process.cwd(),candidateRoot:root('mel-dev-test-candidates')});assert.ok((await b.readFile('package.json')).includes('mel:dev-bridge'));await assert.rejects(()=>b.readFile('../package.json'),e=>e.code==='OUTSIDE_REPO_DENIED');await assert.rejects(()=>b.readFile('.env'),e=>e.code==='PATH_DENIED');await assert.rejects(()=>b.exec(['sh','-c','echo unsafe']),/./);await assert.rejects(()=>b.runTests('arbitrary'),e=>e.code==='COMMAND_NOT_ALLOWED');const c=await b.createCandidate('fixture-test');await b.writeFileCandidate('fixture-test','fixture.txt','candidate');c.status='APPROVED';await b.persistCandidate(c);const commit=await b.commitCandidate('fixture-test',['fixture.txt'],'safe fixture change');assert.equal(commit.status,'COMMITTED');assert.equal((await b.rollbackCandidate('fixture-test')).status,'ROLLED_BACK');});
test('LocalDevBridge code.diff exposes actual candidate changes while diffCheck remains a validation gate', async()=>{const b=new LocalDevBridge({repoRoot:process.cwd(),candidateRoot:root('mel-real-diff-candidates')});await b.createCandidate('diff-fixture');const original=await b.readFile('package.json','diff-fixture');const changed=original.replace('"private": true','"private": false');assert.notEqual(changed,original);await b.writeFileCandidate('diff-fixture','package.json',changed);const diff=await b.diff('diff-fixture');assert.equal(diff.exit_code,0);assert.match(diff.stdout,/private/);assert.match(diff.stdout,/false/);const check=await b.diffCheck('diff-fixture');assert.equal(check.exit_code,0);const report=await b.report('diff-fixture');assert.match(report.diff.stdout,/package\.json/);assert.equal(report.diff_check.exit_code,0);await b.rollbackCandidate('diff-fixture');});
test('LocalDevBridge recovers an isolated candidate after process restart without recreating it', async()=>{const candidateRoot=root('mel-restart-candidates');const first=new LocalDevBridge({repoRoot:process.cwd(),candidateRoot});await first.createCandidate('restart-fixture');const original=await first.readFile('package.json','restart-fixture');const changed=original.replace('"private": true','"private": false');await first.writeFileCandidate('restart-fixture','package.json',changed);const second=new LocalDevBridge({repoRoot:process.cwd(),candidateRoot});const recovered=await second.readFile('package.json','restart-fixture');assert.equal(recovered,changed);const report=await second.report('restart-fixture');assert.equal(report.recovered,true);assert.match(report.diff.stdout,/private/);assert.equal((await second.rollbackCandidate('restart-fixture')).status,'ROLLED_BACK');await assert.rejects(()=>second.readFile('package.json','restart-fixture'),e=>e.code==='CANDIDATE_NOT_FOUND');});
test('repair path survives bridge restart, reuses the failed candidate and retests to green', async t=>{
// CODEX: use a real disposable candidate repository, independent of the PR branch.
const repoRoot=await mkdtemp(path.join(tmpdir(),'mel-repair-source-'));
t.after(()=>rm(repoRoot,{recursive:true,force:true}));
await mkdir(path.join(repoRoot,'tests/gen2'),{recursive:true});
await writeFile(path.join(repoRoot,'package.json'),JSON.stringify({type:'module',scripts:{'test:smoke':'node --test tests/gen2/contracts.test.mjs'}}));
await writeFile(path.join(repoRoot,'tests/gen2/contracts.test.mjs'),"import test from 'node:test'; test('restored fixture passes',()=>{});\n");
for(const args of [['init','-q','-b','candidate/bridge-repair-fixture'],['config','user.email','fixture@localhost'],['config','user.name','CODEX fixture'],['add','.'],['commit','-qm','isolated fixture']]) execFileSync('git',args,{cwd:repoRoot});
const candidateRoot=root('mel-repair-restart-candidates');const jobId='repair-restart-fixture';const target='tests/gen2/contracts.test.mjs';const first=new LocalDevBridge({repoRoot,candidateRoot});const approvedBase={status:'READY',candidate_branch:await first.currentBranch(),candidate_sha:await first.currentHead()};assert.match(approvedBase.candidate_branch,/^candidate\//);const originalTarget=await first.readFile(target);const failed=await runStructuredBridgeJob({bridge:first,job:{id:jobId,patch_json:{source:'MentorEngine',mode:'implement'},result_json:{bridge_preparation:approvedBase},files_json:[{path:target,content:"import test from 'node:test'; test('bridge intentional failure',()=>{ throw new Error('BRIDGE_INTENTIONAL_FAILURE'); });\n"}],tests_json:[{name:'forced-failure',command:'test:forced-failure'}]}});assert.equal(failed.status,'READY_FOR_REVIEW');assert.equal(failed.needs_repair,true);assert.equal(failed.result_json.bridge_pass,'implement');assert.equal(failed.result_json.candidate_reused,false);assert.equal(failed.tests_json[0].passed,false);const second=new LocalDevBridge({repoRoot,candidateRoot});const repaired=await runStructuredBridgeJob({bridge:second,job:{id:jobId,patch_json:{source:'MentorEngine',mode:'repair'},result_json:{bridge_preparation:approvedBase},files_json:[{path:target,content:originalTarget}],tests_json:[{name:'smoke',command:'test:smoke'}]}});const repairEvidence=JSON.stringify(repaired.result_json?.failed_tests||repaired.tests_json||[]);assert.equal(repaired.status,'READY_FOR_REVIEW');assert.equal(repaired.needs_repair,false,repairEvidence);assert.equal(repaired.result_json.bridge_pass,'repair');assert.equal(repaired.result_json.candidate_reused,true);assert.ok(repaired.tests_json.every(row=>row.passed),JSON.stringify(repaired.tests_json));const report=await second.report(jobId);assert.equal(report.recovered,true);assert.equal((await second.rollbackCandidate(jobId)).status,'ROLLED_BACK');});


test('LocalDevBridge code.diff includes newly created untracked candidate files', async()=>{
  const b=new LocalDevBridge({repoRoot:process.cwd(),candidateRoot:root('mel-new-file-diff-candidates')});
  await b.createCandidate('new-file-diff-fixture');
  const target='src/capabilities/__bridge_new_file_fixture__.js';
  await b.writeFileCandidate('new-file-diff-fixture',target,'export const createdByBridge = true;\n');
  const diff=await b.diff('new-file-diff-fixture');
  assert.equal(diff.exit_code,0);
  assert.match(diff.stdout,/new file mode 100644/);
  assert.match(diff.stdout,/__bridge_new_file_fixture__\.js/);
  assert.match(diff.stdout,/createdByBridge = true/);
  const report=await b.report('new-file-diff-fixture');
  assert.match(report.diff.stdout,/__bridge_new_file_fixture__\.js/);
  await b.rollbackCandidate('new-file-diff-fixture');
});


test('LocalDevBridge stages the exact approved commit instead of dirty index or worktree', async t=>{
  const repoRoot=await mkdtemp(path.join(tmpdir(),'via-exact-bridge-'));
  t.after(()=>rm(repoRoot,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',args,{cwd:repoRoot,encoding:'utf8'}).trim();
  git('init','-qb','candidate/exact-fixture');git('config','user.email','fixture@localhost');git('config','user.name','fixture');
  await writeFile(path.join(repoRoot,'value.txt'),'approved\n');
  git('add','.');git('commit','-qm','approved');
  const sha=git('rev-parse','HEAD');
  await writeFile(path.join(repoRoot,'value.txt'),'index');git('add','value.txt');
  await writeFile(path.join(repoRoot,'value.txt'),'worktree');
  const bridge=new LocalDevBridge({repoRoot});
  const candidate=await bridge.createCandidate('exact-fixture',{expectedBranch:'candidate/exact-fixture',expectedSha:sha});
  assert.equal(candidate.baseSha,sha);
  assert.equal(await bridge.readFile('value.txt','exact-fixture'),'approved\n');
  assert.equal(await bridge.readFile('value.txt'),'worktree');
  assert.equal(git('show',':value.txt'),'index');
});


test('LocalDevBridge stages the exact approved commit baseline including ignored files and raw Git bytes', async t=>{
  const repoRoot=await mkdtemp(path.join(tmpdir(),'via-baseline-'));
  t.after(()=>rm(repoRoot,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',args,{cwd:repoRoot,encoding:'utf8'}).trim();
  git('init','-qb','candidate/baseline-fixture');git('config','user.email','fixture@localhost');git('config','user.name','fixture');
  await mkdir(path.join(repoRoot,'d1'));
  await writeFile(path.join(repoRoot,'.gitignore'),'d1/\n');
  await writeFile(path.join(repoRoot,'.gitattributes'),'*.txt text eol=lf\n');
  await writeFile(path.join(repoRoot,'d1','sp ace.txt'),'a\r\nb\r\n');
  await writeFile(path.join(repoRoot,'run.sh'),'run\n');
  await writeFile(path.join(repoRoot,'.env'),'excluded');
  git('add','.gitignore','.gitattributes','run.sh','.env');
  const oid=git('hash-object','-w','--no-filters','d1/sp ace.txt');
  git('update-index','--add','--cacheinfo','100644,'+oid+',d1/sp ace.txt');
  git('update-index','--chmod=+x','run.sh');
  git('commit','-qm','approved');
  const sha=git('rev-parse','HEAD');
  const bridge=new LocalDevBridge({repoRoot});
  const candidate=await bridge.createCandidate('baseline-fixture',{expectedBranch:'candidate/baseline-fixture',expectedSha:sha});
  const cg=(...args)=>execFileSync('git',args,{cwd:candidate.dir,encoding:'utf8'}).trim();
  const expected=git('ls-tree','-r','HEAD').split('\n').filter(row=>!row.endsWith('\t.env'));
  assert.deepEqual(cg('ls-tree','-r','HEAD').split('\n'),expected);
  assert.deepEqual(execFileSync('git',['show','HEAD:d1/sp ace.txt'],{cwd:candidate.dir}),Buffer.from('a\r\nb\r\n'));
  assert.equal(await bridge.readFile('d1/sp ace.txt','baseline-fixture'),'a\r\nb\r\n');
});

test('disposable Code project: real failed test, restart, real repaired file and green test',async t=>{
 const repoRoot=await mkdtemp(path.join(tmpdir(),'mel-code-project-'));
 const candidateRoot=await mkdtemp(path.join(tmpdir(),'mel-code-candidate-'));
 t.after(async()=>{ await rm(repoRoot,{recursive:true,force:true}); await rm(candidateRoot,{recursive:true,force:true}); });
 await mkdir(path.join(repoRoot,'src'),{recursive:true});
 await mkdir(path.join(repoRoot,'tests'),{recursive:true});
 const target='src/add.js';
 const original='export const add=(a,b)=>a-b;\n';
 await writeFile(path.join(repoRoot,target),original);
 await writeFile(path.join(repoRoot,'package.json'),JSON.stringify({type:'module',scripts:{'test:smoke':'node --test tests/add.test.mjs'}}));
 await writeFile(path.join(repoRoot,'tests/add.test.mjs'),"import test from 'node:test'; import assert from 'node:assert/strict'; import {add} from '../src/add.js'; test('REAL_FIXTURE_SUM',()=>assert.equal(add(2,3),5));\n");
 const git=(...args)=>execFileSync('git',args,{cwd:repoRoot,encoding:'utf8'}).trim();
 git('init','-qb','candidate/code-fixture');git('config','user.email','fixture@localhost');git('config','user.name','fixture');git('add','.');git('commit','-qm','disposable fixture');
 const sha=git('rev-parse','HEAD');
 const base={status:'READY',candidate_branch:'candidate/code-fixture',candidate_sha:sha};
 const job={id:'code-project',result_json:{bridge_preparation:base},tests_json:[{command:'test:smoke'}]};
 const bridge=new LocalDevBridge({repoRoot,candidateRoot});
 const red=await runStructuredBridgeJob({bridge,job:{...job,files_json:[{path:target,content:'export const add=(a,b)=>a*b;\n'}]}});
 assert.equal(red.needs_repair,true,JSON.stringify(red));assert.equal(red.tests_json[0].exit_code,1);assert.match(red.tests_json[0].stdout,/REAL_FIXTURE_SUM/);
 const reopened=new LocalDevBridge({repoRoot,candidateRoot});
 assert.equal(await reopened.readFile(target,job.id),'export const add=(a,b)=>a*b;\n');
 const green=await runStructuredBridgeJob({bridge:reopened,job:{...job,patch_json:{mode:'repair'},files_json:[{path:target,content:'export const add=(a,b)=>a+b;\n'}]}});
 assert.equal(green.result_json.candidate_reused,true);assert.equal(green.needs_repair,false);assert.equal(green.tests_json[0].exit_code,0);assert.match(green.tests_json[0].stdout,/REAL_FIXTURE_SUM/);
 assert.equal(await reopened.readFile(target,job.id),'export const add=(a,b)=>a+b;\n');assert.match(green.diff_summary,/a\+b/);
 assert.equal(await reopened.readFile(target),original);assert.equal(git('rev-parse','HEAD'),sha);
 t.diagnostic(JSON.stringify({fixture_base:sha,red_exit:red.tests_json[0].exit_code,green_exit:green.tests_json[0].exit_code,real_test:'REAL_FIXTURE_SUM',candidate_reused:true,source_unchanged:true}));
 await reopened.rollbackCandidate(job.id);
});
