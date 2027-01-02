import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from './helpers/sqlite-d1.mjs';
import {handleChatObjective} from '../src/api/chat-objective-api.js';

function setup(t){
  const DB=sqliteD1();
  t.after(()=>DB.close());
  return async (id,body,owner='fixture')=>{
    const route='https://mel.test/api/chat/objective'+(body?.text?'':body?'/step':'?conversation_id='+encodeURIComponent(id));
    const r=await handleChatObjective(new Request(route,body?{
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({conversation_id:id,...body})
    }:{}),{DB,MELITURGOS_USER:owner});
    return {status:r.status,...await r.json()};
  };
}
test('independent chats can create, restore and edit objectives without displacing another conversation',async t=>{
  const api=setup(t);
  const a=await api('first',{text:'Mission : lire le fichier puis vérifier son contenu'});
  const b=await api('second',{text:'Mission : corriger les tests puis construire le livrable'});
  assert.equal((await api('first')).plan?.id,a.plan.id);
  assert.equal((await api('second')).plan?.id,b.plan.id);
  assert.equal((await api('third')).plan,null);
  assert.equal((await api('second',undefined,'other')).plan,null);
  const change={plan_id:a.plan.id,expected_updated_at:a.plan.updated_at,step_id:'s1',state:'done'};
  assert.equal((await api('second',change)).status,409);
  const edited=await api('first',change);
  assert.equal(edited.plan.steps[0].state,'done');
  assert.ok(edited.plan.updated_at>a.plan.updated_at);
  assert.equal((await api('first',change)).status,409);
  assert.equal((await api('second')).plan.steps[0].state,'doing');
});
test('a replaced plan rejects a stale click and capacity or invalid transitions return real errors',async t=>{
  const api=setup(t);
  const a=await api('A',{text:'Objectif : lire un document'});
  const b=await api('A',{text:'Mission : lire un fichier puis écrire le rapport'});
  assert.notEqual(a.plan.id,b.plan.id);
  assert.equal((await api('A',{plan_id:a.plan.id,step_id:'s1',state:'done'})).status,409);
  assert.equal((await api('A',{step_id:'unknown',state:'done'})).status,400);
  assert.equal((await api('A',{step_id:'s1',state:'completed'})).status,400);
  for(let n=0;n<6;n++)assert.equal((await api('A',{label:'étape '+n})).status,200);
  assert.equal((await api('A',{label:'étape de trop'})).status,409);
  assert.equal((await api('A')).plan.steps.length,8);
});
test('long conversation keys are rejected instead of colliding with another conversation',async t=>{
  const api=setup(t);
  assert.equal((await api('z'.repeat(129),{text:'Fais le rapport'})).status,400);
  assert.equal((await api('z'.repeat(128))).plan,null);
});

test('three tabs keep their objectives under 300 replacements, same-clock writes and competing edits', async t=>{
  const api=setup(t);
  const ids=['a','b','c'];
  for(let n=0;n<100;n++){
    const plans=await Promise.all(ids.map(id=>api(id,{text:'Mission : dossier '+id+' numéro '+n})));
    for(const [i,id] of ids.entries()) {
      const current=(await api(id)).plan;
      assert.equal(current?.id,plans[i].plan?.id);
      assert.equal(current?.conversation_id,id);
      const changes=await Promise.all(['done','todo'].map(state=>api(id,{
        step_id:'s1',state,plan_id:current.id,expected_updated_at:current.updated_at
      })));
      assert.deepEqual(changes.map(r=>r.status).sort(),[200,409]);
    }
  }
});

test('failed replacement rolls the transaction back and a missing database is not an empty plan',async t=>{
  const DB=sqliteD1();t.after(()=>DB.close());
  const {readActiveObjective,saveObjective}=await import('../src/api/chat-objective-api.js');
  const first=await saveObjective({DB},{text:'Créer un document',conversationId:'abc',now:1});
  await DB.prepare("CREATE TRIGGER reject_test BEFORE INSERT ON mel_chat_objectives BEGIN SELECT RAISE(ABORT,'fail'); END").run();
  await assert.rejects(saveObjective({DB},{text:'Remplacer le document',conversationId:'abc',now:1}));
  assert.equal((await readActiveObjective({DB},'abc')).id,first.id);
  const r=await handleChatObjective(new Request('https://mel.test/api/chat/objective'),{});
  assert.equal(r.status,503);
});

test('corrupt objective steps are reported and never overwritten by a step update',async t=>{
  const DB=sqliteD1();t.after(()=>DB.close());
  const env={DB};
  const {saveObjective}=await import('../src/api/chat-objective-api.js');
  const plan=await saveObjective(env,{text:'Créer un document',conversationId:'abc'});
  const request=async(method,path,body)=>{
    const response=await handleChatObjective(new Request('https://mel.test'+path,body?{
      method,headers:{'content-type':'application/json'},body:JSON.stringify(body),
    }:{method}),env);
    return {status:response.status,...await response.json()};
  };
  for(const corrupt of ['[broken','null','{}']){
    await DB.prepare('UPDATE mel_chat_objectives SET steps = ? WHERE id = ?').bind(corrupt,plan.id).run();
    const read=await request('GET','/api/chat/objective?conversation_id=abc');
    assert.equal(read.status,500);
    assert.equal(read.code,'OBJECTIVE_STEPS_CORRUPT');
    const update=await request('POST','/api/chat/objective/step',{conversation_id:'abc',label:'nouvelle étape'});
    assert.equal(update.status,500);
    assert.equal(update.code,'OBJECTIVE_STEPS_CORRUPT');
    assert.equal(await DB.prepare('SELECT steps FROM mel_chat_objectives WHERE id = ?').bind(plan.id).first('steps'),corrupt);
  }
  await DB.prepare('UPDATE mel_chat_objectives SET steps = ? WHERE id = ?').bind('[]',plan.id).run();
  assert.deepEqual((await request('GET','/api/chat/objective?conversation_id=abc')).plan.steps,[]);
});
