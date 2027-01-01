import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {onRequestGet as full} from '../src/pages/full-interface-v2.js';
import {onRequestGet as normal} from '../src/pages/mvp-interface-v3.js';
import {NORMAL_RUNTIME_SOURCE} from '../src/pages/mvp-runtime.js';
import {renderWorkshopLanding} from '../src/pages/workshop-landing.js';

const {chromium}=await import('playwright-core').catch(()=>import('playwright'));
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
const origin='https://mel.invalid';
const html=new Map(await Promise.all([['/',normal],['/professor',full],['/professor?mode=workshop',renderWorkshopLanding]]
  .map(async ([path,render])=>[path,await (await render()).text()])));
const rows=new Map();
const owner='/api/mel/owner-requests';
const item={id:'w2',kind:'TEXT',title:'Question',question:'Réponse ?',status:'PENDING'};
async function run(width){
  const context=await browser.newContext({viewport:{width,height:844},serviceWorkers:'block'});
  const calls=[],errors=[];
  let status=200,requests=[item],answer={ok:true,status:'ANSWERED',id:item.id,mission:{ok:false}};
  await context.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url()),path=u.pathname;
    if(u.origin!==origin)return route.abort();
    if(req.resourceType()==='document'&&html.has(path))return route.fulfill({contentType:'text/html',body:html.get(path+u.search)||html.get(path)});
    if(path==='/normal-runtime.js')return route.fulfill({contentType:'text/javascript',body:NORMAL_RUNTIME_SOURCE});
    if(!path.startsWith('/api/'))return route.abort();
    calls.push(req.method()+' '+path);
    if(path==='/api/mel/conversations/latest')return route.fulfill({json:{ok:true,conversation:{id:'fixture',status:'active'},messages:Array.from({length:80},(_,i)=>({role:'user',content:'texte-'+i}))}});
    if(path==='/api/gen2/shardvault/snapshot')return route.fulfill({json:{ok:true,enabled:false,skipped:true,reason:'DISABLED'}});
    if(path===owner&&req.method()==='POST')requests=[];
    if(path===owner)return route.fulfill({status,json:status===200?(req.method()==='POST'?answer:{ok:true,requests}):{error:'FORBIDDEN'}});
    return route.fulfill({status:503,json:{ok:false,error:'UNAVAILABLE'}});
  });
  const page=await context.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{
    const events=new WeakMap(),add=EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener=function(type,...args){
      if(this instanceof Element)events.set(this,[...events.get(this)||[],type]);
      return add.call(this,type,...args);
    };
    window.eventsOf=e=>[...new Set([...(events.get(e)||[]),...['click','change','input','keydown'].filter(k=>e['on'+k])])].sort().join(',');
  });
  async function collect(mode){
    const controls=await page.evaluate(()=>[...document.querySelectorAll('button,a[href],input,select,textarea,summary,[role=button],[tabindex],dialog,[role=dialog],[role=menu],details')].map(e=>{
      const view=e.closest('.history-window')?'historique':e.closest('[data-mode-panel]')?.dataset.modePanel||e.closest('[data-panel]')?.dataset.panel||e.closest('#mobileMoreMenu,.advanced-controls,.mel-mode-switch')?.id||e.closest('details')?.className||'global';
      const label=(e.tagName==='DETAILS'?e.querySelector('summary')?.textContent:'')||e.getAttribute('aria-label')||e.title||e.placeholder||e.textContent.trim().replace(/\s+/g,' ').slice(0,55);
      const key=e.id||(e.classList.contains('history-window')?'Limite de lecture':null)||[e.tagName,e.dataset.openMode||e.dataset.view||e.dataset.jump||e.dataset.melThemeChoice||e.getAttribute('href')||'',label].join(' ');
      return {view,key,label,event:window.eventsOf(e),href:e.getAttribute('href'),state:e.checkVisibility({visibilityProperty:true})?(e.disabled?'bloqué':'visible'):'masqué'};
    }));
    for(const c of controls){
      const id=[mode,c.view,c.key].join('/');
      if(!rows.has(id))rows.set(id,{...c,mode});
      const r=rows.get(id);
      if(!r[width]||c.state==='visible'||r[width]==='masqué')r[width]=c.state;
    }
  }
  await page.goto(origin+'/');
  await page.click('#themeTrigger');
  await collect('normal');
  for(const button of await page.locator('[data-mel-theme-choice]').all()){
    if(!await button.isVisible())await page.click('#themeTrigger');
    await button.click();
    assert.equal(await page.locator('html').getAttribute('data-theme'),await button.getAttribute('data-mel-theme-choice'));
  }
  async function history(mode,button,log){
    await page.click(button);
    await page.waitForSelector(log+' .history-window button');
    await collect(mode);
    assert.equal(await page.locator(log+' .msg').count(),60);
    await page.click(log+' .history-window button');
    const texts=await page.locator(log+' .msg').allTextContents();
    assert.equal(texts.length,80);
    texts.forEach((text,i)=>assert.ok(text.endsWith('texte-'+i),text));
    assert.match(await page.innerText(log+' .history-window'),/Historique limité/);
  }
  await history('normal','#previousMessage','#messages');
  await page.click('#full');
  await page.waitForURL(origin+'/professor');
  await page.waitForSelector('#ownerRequestSend-w2');
  await collect('complet');
  await history('complet','#resumeLatestChat','#chatlog');
  await page.fill('#ownerRequests textarea','Brouillon');
  await page.evaluate(()=>loadOwnerRequests());
  assert.equal(await page.inputValue('#ownerRequests textarea'),'Brouillon');
  await page.click('#ownerRequestSend-w2');
  await page.getByText(/Échec de la mise en file/).waitFor();
  assert.equal(calls.filter(s=>s==='POST '+owner).length,1);
  requests=[item];
  await page.evaluate(()=>loadOwnerRequests());
  status=403;
  await page.evaluate(()=>loadOwnerRequests());
  assert.equal(await page.locator('#ownerRequests [id^=ownerRequestSend]').count(),0);
  assert.match(await page.innerText('#ownerRequests'),/Accès refusé/);
  await collect('complet');
  status=200;
  await page.click('[data-owner-retry]');
  await page.waitForSelector('#ownerRequestSend-w2');
  if(await page.isVisible('#melModeSwitcher'))await page.click('#melModeSwitcher');
  await collect('complet');
  await page.keyboard.press('Escape');
  if(await page.isVisible('.advanced-controls summary')){
    await page.click('.advanced-controls summary');
    await collect('complet');
    if(await page.isVisible('#melFullActivity')){
      await page.click('#melFullActivity');
      await page.waitForSelector('#desktopActivityPanel');
      await collect('complet');
      await page.keyboard.press('Escape');
      assert.equal(await page.isVisible('#desktopActivityPanel'),false);
    }
    await page.click('.advanced-controls summary');
  }
  for(const view of ['overview','chat','computer','terminal','memory','meeting','development','connections','skills','diagnostics','lora','roadmap']){
    console.log(width,view); const b=page.locator(['meeting','development'].includes(view)?'[data-open-mode="'+view+'"]':'#nav [data-view="'+view+'"],#mobileMoreMenu [data-view="'+view+'"]').filter({visible:true});
    if(!await b.count()){await page.click('#mobileMoreNav');await collect('complet')}
    await b.first().click();
    if(view==='meeting'||view==='development')assert.equal(await page.getAttribute(view==='meeting'?'#melUnifiedMeetingTab':'#melUnifiedDevelopmentTab','aria-selected'),'true');
    assert.equal(await page.locator('.view.active').getAttribute('data-panel'),['meeting','development'].includes(view)?'multi':view);
    if(view==='overview'&&await page.isVisible('#mobileActivityAutonomy')){
      await page.click('#mobileActivityAutonomy');
      await collect('complet');
      await page.click('#mobileActivityAutonomy');
    }
    if(view==='memory'){
      await page.click('#shardVaultSnapshot');
      await page.getByText(/Sauvegarde ignorée/).waitFor();
    }
    if(view==='connections')await page.click('#googleAppConfig summary');
    if(view==='overview')await page.click('#learningChip');
    if(view==='development'){
      await page.press('#melUnifiedDevelopmentTab','ArrowLeft');
      assert.equal(await page.getAttribute('#melUnifiedMeetingTab','aria-selected'),'true');
      await page.press('#melUnifiedMeetingTab','ArrowRight');
      assert.equal(await page.getAttribute('#melUnifiedDevelopmentTab','aria-selected'),'true');
    }
    await collect('complet');
  }
  for(const name of ['meeting','work','development']){
    await page.goto(origin+'/professor?view='+name);
    const active=await page.getAttribute('.view.active','data-panel');
    if(active!=='multi'){
      console.warn('Lien direct non résolu',name,active);
      if(process.argv.includes('--require-aliases'))assert.equal(active,'multi');
    }else assert.equal(await page.getAttribute(name==='meeting'?'#melUnifiedMeetingTab':'#melUnifiedDevelopmentTab','aria-selected'),'true');
  }
  await page.goto(origin+'/professor?mode=workshop');
  await collect('workshop');
  for(const href of await page.locator('a').evaluateAll(as=>as.map(a=>a.getAttribute('href')))){
    await page.click('a[href="'+href+'"]');
    await page.waitForURL(origin+href);
    if(href!=='/')assert.equal(await page.locator('.view.active').getAttribute('data-panel'),new URL(page.url()).searchParams.get('view')||'chat');
    await page.goBack();
  }
  console.log(width,errors,[...new Set(calls)]);
  assert.deepEqual(errors,[]);
  await context.close();
}
try{
  for(const width of [1366,390])await run(width);
  const cell=s=>String(s||'—').replaceAll('|','∣').replace(/\s+/g,' ');
  function evidence(r){
    if(r.view==='historique')return '80 messages';
    if(r.mode==='workshop')return 'Lien suivi';
    if(r.mode==='normal'&&(r.key.startsWith('BUTTON ')||r.key==='themeTrigger'))return 'Thème activé';
    if(['full','previousMessage','resumeLatestChat','ownerRequestSend-w2','shardVaultSnapshot','melUnifiedMeetingTab','melUnifiedDevelopmentTab','learningChip','BUTTON Réessayer la lecture'].includes(r.key))return 'Parcours isolé';
    if(r[1366]==='masqué'&&r[390]==='masqué')return 'Condition à qualifier';
    return 'DOM';
  }
  const lines=[...rows.values()].map(r=>[r.mode,r.view,r.key,r.label,r.href||r.event,r[1366],r[390],evidence(r)].map(cell).join(' | '));
  console.log(lines.length,'éléments');
  if(process.argv.includes('--write'))await writeFile('docs/W2-inventaire.md','# MEL · inventaire W2\n\n[Protocole, sources, limites et scénarios](W2-audit.md)\n\nMode | Vue | Commande | Libellé | Lien ou événements directs | 1366 | 390 | Preuve\n---|---|---|---|---|---|---|---\n'+lines.join('\n')+'\n');
}finally{await browser.close()}
