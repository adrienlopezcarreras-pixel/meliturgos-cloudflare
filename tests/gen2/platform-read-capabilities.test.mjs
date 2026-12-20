import test from 'node:test';
import assert from 'node:assert/strict';
import { definition as githubDefinition } from '../../src/connectors/github.js';
import { definition as cloudflareDefinition } from '../../src/connectors/cloudflare.js';
import { CapabilityBus } from '../../src/capabilities/capability-bus.js';
import { registerPlatformReadCapabilities } from '../../src/capabilities/platform-read-capabilities.js';

const owner = { owner: 'adrien', permissions: [], requestId: 'gen2-36-test' };

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('GEN2-36 registers bounded read-only GitHub and Cloudflare capabilities', () => {
  const bus = new CapabilityBus();
  const ids = registerPlatformReadCapabilities(bus, {
    env: {
      MEL_GITHUB_REPOSITORY: 'owner/repo',
      CLOUDFLARE_API_TOKEN: 'cf-secret',
      CLOUDFLARE_ACCOUNT_ID: 'abc123',
    },
    fetchImpl: async () => json({}),
    includeVercel: true,
  });

  assert.deepEqual(ids, [
    'github.repository.read',
    'github.actions.runs.read',
    'cloudflare.workers.read',
    'cloudflare.deployments.read',
  ]);

  for (const id of ids) {
    const record = bus.describe(id);
    assert.equal(record.risk, 'LOW');
    assert.deepEqual(record.permissions, []);
    assert.equal(record.approval, undefined);
    assert.equal(record.enabled, true);
  }
});

test('GitHub metadata and Actions runs are limited to the configured repository', async () => {
  const seen = [];
  const bus = new CapabilityBus();
  registerPlatformReadCapabilities(bus, {
    env: { MEL_GITHUB_REPOSITORY: 'owner/repo', MEL_GITHUB_TOKEN: 'github-secret' },
    fetchImpl: async (url, init) => {
      seen.push({ url: String(url), authorization: init.headers.authorization });
      if (String(url).includes('/actions/runs')) {
        return json({ workflow_runs: Array.from({ length: 8 }, (_, i) => ({
          id: i + 1, name: 'ci', status: 'completed', conclusion: 'success', head_sha: 'a'.repeat(40)
        })) });
      }
      return json({
        id: 42, name: 'repo', full_name: 'owner/repo', private: true,
        archived: false, disabled: false, visibility: 'private', default_branch: 'main'
      });
    },
  });

  const repo = await bus.execute('github.repository.read', {}, owner);
  const runs = await bus.execute('github.actions.runs.read', { limit: 3 }, owner);

  assert.equal(repo.full_name, 'owner/repo');
  assert.equal(runs.count, 3);
  assert.equal(runs.runs.length, 3);
  assert.equal(seen.some(call => call.url === 'https://api.github.com/repos/owner/repo'), true);
  assert.equal(seen.some(call => call.url === 'https://api.github.com/repos/owner/repo/actions/runs?per_page=1'), true);
  assert.equal(seen.some(call => call.url === 'https://api.github.com/repos/owner/repo/actions/runs?per_page=3'), true);
  assert.equal(seen.every(call => call.authorization === 'Bearer github-secret'), true);
  assert.equal(JSON.stringify({ repo, runs }).includes('github-secret'), false);
});

test('Cloudflare reads only Workers inventory and deployment metadata, never source or secrets', async () => {
  const seen = [];
  const bus = new CapabilityBus();
  registerPlatformReadCapabilities(bus, {
    env: { CLOUDFLARE_API_TOKEN: 'cf-secret', CLOUDFLARE_ACCOUNT_ID: 'account123' },
    fetchImpl: async (url, init) => {
      seen.push({ url: String(url), authorization: init.headers.authorization });
      if (String(url).endsWith('/deployments')) {
        return json({ success: true, result: { deployments: [
          { id: 'd1', created_on: '2026-09-22T00:00:00Z', source: 'api', strategy: 'percentage', versions: [{ version_id: 'v1', percentage: 100 }] },
          { id: 'd2' },
        ] } });
      }
      return json({ success: true, result: [
        { id: 'meliturgos', modified_on: '2026-09-22T00:00:00Z', compatibility_date: '2026-09-04' },
        { id: 'other' },
      ] });
    },
  });

  const workers = await bus.execute('cloudflare.workers.read', { limit: 1 }, owner);
  const deployments = await bus.execute('cloudflare.deployments.read', { script: 'meliturgos', limit: 1 }, owner);

  assert.equal(workers.count, 1);
  assert.equal(workers.scripts[0].id, 'meliturgos');
  assert.equal(deployments.count, 1);
  assert.equal(deployments.deployments[0].id, 'd1');
  assert.equal(seen.some(call => call.url === 'https://api.cloudflare.com/client/v4/accounts/account123/workers/scripts'), true);
  assert.equal(seen.some(call => call.url === 'https://api.cloudflare.com/client/v4/accounts/account123/workers/scripts/meliturgos/deployments'), true);
  assert.equal(seen.every(call => call.authorization === 'Bearer cf-secret'), true);
  assert.equal(JSON.stringify({ workers, deployments }).includes('cf-secret'), false);
  await assert.rejects(
    () => bus.execute('cloudflare.deployments.read', { script: '../secrets' }, owner),
    /CLOUDFLARE_SCRIPT_INVALID/
  );
});

test('Cloudflare failures expose only sanitized HTTP and Cloudflare numeric error codes', async () => {
  const bus = new CapabilityBus();
  registerPlatformReadCapabilities(bus, {
    env: { CLOUDFLARE_API_TOKEN: 'cf-secret', CLOUDFLARE_ACCOUNT_ID: 'account123' },
    fetchImpl: async () => json({ errors: [{ code: 10000, message: 'secret upstream message' }] }, 503),
  });

  let caught;
  try {
    await bus.execute('cloudflare.workers.read', { limit: 1 }, owner);
  } catch (error) {
    caught = error;
  }
  assert.ok(caught);
  assert.match(caught.code, /CLOUDFLARE_WORKERS_READ_FAILED_HTTP_503_CF_10000/);
  assert.equal(String(caught.code).includes('secret upstream message'), false);
  assert.equal(String(caught.code).includes('cf-secret'), false);
});

test('Cloudflare workers read uses durable relay enqueue and readback without direct Cloudflare fetch', async () => {
  const jobs = new Map();
  const relay = {
    transport: 'd1-cloudflare-api-relay',
    health: async () => ({ online:true, status:'ONLINE' }),
    enqueue: async ({ operation, input }) => {
      assert.equal(operation, 'workers.list');
      const job = { id:'cf-relay-test-1', status:'QUEUED', operation, input };
      jobs.set(job.id, job);
      return job;
    },
    get: async id => jobs.get(id) || null,
  };
  const bus = new CapabilityBus();
  registerPlatformReadCapabilities(bus, {
    env: {},
    cloudflareRelayStore: relay,
    fetchImpl: async () => { throw new Error('DIRECT_FETCH_MUST_NOT_RUN'); },
  });

  const queued = await bus.execute('cloudflare.workers.read', { limit:2 }, owner);
  assert.equal(queued.pending, true);
  assert.equal(queued.relay_job_id, 'cf-relay-test-1');
  jobs.set('cf-relay-test-1', {
    ...jobs.get('cf-relay-test-1'),
    status:'COMPLETE',
    result:{ provider:'cloudflare', transport:'github-actions-relay', scripts:[{id:'meliturgos'}], count:1 },
  });
  const completed = await bus.execute('cloudflare.workers.read', { relay_job_id:'cf-relay-test-1' }, owner);
  assert.equal(completed.count, 1);
  assert.equal(completed.scripts[0].id, 'meliturgos');
  assert.equal(completed.transport, 'github-actions-relay');
});

test('Cloudflare deployments read uses durable relay enqueue and readback', async () => {
  const jobs = new Map();
  const relay = {
    transport: 'd1-cloudflare-api-relay',
    health: async () => ({ online:true, status:'ONLINE' }),
    enqueue: async ({ operation, input }) => {
      assert.equal(operation, 'deployments.list');
      assert.equal(input.script, 'meliturgos');
      const job = { id:'cf-relay-deployments-1', status:'QUEUED', operation, input };
      jobs.set(job.id, job);
      return job;
    },
    get: async id => jobs.get(id) || null,
  };
  const bus = new CapabilityBus();
  registerPlatformReadCapabilities(bus, {
    env: {},
    cloudflareRelayStore: relay,
    fetchImpl: async () => { throw new Error('DIRECT_FETCH_MUST_NOT_RUN'); },
  });
  const queued = await bus.execute('cloudflare.deployments.read', { script:'meliturgos', limit:2 }, owner);
  assert.equal(queued.pending, true);
  jobs.set('cf-relay-deployments-1', {
    ...jobs.get('cf-relay-deployments-1'),
    status:'COMPLETE',
    result:{ provider:'cloudflare', transport:'github-actions-relay', script:'meliturgos', deployments:[{id:'dep-1'}], count:1 },
  });
  const completed = await bus.execute('cloudflare.deployments.read', { relay_job_id:'cf-relay-deployments-1' }, owner);
  assert.equal(completed.count, 1);
  assert.equal(completed.deployments[0].id, 'dep-1');
  assert.equal(completed.transport, 'github-actions-relay');
});

test('platform read healthchecks turn working GitHub reads healthy and explain unconfigured providers', async () => {
  const bus = new CapabilityBus();
  registerPlatformReadCapabilities(bus, {
    env: { MEL_GITHUB_REPOSITORY: 'owner/repo' },
    fetchImpl: async url => {
      if (String(url).includes('/actions/runs')) return json({ workflow_runs: [] });
      if (String(url).endsWith('/repos/owner/repo')) return json({id:42, full_name:'owner/repo'});
      return json({}, 503);
    },
  });

  const github = await bus.refreshHealth('github.repository.read');
  const githubRuns = await bus.refreshHealth('github.actions.runs.read');
  const cloudflare = await bus.refreshHealth('cloudflare.workers.read');

  assert.equal(github.health, 'HEALTHY');
  assert.equal(githubRuns.health, 'HEALTHY');
  assert.equal(cloudflare.health, 'UNAVAILABLE');
  assert.equal(cloudflare.health_detail, 'CLOUDFLARE_RUNTIME_CREDENTIALS_NOT_CONFIGURED');
});


test('platform reads stay healthy when AbortSignal.timeout is unavailable in the runtime', async () => {
  const descriptor=Object.getOwnPropertyDescriptor(AbortSignal,'timeout');
  Object.defineProperty(AbortSignal,'timeout',{
    configurable:true,
    value:()=>{ throw new TypeError('AbortSignal.timeout unsupported'); },
  });
  try {
    const bus=new CapabilityBus();
    registerPlatformReadCapabilities(bus,{
      env:{ MEL_GITHUB_REPOSITORY:'owner/repo' },
      fetchImpl:async url => {
        if(String(url).includes('/actions/runs')) return json({ workflow_runs:[] });
        return json({ id:42, name:'repo', full_name:'owner/repo', default_branch:'main' });
      },
    });
    const repoHealth=await bus.refreshHealth('github.repository.read');
    const runsHealth=await bus.refreshHealth('github.actions.runs.read');
    assert.equal(repoHealth.health,'HEALTHY');
    assert.equal(runsHealth.health,'HEALTHY');
  } finally {
    if(descriptor) Object.defineProperty(AbortSignal,'timeout',descriptor);
    else delete AbortSignal.timeout;
  }
});


test('GitHub read capabilities use a fresh Actions relay snapshot when direct Worker fetch is unavailable', async () => {
  let directCalls=0;
  const relay={
    transport:'d1-github-actions-relay',
    async health(){
      return {
        online:true,
        status:'ONLINE',
        metadata:{
          repository:'owner/repo',
          snapshot_at:'2026-10-01T07:00:00.000Z',
          repository_metadata:{
            id:42,
            name:'repo',
            full_name:'owner/repo',
            private:true,
            archived:false,
            disabled:false,
            visibility:'private',
            default_branch:'main',
            pushed_at:'2026-10-01T06:59:00Z',
            updated_at:'2026-10-01T06:59:30Z',
          },
          actions_runs:[
            {id:101,name:'ci',event:'push',status:'completed',conclusion:'success',head_branch:'main',head_sha:'a'.repeat(40),run_number:7,created_at:'2026-10-01T06:58:00Z',updated_at:'2026-10-01T06:59:00Z',html_url:'https://github.com/owner/repo/actions/runs/101'},
            {id:102,name:'deploy',event:'push',status:'completed',conclusion:'success',head_branch:'main',head_sha:'b'.repeat(40),run_number:8,created_at:'2026-10-01T06:59:00Z',updated_at:'2026-10-01T07:00:00Z',html_url:'https://github.com/owner/repo/actions/runs/102'},
          ],
        },
      };
    },
  };

  const bus=new CapabilityBus();
  registerPlatformReadCapabilities(bus,{
    env:{ MEL_GITHUB_REPOSITORY:'owner/repo' },
    githubRelayStore:relay,
    fetchImpl:async()=>{directCalls+=1;throw new TypeError('direct Worker GitHub fetch unavailable');},
  });

  const repoHealth=await bus.refreshHealth('github.repository.read');
  const runsHealth=await bus.refreshHealth('github.actions.runs.read');
  assert.equal(repoHealth.health,'HEALTHY');
  assert.equal(runsHealth.health,'HEALTHY');

  const repo=await bus.execute('github.repository.read',{},owner);
  const runs=await bus.execute('github.actions.runs.read',{limit:1},owner);
  assert.equal(repo.full_name,'owner/repo');
  assert.equal(repo.transport,'d1-github-actions-relay');
  assert.equal(repo.snapshot_at,'2026-10-01T07:00:00.000Z');
  assert.equal(runs.count,1);
  assert.equal(runs.runs[0].id,101);
  assert.equal(runs.transport,'d1-github-actions-relay');
  assert.equal(directCalls,0);
});

test('GitHub read relay snapshot is rejected when it belongs to another repository', async () => {
  const relay={
    transport:'d1-github-actions-relay',
    async health(){
      return {
        online:true,
        metadata:{
          repository:'other/repo',
          repository_metadata:{id:1,full_name:'other/repo'},
          actions_runs:[],
        },
      };
    },
  };
  const bus=new CapabilityBus();
  registerPlatformReadCapabilities(bus,{
    env:{ MEL_GITHUB_REPOSITORY:'owner/repo' },
    githubRelayStore:relay,
    fetchImpl:async()=>{throw new TypeError('direct failed');},
  });
  const health=await bus.refreshHealth('github.repository.read');
  assert.equal(health.health,'DEGRADED');
  assert.equal(health.health_detail,'GITHUB_REPOSITORY_READ_FAILED_FETCH_TYPEERROR');
});

test('GitHub connector advertises the exact registered repository read capability', () => {
  const bus = new CapabilityBus();
  const ids = registerPlatformReadCapabilities(bus, {
    env: { MEL_GITHUB_REPOSITORY: 'owner/repo' },
    fetchImpl: async () => { throw new Error('Unexpected network request'); },
    includeVercel: false,
  });
  const advertised = githubDefinition.capabilities.filter(id => id.endsWith('.read'));
  assert.deepEqual(advertised, ids.filter(id => id.startsWith('github.')));
  for (const id of advertised) {
    assert.equal(bus.describe(id).risk, 'LOW');
    assert.deepEqual(bus.describe(id).permissions, []);
  }
});

test('Cloudflare connector advertises only registered read capabilities', () => {
  const bus = new CapabilityBus();
  const ids = registerPlatformReadCapabilities(bus, {
    env: { CLOUDFLARE_ACCOUNT_ID: 'account123' },
    fetchImpl: async () => { throw new Error('Unexpected network request'); },
    includeVercel: false,
  });
  const advertised = cloudflareDefinition.capabilities.filter(id => id.endsWith('.read'));
  assert.deepEqual(advertised, ids.filter(id => id.startsWith('cloudflare.')));
  for (const id of advertised) {
    assert.equal(bus.describe(id).risk, 'LOW');
    assert.deepEqual(bus.describe(id).permissions, []);
  }
  assert.ok(cloudflareDefinition.capabilities.includes('cloudflare.deployments.create'));
});

test('GitHub metadata and workflow reads reject malformed successes and mismatched repository snapshots',async()=>{
 for(const relay of [true,false]){
  const other={id:1,full_name:'other/repo',name:'repo'},wrongRuns=[{id:2,head_sha:'not-a-sha',repository:other}];
  const bus=new CapabilityBus();
  registerPlatformReadCapabilities(bus,{
   repository:'owner/repo',
   githubRelayStore:relay?{async health(){return {online:true,metadata:{repository:'owner/repo',repository_metadata:other,actions_runs:wrongRuns}};}}:null,
   fetchImpl:async url=>json(relay?{}:String(url).includes('/actions/runs')?{workflow_runs:wrongRuns}:other),
  });
  for(const id of ['github.repository.read','github.actions.runs.read']){
   assert.notEqual((await bus.refreshHealth(id)).health,'HEALTHY');
   await assert.rejects(bus.execute(id,{},owner));
  }
 }
});

test('one repository execution uses its own health read exactly once, including failures and races',async()=>{
 const repo='owner/repo',bus=new CapabilityBus(),calls=[];
 let refused=false;
 registerPlatformReadCapabilities(bus,{env:{MEL_GITHUB_REPOSITORY:repo},fetchImpl:async()=>{
  const id=calls.push(true);
  if(refused)return json({message:'private'},429);
  await new Promise(resolve=>setTimeout(resolve,(id%5)*2));
  return json({id,full_name:repo,name:'repo'});
 }});
 const name='github.repository.read';
 const external={input:{prefer_live:true}};
 await bus.refreshHealth(name,external);
 assert.equal(external.observation,undefined);
 await assert.rejects(bus.execute(name,{prefer_live:'true'},owner));
 assert.equal(calls.length,1);
 const results=await Promise.all(Array.from({length:32},()=>bus.execute(name,{prefer_live:true},owner)));
 assert.equal(calls.length,33);
 assert.deepEqual(results.map(r=>r.id).sort((a,b)=>a-b),Array.from({length:32},(_,i)=>i+2));
 assert.doesNotMatch(JSON.stringify(bus.describe(name)),/full_name|direct-github-api/);
 refused=true;
 await assert.rejects(bus.execute(name,{},owner),e=>e.code==='GITHUB_REPOSITORY_READ_FAILED_RATE_LIMITED_HTTP_429');
 assert.equal(calls.length,34);
 refused=false;
 assert.equal((await bus.execute(name,{},owner)).id,35);
});

test('access refusal does not contaminate a concurrent live read or spill provider data to a caller',async()=>{
 const repo='owner/repo',bus=new CapabilityBus();
 let calls=0;
 registerPlatformReadCapabilities(bus,{env:{MEL_GITHUB_REPOSITORY:repo},fetchImpl:async()=>{
  if(++calls%2)return json({message:'private'},401);
  return json({id:42,full_name:repo});
 }});
 const requests=await Promise.allSettled(Array.from({length:20},()=>bus.execute('github.repository.read',{prefer_live:true},owner)));
 assert.equal(calls,20);
 for(const [i,result] of requests.entries()){
  if(i%2)assert.equal(result.value?.id,42);
  else assert.equal(result.reason?.code,'CAPABILITY_UNAVAILABLE');
 }
 assert.doesNotMatch(JSON.stringify(requests),/\bprivate upstream\b|\bmessage\b/);
});

for(const outcome of ['online','invalid','limited','offline','exhausted','redirect']){
 test('CORE tests direct repository access even with a fresh relay - '+outcome,async()=>{
  const {diagnoseChatCodeAccess}=await import('../../src/api/chat-code-diagnostic.js');
  const repo='owner/repo',env={MEL_GITHUB_REPOSITORY:repo};
  const bus=new CapabilityBus(),traffic=[];
  const relay={transport:'d1-github-actions-relay',async health(){
   return {online:true,metadata:{repository:repo,repository_metadata:{id:5,full_name:repo},snapshot_at:'2026-10-01T07:00:00Z'}};
  }};
  registerPlatformReadCapabilities(bus,{env,githubRelayStore:relay,fetchImpl:async(url,options)=>{
   traffic.push([String(url),options.method]);
   assert.equal(options.redirect,'manual');
   if(outcome==='redirect')return Response.redirect('https://invalid.example/PRIVATE_PROVIDER',307);
   if(outcome==='offline')throw Error('PRIVATE_PROVIDER');
   if(outcome==='limited')return json({message:'PRIVATE_PROVIDER'},429);
   if(outcome==='exhausted')return Response.json({message:'PRIVATE_PROVIDER'},{status:403,headers:{'x-ratelimit-remaining':'0'}});
   return json({id:56,full_name:outcome==='invalid'?'wrong/repo':repo});
  }});
  const normal=await bus.execute('github.repository.read',{},owner);
  assert.equal(normal.transport,'d1-github-actions-relay');
  assert.equal(traffic.length,0);
  const diagnostic=await diagnoseChatCodeAccess({bus,env,context:owner});
  assert.deepEqual(traffic,[['https://api.github.com/repos/owner/repo','GET']]);
  assert.equal(diagnostic.summary.repository_live,outcome==='online');
  assert.equal(diagnostic.summary.repository_issue,({invalid:'INVALID_RESPONSE',offline:'NETWORK',limited:'RATE_LIMIT',exhausted:'RATE_LIMIT',redirect:'REDIRECT_REJECTED'})[outcome]);
  if(outcome!=='online')assert.equal(diagnostic.summary.repository_snapshot,true);
  assert.equal(diagnostic.summary.verified,false,'two missing readers cannot become a positive proof');
  assert.doesNotMatch(JSON.stringify(diagnostic),/PRIVATE_PROVIDER/);
  const ordinary=await bus.execute('github.repository.read',{},owner);
  assert.equal(ordinary.id,5);
  assert.equal(traffic.length,1);
 });
}
