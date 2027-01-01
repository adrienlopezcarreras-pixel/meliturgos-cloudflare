import test from 'node:test';
import assert from 'node:assert/strict';
import {openPanel} from '../scripts/ui-browser-checks.mjs';
import {onRequestGet} from '../src/pages/full-interface-v2.js';
import {cloudViewReceipt, observeActivityJourney} from '../scripts/ui-production-audit.mjs';

const sha = 'a'.repeat(40);
const cloud = {enabled:true,available:true,sha,counts:{running:0,tested:1},
  receipts:[{id:'MEL-LIFE-01',status:'TESTED',run_id:53178282115}]};
const api = {ok:true,max3_cloud:cloud};
const row = {id:'MEL-LIFE-01',label:'tests réussis',
  href:'https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/actions/runs/53178282115'};
const view = {isolated:true,summary:'Version '+sha.slice(0,12),rows:[row],disclaimer:true};

test('cloud audit binds visible receipt to revision, outcome, run and delivery warning',()=>{
  assert.equal(cloudViewReceipt(api,view),'PASS');
  for(const diff of [{isolated:false},{summary:'Version stale'},{rows:[]},{disclaimer:false},
    {rows:[{...row,label:'livré'}]},{rows:[{...row,href:row.href+'0'}]},{rows:[{...row,id:'other'}]}])
    assert.equal(cloudViewReceipt(api,{...view,...diff}),'FAIL');
  for(const diff of [{counts:{running:2}},{sha:'main'},{receipts:[{...cloud.receipts[0],run_id:null}]}])
    assert.equal(cloudViewReceipt({...api,max3_cloud:{...cloud,...diff}},view),'FAIL');
});

test('missing Cloud proof stays blocked and STOP remains visible',()=>{
  assert.equal(cloudViewReceipt({...api,max3_cloud:{...cloud,available:false}},view),'BLOCKED');
  assert.equal(cloudViewReceipt({...api,max3_cloud:{...cloud,receipts:[]}}, {...view,rows:[]}),'BLOCKED');
  const stopped = {...api,control:{reason:'OWNER_STOP'}};
  assert.equal(cloudViewReceipt(stopped,view),'FAIL');
  assert.equal(cloudViewReceipt(stopped,{...view,title:'MAX3 Cloud · En pause à ta demande'}),'PASS');
});

test('Cloud activity opens, closes and refreshes on both viewports after #4464',
  { skip: !process.env.CHROME_PATH }, async t=>{
const {chromium}=await import('playwright-core').catch(()=>import('playwright'));
const html=await(await onRequestGet()).text();
if(!html.includes('function max3CloudActivityMarkup('))return t.skip('Requires the Cloud panel from #4464');
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
try{
for(const width of [1280,390]){
 const page=await browser.newPage({viewport:{width,height:800}});
 let reads=0;
 const sample={...cloud,launch_authorized:true,last_receipt_at:100,receipts:[{...cloud.receipts[0],at:100}]};
 await page.route('**/*',route=>{
   const url=new URL(route.request().url());
   if(url.pathname==='/professor')return route.fulfill({contentType:'text/html',body:html});
   if(route.request().method()!=='GET')return route.abort();
   if(url.pathname==='/api/gen2/autonomy/activity')reads++;
   return route.fulfill({json:{ok:true,max3_cloud:sample,control:{paused:false,max_autonomy:true},jobs:[],timeline:[]}});
 });
 await page.goto('https://mel.example/professor');
 assert.equal(await openPanel(page,'overview'),true);
 const result=await observeActivityJourney(page);
 assert.equal(result.status,'PASS');
 assert.equal(result.events_checked,2);
 assert.ok(reads>=2);
 await page.close();
}
}finally{await browser.close()}
});
