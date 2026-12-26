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
  const makePC = id => ({id, name:id, platform:'windows', online:true, halted:false, last_seen_at:Date.now(), metadata:{engine_heartbeat_at:Date.now(),remote_access_enabled:true}});
  const devices = [makePC('a'),makePC('b')];
  qs('#workComputerSelect').value='a';
  const ctx = {qs,esc:String,jfetch:(url,opts={})=>{calls.push({url,opts});return handler(url,opts)},setTimeout:f=>{queueMicrotask(f)},Date,JSON};
  runInNewContext(script+'\n;globalThis.workTest={loadWorkComputer,captureWorkComputerView,renderWorkComputer,view:()=>workComputerLastView,analysis:()=>workComputerInterpretation};',ctx);
  ctx.workTest.renderWorkComputer({devices});
  return {qs,devices,calls,api:ctx.workTest};
}
test('a late status read cannot overwrite the newly selected Companion',async()=>{
  const old=deferred(), current=deferred();
  const f=fixture(url=>url.includes('computer_id=a')?old.promise:current.promise);
  const pending=f.api.loadWorkComputer();
  f.qs('#workComputerSelect').value='b';f.qs('#workComputerSelect').onchange();
  current.resolve({devices:[f.devices[1]]});await new Promise(setImmediate);
  old.resolve({devices:[f.devices[0]]});await pending;
  assert.equal(f.qs('#workComputerSelect').value,'b');
  assert.match(f.qs('#workComputerOut').textContent,/"computer_id": "b"/);
});
test('switching Companion during capture discards the old result without polling or replay',async()=>{
  const queued=deferred();
  const f=fixture((url,opts)=>opts.method==='POST'?queued.promise:Promise.resolve({devices:f.devices}));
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
  const f=fixture((url,opts)=>opts.method==='POST'?queued.promise:Promise.resolve({devices:f.devices,commands:[{id:'one',status:'SUCCEEDED',result:{outputs:[{view_url:'/private/capture'}]}}]}));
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
    return Promise.resolve({devices:f.devices,commands:[{id:'capture-'+captureNumber,status:'SUCCEEDED',result:{outputs:[{view_url:'/private/capture-'+captureNumber}]}}]});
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
    return Promise.resolve({devices:f.devices,commands:[{id:'capture',status:'SUCCEEDED',result:{outputs:[{view_url:'/private/capture'}]}}]});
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
  const f=fixture((url,opts)=>opts.method==='POST'?Promise.resolve({ok:true,command_id:'one'}):Promise.resolve({devices:f.devices,commands:[{id:'one',status:'SUCCEEDED',result:{outputs:[{view_url:'/private/capture'}]}}]}));
  await f.api.captureWorkComputerView();
  assert.ok(f.api.view());
  f.api.renderWorkComputer({devices:[]});
  assert.equal(f.api.view(),null);
  assert.equal(f.qs('#workComputerScreen').src,'');
  assert.equal(f.qs('#workComputerInterpretConsent').checked,false);
});
