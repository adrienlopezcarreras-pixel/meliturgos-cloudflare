import {onRequestGet} from '../src/pages/full-interface-v2.js';
const {chromium}=await import('playwright-core').catch(()=>import('playwright'));
import assert from 'node:assert/strict';
const html=await(await onRequestGet()).text();
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
try{
 for(const width of [320,390,1366]){
  const page=await browser.newPage({viewport:{width,height:800},serviceWorkers:'block'});
  page.setDefaultTimeout(15000);
  await page.route('**/*',route=>route.request().resourceType()==='document'
    ?route.fulfill({contentType:'text/html',body:html})
    :route.fulfill({status:403,json:{ok:false,error:'FORBIDDEN'}}));
  await page.goto('https://mel.invalid/professor');
  const results=await page.evaluate(()=>{
    const seen=new Set(),problems=[];
    const names=[...document.querySelectorAll('.view')].map(e=>e.dataset.panel);
    for(const view of [...names,'meeting','development']){
      show(view);
      const active=document.querySelector('.view.active');
      for(const details of active.querySelectorAll('details'))details.open=true;
      for(const el of document.querySelectorAll('button,a[href],summary,select,input,textarea,[role=button],[role=link]')){
        if(el.matches(':disabled')||!el.checkVisibility({visibilityProperty:true})||seen.has(el))continue;
        seen.add(el);
        el.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
        const rect=el.getBoundingClientRect();
        const key=el.id||el.dataset.view||el.textContent.trim().slice(0,35);
        const hit=document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
        if(!el.contains(hit))problems.push([view,key,'centre',hit?.id||hit?.className]);
        if(rect.width>innerWidth||rect.right<0||rect.left>innerWidth)problems.push([view,key,'largeur',Math.round(rect.width)]);
        if(el.tagName==='A'&&el.getAttribute('href')==='#')problems.push([view,key,'lien vide']);
        if(!el.textContent.trim()&&!el.labels?.length&&!el.getAttribute('aria-label')&&!el.title&&!el.placeholder)problems.push([view,key,'nom']);
      }
    }
    return {views:names.length,examined:seen.size,problems};
  });
  console.log(width,JSON.stringify(results));
  assert.equal(results.views,11);assert.deepEqual(results.problems,[]);
  await page.close();
 }
}finally{await browser.close()}
