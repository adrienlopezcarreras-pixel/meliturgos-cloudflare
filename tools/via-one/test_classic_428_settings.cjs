const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const [content,legacy,classic]=process.argv.slice(2).map(p=>fs.readFileSync(p,'utf8'));
const source=content.slice(content.indexOf('  function readSettings428'),content.indexOf('  async function restore()'));
const wanted={message:'continu',wait:4000,max:1},old={message:'VIA_TEST',wait:4000,max:0};
function fixture({cycle=null,writing=false,managed=false,active=true,persistOk=true}={}){
 let listener,clicks=0,saves=0;
 const st={...old,active,cycle,writing,count:3,attempts:3,restoring:false};
 const ctx={st,managed,api:{runtime:{onMessage:{addListener:fn=>listener=fn},sendMessage:async()=>({ok:true})}},status:()=>({}),setPhase:(phase,reason)=>Object.assign(st,{phase,reason}),persist:async()=>{saves++;return persistOk},remember:()=>{},tick:()=>{},now:()=>1,key:()=>'/chat',snapshot:()=>({sig:'s'}),stop:()=>{st.active=false;st.cycle=null},sendNow:async()=>{clicks++;return {ok:true}}};
 vm.runInNewContext(source,ctx);
 return {st,request:(type,settings)=>listener({type,settings}),clicks:()=>clicks,saves:()=>saves};
}
(async()=>{
 let n=0;async function test(name,f){await f();n++;console.log('PASS',name)}
 await test('new settings apply on idle explicit start',async()=>{const f=fixture();assert.equal((await f.request('start',wanted)).ok,true);assert.equal(f.st.message,'continu');assert.equal(f.st.max,1)});
 await test('different settings while receipt pending pause old loop, keep receipt',async()=>{const cycle={received:false};const f=fixture({cycle});assert.equal((await f.request('start',wanted)).ok,false);assert.equal(f.st.active,false);assert.equal(f.st.cycle,cycle);assert.equal(f.saves(),1);assert.equal(f.clicks(),0)});
 await test('same settings during receipt remain pending',async()=>{const cycle={received:false};const f=fixture({cycle});assert.equal((await f.request('start',old)).ok,false);assert.equal(f.st.active,true);assert.equal(f.st.cycle,cycle)});
 await test('new settings during write stop old authorization',async()=>{const f=fixture({writing:true});assert.equal((await f.request('start',wanted)).ok,false);assert.equal(f.st.active,false)});
 await test('manual send rejects different displayed settings',async()=>{const f=fixture();assert.equal((await f.request('sendNow',wanted)).ok,false);assert.equal(f.st.active,false);assert.equal(f.clicks(),0)});
 await test('manual send rejects missing settings',async()=>{const f=fixture();assert.equal((await f.request('sendNow')).ok,false);assert.equal(f.clicks(),0)});
 await test('manual send with exact active settings accepted',async()=>{const f=fixture();assert.equal((await f.request('sendNow',old)).ok,true);assert.equal(f.clicks(),1)});
 await test('manual send with matching pending receipt refused',async()=>{const f=fixture({cycle:{received:false}});assert.equal((await f.request('sendNow',old)).ok,false);assert.equal(f.clicks(),0)});
 await test('failure to persist pause is explicitly reported',async()=>{const f=fixture({persistOk:false});const r=await f.request('sendNow',wanted);assert.match(r.error,/sauvegarde non confirmée/);assert.equal(f.st.active,false);assert.equal(f.clicks(),0)});
 await test('managed tab and invalid settings still refused',async()=>{const f=fixture({managed:true});assert.equal((await f.request('start',wanted)).ok,false);assert.equal((await f.request('sendNow',wanted)).ok,false);assert.equal(f.clicks(),0);const g=fixture();assert.equal((await g.request('start',{...wanted,max:-1})).ok,false)});
 await test('popup forwards chosen settings on manual send',async()=>{assert.match(legacy,/\['start','sendNow'\]\.includes\(kind\)/);assert.match(legacy,/Message enregistré/);assert.match(classic,/s\.configuredMessage/);assert.match(content,/configuredMessage:st\.message/)});
 console.log(JSON.stringify({passed:n,fixtureOnly:true}));
})().catch(e=>{console.error(e);process.exitCode=1});
