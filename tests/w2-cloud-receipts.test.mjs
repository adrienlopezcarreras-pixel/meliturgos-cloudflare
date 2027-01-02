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

test('MAX3 desktop and mobile expose live quota, queue, pause and scoped commands',
  {skip:!process.env.CHROME_PATH},async()=>{
  const {chromium}=await import('playwright-core').catch(()=>import('playwright'));
  const {projectQueue}=await import('../src/max3/cloud-queue.js');
  const html=await(await onRequestGet()).text();
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
  try{
    for(const width of [1440,390]){
      const mobile=width<960;
      const page=await browser.newPage({viewport:{width,height:900}});
      page.setDefaultTimeout(4500);
      const posts=[],errors=[];
      const queue=projectQueue([],[],Date.now());
      const sample={...cloud,queue,receipts:[],launch_authorized:true,approved_sha:sha,
        counts:{running:0,tested:0,failed:0,proposal_tested:0},observed_at:Date.now()};
      page.on('pageerror',e=>errors.push(e.message));
      await page.route('**/*',route=>{
        const req=route.request(),path=new URL(req.url()).pathname;
        if(path==='/professor')return route.fulfill({contentType:'text/html',body:html});
        if(path==='/api/mel/neuron-budget')return route.fulfill({json:{paused:false,cap:10000,remaining:8500}});
        if(req.method()==='POST'&&path.startsWith('/api/gen2/autonomy/')){
          const body=req.postDataJSON();
          posts.push({path,body});
          const task=queue.waiting.shift();
          const remove=path.endsWith('delete-mission');
          if(!remove)queue.waiting.push(task);
          return route.fulfill({json:{ok:true,id:task.id,sha,action:remove?'REMOVED':'DEFERRED'}});
        }
        return route.fulfill({json:{ok:true,pc_executor:{online:true},max3_cloud:sample,control:{paused:false,max_autonomy:true},
          runtime_configuration:{engine:'MAX3_ONLY',runtime_enabled:true},jobs:[],timeline:[]}});
      });
      await page.goto('https://mel.example/professor');
      assert.ok(await openPanel(page,'overview'));
      await page.waitForFunction(()=>document.querySelector('#neuronBudget').textContent.includes('8500'));
      assert.ok(await page.locator('#pcMode + .cloud-quota').isVisible());
      const pause=page.locator(mobile?'#mobilePauseAutonomy':'#melFullStop');
      assert.equal(await pause.isVisible(),false);
      await page.click(mobile?'#mobileActivityAutonomy':'#melFullActivity');
      await page.waitForSelector('[data-max3="next"]');
      assert.ok(await pause.isVisible());
      assert.equal(await page.locator('.mq-task').count(),queue.roadmap);
      assert.ok(await page.locator('.mq-focus').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      const [first,second]=queue.waiting;
      await page.click('[data-max3="next"]');
      await page.waitForFunction(id=>document.querySelector('.mq-focus b')?.textContent===id,second.id);
      page.once('dialog',d=>d.dismiss());
      await page.click('[data-max3="delete"]');
      assert.equal(posts.length,1);
      page.once('dialog',d=>d.accept());
      await page.click('[data-max3="delete"]');
      await page.waitForFunction(()=>document.querySelector('[data-mq-feedback]')?.textContent.includes('retirée'));
      assert.deepEqual(posts.map(p=>[p.path,p.body.id,p.body.sha]),[
        ['/api/gen2/autonomy/next-mission',first.id,sha],['/api/gen2/autonomy/delete-mission',second.id,sha]]);
      assert.deepEqual(errors,[]);
      await page.close();
    }
  }finally{await browser.close()}
});
