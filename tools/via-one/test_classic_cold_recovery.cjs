const vm=require('node:vm'),fs=require('node:fs'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const source=fs.readFileSync(process.argv[2],'utf8');
const Native=[], sent=[], inventory=[], result=[]; let up=false, commands=[], managed=false;
const handlers={};
const evt=n=>({addListener:f=>handlers[n]=f});
const tab={id:7,url:'https://chatgpt.com/c/synthetic-test',title:'Synthetic cold recovery',cookieStoreId:'firefox-default'};
const api={runtime:{getManifest:()=>({version:'4.2.5'}),
 sendNativeMessage:async(host,m)=>{assert.equal(host,'org.via.one_missions');assert.equal(m.addon,'4.2.5');Native.push(m.op);if(!up)throw Error('offline');if(m.op==='ping')return {ok:true};if(m.op==='classic.poll'){inventory.push(m.items);let f=commands.shift();return {ok:true,command:f?f(m.items):null}}if(m.op==='classic.result'){result.push(m);return {ok:true}}throw Error('unexpected')},
 onStartup:evt('startup'),onInstalled:evt('installed'),onMessage:evt('message')},
 tabs:{query:async()=>[tab],get:async()=>tab,sendMessage:async(id,m)=>{assert.equal(id,7);if(m.type==='status')return {active:false,managed,count:0,phase:'idle'};sent.push(m.type);return {ok:true}}},
 alarms:{onAlarm:evt('alarm')},scripting:{executeScript:async()=>{throw Error('unexpected audit')}}};
const pause=()=>new Promise(r=>setImmediate(r));
async function wait(){for(let i=0;i<8;i++)await pause()}
function command(items,action,key=items[0].key){return {action,receipt:'synthetic-'+action,targets:[{id:7,key}],settings:{}}}
const pass=[];
(async()=>{
 vm.runInNewContext(source,{api,crypto:{randomUUID:()=>crypto.randomUUID()}});
 await wait();assert.deepEqual(Native,['ping']);assert.equal(sent.length,0);pass.push('cold unavailable: no action');
 up=true;handlers.alarm({name:'unrelated'});await wait();assert.equal(Native.length,1);pass.push('unrelated alarm ignored');
 handlers.alarm({name:'via8'});await wait();assert.equal(inventory.length,1);assert.equal(sent.length,0);pass.push('native bridge recovered by alarm without sending');
 commands.push(items=>command(items,'start','wrong-key'));handlers.alarm({name:'via8'});await wait();assert.equal(sent.length,0);assert.equal(result.at(-1).done,0);pass.push('wrong binding refused');
 managed=true;commands.push(items=>command(items,'start'));handlers.alarm({name:'via8'});await wait();assert.equal(sent.length,0);assert.equal(result.at(-1).done,0);pass.push('managed tab refused');
 managed=false;commands.push(items=>command(items,'start'));handlers.alarm({name:'via8'});await wait();assert.deepEqual(sent,['start']);assert.equal(result.at(-1).done,1);assert.equal(result.at(-1).total,1);pass.push('exact binding one action with exact receipt');
 handlers.alarm({name:'via8'});await wait();assert.deepEqual(sent,['start']);pass.push('no autonomous re-send without fresh command');
 up=false;handlers.alarm({name:'via8'});await wait();assert.deepEqual(sent,['start']);up=true;commands.push(items=>command(items,'stop'));handlers.alarm({name:'via8'});await wait();assert.deepEqual(sent,['start','stop']);pass.push('recover after disconnect and explicit stop');
 console.log(JSON.stringify({version:'4.2.5',sourceSha256:crypto.createHash('sha256').update(source).digest('hex'),passed:pass.length,tests:pass,actualBrowser:false,actualSends:0}));
})().catch(e=>{console.error(e);process.exitCode=1});