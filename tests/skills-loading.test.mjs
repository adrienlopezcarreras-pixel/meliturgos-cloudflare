import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { onRequestGet } from '../src/pages/full-interface-v2.js';

async function client() {
  const page=await (await onRequestGet()).text();
  const script=page.match(/<script>([\s\S]*?)<\/script>/)[1];
  function section(start,end){
    const i=script.indexOf(start),j=script.indexOf(end,i+1);
    assert.ok(i>=0&&j>i,start);
    return script.slice(i,j);
  }
  const make=()=>({textContent:'Chargement…',appendChild(){}});
  const nodes=new Map();
  function qs(id){if(!nodes.has(id))nodes.set(id,make());return nodes.get(id);}
  const data={
    registry:{result:[{skill_id:'active',state:'verified',evidence:[{status:'pass'}]},{skill_id:'not-proven',state:'verified'}]},
    health:{capabilities:[{id:'memory.read',health:'HEALTHY'}]},
    progress:{xp:37,level:2}
  };
  const ctx=vm.createContext({
    qs,document:{createElement:make,createDocumentFragment:make},esc:String,
    loadCapabilitiesData:async()=>data.health,
    jfetch:async(url,opts)=>{
      if(url==='/api/learning/progress')return data.progress;
      assert.equal(url,'/api/gen2/capabilities/execute');
      assert.deepEqual(JSON.parse(opts.body),{id:'skill.list',input:{active_only:true}});
      return data.registry;
    }
  });
  vm.runInContext([
    section('function capabilityHealthGood(', 'async function loadCapabilitySummary('),
    section('function finiteMetric(', 'function setMetric('),
    section('async function loadActiveSkillRegistry(', "qs('#refreshSkills').onclick")
  ].join('\n'),ctx);
  return {data,load:()=>ctx.loadSkills(true),read:name=>qs('#skills'+name).textContent};
}

test('Skills keeps verified entries and XP when the capability endpoint fails, clearing obsolete health',async()=>{
  const {data,load,read}=await client();
  await load();
  assert.equal(read('Healthy'),1);
  data.progress={xp:42};
  data.health=Promise.reject(Error('HTTP 403'));
  await assert.rejects(load(),/403/);
  assert.equal(read('Learned'),1);
  assert.equal(read('Xp'),'42');
  assert.match(read('LearningState'),/VÉRIFIÉ/);
  assert.equal(read('Healthy'),'—');
  assert.doesNotMatch(read('ProviderSummary'),/1\/1/);
  assert.match(read('List'),/403/);
});

test('Restricted audit and malformed responses cannot leave loading, claim zero or reuse verified entries',async()=>{
  const {data,load,read}=await client();
  for(const payload of [{},{ok:false,result:[]},{result:null}]){
    data.registry=payload;
    await load();
    assert.equal(read('Healthy'),1);
    assert.equal(read('Learned'),'—');
    assert.equal(read('Xp'),'37');
    assert.match(read('LearningState'),/INDISPONIBLE/);
  }
  data.registry={result:[]};
  await load();
  assert.equal(read('Learned'),0);
  data.health=Promise.reject(Error('HTTP 401'));
  data.registry=Promise.reject(Error('HTTP 403'));
  data.progress=Promise.reject(Error('HTTP 401'));
  await assert.rejects(load(),/401/);
  assert.match(read('LearningState'),/INDISPONIBLE/);
  assert.doesNotMatch(read('LearningSummary'),/37|vérifiée|Chargement/);
  assert.match(read('LearnedList'),/403/);
  assert.equal(read('Xp'),'—');
  data.health={};
  await assert.rejects(load());
  assert.equal(read('Failed'),'—');
});

test('An older refresh finishing late cannot replace a more recent Skills observation',async()=>{
  const {data,load,read}=await client();
  const first=Promise.withResolvers();
  data.registry=first.promise;
  const older=load();
  data.registry={result:[]};
  data.progress={xp:51};
  await load();
  first.reject(Error('old'));
  await older;
  assert.equal(read('Learned'),0);
  assert.equal(read('Xp'),'51');
  assert.match(read('LearningState'),/VÉRIFIÉ/);
});
