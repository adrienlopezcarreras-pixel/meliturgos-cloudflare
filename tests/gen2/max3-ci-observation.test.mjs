import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {inspectMax3GitHubCI,parseMax3CiPolicy,reconcileMax3CiObservation} from '../../src/max3/ci-observation.js';
import {auditEditContract} from '../../src/max3/audit-edit-contracts.js';

const repository='owner/repo',contract=auditEditContract('MEL-AUDIT-05');
const base='a'.repeat(40),sha='b'.repeat(40),blob='c'.repeat(40),worker='d'.repeat(40);
const policy=[{workflow_id:11,job:'validate',step:'Full test suite'},{workflow_id:12,job:'runtime',step:'Native test'}];
const task={roadmapId:contract.roadmapId,files:[contract.path,contract.testPath],tests:[contract.testPath]};
const proposal={base_sha:base,worker_sha:worker,path:contract.path,before:contract.before,after:contract.expected};
const proof={command_id:'command-1',commit_sha:sha,base_sha:base,worker_sha:worker,roadmap_id:contract.roadmapId,path:contract.path,tests:contract.tests,signature_verified:true};
function fixture({mutate=()=>{},authority=async()=>true}={}) {
  const calls=[];
  const message=contract.commitTitle+'\n\nCo-authored-by: copilot-swe-agent[bot] <198982749+Copilot@users.noreply.github.com>';
  const content=(s,id)=>({type:'file',path:contract.path,encoding:'base64',sha:id,content:btoa(s),size:s.length});
  const run=(r,id)=>({workflow_id:r.workflow_id,id,run_attempt:1,head_sha:sha,repository:{full_name:repository},head_repository:{full_name:repository},event:'pull_request',status:'completed',conclusion:'success'});
  const data={
    ['commits/'+sha+'?per_page=100']:{sha,parents:[{sha:base}],commit:{message,verification:{verified:true,reason:'valid'}},files:[{filename:contract.path,status:'modified',sha:blob}]},
    ['contents/'+contract.path+'?ref='+base]:content('prefix\n'+contract.before+'\n','e'.repeat(40)),
    ['contents/'+contract.path+'?ref='+sha]:content('prefix\n'+contract.expected+'\n',blob),
    ['actions/runs?head_sha='+sha+'&per_page=100']:{total_count:2,workflow_runs:policy.map((r,i)=>run(r,i+100))},
  };
  policy.forEach((r,i)=>data['actions/runs/'+(i+100)+'/attempts/1/jobs?per_page=100']={
    total_count:1,jobs:[{id:i+200,run_id:i+100,head_sha:sha,name:r.job,status:'completed',conclusion:'success',
      steps:[{name:r.step,status:'completed',conclusion:'success'}]}]});
  const fetchImpl=async(url,init)=>{
    assert.match(url,/^https:\/\/api\.github\.com\/repos\/owner\/repo\//);
    assert.equal(init.method,'GET');assert.equal(init.redirect,'manual');
    assert.equal(init.headers.authorization,'Bearer inert-test-token');
    const key=url.split('/repos/owner/repo/')[1];
    calls.push(key);assert.ok(data[key],key);
    const value=structuredClone(data[key]);const response=mutate(key,value,calls);
    return response instanceof Response?response:Response.json(value);
  };
  return {calls,run:options=>inspectMax3GitHubCI({repository,task,proposal,proof,policy,token:'inert-test-token',
    fetchImpl,checkAuthority:authority,...options})};
}
test('observes exact signed commit, scoped source and required actual successful job steps',async()=>{
  const f=fixture(),r=await f.run();
  assert.equal(r.verified,true);assert.equal(r.commit_sha,sha);
  assert.deepEqual(r.workflows.map(w=>[w.workflow_id,w.run_id,w.job_id]),[[11,100,200],[12,101,201]]);
  assert.equal(r.physical_qualification_verified,false);assert.equal(r.mission_completed,false);
  assert.equal(r.signer_fingerprint_independently_verified,false);
  assert.equal(f.calls.length,7);
});
test('refuses arbitrary workflow policy and no authority without network traffic',async()=>{
  const f=fixture({authority:async()=>false});
  assert.equal((await f.run()).status,'MAX3_CI_AUTHORITY_REQUIRED');assert.equal(f.calls.length,0);
  assert.equal(parseMax3CiPolicy(JSON.stringify([policy[0]])),null);
  assert.equal(parseMax3CiPolicy(JSON.stringify([policy[0],policy[0]])),null);
  assert.equal((await f.run({proof:{...proof,roadmap_id:'MEL-AUDIT-03'}})).status,'MAX3_CI_RECEIPT_INVALID');
  assert.equal(f.calls.length,0);
});
test('refuses wrong parent, signature, extra file or mismatched content',async()=>{
  for(const mutate of [
    (k,v)=>{if(k.startsWith('commits/'))v.parents[0].sha=worker;},
    (k,v)=>{if(k.startsWith('commits/'))v.commit.verification.verified=false;},
    (k,v)=>{if(k.startsWith('commits/'))v.files.push({...v.files[0],filename:'evil'});},
    (k,v)=>{if(k.includes('ref='+sha))v.content=btoa('tampered');},
  ])assert.equal((await fixture({mutate}).run()).status,'MAX3_CI_COMMIT_MISMATCH');
});
test('refuses old SHA, fork, skipped step, newest failed run and incomplete run and job listings',async()=>{
  for(const [mutate,status] of [
    [(k,v)=>{if(k.startsWith('actions/runs?'))v.workflow_runs[0].head_sha=base;},'MAX3_CI_RUN_IDENTITY_INVALID'],
    [(k,v)=>{if(k.startsWith('actions/runs?'))v.workflow_runs[0].head_repository.full_name='fork/repo';},'MAX3_CI_RUN_IDENTITY_INVALID'],
    [(k,v)=>{if(k.includes('/jobs'))v.jobs[0].steps[0].conclusion='skipped';},'MAX3_CI_TEST_STEP_NOT_SUCCESSFUL'],
    [(k,v)=>{if(k.startsWith('actions/runs?')){v.workflow_runs.push({...v.workflow_runs[0],id:999,conclusion:'failure'});v.total_count++;}},'MAX3_CI_RUN_NOT_SUCCESSFUL'],
    [(k,v)=>{if(k.startsWith('actions/runs?'))v.total_count++;},'MAX3_CI_RUNS_INCOMPLETE'],
    [(k,v)=>{if(k.includes('/jobs'))v.total_count++;},'MAX3_CI_JOBS_INCOMPLETE'],
  ])assert.equal((await fixture({mutate}).run()).status,status);
});
test('refuses a run changed while checking jobs, redirect or revoked authority',async()=>{
  const f=fixture({mutate:(k,v,calls)=>{if(k.startsWith('actions/runs?')&&calls.filter(p=>p===k).length===2)v.workflow_runs[0].run_attempt++;}});
  assert.equal((await f.run()).status,'MAX3_CI_RUNS_CHANGED');
  assert.equal((await fixture({mutate:()=>new Response(null,{status:302,headers:{location:'https://other.invalid'}})}).run()).status,'MAX3_CI_REMOTE_UNAVAILABLE');
  let n=0;assert.equal((await fixture({authority:async()=>++n<4}).run()).status,'MAX3_CI_AUTHORITY_REQUIRED');
});

test('contradictory duplicate runs or reused job IDs cannot establish independent CI evidence',async()=>{
  for(const mutate of [
    (k,v)=>{if(k.startsWith('actions/runs?')){
      v.workflow_runs.push({...v.workflow_runs[0],conclusion:'failure'});v.total_count++;
    }},
    (k,v)=>{if(k.startsWith('actions/runs?'))v.workflow_runs[1].id=v.workflow_runs[0].id;},
  ])assert.equal((await fixture({mutate}).run()).status,'MAX3_CI_RUN_IDENTITY_INVALID');
  const duplicateJob=fixture({mutate:(k,v)=>{if(k.includes('/101/attempts/'))v.jobs[0].id=200;}});
  assert.equal((await duplicateJob.run()).status,'MAX3_CI_TEST_STEP_NOT_SUCCESSFUL');
});

test('the final listing must retain the exact SHA, repository, workflow and event identities',async()=>{
  for(const change of [
    r=>{r.head_sha=base;},
    r=>{r.repository.full_name='other/repo';},
    r=>{r.head_repository.full_name='fork/repo';},
    r=>{r.workflow_id=999;},
    r=>{r.event='schedule';},
  ]){
    const f=fixture({mutate:(k,v,calls)=>{
      if(k.startsWith('actions/runs?')&&calls.filter(p=>p===k).length===2)change(v.workflow_runs[0]);
    }});
    const result=await f.run();
    assert.equal(result.status,'MAX3_CI_RUNS_CHANGED');
    assert.equal(result.verified,false);
  }
  const reordered=fixture({mutate:(k,v,calls)=>{
    if(k.startsWith('actions/runs?')&&calls.filter(p=>p===k).length===2)v.workflow_runs.reverse();
  }});
  assert.equal((await reordered.run()).verified,true);
});

test('a later red/unknown CI replaces current green without destroying historical receipt',async()=>{
  const green=await fixture().run();
  assert.equal(green.verified,true);
  const scope={proof,repository,policy};
  const old=reconcileMax3CiObservation({...scope,observed:green});
  assert.deepEqual(old.lastVerified,green);
  const failed=await fixture({mutate:(k,v)=>{if(k.startsWith('actions/runs?'))v.workflow_runs[0].conclusion='failure';}}).run();
  assert.equal(failed.status,'MAX3_CI_RUN_NOT_SUCCESSFUL');
  const red=reconcileMax3CiObservation({...scope,observed:failed,previous:old.current,lastVerified:old.lastVerified,at:green.observed_at+1});
  assert.equal(red.changed,true);
  assert.equal(red.current.verified,false);
  assert.equal(red.current.commit_sha,proof.commit_sha);
  assert.equal(red.current.command_id,proof.command_id);
  assert.equal(red.current.mission_completed,false);
  assert.deepEqual(red.lastVerified,green);
  const repeated=reconcileMax3CiObservation({...scope,observed:failed,previous:red.current,lastVerified:red.lastVerified,at:green.observed_at+2});
  assert.equal(repeated.changed,false);
  assert.deepEqual(repeated.current,red.current);
  const unavailable=reconcileMax3CiObservation({...scope,observed:{status:'MAX3_CI_REMOTE_UNAVAILABLE',verified:false},
    previous:red.current,lastVerified:red.lastVerified});
  assert.equal(unavailable.current.verified,false);
  assert.deepEqual(unavailable.lastVerified,green);
  const recovered=reconcileMax3CiObservation({...scope,observed:{...green,observed_at:green.observed_at+5},
    previous:unavailable.current,lastVerified:unavailable.lastVerified});
  assert.equal(recovered.current.verified,true);
  assert.deepEqual(recovered.lastVerified,recovered.current);
});
test('migration of a historical green is receipt-bound and revoked observation cannot write',async()=>{
  const green=await fixture().run();
  const failed={status:'MAX3_CI_REMOTE_UNAVAILABLE',verified:false};
  const migrated=reconcileMax3CiObservation({proof,repository,policy,observed:failed,previous:green});
  assert.deepEqual(migrated.lastVerified,green);
  const wrong=reconcileMax3CiObservation({proof,repository,policy,observed:failed,
    previous:{...green,command_id:'another-command'},lastVerified:{...green,commit_sha:base}});
  assert.equal(wrong.lastVerified,null);
  assert.equal(reconcileMax3CiObservation({proof,repository,policy,observed:{status:'MAX3_CI_AUTHORITY_REQUIRED',verified:false},
    previous:green,lastVerified:green}),null);
});


test('malformed green history and incoming observations cannot be retained as qualification proof',async()=>{
  const green=await fixture().run();
  const failed={status:'MAX3_CI_REMOTE_UNAVAILABLE',verified:false};
  for(const bad of [
    {...green,workflows:[]},
    {...green,workflows:[green.workflows[0],green.workflows[0]]},
    {...green,workflows:[green.workflows[0],{...green.workflows[1],job_id:green.workflows[0].job_id}]},
    {...green,workflows:[green.workflows[0],{...green.workflows[1],run_id:green.workflows[0].run_id}]},
    {...green,workflows:[green.workflows[0],{...green.workflows[1],run_attempt:0}]},
    {...green,physical_qualification_verified:true},
    {...green,mission_completed:true},
    {...green,github_signature_verified:false},
    {...green,signer_fingerprint_independently_verified:true},
    {...green,observed_at:0},
    {...green,status:'MAX3_CI_REMOTE_UNAVAILABLE'},
  ]){
    const stale=reconcileMax3CiObservation({proof,repository,policy,observed:failed,previous:bad,lastVerified:bad});
    assert.equal(stale.lastVerified,null);
    const incoming=reconcileMax3CiObservation({proof,repository,policy,observed:bad,previous:green,lastVerified:green});
    assert.equal(incoming.current.verified,false);
    assert.equal(incoming.current.status,'MAX3_CI_OBSERVATION_INVALID');
    assert.equal(incoming.current.physical_qualification_verified,false);
    assert.equal(incoming.current.mission_completed,false);
    assert.deepEqual(incoming.lastVerified,green);
  }
  const mismatch=reconcileMax3CiObservation({proof,repository,policy,observed:{...green,commit_sha:base}});
  assert.equal(mismatch.current.verified,false);
  assert.equal(mismatch.lastVerified,null);
  const oldFailure=reconcileMax3CiObservation({proof,repository,policy,observed:failed}).current;
  const repaired=reconcileMax3CiObservation({proof,repository,policy,observed:failed,previous:{...oldFailure,observed_at:0}});
  assert.equal(repaired.changed,true);
  assert.ok(repaired.current.observed_at>0);
});


test('the qualification runbook enumerates the ten admitted contracts and a valid seven-workflow candidate policy',()=>{
  const doc=readFileSync(new URL('../../docs/MAX3_FIRST_MISSION_QUALIFICATION.md',import.meta.url),'utf8');
  const raw=readFileSync(new URL('../../docs/MAX3_CI_QUALIFICATION_POLICY.json',import.meta.url),'utf8');
  const rules=parseMax3CiPolicy(raw);
  assert.equal(rules?.length,7);
  const rows=[...doc.matchAll(/^\| (MEL-[A-Z]+-\d+) \| `([^\x60]+)` \| (.+) \|$/gm)];
  assert.deepEqual(rows.map(row=>row[1]),['MEL-AUDIT-03','MEL-AUDIT-05','MEL-AUDIT-07','MEL-AUDIT-04','MEL-AUDIT-02','MEL-AUDIT-06','MEL-LIFE-01','MEL-MANIFEST-04','MEL-MANIFEST-05','MEL-MANIFEST-01']);
  for(const [,id,path,tests] of rows){
    const c=auditEditContract(id);
    assert.equal(c.path,path);
    assert.deepEqual([...tests.matchAll(/`([^\x60]+)`/g)].map(m=>m[1]),c.testPaths);
  }
  assert.match(doc,/Désactiver uniquement `MAX3_ORCHESTRATOR_ENABLED` n'est pas une procédure d'arrêt/);
});

// An old green under a different rule set must not qualify the current policy.
test('a green observation must match every workflow, job and step in the active policy',async()=>{
 const green=await fixture().run();
 const failed={status:'MAX3_CI_REMOTE_UNAVAILABLE',verified:false};
 const policies=[
  [...policy,{workflow_id:13,job:'package',step:'Signed package check'}],
  [{...policy[0],job:'other'},policy[1]],
  [policy[0],{...policy[1],step:'different check'}],
  [{...policy[0],workflow_id:14},policy[1]],
 ];
 for(const active of policies){
  const stale=reconcileMax3CiObservation({proof,repository,policy:active,observed:failed,previous:green,lastVerified:green});
  assert.equal(stale.lastVerified,null);
  const incoming=reconcileMax3CiObservation({proof,repository,policy:active,observed:green});
  assert.equal(incoming.current.verified,false);
  assert.equal(incoming.lastVerified,null);
 }
 const reordered=reconcileMax3CiObservation({proof,repository,policy:[...policy].reverse(),observed:green});
 assert.equal(reordered.current.verified,true);
 const missing=reconcileMax3CiObservation({proof,repository,observed:green});
 assert.equal(missing.current.verified,false);
});
