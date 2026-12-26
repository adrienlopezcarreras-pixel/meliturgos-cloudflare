const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const [bg,content]=process.argv.slice(2).map(p=>fs.readFileSync(p,'utf8'));
const path='https://chatgpt.com/c/fixture', other='https://chatgpt.com/c/other';
let records=new Map(),tabs=new Map(),next=0,fail=false,legacyRead=false;
function boot(){
 let listeners=[],removed;
 const api={runtime:{id:'via-one-test@local.example',onMessage:{addListener:f=>listeners.push(f)}},
 tabs:{onRemoved:{addListener:f=>removed=f},get:async id=>tabs.get(id)},
 sessions:{getTabValue:async id=>records.get(id),setTabValue:async(id,k,v)=>{if(fail)throw Error('storage');records.set(id,structuredClone(v));}},
 storage:{local:{get:async()=>{legacyRead=true;return {}}}}};
 const code=bg.slice(0,bg.indexOf('async function viaNativeProbe()'));
 const ctx={browser:api,URL,crypto:{randomUUID:()=>String(++next)},Date,Promise,Map};
 vm.runInNewContext(code,ctx);
 return {msg:(id,m,override={})=>listeners[0](m,{id:api.runtime.id,frameId:0,tab:tabs.get(id),url:tabs.get(id)?.url,...override}),removed};
}
const tab=(id,url=path)=>tabs.set(id,{id,url,cookieStoreId:'firefox-default'});
const active={active:true,conversation:path,message:'Continue',count:1,cycle:{before:{assistant:'verified:old'},received:false}};
const write=saved=>({type:'relance:write',saved}),read={type:'relance:read'};
let passed=0;
async function test(name,f){await f();passed++;console.log('PASS',name)}
async function main(){
 let b=boot();tab(1);
 await test('new tab cannot inherit legacy numeric-id record',async()=>{assert.equal((await b.msg(1,read)).saved,null);assert.equal(legacyRead,false)});
 await test('write requires session acknowledgement',async()=>{fail=true;assert.equal((await b.msg(1,write(active))).ok,false);fail=false;assert.equal((await b.msg(1,write(active))).ok,true)});
 await test('restored tab with new id preserves unresolved cycle',async()=>{const v=records.get(1);b=boot();tab(17);records.set(17,v);const r=await b.msg(17,read);assert.equal(r.saved.cycle.received,false);assert.equal(r.saved.count,1)});
 await test('duplicate session cannot acquire same authorization',async()=>{tab(18);records.set(18,structuredClone(records.get(17)));assert.equal((await b.msg(18,read)).ok,false);assert.equal((await b.msg(18,write(active))).ok,false)});
 await test('unrelated conversation cannot inherit active state',async()=>{tab(17,other);assert.equal((await b.msg(17,read)).saved,null);assert.equal(records.get(17).saved.active,false);assert.equal((await b.msg(17,write(active))).ok,false)});
 await test('navigation stop invalidates previous session authorization',async()=>{assert.equal((await b.msg(17,write({...active,active:false}))).ok,true);tab(17,path);assert.equal((await b.msg(17,read)).saved.active,false)});
 await test('foreign frame and sender refused',async()=>{assert.equal((await b.msg(17,read,{frameId:1})).ok,false);assert.equal((await b.msg(17,read,{id:'foreign'})).ok,false)});
 await test('private and other container denied',async()=>{tabs.get(17).incognito=true;assert.equal((await b.msg(17,read)).ok,false);tabs.get(17).incognito=false;tabs.get(17).cookieStoreId='firefox-container-1';assert.equal((await b.msg(17,read)).ok,false)});
 await test('stale sender URL does not read or write',async()=>{tab(17,path);assert.equal((await b.msg(17,read,{url:other})).ok,false)});
 await test('closed tab value remains followed by new restored id',async()=>{b.removed(17);tab(22);records.set(22,records.get(17));assert.equal((await b.msg(22,read)).saved.active,false)});
 const code=content.slice(content.indexOf('  async function sendNow()'),content.indexOf('  function tick()'));
 async function trial(mode){
  let draftText='',clicks=0,armedSaved=false,finished=false,st;
  const c={isConnected:true},button={click(){clicks++;assert.equal(armedSaved,true);if(mode==='clickThrows')throw Error('dispatch uncertainty')}};
  st={active:true,writing:false,cycle:null,count:0,attempts:0,max:1,wait:2000,retryAt:0,message:'Continue',conversation:path};
  const ctx={st,now:()=>1000,busy:()=>({value:false}),composer:()=>c,draft:()=>draftText,norm:v=>v,insert:()=>{draftText='Continue';return true;},delay:async()=>{},snapshot:()=>({sig:'s',assistant:'verified:a',count:1,userCount:1,textLength:100}),sendButton:()=>({el:button,how:'fixture'}),attached:()=>false,key:()=>path,setPhase:()=>{},remember:()=>{},stop:()=>{st.active=false},clearOwnDraft:()=>{draftText=''},persist:async()=>{assert.ok(st.cycle);if(mode==='denied')return false;if(mode==='stop'){st.active=false;st.cycle=null;}if(mode==='draft')draftText='Manual';armedSaved=true;return true;}};
  vm.createContext(ctx);vm.runInContext(code+'\nthis.run=sendNow;',ctx);
  const result=await ctx.run();finished=true;return {clicks,result,st,draftText,finished};
 }
 await test('normal click requires awaited persistence',async()=>{const x=await trial('ok');assert.equal(x.clicks,1);assert.equal(x.result.ok,true);assert.ok(x.st.cycle)});
 await test('no click on failed persistence',async()=>{const x=await trial('denied');assert.equal(x.clicks,0);assert.equal(x.result.ok,false)});
 await test('no click if stopped during persistence',async()=>{assert.equal((await trial('stop')).clicks,0)});
 await test('no click if draft changes during persistence',async()=>{assert.equal((await trial('draft')).clicks,0)});
 await test('uncertain click preserves in-flight record',async()=>{const x=await trial('clickThrows');assert.equal(x.clicks,1);assert.equal(x.result.ok,false);assert.ok(x.st.cycle)});
 console.log(JSON.stringify({passed,fixtureOnly:true}));
}
main().catch(e=>{console.error(e);process.exitCode=1});
