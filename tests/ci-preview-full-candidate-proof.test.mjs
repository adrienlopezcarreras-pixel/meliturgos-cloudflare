import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {findPreviewProof,WAIT_MS,POLL_MS} from '../scripts/ci/preview-full-candidate-proof.mjs';
const repo='adrienlopezcarreras-pixel/meliturgos-cloudflare',branch='candidate/mel-clean-autonomy',sha='a'.repeat(40);
const env={GITHUB_REPOSITORY:repo,GITHUB_REF:'refs/heads/'+branch,GITHUB_SHA:sha,GITHUB_EVENT_NAME:'push',GH_TOKEN:'test-only'};
const run={id:12,run_attempt:2,head_sha:sha,head_branch:branch,path:'.github/workflows/full-candidate-ci.yml',repository:{full_name:repo},head_repository:{full_name:repo},event:'push',status:'completed',conclusion:'success'};
const job={id:34,run_id:12,head_sha:sha,name:'full-suite',status:'completed',conclusion:'success',steps:['Install exact lockfile','Syntax','Full test suite','Generate SHA-bound mission test evidence','Upload mission test evidence','Runtime dependency security gate','Upload runtime supply-chain attestation'].map(name=>({name,status:'completed',conclusion:'success'}))};
async function simulate({rows=()=>[run],jobs=[job],override={},error=false}={}){
 let time=0;const calls=[];
 const result=await findPreviewProof({env:{...env,...override},now:()=>time,sleep:async ms=>{assert.ok(ms>0&&ms<=POLL_MS);time+=ms;},fetchImpl:async(url,options)=>{
  calls.push(url);assert.equal(new URL(url).hostname,'api.github.com');assert.equal(options.redirect,'error');assert.ok(options.signal);assert.equal(options.headers.Authorization,'Bearer test-only');
  if(error)throw Error('offline');
  return {ok:true,json:async()=>url.includes('/attempts/')?{jobs}:{workflow_runs:rows(time)}};
 }});
 return {result,time,calls};
}
test('preview reuses an actual original exact-SHA completed full suite and exact run attempt',async()=>{
 const x=await simulate();
 assert.deepEqual(x.result,{reuse:true,reason:'ORIGINAL_EXACT_SHA_FULL_SUITE',run_id:12,run_attempt:2,job_id:34});
 assert.equal(x.time,0);assert.ok(x.calls[1].includes('/runs/12/attempts/2/jobs'));
});
test('foreign, failed, skipped or incomplete evidence never suppresses preview tests',async()=>{
 for(const r of [{...run,head_sha:'b'.repeat(40)},{...run,head_branch:'main'},{...run,path:'.github/workflows/other.yml'},{...run,head_repository:{full_name:'foreign/repo'}},{...run,event:'pull_request'},{...run,conclusion:'failure'},{...run,run_attempt:0}]){
  assert.equal((await simulate({rows:()=>[r]})).result.reuse,false);
 }
 for(const j of [{...job,head_sha:'b'.repeat(40)},{...job,run_id:13},{...job,conclusion:'failure'},{...job,steps:job.steps.slice(0,2)},{...job,steps:job.steps.map(s=>({...s,conclusion:'skipped'}))}]){
  assert.equal((await simulate({jobs:[j]})).result.reuse,false);
 }
 const unsupported=await simulate({override:{GITHUB_REF:'refs/heads/reconcile/mel-candidate-20261014'}});
 assert.equal(unsupported.result.reuse,false);assert.equal(unsupported.calls.length,0);
 assert.equal((await simulate({error:true})).result.reuse,false);
});
test('concurrent full qualification is awaited only for a bounded window',async()=>{
 const active={...run,status:'in_progress',conclusion:null};
 const ready=await simulate({rows:t=>[t<60000?active:run]});
 assert.equal(ready.time,60000);assert.equal(ready.result.reuse,true);
 const late=await simulate({rows:()=>[active]});
 assert.equal(late.time,WAIT_MS);assert.equal(late.result.reuse,false);
 const missing=await simulate({rows:()=>[]});
 assert.equal(missing.time,45000);assert.equal(missing.result.reuse,false);
});
test('original preview tests remain the fallback and every mutation follows the proof gate',()=>{
 const w=readFileSync(new URL('../.github/workflows/deploy-candidate-preview.yml',import.meta.url),'utf8');
 assert.match(w,/permissions:\n      contents: write\n      actions: read/);
 assert.match(w,/id: candidate_proof[\s\S]*?run: node scripts\/ci\/preview-full-candidate-proof\.mjs/);
 assert.equal((w.match(/if: steps\.candidate_proof\.outputs\.reuse != 'true'/g)||[]).length,2);
 assert.match(w,/name: Syntax gate[\s\S]*?run: npm run check/);
 assert.match(w,/name: Test gate[\s\S]*?npm test/);
 assert.ok(w.indexOf('name: Verify approved preview source')<w.indexOf('id: candidate_proof'));
 assert.ok(w.indexOf('name: Test gate')<w.indexOf('name: Require isolated preview resource identities before any mutation'));
 const full=readFileSync(new URL('../.github/workflows/full-candidate-ci.yml',import.meta.url),'utf8');
 assert.match(full,/name: Full test suite[\s\S]*?npm test 2>&1/);
 assert.match(full,/name: Runtime dependency security gate/);
});

test('candidate opts in only for its full test suite and keeps SHA-bound evidence and failure propagation',()=>{
 const full=readFileSync(new URL('../.github/workflows/full-candidate-ci.yml',import.meta.url),'utf8');
 const start=full.indexOf('      - name: Full test suite');
 const end=full.indexOf('      - name: Generate SHA-bound mission test evidence',start);
 assert.ok(start>=0&&end>start);
 const step=full.slice(start,end);
 assert.match(step,/env:\s*\n\s*MEL_CI_TEST_PARALLEL: '2'/);
 assert.equal((full.match(/MEL_CI_TEST_PARALLEL/g)||[]).length,1);
 assert.ok(step.includes('npm test 2>&1 | tee test-report.log'));
 assert.ok(step.includes('code=${PIPESTATUS[0]}'));
 assert.ok(step.includes('exit $code'));
 assert.ok(full.indexOf('name: Runtime dependency security gate')>end);
 const runner=readFileSync(new URL('../scripts/run-tests.mjs',import.meta.url),'utf8');
 assert.ok(runner.includes('CI_TEST_PARALLEL_COHORT'));
 assert.ok(runner.includes('PARALLEL_TAP_LOG_LIMIT_EXCEEDED'));
 assert.ok(runner.includes('recordResult(pair[i],outcome.value.result,outcome.value.durationMs)'));
 assert.ok(runner.includes('delete env.MEL_CI_TEST_PARALLEL'));
});
