import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import router from '../src/router.js';
import { isDedicatedWorkMinute } from '../src/revenue/work-schedule.js';

const env={MELITURGOS_USER:'owner',MELITURGOS_PASSWORD:'fixture'};
const get=path=>router.fetch(new Request('https://mel.test'+path,{headers:{authorization:'Bearer fixture'}}),env,{});
const turn=()=>new Promise(resolve=>setImmediate(resolve));

for(const path of ['/about','/mel','/privacy','/privacy-policy','/public/wordpress-chat','/guest/fides','/fides','/fides/invite','/professor?mode=workshop','/revenue','/revenus','/veille','/test/contingence','/shardvault','/api/gen2/augmentio/fanout','/api/v1/augmentio/fanout']){
 test('autonomous HTML '+path,async()=>{
  const response=await get(path);
  assert.equal(response.status,200);
  assert.match(response.headers.get('content-type'),/text\/html/);
  const dom=new JSDOM(await response.text());
  try{
   const doc=dom.window.document;
   assert.ok(doc.title.trim());
   const ids=Array.from(doc.querySelectorAll('[id]'),n=>n.id);
   assert.equal(new Set(ids).size,ids.length);
   for(const script of doc.scripts)if(!script.type||script.type==='text/javascript')new Function(script.textContent);
   for(const a of doc.links)assert.ok(a.textContent.trim()||a.getAttribute('aria-label')||a.querySelector('img[alt]'));
  }finally{dom.window.close()}
 });
}
test('legacy professor redirects stay uncached',async()=>{
 for(const route of ['/professor-v1','/professor-legacy']){
  const r=await get(route);
  assert.equal(r.headers.get('location'),'/professor');
  assert.match(r.headers.get('cache-control'),/no-store/);
 }
});

async function isolated(t,path,handler){
 const dom=new JSDOM(await (await get(path)).text(),{runScripts:'outside-only',url:'https://mel.test'+path});
 const w=dom.window;
 t.after(()=>w.close());
 w.fetch=handler;
 for(const script of w.document.scripts) if(!script.type||script.type==='text/javascript') w.eval(script.textContent);
 await turn();
 return w;
}

test('WORK shows the server slot, clears stale totals and rejects unconfirmed installation',async t=>{
 let fail=false,writes=0;
 const w=await isolated(t,'/revenus',async (path,options)=>{
  if(options?.method==='POST'){writes++;return Response.json({ok:false,installed:9},{status:503})}
  if(path.endsWith('/submissions'))return Response.json(fail?{}:{ok:true,submissions:[],outcomes:{WON:8},lessons:['test']});
  return Response.json({ok:true,devices:[{platform:'darwin',online:true}],opportunities:[]});
 });
 const el=id=>w.document.getElementById(id);
 assert.ok(isDedicatedWorkMinute(w.nextRun()));
 assert.match(el('pcState').textContent,/non confirmée/);
 assert.match(el('outcomes').textContent,/8/);
 fail=true;await w.loadSubmissions();
 for(const id of ['outcomes','lessons','submittedDetail'])assert.match(el(id).textContent,/indisponibles/);
 await Promise.all([w.installRevenue({all:true}),w.installRevenue({all:true})]);
 assert.equal(writes,1);
 assert.match(el('installState').textContent,/non confirmée/);
});

test('disabled ShardVault never advertises a snapshot or reconstruction or triggers sync',async t=>{
 const calls=[];
 const w=await isolated(t,'/shardvault',async(path,opts)=>{
  calls.push(path);
  return router.fetch(new Request('https://mel.test'+path,{...opts,headers:{authorization:'Bearer fixture','content-type':'application/json'}}),env,{});
 });
 for(const action of ['snapshot','reconstructCode','search']){
  await w[action]();
  const status=w.document.getElementById('searchStatus');
  assert.notEqual(status.className,'ok');
  assert.doesNotMatch(status.textContent,/Sauvegarde créée|Reconstruction code vérifiée/);
 }
 assert.equal(calls.some(p=>p.endsWith('/code-sync')),false);
});

test('WordPress requires a nonempty answer and distinguishes answers without links',async t=>{
 let calls=0;
 const w=await isolated(t,'/public/wordpress-chat',async()=>{
  calls++;
  return Response.json({ok:true,answer:calls===1?' ':'Texte',sources:[]});
 });
 const send=()=>{
  w.document.getElementById('q').value='Question';
  w.document.getElementById('f').dispatchEvent(new w.Event('submit',{cancelable:true}));
 };
 send();send();await turn();
 assert.equal(calls,1);
 assert.match(w.document.getElementById('status').textContent,/indisponible/);
 send();await turn();
 assert.match(w.document.getElementById('status').textContent,/Aucune source/);
});

test('WORK distinguishes a cut stream from an acknowledged cycle',async t=>{
 let complete=false;
 const w=await isolated(t,'/revenue',async(path,options)=>{
  if(options?.method!=='POST')return Response.json({ok:false});
  return new Response(JSON.stringify(complete?{type:'done',cycleId:'test42',result:{}}:{type:'step',text:'Lecture'})+'\n');
 });
 const el=id=>w.document.getElementById(id);
 await el('workNow').onclick();
 assert.match(el('live').textContent,/non confirmée/);
 complete=true;await el('workNow').onclick();
 assert.match(el('live').textContent,/test42/);
});

test('Veille discloses possible handoff and distinguishes a read from an actual run',async t=>{
 const w=await isolated(t,'/veille',async()=>Response.json({ok:true,catalog:{targets:[]},state:{run_count:0,last_run_at:null},discoveries:null}));
 assert.match(w.document.body.textContent,/peut transmettre des découvertes au Mentor/);
 assert.equal(w.document.getElementById('actionState').textContent,'Veille actualisée.');
 assert.match(w.document.getElementById('watchDates').textContent,/date non vérifiée/);
 w.fetch=async()=>Response.json({ok:false},{status:503});
 await assert.rejects(w.load());
 assert.equal(w.document.getElementById('watchDates').textContent,'');
});

test('FIDES cancels one pending question, restores it, and can send it again',async t=>{
 let pending;
 const w=await isolated(t,'/fides',async(path,opts)=>{
  assert.equal(path,'/api/public/fides/chat');
  if(!pending){pending=opts.signal;return new Promise(()=>{})}
  return Response.json({ok:true,answer:'Réponse locale'});
 });
 const el=id=>w.document.getElementById(id);
 el('message').value='Question locale';
 el('send').click();
 assert.equal(el('cancel').hidden,false);
 el('cancel').click();
 await turn();
 assert.equal(pending.aborted,true);
 assert.equal(el('message').value,'Question locale');
 assert.match(el('status').textContent,/interrompu/);
 el('send').click();
 await turn();
 assert.match(w.document.body.textContent,/Réponse locale/);
});

test('both watch launches distinguish background acceptance from a missing result',async t=>{
 const paths=[];
 const w=await isolated(t,'/veille',async(path,opts)=>{
  if(opts.method!=='POST')return Response.json({ok:true,catalog:{targets:[]},state:{run_count:0},discoveries:null});
  paths.push(path);
  return Response.json(paths.length<=2?{ok:true,started:true}:{ok:true});
 });
 const el=id=>w.document.getElementById(id);
 for(const id of ['testAll','runReal','testAll','runReal']){
  await el(id).onclick();
  assert.match(el('actionState').textContent,paths.length<=2?/arrière-plan/:/non confirmée/);
  assert.equal(el(id).disabled,false);
 }
 assert.deepEqual(paths.map(x=>x.split('/').pop()),['test-all','run','test-all','run']);
});

test('ShardVault preference alone cannot prove activation, even after a mismatched receipt',async t=>{
 const state={ok:true,enabled:true,status:'ONLINE',scheme:{total_shards:5},
  latest:{snapshot_id:'local'},selected_endpoints:[],preferred_endpoint:{endpoint_id:'candidate'},
  last_discovery:{ok:true,selected:[{id:'candidate',backend:'http'}]}};
 const receipt={ok:true,status:'ACTIVATED',snapshot_id:'local',used_fragments:1,
  active_endpoint_ids:['candidate'],endpoint_id:'other'};
 const w=await isolated(t,'/shardvault',async(path,opts)=>Response.json(opts?.method==='POST'?receipt:state));
 const button=()=>w.document.querySelector('.preferBtn');
 const status=()=>w.document.getElementById('searchStatus');
 assert.equal(button().disabled,false);
 await button().onclick();
 assert.match(status().textContent,/non confirmé/);
 receipt.endpoint_id='candidate';
 await button().onclick();
 assert.match(status().textContent,/absent/);
 state.selected_endpoints.push({id:'candidate',backend:'http',active:true});
 await button().onclick();
 assert.equal(button().disabled,true);
 assert.match(status().textContent,/activé/);
 delete state.last_discovery;
 await w.load();
 assert.equal(button(),null);
});

test('ShardVault keeps a snapshot receipt only when the latest snapshot matches',async t=>{
 const state={ok:true,enabled:true,status:'ONLINE',scheme:{total_shards:5},
  latest:{snapshot_id:'old'},selected_endpoints:[]};
 const receipt={ok:true,snapshot_id:'new',shards:5};
 const w=await isolated(t,'/shardvault',async(path,opts)=>Response.json(
  opts?.method==='POST'?receipt:state));
 const status=w.document.getElementById('searchStatus');
 await w.snapshot();
 assert.match(status.textContent,/non confirmée/);
 state.latest.snapshot_id='new';
 await w.snapshot();
 assert.equal(status.className,'warn');
 assert.match(status.textContent,/couverture inconnue/);
 receipt.coverage_incomplete=true;
 await w.snapshot();
 assert.equal(status.className,'warn');
 assert.match(status.textContent,/couverture partielle.*restauration non testée/);
 receipt.coverage_incomplete=false;
 await w.snapshot();
 assert.equal(status.className,'ok');
 assert.match(status.textContent,/Sauvegarde créée.*new.*tables exportées.*restauration non testée/);
});

test('Contingency covers all 127 outages, events and reset without network',async t=>{
 const calls=[];
 const w=await isolated(t,'/test/contingence',async path=>{calls.push(path)});
 const el=id=>w.document.getElementById(id);
 const boxes=[...w.document.querySelectorAll('[data-part]')];
 assert.equal(boxes.length,7);
 const change=node=>node.dispatchEvent(new w.Event('change',{bubbles:true}));
 for(let mask=1;mask<128;mask++){
  boxes.forEach((box,i)=>box.checked=Boolean(mask & (1<<i)));
  change(boxes[0]);
  assert.match(el('outage').textContent,/Contre-mesures prévues/);
 }
 el('ready').click();
 assert.match(el('migration').textContent,/Aucune activation exécutée/);
 for(const option of el('life').options){
  if(!option.value)continue;
  el('life').value=option.value;
  change(el('life'));
  assert.ok(el('event').textContent.startsWith(option.value));
 }
 el('reset').click();
 assert.ok(boxes.every(box=>!box.checked));
 assert.equal(el('ready').checked,false);
 assert.equal(el('life').value,'');
 assert.match(el('outage').textContent,/Aucune panne simulée/);
 assert.deepEqual(calls,[]);
});
