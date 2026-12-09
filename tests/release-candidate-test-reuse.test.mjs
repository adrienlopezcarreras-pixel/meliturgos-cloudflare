import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {findReusableCandidateTests} from '../scripts/release-candidate-test-reuse.mjs';
const repository='adrienlopezcarreras-pixel/meliturgos-cloudflare',sha='a'.repeat(40);
const run={id:123,run_attempt:2,head_sha:sha,head_branch:'candidate/mel-clean-autonomy',path:'.github/workflows/full-candidate-ci.yml',repository:{full_name:repository},head_repository:{full_name:repository},event:'workflow_dispatch',status:'completed',conclusion:'success'};
const steps=['Install exact lockfile','Syntax','Full test suite','Generate SHA-bound mission test evidence','Upload mission test evidence','Runtime dependency security gate','Upload runtime supply-chain attestation'].map(name=>({name,status:'completed',conclusion:'success'}));
const job={name:'full-suite',run_id:123,head_sha:sha,status:'completed',conclusion:'success',steps};
const artifacts=['founder-mission-test-evidence','runtime-supply-chain-attestation'].map(name=>({name,expired:false,size_in_bytes:100}));
function fixture({runs=[run],jobs=[job],items=artifacts,runTotal=runs.length,jobTotal=jobs.length,artifactTotal=items.length}={}){
 const calls=[];
 const fetchImpl=async(url,options)=>{
  calls.push(url);assert.equal(new URL(url).hostname,'api.github.com');
  assert.equal(options.redirect,'error');
  if(url.includes('/workflows/full-candidate-ci.yml/runs?'))return Response.json({total_count:runTotal,workflow_runs:runs});
  if(url.endsWith('/runs/123/attempts/2/jobs?per_page=100'))return Response.json({total_count:jobTotal,jobs});
  if(url.endsWith('/runs/123/artifacts?per_page=100'))return Response.json({total_count:artifactTotal,artifacts:items});
  throw Error('unexpected request');
 };
 return {fetchImpl,calls};
}
const args={repository,sha,token:'test-only'};
test('reuse requires same SHA, canonical candidate workflow, successful current attempt and both evidence artifacts',async()=>{
 const f=fixture();
 assert.deepEqual(await findReusableCandidateTests({...args,fetchImpl:f.fetchImpl}),{reused:true,reason:'EXACT_CANDIDATE_SUITE_VERIFIED',sha,run_id:123,run_attempt:2});
 assert.equal(f.calls.length,3);
});
test('stale, skipped, wrong workflow, wrong repository and incomplete evidence always fall back to full suite',async()=>{
 for(const patch of [{head_sha:'b'.repeat(40)},{head_branch:'main'},{path:'other.yml'},{event:'pull_request'},{conclusion:'failure'},{head_repository:{full_name:'fork/repo'}}]){
  const f=fixture({runs:[{...run,...patch}]});
  assert.equal((await findReusableCandidateTests({...args,fetchImpl:f.fetchImpl})).reused,false);
 }
 for(const change of [
  {jobs:[{...job,head_sha:'b'.repeat(40)}]},
  {jobs:[{...job,steps:steps.map(s=>s.name==='Full test suite'?{...s,conclusion:'skipped'}:s)}]},
  {jobs:[{...job,steps:steps.filter(s=>s.name!=='Full test suite')}]},
  {jobs:[job,job]},
  {items:artifacts.slice(0,1)},
  {items:artifacts.map(a=>({...a,expired:true}))},
  {runTotal:2},{jobTotal:2},{artifactTotal:3},
 ]){
  assert.equal((await findReusableCandidateTests({...args,fetchImpl:fixture(change).fetchImpl})).reused,false);
 }
 assert.equal((await findReusableCandidateTests({...args,fetchImpl:async()=>new Response('',{status:403})})).reused,false);
});
test('reuse never replaces live release security, syntax or backup and retains the actual fallback suite',()=>{
 const wf=readFileSync('.github/workflows/deploy-cloudflare-release.yml','utf8');
 const gate=wf.indexOf('- name: Runtime dependency security gate');
 const syntax=wf.indexOf('- name: Syntax gate');
 const reuse=wf.indexOf('- name: Reuse only independently successful exact-SHA candidate tests');
 const full=wf.indexOf('- name: Full test suite');
 const backup=wf.indexOf('- name: Create verified pre-deploy production backup');
 assert.ok(gate<syntax&&syntax<reuse&&reuse<full&&full<backup);
 assert.match(wf.slice(full,backup),/if: steps\.candidate_tests\.outputs\.reused != 'true'[\s\S]*?npm test/);
 assert.match(wf,/node scripts\/runtime-security-gate\.mjs --require-release-eligible/);
 assert.match(wf,/test -f predeploy-backup-verified\.marker/);
});
