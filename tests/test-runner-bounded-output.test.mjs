// [GPT6] Contract: the serial TAP runner must not accumulate unbounded stdout/stderr.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {availableParallelism} from 'node:os';

test('[GPT6] runner bounds retained TAP text and preserves streaming output', () => {
  const source=fs.readFileSync('scripts/run-tests.mjs','utf8');
  assert.match(source,/const TAP_TAIL_LIMIT = 64 \* 1024/);
  assert.equal((source.match(/out = \(out \+ chunk\)\.slice\(-TAP_TAIL_LIMIT\)/g)||[]).length,2);
  assert.doesNotMatch(source,/out \+= chunk/);
  assert.match(source,/process\.stdout\.write\(b\)/);
  assert.match(source,/process\.stderr\.write\(b\)/);
  assert.match(source,/completeTapSummary/);
});

test('[GPT6] deadline termination never counts as passing TAP cleanup', () => {
 const source=fs.readFileSync('scripts/run-tests.mjs','utf8');
 assert.match(source,/let deadlineExceeded = false/);
 assert.match(source,/deadlineExceeded = true/);
 assert.match(source,/!deadlineExceeded && summaryCleanupTriggered && completeTapSummary/);
 assert.match(source,/timed_out: deadlineExceeded/);
});

test('[GPT6] deadline failure overrides a child exit code zero',()=>{
 const source=fs.readFileSync('scripts/run-tests.mjs','utf8');
 assert.match(source,/deadlineExceeded \? 1 : \(closed\.code \?\? 1\)/);
});

test('[GPT6] externally signalled passing TAP child is not silently accepted',()=>{
 const source=fs.readFileSync('scripts/run-tests.mjs','utf8');
 assert.match(source,/let summaryCleanupTriggered = false/);
 assert.match(source,/summaryCleanupTriggered = true/);
 assert.match(source,/!deadlineExceeded && summaryCleanupTriggered && completeTapSummary/);
});

test('failed files and their not-ok subtests are repeated at the end for tail-only readers', () => {
  const source=fs.readFileSync('scripts/run-tests.mjs','utf8');
  assert.match(source,/Failed test files:/);
  assert.match(source,/not ok \\d\+/);
  const bridge=fs.readFileSync('.github/workflows/gen2-42-apply-ready-bridge.yml','utf8');
  assert.match(bridge,/\^\\s\+not ok \[0-9\]\+ - /);
});


test('full runner emits bounded real file timings without changing failure status or recap',t=>{
 const cwd=mkdtempSync(join(tmpdir(),'ci-file-timings-'));
 t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 mkdirSync(join(cwd,'tests'));
 const runner=join(cwd,'runner.mjs');
 writeFileSync(runner,fs.readFileSync('scripts/run-tests.mjs','utf8'));
 writeFileSync(join(cwd,'test-file-deadline.mjs'),fs.readFileSync('scripts/test-file-deadline.mjs','utf8'));
 writeFileSync(join(cwd,'tests/a.test.mjs'),"import test from 'node:test'; test('pass',()=>{});\n");
 writeFileSync(join(cwd,'tests/b.test.mjs'),"import test from 'node:test'; test('fail',()=>{throw Error('fixture failure')});\n");
 // Explicitly reproduce the outer node:test private IPC environment.
 const run=spawnSync(process.execPath,[runner],{cwd,encoding:'utf8',env:{...process.env,NODE_TEST_CONTEXT:'child-v8'},timeout:15000,maxBuffer:2*1024*1024});
 assert.ifError(run.error);
 assert.equal(run.status,1,run.stdout+run.stderr);
 const rows=run.stdout.split('\n').filter(l=>l.startsWith('CI_TEST_FILE_TIMING ')).map(l=>JSON.parse(l.slice('CI_TEST_FILE_TIMING '.length)));
 assert.deepEqual(rows.map(r=>[r.file,r.status]),[['tests/a.test.mjs','passed'],['tests/b.test.mjs','failed']],run.stdout.slice(-3000));
 assert.ok(rows.every(r=>Number.isSafeInteger(r.duration_ms)&&r.duration_ms>=0&&r.timed_out===false));
 const summary=JSON.parse(run.stdout.split('\n').find(l=>l.startsWith('CI_TEST_TIMING_SUMMARY ')).slice('CI_TEST_TIMING_SUMMARY '.length));
 assert.equal(summary.files,2);assert.equal(summary.passed,1);assert.equal(summary.failed,1);
 assert.equal(summary.measured_file_ms,rows.reduce((n,r)=>n+r.duration_ms,0));
 assert.ok(summary.slowest.length<=20&&summary.slowest.every((row,i,a)=>i===0||a[i-1].duration_ms>=row.duration_ms));
 assert.match(run.stdout,/Failed test files:/);
 assert.ok(run.stdout.trimEnd().endsWith('1 passed, 1 failed'));
});

test('reviewed opt-in pair preserves complete ordered TAP, failures and exact-once inventory',t=>{
 if(process.platform!=='linux'||availableParallelism()<2)return;
 const cwd=mkdtempSync(join(tmpdir(),'ci-parallel-pair-'));
 t.after(()=>rmSync(cwd,{recursive:true,force:true}));
 mkdirSync(join(cwd,'tests'));
 const sources=[
  "import test from 'node:test'; test('first fixture',async()=>{await new Promise(r=>setTimeout(r,150));});\n",
  "import test from 'node:test'; test('second fixture',()=>{throw Error('parallel fixture failure')});\n"
 ];
 const names=['tests/a.test.mjs','tests/b.test.mjs'];
 const blob=source=>{const bytes=Buffer.from(source);return createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');};
 const pair=names.map((name,i)=>[name,blob(sources[i])]);
 const runner=join(cwd,'runner.mjs');
 let source=fs.readFileSync('scripts/run-tests.mjs','utf8');
 source=source.replace(/const reviewedParallelPairs = \[[\s\S]*?\n\];/,'const reviewedParallelPairs = '+JSON.stringify([pair])+';');
 assert.ok(source.includes(JSON.stringify([pair])));
 writeFileSync(runner,source);
 writeFileSync(join(cwd,'test-file-deadline.mjs'),fs.readFileSync('scripts/test-file-deadline.mjs','utf8'));
 names.forEach((name,i)=>writeFileSync(join(cwd,name),sources[i]));
 const run=patch=>spawnSync(process.execPath,[runner],{cwd,encoding:'utf8',env:{...process.env,GITHUB_ACTIONS:'true',RUNNER_OS:'Linux',MEL_CI_TEST_PARALLEL:'2',NODE_TEST_CONTEXT:'child-v8',...patch},timeout:15000,maxBuffer:2*1024*1024});
 function verify(result,parallel){
  assert.ifError(result.error);assert.equal(result.status,1,result.stdout+result.stderr);
  assert.equal(result.stdout.includes('CI_TEST_PARALLEL_COHORT '),parallel,result.stdout);
  const rows=result.stdout.split('\n').filter(l=>l.startsWith('CI_TEST_FILE_TIMING ')).map(l=>JSON.parse(l.slice('CI_TEST_FILE_TIMING '.length)));
  assert.deepEqual(rows.map(x=>[x.file,x.status]),[[names[0],'passed'],[names[1],'failed']]);
  assert.match(result.stdout,/ok 1 - first fixture/);assert.match(result.stdout,/not ok 1 - second fixture/);
  assert.match(result.stdout,/parallel fixture failure/);assert.match(result.stdout,/Failed test files:/);
  const summary=JSON.parse(result.stdout.split('\n').find(l=>l.startsWith('CI_TEST_TIMING_SUMMARY ')).slice('CI_TEST_TIMING_SUMMARY '.length));
  assert.equal(summary.files,2);assert.equal(summary.parallel_files,parallel?2:0);assert.equal(summary.failed,1);
 }
 verify(run({}),true);
 verify(run({MEL_CI_TEST_PARALLEL:'0'}),false);
 verify(run({GITHUB_ACTIONS:'false'}),false);
 // If either source changes, the entire pair returns to the serial path.
 writeFileSync(join(cwd,names[0]),sources[0]+'// changed source');
 verify(run({}),false);
});
