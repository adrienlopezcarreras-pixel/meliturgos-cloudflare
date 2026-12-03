import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from '../helpers/sqlite-d1.mjs';
import {installGlobalQuotaLab,readGlobalQuotaLab,transitionGlobalQuotaLab,reserveGlobalQuotaLab} from '../../src/evolution/max2-global-quota-lab.js';
import {tickMax2SharedQuotaLab} from '../../src/evolution/max2-shared-quota-tick-lab.js';
const now=Date.parse('2026-12-03T09:00:00Z'),day='2026-12-03',sha='a'.repeat(40),proof='e'.repeat(64);
const model='@cf/openai/gpt-oss-120b',bound={schema:'mel.max2.synthetic-token-bound/v1',inputTokens:1000,outputTokens:1000};
const plan=[{phase:'PLAN',requestDigest:'b'.repeat(64),model,bound},{phase:'IMPLEMENT',requestDigest:'c'.repeat(64),model,bound}];
const job={id:'job-1',updated_at:120,requested_by:'mel-autonomy',status:'TEACHER_APPROVED'};
const control={paused:false,max_autonomy:true,owner_control_version:42,launch_approved_sha:sha,repair:null,repair_invalid:false};
const snap=i=>({now,runningSha:sha,canonicalJob:job,control,leaseAvailable:true,cloudAuthorized:true,operation:{jobId:job.id,updatedAt:job.updated_at,status:job.status,authorizedSha:sha,phase:plan[i].phase,execution:'cloud',requestDigest:plan[i].requestDigest,stepEstimate:1,completionReserve:0}});
const fixture=async fn=>{const db=sqliteD1();try{await installGlobalQuotaLab(db);await db.prepare('INSERT INTO mel_ai_neuron_budget(day) VALUES(?)').bind(day).run();await fn(db);}finally{db.close();}};
const tick=(db,i=0,patch={},opts={})=>tickMax2SharedQuotaLab(db,{...snap(i),...patch},{plan,stepIndex:i,configuredCap:400,...opts});
const expect=(x,k,status)=>{assert.equal(x.kind,k);if(status)assert.equal(x.status,status);};
const q=db=>readGlobalQuotaLab(db,{day,cap:240});
const start=async db=>{const a=await tick(db);expect(a,'COMMITTED','RESERVED');const b=await tick(db);expect(b,'COMMITTED','STARTED');assert.equal(a.id,b.id);return b;};
const settle=(db,id,actual)=>transitionGlobalQuotaLab(db,{id,day,now,type:'SETTLE',actual,evidence:proof});
test('canonical estimates override untrusted operation costs and reserve whole plan',()=>fixture(async db=>{
 expect(await tick(db),'COMMITTED','RESERVED');
 assert.deepEqual(await q(db),{kind:'OBSERVED',actualNeurons:0,heldNeurons:100,completionMargin:100,available:40,calls:0});
}));
test('one transition per tick; started receipt cannot dispatch twice',()=>fixture(async db=>{
 const b=await start(db);const x=await tick(db);expect(x,'WAIT');assert.equal(x.code,'LAB_AWAITING_SYNTHETIC_RESULT');assert.equal(x.id,b.id);
 assert.equal((await q(db)).heldNeurons,100);
}));
test('complete two-step path preserves margin and settles a single shared counter',()=>fixture(async db=>{
 const a=await start(db);expect(await settle(db,a.id,80),'COMMITTED');expect(await tick(db),'OBSERVED_SETTLED');assert.equal((await q(db)).completionMargin,100);
 const b=await tick(db,1);expect(b,'COMMITTED','RESERVED');expect(await tick(db,1),'COMMITTED','STARTED');expect(await settle(db,b.id,70),'COMMITTED');
 expect(await tick(db,1),'OBSERVED_SETTLED');assert.deepEqual(await q(db),{kind:'OBSERVED',actualNeurons:150,heldNeurons:0,completionMargin:0,available:90,calls:2});
}));
test('second phase cannot start before exact first receipt settles',()=>fixture(async db=>{expect(await tick(db,1),'WAIT');await start(db);expect(await tick(db,1),'WAIT');}));
test('STOP and lease fences prevent reserve and start',()=>fixture(async db=>{
 expect(await tick(db,0,{control:{...control,paused:true}}),'WAIT');assert.equal((await q(db)).heldNeurons,0);await tick(db);
 expect(await tick(db,0,{leaseAvailable:false}),'WAIT');expect(await tick(db,0,{control:{...control,paused:true}}),'WAIT');assert.equal((await q(db)).heldNeurons,100);
}));
test('changed job revision cannot reuse identical receipt',()=>fixture(async db=>{
 await tick(db);const x=await tick(db,0,{canonicalJob:{...job,updated_at:121},operation:{...snap(0).operation,updatedAt:121}});expect(x,'WAIT');assert.equal(x.code,'LAB_RECEIPT_CONTEXT_CHANGED');
}));
test('changed plan cannot reuse receipt or transfer predecessor margin',()=>fixture(async db=>{
 const a=await start(db);await settle(db,a.id,80);
 expect(await tick(db,1,{}, {plan:[plan[0],{...plan[1],bound:{...bound,outputTokens:999}}]}),'WAIT');
}));
test('other consumers reduce actual available quota',()=>fixture(async db=>{
 expect(await reserveGlobalQuotaLab(db,{id:'f'.repeat(64),day,now,estimate:41,reserve:0,cap:240}),'COMMITTED');
 expect(await tick(db),'WAIT');assert.equal((await q(db)).heldNeurons,41);
}));
test('two concurrent starts produce one committed receipt',()=>fixture(async db=>{
 await tick(db);const rs=await Promise.all([tick(db),tick(db)]);assert.equal(rs.filter(x=>x.kind==='COMMITTED').length,1);
}));
test('absent daily row fails closed, no implicit initialization',async()=>{const db=sqliteD1();try{await installGlobalQuotaLab(db);expect(await tick(db),'WAIT');assert.equal(await db.prepare('SELECT neurons FROM mel_ai_neuron_budget WHERE day=?').bind(day).first(),null);}finally{db.close();}});
