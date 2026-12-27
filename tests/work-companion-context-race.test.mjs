import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const page = await readFile(new URL('../src/pages/full-interface-v2.js', import.meta.url), 'utf8');
const start = page.indexOf('let workComputerSnapshot=null');
const end = page.indexOf('function setLoraTag(', start);
assert.ok(start >= 0 && end > start);
const script = page.slice(start, end);
const deferred = () => { let resolve, reject; const promise = new Promise((a,b) => {resolve=a;reject=b}); return {promise,resolve,reject}; };
function fixture(handler) {
  const elements = new Map(), calls = [];
  const qs = id => {
    if (!elements.has(id)) elements.set(id, {
      value: '', checked: false, disabled: false, textContent: '', style: {}, attrs: {},
      setAttribute(k,v){this.attrs[k]=v}, getAttribute(k){return this.attrs[k]}, removeAttribute(k){delete this.attrs[k]; if(k==='src')this.src=''},
      addEventListener(){},
    });
    return elements.get(id);
  };
  const makePC = id => ({id, name:id, platform:'windows', online:true, halted:false, last_seen_at:Date.now(), metadata:{engine_heartbeat_at:Date.now(),engine_direct_heartbeat_at:Date.now(),remote_access_enabled:true}});
  const devices = [makePC('a'),makePC('b')];
  qs('#workComputerSelect').value='a';
  const ctx = {qs,esc:String,jfetch:(url,opts={})=>{calls.push({url,opts});return handler(url,opts)},setTimeout:f=>{queueMicrotask(f)},Date,JSON};
  runInNewContext(script+'\n;globalThis.workTest={loadWorkComputer,captureWorkComputerView,renderWorkComputer,view:()=>workComputerLastView,analysis:()=>workComputerInterpretation,stopTarget:()=>workComputerStopTarget};',ctx);
  ctx.workTest.renderWorkComputer({ok:true,devices});
  return {qs,devices,calls,api:ctx.workTest};
}
test('a late status read cannot overwrite the newly selected Companion',async()=>{
  const old=deferred(), current=deferred();
  const f=fixture(url=>url.includes('computer_id=a')?old.promise:current.promise);
  const pending=f.api.loadWorkComputer();
  f.qs('#workComputerSelect').value='b';f.qs('#workComputerSelect').onchange();
  current.resolve({ok:true,devices:[f.devices[1]]});await new Promise(setImmediate);
  old.resolve({ok:true,devices:[f.devices[0]]});await pending;
  assert.equal(f.qs('#workComputerSelect').value,'b');
  assert.match(f.qs('#workComputerOut').textContent,/"computer_id": "b"/);
});
test('switching Companion during capture discards the old result without polling or replay',async()=>{
  const queued=deferred();
  const f=fixture((url,opts)=>opts.method==='POST'?queued.promise:Promise.resolve({ok:true,devices:f.devices}));
  const pending=f.api.captureWorkComputerView();
  f.qs('#workComputerInterpretConsent').checked=true;
  f.qs('#workComputerSelect').value='b';f.qs('#workComputerSelect').onchange();
  queued.resolve({ok:true,command_id:'old-capture'});
  await assert.rejects(pending,/WORK_CONTEXT_REPLACED/);
  assert.equal(f.api.view(),null);assert.equal(f.qs('#workComputerInterpretConsent').checked,false);
  assert.equal(f.qs('#workComputerScreen').style.display,'none');
  assert.equal(f.calls.filter(c=>c.opts.method==='POST').length,1);
  assert.equal(f.calls.some(c=>c.url.includes('work_poll=')),false);
});
test('duplicate capture clicks submit exactly one command',async()=>{
  const queued=deferred();
  const f=fixture((url,opts)=>opts.method==='POST'?queued.promise:Promise.resolve({ok:true,devices:f.devices,commands:[{id:'one',status:'SUCCEEDED',result:{outputs:[{view_url:'/private/capture'}]}}]}));
  const pending=f.api.captureWorkComputerView();
  await assert.rejects(f.api.captureWorkComputerView(),/DESKTOP_VIEW_ALREADY_PENDING/);
  queued.resolve({ok:true,command_id:'one'});await pending;
  assert.equal(f.api.view().command_id,'one');
  assert.equal(f.calls.filter(c=>c.opts.method==='POST').length,1);
  assert.equal(f.qs('#workComputerInterpretConsent').checked,false);
});
test('an analysis arriving after a newer capture cannot reappear in the current context',async()=>{
  const vision=deferred();let captureNumber=0;
  const f=fixture((url,opts)=>{
    if(url.includes('screen-interpretation'))return vision.promise;
    if(opts.method==='POST'){captureNumber++;return Promise.resolve({ok:true,command_id:'capture-'+captureNumber})}
    return Promise.resolve({ok:true,devices:f.devices,commands:[{id:'capture-'+captureNumber,status:'SUCCEEDED',result:{outputs:[{view_url:'/private/capture-'+captureNumber}]}}]});
  });
  await f.api.captureWorkComputerView();
  f.qs('#workComputerInterpretConsent').checked=true;
  const pending=f.qs('#workComputerAnalyze').onclick();
  await new Promise(setImmediate);
  assert.equal(f.calls.filter(c=>c.url.includes('screen-interpretation')).length,1);
  await f.api.captureWorkComputerView();
  vision.resolve({ok:true,interpretation_id:'old',analysis:'stale private screen'});
  await pending;
  assert.equal(f.api.view().command_id,'capture-2');
  assert.equal(f.api.analysis(),null);
  assert.equal(f.qs('#workComputerAnalysis').textContent,'');
  assert.equal(f.qs('#workComputerInterpretConsent').checked,false);
});

test('changing selection during Work interpretation prevents preparing a job with the old screen',async()=>{
  const vision=deferred();
  const f=fixture((url,opts)=>{
    if(url.includes('screen-interpretation'))return vision.promise;
    if(url==='/api/work/jobs')throw Error('MUST_NOT_PREPARE');
    if(opts.method==='POST')return Promise.resolve({ok:true,command_id:'capture'});
    return Promise.resolve({ok:true,devices:f.devices,commands:[{id:'capture',status:'SUCCEEDED',result:{outputs:[{view_url:'/private/capture'}]}}]});
  });
  await f.api.captureWorkComputerView();
  f.qs('#workGoal').value='Inspecter le document';f.qs('#workComputerInterpretConsent').checked=true;
  const pending=f.qs('#workCreate').onclick();
  await new Promise(setImmediate);
  f.qs('#workComputerSelect').value='b';f.qs('#workComputerSelect').onchange();
  vision.resolve({ok:true,interpretation_id:'old',analysis:'stale private screen'});
  await pending;
  assert.equal(f.calls.some(c=>c.url==='/api/work/jobs'),false);
  assert.equal(f.api.analysis(),null);
  assert.equal(f.qs('#workGoal').value,'Inspecter le document');
});

test('loss of the selected Companion clears a previously displayed capture',async()=>{
  const f=fixture((url,opts)=>opts.method==='POST'?Promise.resolve({ok:true,command_id:'one'}):Promise.resolve({ok:true,devices:f.devices,commands:[{id:'one',status:'SUCCEEDED',result:{outputs:[{view_url:'/private/capture'}]}}]}));
  await f.api.captureWorkComputerView();
  assert.ok(f.api.view());
  f.api.renderWorkComputer({ok:true,devices:[]});
  assert.equal(f.api.view(),null);
  assert.equal(f.qs('#workComputerScreen').src,'');
  assert.equal(f.qs('#workComputerInterpretConsent').checked,false);
});

test('supervisor heartbeat alone cannot authorize a Work screen or command',async()=>{
  const f=fixture(()=>{throw Error('MUST_NOT_SEND')});
  delete f.devices[0].metadata.engine_direct_heartbeat_at;
  f.api.renderWorkComputer({ok:true,devices:f.devices});
  assert.equal(f.qs('#workComputerState').textContent,'MOTEUR NON CONFIRMÉ');
  assert.equal(f.qs('#workComputerView').getAttribute('aria-disabled'),'true');
  await assert.rejects(f.api.captureWorkComputerView(),/Heartbeat direct/);
  assert.equal(f.calls.length,0);
});
test('failed Work refresh invalidates capture and consent but retains explicit STOP target',async()=>{
  let failed=false;
  const f=fixture((url,opts)=>{
    if(failed)throw Error('STATUS_UNAVAILABLE');
    if(opts.method==='POST')return Promise.resolve({ok:true,command_id:'one'});
    return Promise.resolve({ok:true,devices:f.devices,commands:[{id:'one',status:'SUCCEEDED',result:{outputs:[{view_url:'/private/capture'}]}}]});
  });
  await f.api.captureWorkComputerView();
  f.qs('#workComputerControlConsent').checked=true;
  f.qs('#workComputerInterpretConsent').checked=true;
  failed=true;
  assert.equal(await f.api.loadWorkComputer(),null);
  assert.equal(f.api.view(),null);
  assert.equal(f.qs('#workComputerState').textContent,'INDISPONIBLE');
  assert.equal(f.qs('#workComputerSelect').value,'');
  assert.equal(f.qs('#workComputerControlConsent').checked,false);
  assert.equal(f.qs('#workComputerInterpretConsent').checked,false);
  assert.equal(f.api.stopTarget().id,'a');
  await assert.rejects(f.api.captureWorkComputerView(),/Aucun Companion/);
  assert.equal(f.calls.filter(c=>c.opts.method==='POST').length,1);
});

test('superseded same-device refresh cannot restore a status after a newer failure',async()=>{
  const old=deferred(), current=deferred();let count=0;
  const f=fixture(()=>++count===1?old.promise:current.promise);
  const a=f.api.loadWorkComputer(), b=f.api.loadWorkComputer();
  current.reject(Error('STATUS_UNAVAILABLE'));await b;
  old.resolve({ok:true,devices:f.devices});await a;
  assert.equal(f.qs('#workComputerState').textContent,'INDISPONIBLE');
  assert.equal(f.qs('#workComputerView').getAttribute('aria-disabled'),'true');
});

test('Work selection is not actionable before its exact status arrives',async()=>{
  const read=deferred();
  const f=fixture(()=>read.promise);
  f.qs('#workComputerSelect').value='b';const pending=f.qs('#workComputerSelect').onchange();
  assert.equal(f.qs('#workComputerState').textContent,'ACTUALISATION');
  assert.equal(f.qs('#workComputerRefreshScreen').disabled,true);
  await assert.rejects(f.api.captureWorkComputerView(),/Aucun Companion/);
  read.resolve({ok:true,devices:f.devices,selected_id:'b'});await pending;
  assert.equal(f.qs('#workComputerView').getAttribute('aria-disabled'),'false');
  assert.equal(f.calls.length,1);
});
test('Work does not silently select another PC after the target disappears',async()=>{
  const f=fixture(()=>Promise.resolve({ok:true,devices:[f.devices[1]],selected_id:'a'}));
  await f.api.loadWorkComputer();
  assert.equal(f.qs('#workComputerSelect').value,'');
  assert.equal(f.qs('#workComputerState').textContent,'SÉLECTION REQUISE');
  assert.equal(f.api.stopTarget().id,'a');
  await assert.rejects(f.api.captureWorkComputerView(),/Aucun Companion/);
  assert.equal(f.calls.length,1);
});

test('late consent read cannot rearm a superseded local interactive session',async()=>{
  const first=deferred(), second=deferred();let count=0;
  const f=fixture(()=>++count===1?first.promise:second.promise);
  const el=f.qs('#workComputerControlConsent');
  el.checked=true;const old=el.onchange({currentTarget:el});
  el.checked=false;await el.onchange({currentTarget:el});
  el.checked=true;const latest=el.onchange({currentTarget:el});
  first.resolve({ok:true,devices:f.devices,selected_id:'a'});await old;
  assert.equal(f.qs('#workComputerControlText').disabled,true);
  assert.equal(f.qs('#workComputerSendText').disabled,true);
  second.resolve({ok:true,devices:f.devices,selected_id:'a'});await latest;
  assert.equal(f.qs('#workComputerControlText').disabled,false);
  assert.equal(f.qs('#workComputerControlKey').disabled,false);
  assert.equal(f.qs('#workComputerSendText').disabled,true);
  assert.equal(f.qs('#workComputerSendKey').disabled,true);
  assert.equal(f.qs('#workComputerControlState').textContent,'CONSENTEMENT LOCAL · CAPTURE REQUISE');
  el.checked=false;await el.onchange({currentTarget:el});
  assert.equal(f.qs('#workComputerControlText').disabled,true);
  assert.equal(f.calls.length,2);
});
test('switching a Work device clears the remote text and key drafts',async()=>{
  const f=fixture(()=>Promise.resolve({ok:true,devices:f.devices,selected_id:'b'}));
  f.qs('#workComputerControlText').value='draft for a';f.qs('#workComputerControlKey').value='TAB';
  f.qs('#workComputerSelect').value='b';await f.qs('#workComputerSelect').onchange();
  assert.equal(f.qs('#workComputerControlText').value,'');
  assert.equal(f.qs('#workComputerControlKey').value,'ENTER');
  assert.equal(f.qs('#workComputerSendText').disabled,true);
});

test('Work STOP rejects a successful-looking receipt for a different device',async()=>{
  const f=fixture((url,opts)=>{
    assert.equal(opts.method,'POST');
    return Promise.resolve({ok:true,computer:{id:'b',halted:true}});
  });
  await f.qs('#workComputerStop').onclick();
  assert.match(f.qs('#workComputerControlOut').textContent,/HALT non confirmé/);
  assert.equal(f.qs('#workComputerState').textContent,'INDISPONIBLE');
  assert.equal(f.qs('#workComputerView').getAttribute('aria-disabled'),'true');
  assert.equal(f.calls.length,1);
});
