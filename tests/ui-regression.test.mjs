#!/usr/bin/env node
// Exercise the same authenticated entry point and script URL as the browser.
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {Script} from 'node:vm';
import test from 'node:test';
import {JSDOM} from 'jsdom';
import worker from '../src/visual-final-entry.js';
import compatibilityWorker from '../worker.js';
import {APP_VERSION} from '../src/core/config.js';

const entry=fileURLToPath(new URL('../src/visual-final-entry.js',import.meta.url));
const legacy=fileURLToPath(new URL('../worker.js',import.meta.url));
const origin='https://mel.example';

async function verifyInterface(app){
 const env={MELITURGOS_USER:'ui-check',MELITURGOS_PASSWORD:crypto.randomUUID()};
 const authorization='Basic '+Buffer.from(env.MELITURGOS_USER+':'+env.MELITURGOS_PASSWORD).toString('base64');
 const read=(path,authenticated)=>app.fetch(new Request(new URL(path,origin),
  {headers:authenticated?{authorization}:{}}),env,{});
 async function protectedResource(path,type){
  const anonymous=await read(path,false);
  assert.equal(anonymous.status,401,'anonymous access to '+path);
  const response=await read(path,true);
  assert.equal(response.status,200,String(path));
  assert.match(response.headers.get('content-type')||'',type);
  assert.match(response.headers.get('cache-control')||'',/no-store/);
  return response.text();
 }
 async function page(path,selectors,check){
  const html=await protectedResource(path,/^text\/html\b/);
  const dom=new JSDOM(html,{url:origin+path});
  try{
   const doc=dom.window.document;
   assert.doesNotMatch(doc.body.textContent,/MELITURGOS Cloud v0\.2\.2/);
   assert.match(doc.querySelector('meta[name="viewport"]')?.content||'',/width=device-width/);
   for(const selector of selectors)assert.equal(doc.querySelectorAll(selector).length,1,path+' '+selector);
   await check(doc);
  }finally{dom.window.close();}
 }
 assert.match(APP_VERSION,/^\d+\.\d+\.\d+/);
 await page('/',[
  '[data-visual-owner="mel-normal-v3"]','#melAvatarImage','#messages','textarea#promptInput',
  'input#fileInput[type="file"]','button#send','button#interrupt','button#full','script[src]'
 ],async doc=>{
  assert.equal(doc.title,'MEL');
  assert.match(doc.querySelector('#mel-normal-v3-style')?.textContent||'',/@media\s*\(max-width:/);
  const url=new URL(doc.querySelector('script[src]').src);
  assert.equal(url.origin,origin);
  assert.equal(url.pathname,'/normal-runtime.js');
  assert.match(url.searchParams.get('v')||'',/^\d+$/);
  const runtime=await protectedResource(url,/^application\/javascript\b/);
  new Script(runtime);
  assert.match(runtime,/queueMessage\(\)/);
  assert.match(runtime,/stopQueuedTurns/);
  assert.match(runtime,/\/professor/);
 });
 await page('/professor',[
  'button#melFullActivity',
  '#desktopActivityPanel #melFullStop','button#melFullMax[disabled]','button#mobileMax[disabled]',
  '#melCodeLivePanel #melCodeLiveStatus[role="status"][aria-live="polite"]','#melCodeLiveEvents',
  '[data-panel="diagnostics"]','[data-panel="memory"] #memoryRefresh','button#shardVaultSnapshot'
 ],doc=>{
  assert.equal(doc.querySelectorAll('#objectivePanel,#objectiveShow,#chatCapabilityHelp,#melFullMax2Mandate').length,0);
  assert.ok(doc.scripts.length);
  for(const script of doc.scripts)if(!script.src)new Script(script.textContent);
 });
}

// Keep the historical boolean entry point for callers passing worker.js.
// Resolve only the two known local entry points, never an arbitrary import.
export async function testUIRegression(workerPath=entry){
 const path=resolve(workerPath);
 const app=path===entry?worker:path===legacy?compatibilityWorker:null;
 if(!app)return false;
 try{await verifyInterface(app);return true;}
 catch(error){console.error(error.message);return false;}
}

test('the deployed entry serves the authenticated chat, runtime and generic MEL panels',async()=>{
 assert.equal(await testUIRegression(),true);
});

test('the check rejects an asynchronously missing action and an unavailable chat script',async()=>{
 for(const [path,expected] of [['/',/button#send/],['/normal-runtime.js',/normal-runtime\.js/]]){
  const broken={async fetch(request,env,ctx){
   const response=await worker.fetch(request,env,ctx);
   if(response.status!==200||new URL(request.url).pathname!==path)return response;
   if(path!=='/')return new Response('',{status:503});
   return new Response((await response.text()).replace('id="send"','id="unavailable"'),response);
  }};
  await assert.rejects(verifyInterface(broken),expected);
 }
});
