const vm=require('node:vm'),fs=require('node:fs'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const source=fs.readFileSync(process.argv[2],'utf8');
const rec=new Map(),tabs=new Map(),pass=[];
const A='https://chatgpt.com/c/synthetic-original', B='https://chatgpt.com/c/synthetic-different';
const clone=x=>x==null?x:JSON.parse(JSON.stringify(x));
const tab=(id,url=A,extra={})=>({id,url,incognito:false,cookieStoreId:'firefox-default',...extra});
const sender=(id,extra={})=>({id:'via-one-test@local.example',frameId:0,tab:tabs.get(id),url:tabs.get(id).url,...extra});
const state=(conversation=A,active=true)=>({conversation,active,settings:{delay:10},count:3});
const add=(id,url=A,extra={})=>tabs.set(id,tab(id,url,extra));
function boot(){
 const messages=[],removed=[];
 const api={runtime:{id:'via-one-test@local.example',getManifest:()=>({version:'4.2.5'}),sendNativeMessage:async()=>{throw Error('offline')},onMessage:{addListener:f=>messages.push(f)}},
  sessions:{getTabValue:async(id,key)=>{assert.equal(key,'via_classic_session_v2');return clone(rec.get(id))},setTabValue:async(id,key,val)=>{assert.equal(key,'via_classic_session_v2');rec.set(id,clone(val))}},
  tabs:{get:async id=>tabs.get(id),onRemoved:{addListener:f=>removed.push(f)}},alarms:{onAlarm:{addListener:()=>{}}}};
 vm.runInNewContext(source,{browser:api,URL,crypto:{randomUUID:()=>crypto.randomUUID()},Date});
 return {call:(m,s)=>messages[0](m,s),remove:id=>removed[0](id)};
}
const write=(boot,id,saved,over={})=>boot.call({type:'relance:write',saved},sender(id,over));
const read=(boot,id,over={})=>boot.call({type:'relance:read'},sender(id,over));
(async()=>{
 let b=boot();add(7);assert.equal((await write(b,7,state())).ok,true);assert.equal((await read(b,7)).saved.active,true);pass.push('valid top-level session saved and read');
 for(const over of [{id:'foreign-extension'},{frameId:1},{url:B},{tab:tab(7,A,{incognito:true})},{tab:tab(7,A,{cookieStoreId:'firefox-container-1'})}]){
  assert.equal((await read(b,7,over)).ok,false);
 }pass.push('foreign, frame, path, private and container denied');
 assert.equal((await write(b,7,state(B))).ok,false);assert.equal(rec.get(7).saved.conversation,A);pass.push('wrong conversation write denied');
 const original=clone(rec.get(7));add(21);rec.set(21,clone(original));rec.delete(7);tabs.delete(7);b=boot();
 assert.equal((await read(b,21)).saved.active,true);assert.equal((await read(b,21)).saved.count,3);pass.push('new numeric tab ID after background restart preserves exact session');
 add(22);rec.set(22,clone(original));assert.equal((await read(b,22)).ok,false);pass.push('second tab with claimed duplicate token refused');
 add(7);assert.equal((await read(b,7)).saved,null);pass.push('numeric tab ID reuse without record does not restore permission');
 add(21,B);assert.equal((await read(b,21)).saved,null);assert.equal(rec.get(21).saved.active,false);add(21,A);assert.equal((await read(b,21)).saved.active,false);pass.push('navigation invalidates old authorization even on return');
 add(31);assert.equal((await write(b,31,state())).ok,true);const s=sender(31);const pending=b.call({type:'relance:write',saved:state()},s);add(31,B);assert.equal((await pending).ok,false);pass.push('navigation during asynchronous persistence denied');
 add(41);assert.equal((await write(b,41,state())).ok,true);assert.equal((await write(b,41,state(A,false))).ok,true);b=boot();assert.equal((await read(b,41)).saved.active,false);pass.push('STOP remains inactive across background restart');
 add(51,'https://example.com/c/test');assert.equal((await read(b,51)).ok,false);pass.push('non-ChatGPT origin refused');
 console.log(JSON.stringify({version:'4.2.5',sourceSha256:crypto.createHash('sha256').update(source).digest('hex'),passed:pass.length,tests:pass,actualBrowser:false,actualSends:0}));
})().catch(e=>{console.error(e);process.exitCode=1});