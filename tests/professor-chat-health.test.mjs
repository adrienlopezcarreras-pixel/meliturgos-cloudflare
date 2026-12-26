import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import router from '../src/router.js';
import { onRequestGet } from '../src/pages/full-interface-v2.js';

// Run the delivered client with a controlled network. Exercise both sources
// of LOCAL_ONLY and a user refresh while the registry read is still pending.
async function client({strict=false,tab=false,state='OK',slow=false}={}){
  const html = await (await onRequestGet()).text();
  const src = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const between = (start,end)=>{
    const i=src.indexOf(start),j=src.indexOf(end,i+1);
    assert.ok(i>=0 && j>i,start);
    return src.slice(i,j);
  };
  const make=()=>({textContent:'',innerHTML:'',appendChild(){},addEventListener(){}});
  const nodes=new Map();
  const qs=id=>{if(!nodes.has(id))nodes.set(id,make());return nodes.get(id)};
  qs('#melLocalChat').checked=tab;
  const calls=[];
  const gate=Promise.withResolvers();
  const capabilities=[{id:'memory.read',health:'HEALTHY',name:'Mémoire'}];
  const ctx=vm.createContext({
    qs,document:{createElement:make,createDocumentFragment:make},esc:String,
    refreshPcMode(){},loadAutonomy:async()=>{},renderRoadmapSummary(){},
    jfetch:async url=>{
      calls.push(url);
      const refreshed=url.includes('refresh=1');
      if(url.includes('dashboard-summary'))return {
        state,automatic_health_refresh:strict===null?undefined:!strict,health_refreshed:refreshed,capabilities:{total:1,usable:1},
        ...(refreshed && url.includes('chat_health=1')?{chat_health:capabilities}:{})
      };
      if(slow&&!refreshed)await gate.promise;
      return {health_refreshed:refreshed,capabilities};
    },
  });
  vm.runInContext([
    between('let roadmapCache=', 'const PANEL_TTL_MS='),
    'const PANEL_TTL_MS=30000,panelLoadedAt=new Map();',
    between('async function loadCapabilitiesData(', 'function renderCapabilitySummary('),
    between('function finiteMetric(', 'function renderRoadmapSummary('),
    between('function renderCapabilityOverview(', 'async function setUnifiedMode('),
    between('async function boot(){','function toggleLearningDetails('),
  ].join('\n'),ctx);
  return {ctx,qs,calls,gate};
}

for (const policy of [{strict:null},{strict:true},{tab:true},{strict:true,tab:true}]) {
  test('Professor local chat avoids redundant capability loads; explicit Skills refresh remains available '+JSON.stringify(policy),async()=>{
    const {ctx,qs,calls}=await client(policy);
    await Promise.all([ctx.loadPanel('chat'),ctx.boot()]);
    assert.deepEqual(calls,['/api/gen2/dashboard-summary?refresh=0']);
    assert.doesNotMatch(qs('#globalState').textContent,/Système prêt/);
    await ctx.loadPanel('chat');
    assert.equal(calls.length,1);
    const data=await ctx.loadCapabilitiesData(true);
    assert.equal(calls.at(-1),'/api/gen2/capabilities?refresh=1');
    assert.equal(data.health_refreshed,true);
  });
}

test('Professor boot issues one real dashboard health refresh without the removed chat list',async()=>{
  const {ctx,qs,calls}=await client();
  await Promise.all([ctx.loadPanel('chat'),ctx.boot()]);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls.filter(s=>s.includes('refresh=1')),['/api/gen2/dashboard-summary?refresh=1']);
  assert.match(qs('#globalState').textContent,/Système prêt/);
});
test('a late registry response cannot replace a user refresh or mask a dashboard error',async()=>{
  const {ctx,qs,gate}=await client({tab:true,state:'ERROR',slow:true});
  const opening=ctx.loadCapabilitiesData(false);
  await ctx.boot();
  await ctx.loadCapabilitiesData(true);
  gate.resolve();
  await opening;
  assert.match(qs('#globalState').textContent,/Attention requise/);
  assert.equal((await ctx.loadCapabilitiesData(false)).health_refreshed,true);
});

test('dashboard includes the minimal chat health list only on an explicit refresh',async t=>{
  const env={MELITURGOS_USER:'fixture',MELITURGOS_PASSWORD:crypto.randomUUID()};
  const authorization='Basic '+Buffer.from('fixture:'+env.MELITURGOS_PASSWORD).toString('base64');
  t.mock.method(globalThis,'fetch',async()=>{throw Error('offline test')});
  for(const query of ['refresh=0&chat_health=1','refresh=1','refresh=1&chat_health=1']){
    env.MEL_INFERENCE=query.startsWith('refresh=0')?'LOCAL_ONLY':undefined;
    const response=await router.fetch(new Request('https://mel.test/api/gen2/dashboard-summary?'+query,{headers:{authorization}}),env,{});
    assert.equal(response.status,200);
    const data=await response.json();
    assert.equal(data.automatic_health_refresh,env.MEL_INFERENCE!=='LOCAL_ONLY');
    if(query!=='refresh=1&chat_health=1')assert.equal('chat_health' in data,false);
    else{
      assert.equal(data.chat_health.length,data.capabilities.total);
      assert.ok(data.chat_health.length>0);
      for(const row of data.chat_health)assert.ok(Object.keys(row).every(k=>['id','name','description','enabled','health'].includes(k)));
    }
  }
});

test('chat no longer contains duplicated capability diagnostics; Skills still exposes them',async()=>{
  const html=await (await onRequestGet()).text();
  const panel=html.slice(html.indexOf('data-panel="chat"><div'),html.indexOf('data-panel="skills"'));
  assert.ok(panel.indexOf('id="chatInput"')>0);
  assert.doesNotMatch(panel,/id="chatCapabilityHelp"|id="chatCapRefresh"|id="chatCapList"|Ce que je sais faire/);
  assert.match(html,/id="refreshSkills"/);
  assert.match(html,/id="skillsList"/);
});
