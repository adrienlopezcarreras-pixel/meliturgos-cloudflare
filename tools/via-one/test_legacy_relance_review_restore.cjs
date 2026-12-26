// Verify the exact staged restore function without a browser account.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const raw=fs.readFileSync(process.argv[2],'utf8');
const a=raw.indexOf('  async function restore()'),b=raw.indexOf('  // DOM mutations',a);
assert.notEqual(a,-1);const code=raw.slice(a,b<0?undefined:b);
async function run(saved){
 const st={active:false,restoring:true,cycle:null};let sends=0,phase='';
 const ctx={st,api:{runtime:{sendMessage:async()=>({saved})}},key:()=>'/c/test',now:()=>1,snapshot:()=>({sig:'fixture'}),setPhase:p=>{phase=p},tick:()=>{if(st.active)sends++}};
 vm.createContext(ctx);vm.runInContext(code+'\nthis.run=restore;',ctx);await ctx.run();
 assert.equal(st.active,false);assert.equal(sends,0);assert.equal(st.restoring,false);
 return {st,phase};
}
(async()=>{
 const common={active:true,conversation:'/c/test',message:'Continue',count:3,attempts:4,wait:5000,max:10};
 let r=await run(common);assert.equal(r.st.count,3);assert.equal(r.phase,'arrêté');
 r=await run({...common,cycle:{received:false}});assert.equal(r.st.cycle.received,false);assert.equal(r.st.cycle.recovered,true);assert.equal(r.phase,'pause');
 r=await run({...common,conversation:'/c/other'});assert.equal(r.st.cycle,null);
 r=await run(null);assert.equal(r.st.cycle,null);
 console.log('4/4 restore cases; no automatic send');
})().catch(e=>{console.error(e);process.exitCode=1});
