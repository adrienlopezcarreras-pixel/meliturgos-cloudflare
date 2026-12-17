import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/visual-final-entry.js';
import { migrate } from '../src/persistence/migrations.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { assertPermissionGrant } from '../src/security/permission-broker.js';
import { grantNeuronBonus, readNeuronBonusTotal, readNeuronBudget } from '../src/augmentio/neuron-budget.js';
import { bindLocalPcWorkersAi } from '../src/models/local-pc-model.js';
import { isMax2LocalOnly, isMax2LocalMission } from '../src/evolution/max2-local-only-policy.js';
import { runAutonomyRuntimeTick } from '../src/evolution/autonomy-runtime.js';
import { setAutonomyControl } from '../src/evolution/autonomy-control.js';

async function fixture(t, {online=false, bonus=0, spent=11718, policy='LOCAL_ONLY'}={}) {
  const DB=sqliteD1();
  t.after(()=>DB.close());
  const now=Date.now();
  await migrate(DB);
  await readNeuronBudget(DB);
  await DB.prepare('INSERT INTO mel_ai_neuron_budget(day,neurons,calls,refused) VALUES(?,?,14,10)')
    .bind(new Date(now).toISOString().slice(0,10),spent).run();
  if (bonus) await grantNeuronBonus(DB,{id:'reserve',neurons:bonus,expiresAt:now+60000});
  let cloud=0;
  const AI={async run(){cloud++;return {response:'Réponse cloud de contrôle.'};}};
  const env={DB,AI,MEL_CLOUD_AI:AI,MEL_INFERENCE:policy,MELITURGOS_USER:'owner',MELITURGOS_PASSWORD:'pw'};
  if (online) {
    await DB.prepare(`INSERT INTO computer_devices(id,token_hash,name,platform,capabilities,allowed_apps,halted,created_at,last_seen_at,metadata)
      VALUES('pc','h','PC','windows','[]','["powershell"]',0,0,?,?)`)
      .bind(now, JSON.stringify({remote_access_enabled:true,local_compute_enabled:true,engine_heartbeat_at:now})).run();
    await assertPermissionGrant(env,{owner:'owner',scope:'companion:powershell',resource:'pc',deviceId:'pc'},now);
    await DB.prepare(`INSERT INTO permission_grants(grant_id,owner_id,scope,resource,device_id,status,issued_by,created_at,expires_at,idempotency_key,request_hash)
      VALUES('00000000-0000-0000-0000-000000000001','owner','companion:powershell','pc','pc','ACTIVE','owner',?,?,'k','h')`)
      .bind(now,now+60000).run();
  }
  const commands=()=>DB.prepare('SELECT * FROM computer_commands').all().then(r=>r.results);
  const counters=async()=>({...(await readNeuronBudget(DB)),bonus:await readNeuronBonusTotal(DB),cloud});
  const before=await counters();
  const chat=async body=>{
    const req=new Request('https://mel.test/api/chat',{method:'POST',
      headers:{authorization:'Bearer pw','content-type':'application/json'},body:JSON.stringify(body)});
    const res=await worker.fetch(req,env,{waitUntil(){}});
    const rows=(await res.text()).trim().split('\n').map(s=>JSON.parse(s));
    return {status:res.status,last:rows.at(-1),deltas:rows.filter(r=>r.type==='delta').map(r=>r.text).join('')};
  };
  return {env,commands,counters,before,chat};
}

for (const stream of [false,true]) test('strict local answers without a cloud quota for '+(stream?'streaming':'JSON'),async t=>{
  const {chat,counters,before,commands,env}=await fixture(t,{online:true});
  const text='Combien font 17 fois 23 ?';
  const promise=chat({text,stream,conversation_id:'arithmetique'});
  const until=Date.now()+5000;
  let row;
  while (!row && Date.now()<until) {
    await new Promise(resolve=>setTimeout(resolve,10));
    [row]=await commands();
  }
  assert.ok(row);
  const plan=JSON.parse(row.plan_json);
  assert.equal(plan.steps[0].payload.require_local_powershell_permission,true);
  const stdout=JSON.stringify({model:'qwen3:8b',text_b64:Buffer.from('Le produit vaut 391.').toString('base64')});
  await env.DB.prepare("UPDATE computer_commands SET status='SUCCEEDED', result_json=? WHERE id=?")
    .bind(JSON.stringify({outputs:[{exit_code:0,stdout}]}),row.id).run();
  const answer=await promise;
  assert.equal(answer.status,200);
  assert.equal(stream?answer.deltas:answer.last.text,'Le produit vaut 391.');
  assert.equal(answer.last.model,'pc:qwen3:8b');
  assert.equal(stream?answer.last.archived:answer.last.archive_saved,true);
  assert.equal((await commands()).length,1);
  assert.deepEqual(await counters(),before);
  assert.equal(env.AI,env.MEL_CLOUD_AI);
});

for (const opts of [{},{bonus:3000},{spent:0},{policy:'local-pc'},{policy:null}]) {
  test('offline PC keeps the original reason, quota and reserve '+JSON.stringify(opts),async t=>{
    const {chat,counters,before,commands}=await fixture(t,opts);
    const explicit=opts.policy===null?{use_companion_compute:true}:{};
    for (const [text,stream] of [['Combien font 17 fois 23 ?',false],['Peux-tu faire ça ?',true],['Bonjour !',true]]) {
      const answer=await chat({text,stream,...explicit});
      assert.equal(answer.last.code,'COMPANION_OFFLINE_OR_NOT_AUTHORIZED');
      assert.deepEqual(await counters(),before);
    }
    assert.equal((await commands()).length,0);
  });
}

test('no local opt-in, incompatible inference and cloud-only requests never acquire permission',async t=>{
  const {chat,counters,before,commands}=await fixture(t,{online:true,bonus:2000});
  for (const [options,code] of [[{use_companion_compute:false},'LOCAL_COMPUTE_DISABLED'],
    [{parallel:true},'LOCAL_ONLY_PARALLEL_UNAVAILABLE'],[{lora_mode:'uncensored'},'LOCAL_ONLY_ADAPTER_UNAVAILABLE']]) {
    const result=await chat({text:'Bonjour !',...options});
    assert.equal(result.last.code,code);
  }
  assert.equal((await commands()).length,0);
  assert.deepEqual(await counters(),before);
});

test('a later cloud turn keeps the normal meter and budget denial',async t=>{
  const f=await fixture(t,{policy:null});
  const strict=await f.chat({text:'Bonjour !',use_companion_compute:true,stream:true});
  assert.equal(strict.last.code,'COMPANION_OFFLINE_OR_NOT_AUTHORIZED');
  assert.deepEqual(await f.counters(),f.before);
  const cloud=await f.chat({text:'Bonjour !',use_companion_compute:false,stream:true});
  assert.equal(cloud.last.code,'WORKERS_AI_DAILY_NEURON_BUDGET_EXHAUSTED');
  assert.ok((await f.counters()).refused>f.before.refused);
  assert.equal((await f.counters()).cloud,0);
});

test('a local-only development turn cannot lose its veto or supply a Council vote',async t=>{
  const {env,counters,before}=await fixture(t,{bonus:1000});
  assert.equal(isMax2LocalOnly(env),true);
  assert.equal(isMax2LocalMission(env,{}),true);
  assert.equal(isMax2LocalOnly({}),false);
  let attempts=0;
  const run=async()=>{attempts++;return {ok:false,code:'LOCAL_QUEUE_TIMEOUT'};};
  bindLocalPcWorkersAi(env,run);
  bindLocalPcWorkersAi(env,run);
  assert.equal(env.MEL_INFERENCE,'LOCAL_ONLY');
  assert.equal(env.MEL_CLOUD_AI,undefined);
  await assert.rejects(env.AI.run('model',{prompt:'Test'}),{code:'LOCAL_QUEUE_TIMEOUT'});
  await assert.rejects(env.AI.run('model',{prompt:'Vote',neuron_reserve:true}),{code:'LOCAL_ONLY_CLOUD_INFERENCE_DENIED'});
  assert.equal(attempts,1);
  assert.deepEqual(await counters(),before);
});

test('legacy local work waits for the PC rather than cloud reset',async t=>{
  const {env,counters,before}=await fixture(t);
  await setAutonomyControl(env.DB,{paused:false,actor:'test',reason:'test'});
  const result=await runAutonomyRuntimeTick(env,{localPcReady:async()=>({ok:false,code:'COMPANION_OFFLINE_OR_NOT_AUTHORIZED'})});
  assert.equal(result.status,'WAITING_LOCAL_PC');
  assert.equal(result.progress.block_reason,'COMPANION_OFFLINE_OR_NOT_AUTHORIZED');
  assert.equal(result.advanced,false);
  assert.deepEqual(await counters(),before);
});

test('ambiguous questions skip the cloud classifier when the streamed PC path is ready',async t=>{
  const {injectEvolutionPreflightCapability}=await import('../src/evolution/chat-intent.js');
  const {env,counters,before}=await fixture(t,{online:true,policy:null});
  const text='Peux-tu faire ça ?';
  const ask=async body=>injectEvolutionPreflightCapability(new Request('https://mel.test/api/chat',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text,stream:true,...body})
  }),env);
  await ask({});
  assert.deepEqual(await counters(),before);
  await ask({use_companion_compute:false});
  assert.equal((await counters()).cloud,1,'control confirms this question reaches the classifier in cloud mode');
});

test('deterministic actions still return their real result with cloud AI unavailable',async t=>{
  const f=await fixture(t,{bonus:500});
  const result=await f.chat({text:'Combien de conversations avons-nous échangées ?'});
  assert.equal(result.last.model,'d1-statistics');
  assert.equal(result.last.archive_saved,true);
  assert.deepEqual(await f.counters(),f.before);
});

test('JSON conversion refuses incomplete or invalid local replies',async()=>{
  const {localChatJson}=await import('../src/api/chat-local-policy.js');
  const fragment=JSON.stringify({type:'delta',text:'partiel'});
  for (const raw of [fragment,fragment+'\n{',fragment+'\n'+JSON.stringify({type:'error',code:'LOCAL_MODEL_FAILED'})]) {
    const response=await localChatJson(new Response(raw),'turn');
    assert.equal(response.status,503);
    assert.equal((await response.json()).ok,false);
  }
});

test('one validated local quota rule reaches MEL learning',async()=>{
  const {BOOTSTRAP_CORRECTIONS}=await import('../src/learning/bootstrap-corrections.js');
  const {validateAgentExperience}=await import('../src/learning/agent-xp-protocol.js');
  const entries=BOOTSTRAP_CORRECTIONS.filter(c=>c.id==='codex-isolate-local-requests-from-cloud-quota-20261217');
  assert.equal(entries.length,1);
  assert.equal(validateAgentExperience(entries[0]).ok,true);
});
