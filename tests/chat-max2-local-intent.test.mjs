import test from 'node:test';
import assert from 'node:assert/strict';
import { handleChatRequest } from '../src/index.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { codeChatTransport } from './helpers/code-chat-transport.mjs';
import { injectEvolutionPreflightCapability, inferAutonomyControlIntent, max2ReadKind } from '../src/evolution/chat-intent.js';
import { formatVerifiedAutonomyRuntimeResponse } from '../src/api/response-grounding.js';
import { suppliedProgrammingExample } from '../src/api/chat-routing-context.js';

async function chat(t) {
  const DB = sqliteD1({maintenanceFence:true});
  t.after(() => DB.close());
  const metadata = JSON.stringify({paused:false, max_autonomy:true, owner_control_version:7, source:'test'});
  await DB.prepare('INSERT INTO dev_bridge_state VALUES(?,?,?,?)').bind('mel-autonomy-control',1,'MAX_AUTONOMY',metadata).run();
  const outside = [];
  const trap = async () => { outside.push(true); throw Error('UNEXPECTED_OUTBOUND'); };
  t.mock.method(globalThis, 'fetch', trap);
  const env = { DB, AI:{run:trap}, MEL_CLOUD_AI:{run:trap}, MEL_LOCAL_PC_MODEL:'qwen2.5:1.5b' };
  const calls = await codeChatTransport(env, 'assert.equal(somme(2, 3), 5);');
  const ask = async (text,stream=false) => {
    const res = await handleChatRequest(new Request('https://mel.test/api/chat',{
      method:'POST', headers:{'content-type':'application/json'},
      body:JSON.stringify({text,stream, use_companion_compute:true,
        intent_context:{surface:'mel-full',role:'developer',requested_mode:'code'}}),
    }), env, {authorized:true});
    const body = await res.text();
    assert.equal(res.status,200,body.slice(-180));
    assert.doesNotMatch(body,/AI_BINDING_MISSING|LOCAL_ONLY_ACTION_UNAVAILABLE/);
    assert.deepEqual(outside,[]);
    assert.equal((await DB.prepare('SELECT metadata_json FROM dev_bridge_state WHERE bridge_id=?').bind('mel-autonomy-control').first()).metadata_json,metadata);
    assert.equal((await DB.prepare('SELECT COUNT(*) AS n FROM dev_jobs').first()).n,0);
    return body;
  };
  return {ask,calls};
}

for (const stream of [false,true]) {
  test('write an example test with the local coder, no tool or development job, stream='+stream, async t => {
    const {ask,calls} = await chat(t);
    const body = await ask('Écris un test unitaire en JavaScript pour la fonction somme.',stream);
    assert.match(body,/assert\.equal/);
    assert.match(body,/qwen2\.5-coder:7b/);
    assert.equal((await calls()).length,1);
  });

  test('MAX mandate request reads effective scope without fabricating a grant, stream='+stream,async t=>{
    const {ask,calls} = await chat(t);
    const body = await ask(stream ? 'tu le mandat complet pour temriner lamission' :
      'je veux que MAX aie tous les mandats tout le temps',stream);
    assert.match(body,/mandat/i);
    assert.match(body,/mission entière/);
    assert.match(body,/autonomy.status/);
    assert.equal((await calls()).length,0);
  });
}

test('standalone exercises and real actions keep separate routes',()=>{
  for (const text of ['Crée une fonction Python qui additionne deux nombres.',
      'Écris des tests unitaires pour somme', 'Donne-moi un exemple de test en TypeScript']) {
    assert.equal(suppliedProgrammingExample(text),true,text);
  }
  for(const text of ['Écris un test unitaire dans tests/demo.test.mjs', 'Lance les tests unitaires',
      'Écris un test unitaire et exécute-le', 'Crée un test JavaScript dans mon dépôt',
      'Écris une fonction Python puis publie le résultat', 'Crée un test de personnalité',
      'Écris les tests unitaires du module MEL', 'Écris un test unitaire puis lance la CI']) {
    assert.equal(suppliedProgrammingExample(text),false,text);
  }
});

test('mandate wording never captures separate launch, stop, repository or personal requests',()=>{
  for(const text of ['tu le mandat complet pour temriner lamission', 'Tu as le mandat complet pour faire toute la mission de A à Z', 'Quels mandats a MAX2 ?', 'Donne tous les mandats à MAX.',
      'Je veux que MAX ait tous les mandats tout le temps','Mandat local Teacher MAX2']){
    assert.equal(max2ReadKind(text),'mandate',text);
    assert.equal(inferAutonomyControlIntent(text)?.id,'autonomy.status',text);
  }
  for(const text of ['Relance MAX','Arrête MAX2', 'Modifie le module de mandats de MAX2',
      'Le mandat de Max chez son avocat', 'Donne les mandats à MAX puis lance le cycle']) {
    assert.notEqual(max2ReadKind(text),'mandate',text);
  }
  assert.equal(inferAutonomyControlIntent('Relance MAX')?.id,'autonomy.tick');
  assert.equal(inferAutonomyControlIntent('Arrête MAX2')?.id,'autonomy.pause');
});

test('mandate answers distinguish observed scope, expiry, blocked plan and owner stop',()=>{
  const status=(control,work)=>formatVerifiedAutonomyRuntimeResponse({control,work},{operation:'status',max2Read:'mandate'});
  const work={max2:{runtime_enabled:true},active_jobs:[{roadmap_id:'GEN2-30'}],
    access:{scope:'CANDIDATE_PENDING',message:'Teacher doit vérifier la version.',expires:Date.parse('2030-01-02T03:04:00Z')},
    coordination:{blocked:true,message:'Plan local incomplet.'}};
  const active=status({paused:false,max_autonomy:true},work);
  assert.match(active,/Teacher doit vérifier/);
  assert.match(active,/2030-01-02 03:04 UTC/);
  assert.match(active,/Plan local incomplet/);
  assert.doesNotMatch(active,/mandat permanent activé/i);
  const stopped=status({owner_stopped:true,paused:true},work);
  assert.match(stopped,/arrêt/i);
  assert.doesNotMatch(stopped,/2030|Teacher doit vérifier|Plan local incomplet/);
  assert.match(status({},{}),/confirmer/);
});

test('PC opt-out remains explicit in the streamed terminal event, no retries or network',async t=>{
  const DB=sqliteD1();
  t.after(()=>DB.close());
  const outside=[];
  const fail=async()=>{outside.push(true);throw Error('UNEXPECTED_INFERENCE');};
  t.mock.method(globalThis,'fetch',fail);
  const env={DB,AI:{run:fail},MEL_CLOUD_AI:{run:fail}};
  const calls=await codeChatTransport(env,'unused');
  const response=await handleChatRequest(new Request('https://mel.test/api/chat',{
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({text:'Explique la récursivité.',stream:true,use_companion_compute:false,
      intent_context:{surface:'mel-full',role:'developer',requested_mode:'code'}}),
  }),env,{authorized:true});
  const events=(await response.text()).trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(events.filter(e=>e.type==='error').map(e=>e.code),['LOCAL_COMPUTE_DISABLED']);
  assert.deepEqual(outside,[]);
  assert.equal((await calls()).length,0);
});

test('explicit MAX2 mission orders advance one cycle, questions and mandate reads do not',async()=>{
  for (const text of ['MAX2, termine la mission de A à Z','Termine la mission MAX2','Charge une nouvelle mission MAX2','MAX prends la prochaine mission']) {
    assert.equal(inferAutonomyControlIntent(text)?.id,'autonomy.tick',text);
    const request=new Request('https://mel.test/api/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text})});
    const body=await (await injectEvolutionPreflightCapability(request)).json();
    assert.deepEqual(body.capability,{id:'autonomy.tick',input:{}},text);
  }
  for(const text of ['Ne lance pas MAX2','Max2 termine la mission ?','Comment MAX2 termine la mission ?',
    'Tu as le mandat complet pour terminer la mission','Charge une nouvelle mission dans mon jeu'])
    assert.notEqual(inferAutonomyControlIntent(text)?.id,'autonomy.tick',text);
});

test('older servers surface an uncertain action without a retry on JSON or NDJSON',async()=>{
  const {MEL_CHAT_STREAM_SOURCE}=await import('../src/pages/mel-chat-stream.js');
  const {runInNewContext}=await import('node:vm');
  const code='LOCAL_ONLY_ACTION_UNAVAILABLE';
  for(const stream of [false,true]){
    let count=0;
    const fetch=async()=>{count++;return stream?
      new Response(JSON.stringify({type:'error',code})+'\n',{headers:{'content-type':'application/x-ndjson'}}):
      Response.json({code},{status:409});};
    const task=runInNewContext(MEL_CHAT_STREAM_SOURCE+'\nmelChatFetch({text:"MAX2"},{})',
      {fetch,AbortController,TextDecoder,document:{getElementById:()=>null,createElement:()=>({})},addMsg(){},setTimeout,clearTimeout});
    await assert.rejects(task,e=>{assert.match(e.message,/Activité/);assert.ok(!e.message.includes(code));return true;});
    assert.equal(count,1);
  }
});

test('a tool keyword with no operation can still use the local coder without remote inference',async t=>{
  const {ask,calls}=await chat(t);
  const body=await ask('Donne une analogie pour le terme test.',true);
  assert.match(body,/qwen2\.5-coder:7b/);
  assert.equal((await calls()).length,1);
});
