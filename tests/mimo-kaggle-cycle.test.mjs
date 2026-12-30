import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {recordKaggleCycle as record,handleKaggleCycle} from '../src/learning/mimo-kaggle-cycle.js';
const hex=c=>'sha256:'+c.repeat(64);
const now=200000000;
const day=86400000;
function setup(t){
  const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
  sqlite.exec(readFileSync(new URL('../scripts/sql/mimo-kaggle-cycles.sql',import.meta.url),'utf8'));
  sqlite.exec("CREATE TABLE dev_bridge_state(bridge_id TEXT PRIMARY KEY,last_seen INTEGER,status TEXT,metadata_json TEXT); INSERT INTO dev_bridge_state VALUES('mel-autonomy-control',20,'RUNNING','{}')");
  const db={prepare(sql){const stmt=sqlite.prepare(sql);return {first:async()=>stmt.get(),bind(...args){return {
    async run(){return {meta:{changes:Number(stmt.run(...args).changes)}}},async first(){return stmt.get(...args)}}}}}};
  const repo='adrienlopezcarreras-pixel/meliturgos-cloudflare';
  const env={DB:db,MEL_MIMO_KAGGLE_SOURCE_SHA:'b'.repeat(40),MEL_MIMO_KAGGLE_ENABLED:'true',MEL_LORA_TRAINING_PROFILE:'mimo',
    MEL_MIMO_KAGGLE_OWNER:'owner',MEL_MIMO_KAGGLE_BUNDLE_KEY_SHA256:hex('1')};
  const identity={repository:repo,sha:env.MEL_MIMO_KAGGLE_SOURCE_SHA,run_id:42,ref:'refs/heads/main',event_name:'schedule',
    workflow_ref:repo+'/.github/workflows/mimo-kaggle-reviewed.yml@refs/heads/main'};
  const body={action:'RESERVE',draft_id:'mimo-daily-draft:'+'b'.repeat(64),lessons_sha256:hex('2'),kernel_id:'owner/mel-mimo-'+'a'.repeat(16),
    remaining_seconds:6000,private:true,observed_at:now,dataset_version:1,
    bundle:{status:'INDEPENDENTLY_REVIEWED_PRIVATE_BUNDLE',platform:'KAGGLE',independent_review_verified:true,
     private_export_authorized:true,holdout_separate:true,training_authorized:true,activation_authorized:false,zero_cost_only:true,
     dataset_version:1,dataset_slug:'owner/private',new_verified_examples:20,approval_request_sha256:hex('a'),review_key_sha256:hex('1'),
     dataset_sha256:hex('3'),eval_dataset_sha256:hex('4'),manifest_sha256:hex('5'),
     holdout_sha256:'sha256:3b0e49c08c7c6879abe09f25123662aba5da80d040c57783f2e51159d632e492'}};
  const opts={now,control:async()=>['mel-autonomy-control',20,'RUNNING','{}'],
    readDraft:async()=>({status:'MIMO_DAILY_DRAFT_PRIVATE_JSONL',draft_id:body.draft_id,count:20,lessons_sha256:hex('2')})};
  return {env,sqlite,identity,body,opts};
}
test('real SQLite: only one valid reservation, no replay after provider terminal status',async t=>{
  const {env,sqlite,identity,body,opts}=setup(t);
  const a=await Promise.all([42,43].map(run_id=>record(env,{...identity,run_id},body,opts)));
  assert.equal(a.filter(x=>x.ok).length,1);
  const id=sqlite.prepare('SELECT run_id FROM mimo_kaggle_cycles').get().run_id;
  const action=(action,run_id=id)=>record(env,{...identity,run_id},{action,kernel_id:body.kernel_id},opts);
  assert.equal((await action('COMPLETE')).ok,false);
  assert.equal((await action('SUBMITTED',99)).ok,false);
  assert.equal((await action('SUBMITTED')).ok,false);
  assert.equal((await action('CLAIM',99)).ok,false);
  assert.equal((await action('CLAIM')).ok,true);
  assert.equal((await action('CLAIM')).ok,false);
  assert.equal((await action('SUBMITTED')).ok,true);
  assert.equal((await action('COMPLETE')).training_verified,false);
  assert.equal((await record(env,{...identity,run_id:55},body,opts)).status,'MIMO_KAGGLE_BUNDLE_ALREADY_USED');
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM mimo_kaggle_cycles').get().n,1);
});
test('unverified identity, quota, private version, review and wrong draft never reserve',async t=>{
  const {env,sqlite,identity,body,opts}=setup(t);
  for(const change of [{sha:'0'.repeat(40)},{run_id:null},{event_name:'pull_request'},{ref:'refs/heads/other'},{workflow_ref:'other'}])
    assert.equal((await record(env,{...identity,...change},body,opts)).ok,false);
  for(const change of [{remaining_seconds:3599},{remaining_seconds:108001},{observed_at:1},{private:false},
    {dataset_version:2},{lessons_sha256:hex('3')},{kernel_id:'owner/other'}])
    assert.equal((await record(env,identity,{...body,...change},opts)).ok,false);
  for(const change of [{review_key_sha256:hex('a')},{new_verified_examples:19},{dataset_slug:'other/test'},
    {zero_cost_only:false},{activation_authorized:true},{holdout_sha256:hex('c')},{independent_review_verified:false}])
    assert.equal((await record(env,identity,{...body,bundle:{...body.bundle,...change}},opts)).ok,false);
  for(const change of [{MEL_RUNTIME_ENV:'preview'},{MEL_MIMO_KAGGLE_ENABLED:'false'}])
    assert.equal((await record({...env,...change},identity,body,opts)).ok,false);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM mimo_kaggle_cycles').get().n,0);
});
test('owner and maintenance STOP are checked again in the reservation SQL',async t=>{
  const {env,sqlite,identity,body,opts}=setup(t);
  assert.equal((await record(env,identity,body,{...opts,control:async()=>null})).ok,false);
  let i=0;
  assert.equal((await record(env,identity,body,{...opts,control:async()=>++i===1?opts.control():null})).ok,false);
  sqlite.exec("UPDATE dev_bridge_state SET metadata_json='changed'");
  assert.equal((await record(env,identity,body,opts)).ok,false);
  sqlite.exec("UPDATE dev_bridge_state SET metadata_json='{}'; INSERT INTO dev_bridge_state VALUES('mel-global-maintenance-fence',1,'PAUSED','{}')");
  assert.equal((await record(env,identity,body,opts)).ok,false);
});
test('new distinct approval cannot overlap a running job or bypass rolling 24h',async t=>{
  const {env,sqlite,identity,body,opts}=setup(t);
  assert.equal((await record(env,identity,body,opts)).ok,true);
  const b={...body,draft_id:'mimo-daily-draft:'+'d'.repeat(64),kernel_id:'owner/mel-mimo-'+'c'.repeat(16),
    bundle:{...body.bundle,dataset_sha256:hex('9'),manifest_sha256:hex('8'),approval_request_sha256:hex('c')}};
  const run=ms=>record(env,{...identity,run_id:88},{...b,observed_at:ms},{...opts,now:ms,
    readDraft:async()=>({...await opts.readDraft(),draft_id:b.draft_id})});
  assert.equal((await run(now+day)).status,'MIMO_KAGGLE_RUN_ACTIVE');
  sqlite.exec("UPDATE mimo_kaggle_cycles SET status='COMPLETE'");
  assert.equal((await run(now+day-1)).status,'MIMO_KAGGLE_DAILY_INTERVAL');
  assert.equal((await run(now+day)).ok,true);
});
test('ordinary anonymous or owner request is never an OIDC job',async t=>{
  const {env}=setup(t);
  for(const headers of [{},{Authorization:'Bearer fixture'},{'x-mel-github-oidc':'not-a-jwt'}]){
    const response=await handleKaggleCycle(new Request('https://localhost/',{method:'POST',headers,body:'{}'}),env);
    assert.equal(response.status,401);
  }
});

test('post-reservation STOP, rearm, expiry and maintenance invalidate final claim',async t=>{
  const {env,sqlite,identity,body,opts}=setup(t);
  assert.equal((await record(env,identity,body,opts)).ok,true);
  const claim=opt=>record(env,identity,{action:'CLAIM',kernel_id:body.kernel_id},{...opts,...opt});
  assert.equal((await claim({now:now+120001})).ok,false);
  assert.equal((await claim({control:async()=>null})).ok,false);
  sqlite.exec("UPDATE dev_bridge_state SET last_seen=21");
  assert.equal((await claim({control:async()=>['mel-autonomy-control',21,'RUNNING','{}']})).ok,false);
  sqlite.exec("UPDATE dev_bridge_state SET last_seen=20; INSERT INTO dev_bridge_state VALUES('mel-global-maintenance-fence',1,'PAUSED','{}')");
  assert.equal((await claim({})).ok,false);
  assert.equal(sqlite.prepare('SELECT status FROM mimo_kaggle_cycles').get().status,'RESERVED');
});

test('signed job JWT binds the protected environment, attempt and workflow commit',async t=>{
  const {generateKeyPairSync,sign}=await import('node:crypto');
  const {verifyGitHubActionsOidcToken}=await import('../src/security/github-actions-oidc.js');
  const {identity}=setup(t);
  const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const iss='https://token.actions.githubusercontent.com',aud='mel-mimo-kaggle-v1';
  const jwks_uri=iss+'/fixture-keys';
  const jwk={...publicKey.export({format:'jwk'}),kid:'fixture',alg:'RS256'};
  const fetchImpl=async url=>{
    if(url===iss+'/.well-known/openid-configuration')return Response.json({issuer:iss,jwks_uri});
    assert.equal(url,jwks_uri);return Response.json({keys:[jwk]});
  };
  const b64=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
  function token(values){
    const claims={...identity,iss,aud,exp:now/1000+60,environment:'preview',run_attempt:'1',workflow_sha:identity.sha,...values};
    const input=b64({alg:'RS256',kid:'fixture'})+'.'+b64(claims);
    return input+'.'+sign('RSA-SHA256',Buffer.from(input),privateKey).toString('base64url');
  }
  const opts={now,env:{MEL_GITHUB_REPOSITORY:identity.repository},fetchImpl,audience:aud,
    requiredFirstAttemptEnvironment:'preview',allowedWorkflows:['mimo-kaggle-reviewed.yml'],
    allowedWorkflowBranches:['main'],allowedEvents:['schedule','workflow_dispatch']};
  const verified=await verifyGitHubActionsOidcToken(token({}),opts);
  assert.equal(verified.run_id,42);
  for (const change of [{environment:undefined},{environment:'prod'},{run_attempt:'2'},
    {workflow_sha:'f'.repeat(40)},{workflow_sha:undefined},{job_workflow_ref:'other'},
    {workflow_ref:'other'},{ref:'refs/heads/dev'},{event_name:'pull_request'},{aud:'other'}])
    await assert.rejects(verifyGitHubActionsOidcToken(token(change),opts),/GITHUB_OIDC_/);
});
