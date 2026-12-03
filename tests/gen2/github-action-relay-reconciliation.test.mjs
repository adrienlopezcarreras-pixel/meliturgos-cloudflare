import test from 'node:test';
import assert from 'node:assert/strict';
import { matchRelayAcceptance, selectRelayLogRuns, downloadRelayJobLog, selectRelayLogJob, reconcileRelayClaims } from '../../scripts/github-action-relay-reconciliation.mjs';

const candidate = {id:'gh-relay-test',workflow:'test.yml',ref:'main',claimed_at:1000};
const context = {repository:'owner/repo',relayRunId:42,workerOrigin:'https://relay.invalid',now:3000};
const proof = {job_id:candidate.id,workflow:candidate.workflow,ref:candidate.ref,
  repository:context.repository,worker_origin:context.workerOrigin,relay_run_id:42,http_status:204,dispatched_at:new Date(2000).toISOString()};
const line = (overrides={}) => 'GITHUB_RELAY_ACCEPTANCE_EVIDENCE '+JSON.stringify({...proof,...overrides});

test('one exact acceptance proof matches a stale claim', () => {
  const receipt = matchRelayAcceptance(candidate,'2026-12-03T15:00:00.123Z '+line(),context);
  assert.equal(receipt.accepted,true);
  assert.equal(receipt.relay_run_id,42);
  assert.equal(receipt.recovered_from,'relay-job-log');
});

test('acceptance matcher refuses mismatches, duplicates and malformed evidence', () => {
  for (const override of [{job_id:'other'},{repository:'other/repo'},{worker_origin:'https://preview.invalid'},{worker_origin:undefined},{relay_run_id:43},
    {workflow:'other.yml'},{ref:'other'},{http_status:503},{dispatched_at:'invalid'},
    {dispatched_at:new Date(999).toISOString()},{dispatched_at:new Date(3001).toISOString()}]) {
    assert.equal(matchRelayAcceptance(candidate,line(override),context),null);
  }
  for (const logs of ['',line()+'\n'+line(),'untrusted prefix '+line(),
    'GITHUB_RELAY_ACCEPTANCE_EVIDENCE {bad',line()+'\n'+line({ref:'other'}), 'x'.repeat(2000001)]) {
    assert.equal(matchRelayAcceptance(candidate,logs,context),null);
  }
});

test('log source selection permits only bounded recent canonical completed relay runs', () => {
  const now=Date.parse('2026-12-03T16:00:00Z');
  const repository='owner/repo';
  const base={id:42,path:'.github/workflows/github-action-relay.yml',head_branch:'main',
    repository:{full_name:repository},head_repository:{full_name:repository},
    event:'workflow_dispatch',status:'completed',created_at:new Date(now-1000).toISOString()};
  const bad=[{path:'.github/workflows/other.yml'},{head_branch:'feature'},
    {repository:{full_name:'other/repo'}},{head_repository:{full_name:'other/repo'}},
    {event:'pull_request'},{status:'in_progress'},{created_at:new Date(now+1000).toISOString()},
    {created_at:new Date(now-86400001).toISOString()}].map((x,i)=>({...base,id:i+100,...x}));
  const runs=[...bad,base,{...base,id:43,event:'schedule'},base,{...base,id:44}];
  assert.deepEqual(selectRelayLogRuns(runs,{repository,currentRunId:44,now}),[43,42]);
  assert.deepEqual(selectRelayLogRuns(runs,{repository,currentRunId:44,now,limit:1}),[43]);
  assert.deepEqual(selectRelayLogRuns(runs,{repository,currentRunId:44,now,limit:0}),[]);
  assert.equal(selectRelayLogRuns(Array.from({length:20},(_,i)=>({...base,id:i+1})),{repository,now,limit:100}).length,8);
});

test('job log download never forwards credentials to signed storage',async()=>{
  const calls=[];
  const log=line();
  const result=await downloadRelayJobLog({repository:'owner/repo',jobId:42,token:'secret-test',
    fetchImpl:async(url,init)=>{
      calls.push({url,init});
      if(calls.length===1)return new Response(null,{status:302,headers:{location:'https://logs.blob.core.windows.net/container/log?sig=test'}});
      return new Response(log);
    }});
  assert.equal(result,log);
  assert.equal(calls.length,2);
  assert.equal(calls[0].init.headers.authorization,'Bearer secret-test');
  assert.equal(calls[0].init.redirect,'manual');
  assert.equal(calls[1].init.headers,undefined);
  assert.equal(calls[1].init.redirect,'error');
});

test('job log download fails closed for foreign redirect, errors and oversized response',async()=>{
  for(const location of ['http://logs.blob.core.windows.net/a','https://evil.example/a',
    'https://logs.blob.core.windows.net.evil.example/a','https://user@logs.blob.core.windows.net/a']) {
    let calls=0;
    assert.equal(await downloadRelayJobLog({repository:'owner/repo',jobId:42,token:'test',
      fetchImpl:async()=>{calls++;return new Response(null,{status:302,headers:{location}});}}),null);
    assert.equal(calls,1);
  }
  for(const response of [new Response('x',{status:503}),new Response('x',{headers:{'content-length':'2000001'}}),
    new Response('x'.repeat(2000001)),new Response(Uint8Array.of(255))]) {
    assert.equal(await downloadRelayJobLog({repository:'owner/repo',jobId:42,token:'test',fetchImpl:async()=>response}),null);
  }
  assert.equal(await downloadRelayJobLog({repository:'owner/repo',jobId:42,token:'test',fetchImpl:async()=>{throw Error('offline');}}),null);
});

test('only the exact completed relay job with an executed dispatch step supplies logs',()=>{
  const base={id:123,run_id:42,name:'relay',status:'completed',steps:[
    {name:'Heartbeat, claim and dispatch queued GitHub actions',status:'completed',conclusion:'failure'}]};
  assert.equal(selectRelayLogJob([base],42),123);
  for(const changed of [{name:'other'},{run_id:43},{id:0},{status:'in_progress'},{steps:[]},
    {steps:[{...base.steps[0],conclusion:'skipped'}]},{steps:[{...base.steps[0],status:'in_progress'}]}]){
    assert.equal(selectRelayLogJob([{...base,...changed}],42),null);
  }
  assert.equal(selectRelayLogJob([base,{...base,id:124}],42),null);
  assert.equal(selectRelayLogJob([{...base,steps:[...base.steps,...base.steps]}],42),null);
  assert.equal(selectRelayLogJob([base,{...base,id:124,name:'unrelated'}],42),123);
});

test('reconciliation assembles source selection, log download, proof matching and receipt writing',async()=>{
  const now=3000;
  const repository='owner/repo';
  const run={id:42,path:'.github/workflows/github-action-relay.yml',head_branch:'main',
    repository:{full_name:repository},head_repository:{full_name:repository},
    event:'schedule',status:'completed',created_at:new Date(1000).toISOString()};
  const job={id:123,run_id:42,name:'relay',status:'completed',steps:[
    {name:'Heartbeat, claim and dispatch queued GitHub actions',status:'completed',conclusion:'failure'}]};
  const writes=[];
  const opts={candidates:[candidate,{...candidate,id:'unproven'}],runs:[run],repository,currentRunId:99,workerOrigin:context.workerOrigin,token:'test',now,
    readJobs:async id=>{assert.equal(id,42);return [job];},
    fetchImpl:async url=>{assert.match(url,/jobs\/123\/logs$/);return new Response(line());},
    writeReceipt:async body=>{writes.push(body);return {ok:true,job:{id:body.job_id,status:'DISPATCHED'}};}};
  assert.deepEqual(await reconcileRelayClaims(opts),{examined:2,recovered:1,unresolved:1,incomplete:false});
  assert.equal(writes.length,1);
  assert.equal(writes[0].job_id,candidate.id);
  assert.equal(writes[0].result.recovered_from,'relay-job-log');
  writes.length=0;
  assert.equal((await reconcileRelayClaims({...opts,fetchImpl:async()=>new Response(null,{status:503})})).recovered,0);
  assert.equal(writes.length,0);
  assert.equal((await reconcileRelayClaims({...opts,writeReceipt:async()=>({ok:true})})).recovered,0);
});


test('reconciliation refuses a unique match when another canonical run has ambiguous evidence',async()=>{
  const {repository,workerOrigin,now}=context;
  const baseRun={path:'.github/workflows/github-action-relay.yml',head_branch:'main',repository:{full_name:repository},head_repository:{full_name:repository},event:'schedule',status:'completed',created_at:new Date(1000).toISOString()};
  const runs=[{...baseRun,id:42},{...baseRun,id:43}];
  const other=line().replace('"relay_run_id":42','"relay_run_id":43');
  assert.notEqual(other,line());
  for(const ambiguous of [[other,other].join('\n'),other.replace('"http_status":204','"http_status":500')]) {
    let writes=0;
    const result=await reconcileRelayClaims({candidates:[candidate],runs,repository,workerOrigin,currentRunId:99,token:'test',now,
      readJobs:async id=>[{id:id+100,run_id:id,name:'relay',status:'completed',steps:[{name:'Heartbeat, claim and dispatch queued GitHub actions',status:'completed',conclusion:'success'}]}],
      fetchImpl:async url=>new Response(url.includes('/143/')?ambiguous:line()),
      writeReceipt:async()=>{writes++;return {ok:true,job:{id:candidate.id,status:'DISPATCHED'}};}});
    assert.equal(result.recovered,0);assert.equal(result.unresolved,1);assert.equal(writes,0);
  }
});
