import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {onRequestGet} from '../src/pages/full-interface-v2.js';
import {handleShardVaultStatus} from '../src/pages/shardvault-status.js';

const html=await (await onRequestGet()).text();
function section(from,to){
  const start=html.indexOf(from),end=html.indexOf(to,start);
  assert.ok(start>=0&&end>start,from);
  return html.slice(start,end);
}
function surface(t,fetch){
  const dom=new JSDOM('<div id="ownerRequests"></div><button id="shardVaultSnapshot"></button><div id="shardVaultReceipt"></div>');
  t.after(()=>dom.window.close());
  const doc=dom.window.document,qs=s=>doc.querySelector(s);
  const api=new Function('document','qs','jfetch','loadShardVaultStatus',
    section('let ownerReading','// Budget banner:')+section('async function forceShardVaultSnapshot()', 'function memoryStatusPresentation(')+
    'return {loadOwnerRequests,forceShardVaultSnapshot}')(doc,qs,fetch,async()=>null);
  return {...api,qs};
}
const row={id:'w2',title:'Question',question:'Quel sujet ?',kind:'TEXT',status:'PENDING'};
test('Owner refresh preserves drafts, blocks stale submissions and clears denied content',async t=>{
  let status=200;
  const {qs,loadOwnerRequests}=surface(t,async(url,opts)=>{
    assert.equal(url,'/api/mel/owner-requests');
    assert.equal(opts.cache,'no-store');
    if(status!==200)throw Object.assign(Error('failure'),{status});
    return {ok:true,requests:[row]};
  });
  await loadOwnerRequests();
  const field=qs('textarea');field.value='brouillon';field.focus();
  await loadOwnerRequests();
  assert.equal(qs('textarea'),field);
  assert.equal(field.value,'brouillon');
  status=503;await loadOwnerRequests();
  assert.equal(qs('button').disabled,true);
  status=401;await loadOwnerRequests();
  assert.equal(qs('textarea'),null);
  assert.match(qs('#ownerRequests').textContent,/Accès refusé/);
});
for(const [receipt,expected] of [
  [{ok:true,status:'ANSWERED',id:'w2',mission:null},/Aucune reprise confirmée/],
  [{ok:true,status:'ANSWERED',id:'w2',mission:{ok:false}},/Échec de la mise en file/],
  [{ok:true,status:'ANSWERED',id:'w2',mission:{ok:true,job_id:'j1',status:'QUEUED'}},/j1 · QUEUED · exécution non vérifiée/],
  [{ok:true,status:'ANSWERED',id:'wrong'},/Envoi non confirmé/],
  [{},/Envoi non confirmé/]
])test('Owner acknowledgement '+expected,async t=>{
  let sent=0;
  const {qs,loadOwnerRequests}=surface(t,async(url,opts)=>{
    if(opts.method==='POST'){sent++;return receipt}
    return {ok:true,requests:sent?[]:[row]};
  });
  await loadOwnerRequests();
  qs('textarea').value='test';
  const send=qs('button');
  await Promise.all([send.onclick(),send.onclick(),loadOwnerRequests()]);
  assert.equal(sent,1);
  assert.match(qs('#ownerRequests').textContent,expected);
  assert.equal(qs('#ownerRequests').hidden,false);
});
test('Disabled ShardVault returns HTTP 200 without creating a backup',async t=>{
  const response=await handleShardVaultStatus(new Request('https://mel.invalid/api/gen2/shardvault/snapshot',{method:'POST',body:'{}'}),{});
  assert.equal(response.status,200);
  let data=await response.json();
  const {qs,forceShardVaultSnapshot}=surface(t,async()=>data);
  await forceShardVaultSnapshot();
  const receipt=qs('#shardVaultReceipt');
  assert.match(receipt.textContent,/ignorée.*désactivé/);
  data={ok:true,enabled:true,skipped:false};
  await forceShardVaultSnapshot();
  assert.match(receipt.textContent,/non confirmée/);
  data={...data,snapshot_id:'w2',code_backup:{ok:false}};
  await forceShardVaultSnapshot();
  assert.match(receipt.textContent,/confirmée · w2 · nombre de fragments indisponible · échec de copie du code · restauration non testée/);
  assert.match(receipt.textContent,/couverture inconnue/);
  data.coverage_incomplete=true;
  await forceShardVaultSnapshot();
  assert.match(receipt.textContent,/couverture partielle · tables optionnelles absentes/);
  data.coverage_incomplete=false;
  await forceShardVaultSnapshot();
  assert.match(receipt.textContent,/tables exportées/);
});
test('Failed device reads and partial connections allow immediate retry',async()=>{
  for(const name of ['terminal','computer','memory','connections']){
    let reads=0;
    const loader=()=>{reads++;return name==='connections'?{google:{}}:null};
    const load=new Function('loadTerminal','loadComputer','loadMemory','loadConnections',
      'const panelLoadedAt=new Map(),PANEL_TTL_MS=30000;'+section('async function loadPanel(','function syncNavigationSelection(')+'return loadPanel')(loader,loader,loader,loader);
    await load(name);await load(name);assert.equal(reads,2,name);
  }
});

import {SERVICE_WORKER_SOURCE} from '../src/pages/service-worker.js';
import {CHAT_HISTORY_SOURCE} from '../src/pages/chat-session.js';
test('Activation only retires older numbered MEL caches',async()=>{
  const keys=['notes-v1','meliturgos-static-v8','meliturgos-static-v9','meliturgos-static-v10','meliturgos-static-v1-other'];
  const removed=[];
  let activate,task;
  new Function('self','caches',SERVICE_WORKER_SOURCE)({
    addEventListener(type,fn){if(type==='activate')activate=fn},clients:{claim(){}}
  },{keys:async()=>keys,delete:async key=>removed.push(key)});
  activate({waitUntil(p){task=p}});
  await task;
  assert.deepEqual(removed,['meliturgos-static-v8']);
});
test('History rejects archived targets and surfaces all 80 returned messages in order',t=>{
  const dom=new JSDOM('<main></main>');t.after(()=>dom.window.close());
  const doc=dom.window.document;
  const {check,show}=new Function('document',CHAT_HISTORY_SOURCE+';return {check:melCheckHistory,show:melHistoryWindow}')(doc);
  const data={ok:true,conversation:{status:'archived'},messages:Array.from({length:80},(_,i)=>({role:'user',content:String(i)}))};
  assert.throws(()=>check(data),/archivée/);
  data.conversation.status='active';
  check(data);
  const log=doc.querySelector('main');
  show(data,log,row=>{
    const node=doc.createElement('p');node.textContent=row.content;log.appendChild(node);return node;
  });
  assert.equal(log.querySelectorAll('p').length,60);
  log.querySelector('button').click();
  assert.deepEqual([...log.querySelectorAll('p')].map(p=>p.textContent),data.messages.map(m=>m.content));
  assert.match(log.textContent,/Historique limité/);
});
test('A failed progress refresh clears details, score and tooltip together',async()=>{
  const nodes=new Map();
  function qs(id){
    if(!nodes.has(id))nodes.set(id,{style:{},setAttribute(){}});
    return nodes.get(id);
  }
  let data={xp:123,level:3,evidence:{benchmark_latest_score:0.75,active_adapter_count:2,neural_weights_changed:true}};
  const load=new Function('qs','jfetch',section('function finiteMetric(','function setMetric(')+section('async function loadLearningProgress()', 'async function runLearningAction(')+'return loadLearningProgress')(qs,async()=>data);
  assert.equal(await load(),true);
  assert.match(qs('#learnBenchmark').textContent,/75%/);
  data={ok:false,xp:123};
  assert.equal(await load(),false);
  for(const key of ['#learnBenchmark','#learnWeights','#learnTraining'])assert.equal(qs(key).textContent,'—');
  assert.doesNotMatch(qs('#learningChip').title,/123/);
});
test('LoRA timer respects visibility and prevents unnecessary status reads',()=>{
  let reads=0,now=0,panel='lora';
  const doc={hidden:false,querySelector:()=>({dataset:{panel}})};
  const tick=new Function('document','Date','loadFreeLoraStatus','setInterval','loraPollAfter',
    section('const loraLiveRefreshTimer=',"window.addEventListener('beforeunload',()=>clearInterval(loraLiveRefreshTimer)")+'return loraLiveRefreshTimer')(doc,{now:()=>now},async()=>{reads++},fn=>fn,60000);
  for(now=15000;now<=60000;now+=15000)tick();
  assert.equal(reads,1);
  panel='chat';tick();panel='lora';doc.hidden=true;tick();
  assert.equal(reads,1);
});

test('C05 older history is loaded on demand, with retry and stable order',async t=>{
  const dom=new JSDOM('<main></main>');t.after(()=>dom.window.close());
  const doc=dom.window.document,log=doc.querySelector('main');
  const rows=Array.from({length:101},(_,i)=>({id:String(i),role:'user',content:String(i)}));
  const conversation={id:'a',status:'active'};
  let attempts=0;
  const fetch=async url=>{
    assert.match(url,/before_id=21&before_timestamp=1/);
    if(!attempts++)return {ok:false};
    return {ok:true,json:async()=>({ok:true,conversation,messages:rows.slice(0,21),has_more:false})};
  };
  const show=new Function('document','fetch',CHAT_HISTORY_SOURCE+';return melHistoryWindow')(doc,fetch);
  show({conversation,messages:rows.slice(21),has_more:true,before:{id:'21',timestamp:1}},log,row=>{
    const node=doc.createElement('p');node.textContent=row.content;log.appendChild(node);return node;
  });
  for(let i=0;i<4;i++)await log.querySelector('button').onclick();
  assert.deepEqual([...log.querySelectorAll('p')].map(p=>p.textContent),rows.map(m=>m.content));
  assert.equal(log.querySelector('button'),null);
});
