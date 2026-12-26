// Contract test of the actual prepared sendNow source; no network, UI or chat.
const fs=require('node:fs');const assert=require('node:assert/strict');const vm=require('node:vm');
const raw=fs.readFileSync(process.argv[2],'utf8');
const start=raw.indexOf('  async function sendNow()');
assert.notEqual(start,-1);
const end=raw.indexOf('  function tick()',start);
const send=raw.slice(start,end<0?undefined:end);
function fixture(options={}){
 let input=options.input||'',clicks=0,inserts=0,phase='',current={isConnected:true},attached=!!options.attached,conversation='/c/fixture';
 const c=current;
 const st={active:true,writing:false,cycle:null,max:5,count:0,attempts:0,retryAt:0,message:'Continue',conversation};
 const button={isConnected:true,click(){clicks++;if(options.clickThrows)throw Error('uncertain');}};
 const ctx={st,CHAT_HOST:/^https:\/\/chatgpt\.com\//,location:{href:'https://chatgpt.com/c/fixture'},key:()=>conversation,attached:()=>attached,composer:()=>current,
  now:()=>1000,busy:()=>({value:false}),draft:()=>input,draftKind:()=>input?'draft':'empty',norm:s=>String(s).trim(),
  snapshot:()=>({sig:'fixture',assistant:1,count:1,textLength:100,userCount:1}),
  setPhase:p=>{phase=p},stop:()=>{st.active=false},remember:()=>{},sendButton:()=>({el:button,how:'Envoyer'}),
  insert:(el,v)=>{inserts++;input=v;return true},delay:async()=>{if(options.replaceEditor)current={isConnected:true};if(options.changeDraft)input='user changed';if(options.addAttachment)attached=true;if(options.changeConversation)conversation='/c/other';if(options.stopDuring)st.active=false}};
 vm.createContext(ctx);vm.runInContext(send+'\nthis.run=sendNow;',ctx);
 return {run:ctx.run,st,stats:()=>({clicks,inserts,phase,input,c})};
}
(async()=>{
 let f=fixture();assert.equal((await f.run()).ok,true);assert.equal(f.stats().clicks,1);assert.equal((await f.run()).ok,false);assert.equal(f.stats().clicks,1);
 for(const options of [{input:'real draft'},{attached:true},{replaceEditor:true},{changeDraft:true},{addAttachment:true},{changeConversation:true},{stopDuring:true}]){
  f=fixture(options);assert.equal((await f.run()).ok,false,JSON.stringify(options));assert.equal(f.stats().clicks,0,JSON.stringify(options));
  if(options.input)assert.equal(f.stats().inserts,0);
  if(options.changeDraft)assert.equal(f.stats().input,'user changed');
 }
 f=fixture({clickThrows:true});assert.equal((await f.run()).ok,false);assert.equal(f.stats().clicks,1);assert.ok(f.st.cycle);assert.equal((await f.run()).ok,false);assert.equal(f.stats().clicks,1);
 console.log(JSON.stringify({scenarios:9,noLiveChat:true,clickMockOnly:true,passed:true}));
})().catch(err=>{console.error(err);process.exitCode=1});
