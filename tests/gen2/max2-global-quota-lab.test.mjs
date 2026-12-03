import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from '../helpers/sqlite-d1.mjs';
import {installGlobalQuotaLab,reserveGlobalQuotaLab,transitionGlobalQuotaLab,readGlobalQuotaLab,cancelGlobalQuotaChainLab} from '../../src/evolution/max2-global-quota-lab.js';
const day='2026-12-03',id='a'.repeat(64),other='b'.repeat(64),proof='c'.repeat(64);
const now=Date.parse(day+'T09:00:00Z'), tomorrow=now+86400000;
const request={id,day,now,estimate:40,reserve:20,cap:100};
const fixture=async fn=>{const db=sqliteD1();try{await installGlobalQuotaLab(db);await fn(db);}finally{db.close();}};
const reserve=(db,patch={})=>reserveGlobalQuotaLab(db,{...request,...patch});
const move=(db,type,{currentDay=day,...patch}={})=>transitionGlobalQuotaLab(db,{id,day,now:Date.parse(currentDay+'T09:00:00Z'),type,...patch});
const row=db=>db.prepare('SELECT neurons,calls FROM mel_ai_neuron_budget WHERE day=?').bind(day).first();
const expect=(x,k,status)=>{assert.equal(x.kind,k);if(status)assert.equal(x.status,status);};
const start=async db=>{expect(await reserve(db),'COMMITTED');expect(await move(db,'START'),'COMMITTED');};
test('reservation debits canonical counter before dispatch',()=>fixture(async db=>{expect(await reserve(db),'COMMITTED','RESERVED');assert.equal((await row(db)).neurons,40);assert.equal((await row(db)).calls,0);}));
test('competing consumers cannot reserve same remaining quota',()=>fixture(async db=>{const a=await Promise.all([reserve(db,{estimate:60,reserve:0}),reserve(db,{id:other,estimate:60,reserve:0})]);assert.equal(a.filter(x=>x.kind==='COMMITTED').length,1);assert.equal((await row(db)).neurons,60);}));
test('existing fractional consumption preserved',()=>fixture(async db=>{await db.prepare('INSERT INTO mel_ai_neuron_budget(day,neurons) VALUES(?,?)').bind(day,40.5).run();expect(await reserve(db),'WAIT');assert.equal((await row(db)).neurons,40.5);}));
test('duplicate receipt cannot debit again',()=>fixture(async db=>{await reserve(db);expect(await reserve(db),'WAIT');assert.equal((await row(db)).neurons,40);}));
test('start rechecks remaining completion reserve',()=>fixture(async db=>{await reserve(db);await db.prepare('UPDATE mel_ai_neuron_budget SET neurons=90 WHERE day=?').bind(day).run();expect(await move(db,'START'),'WAIT');assert.equal((await row(db)).neurons,90);}));
test('actual spend replaces hold exactly once',()=>fixture(async db=>{await start(db);expect(await move(db,'SETTLE',{actual:17,evidence:proof}),'COMMITTED','SETTLED');expect(await move(db,'SETTLE',{actual:17,evidence:proof}),'WAIT');assert.equal((await row(db)).neurons,17);assert.equal((await row(db)).calls,1);}));
test('overrun retained instead of clipped',()=>fixture(async db=>{await start(db);await move(db,'SETTLE',{actual:120,evidence:proof});assert.equal((await row(db)).neurons,120);expect(await reserve(db,{id:other}),'WAIT');}));
test('unstarted hold release restores balance without counting call',()=>fixture(async db=>{await reserve(db);expect(await move(db,'RELEASE'),'COMMITTED');expect(await move(db,'RELEASE'),'WAIT');assert.equal((await row(db)).neurons,0);assert.equal((await row(db)).calls,0);}));
test('started hold cannot release or redispatch',()=>fixture(async db=>{await start(db);expect(await move(db,'RELEASE'),'WAIT');expect(await move(db,'START'),'WAIT');assert.equal((await row(db)).neurons,40);}));
test('late settlement belongs to original day; late start refused',()=>fixture(async db=>{await reserve(db);expect(await move(db,'START',{currentDay:'2026-12-04'}),'WAIT');expect(await move(db,'START'),'COMMITTED');expect(await move(db,'SETTLE',{currentDay:'2026-12-04',actual:10,evidence:proof}),'COMMITTED');assert.equal((await row(db)).neurons,10);}));
test('missing evidence cannot settle',()=>fixture(async db=>{await start(db);expect(await move(db,'SETTLE',{actual:10}),'WAIT');assert.equal((await row(db)).neurons,40);}));
test('unknown receipt cannot create spend',()=>fixture(async db=>{expect(await move(db,'START'),'WAIT');assert.equal(await row(db),null);}));
test('background cap protects owner share using same canonical counter',()=>fixture(async db=>{expect(await reserve(db,{estimate:60,cap:60,reserve:0}),'COMMITTED');expect(await reserve(db,{id:other,estimate:1,cap:60,reserve:0}),'WAIT');expect(await reserve(db,{id:other,estimate:40,cap:100,reserve:0}),'COMMITTED');assert.equal((await row(db)).neurons,100);}));
test('no implicit installation and invalid inputs fail closed',async()=>{const db=sqliteD1();try{expect(await reserve(db),'WAIT');expect(await reserve(db,{estimate:0}),'WAIT');}finally{db.close();}});

test('another consumer cannot spend the reserved completion margin',()=>fixture(async db=>{
 expect(await reserve(db),'COMMITTED');expect(await reserve(db,{id:other,estimate:41,reserve:0}),'WAIT');
 expect(await reserve(db,{id:other,estimate:40,reserve:0}),'COMMITTED');assert.equal((await row(db)).neurons,80);
 expect(await move(db,'START'),'COMMITTED');
}));
test('settling releases the step margin without double counting actual consumption',()=>fixture(async db=>{
 await start(db);expect(await reserve(db,{id:other,estimate:41,reserve:0}),'WAIT');
 expect(await move(db,'SETTLE',{actual:17,evidence:proof}),'COMMITTED');
 expect(await reserve(db,{id:other,estimate:83,reserve:0}),'COMMITTED');
 assert.equal((await row(db)).neurons,100);
}));
test('read separates actual consumption from held estimates and completion margin',()=>fixture(async db=>{
 await db.prepare('INSERT INTO mel_ai_neuron_budget(day,neurons) VALUES(?,?)').bind(day,10.5).run();
 await reserve(db);assert.deepEqual(await readGlobalQuotaLab(db,{day,cap:100}),{kind:'OBSERVED',actualNeurons:10.5,heldNeurons:40,completionMargin:20,available:29.5,calls:0});
 await move(db,'START');await move(db,'SETTLE',{actual:17,evidence:proof});
 assert.deepEqual(await readGlobalQuotaLab(db,{day,cap:100}),{kind:'OBSERVED',actualNeurons:27.5,heldNeurons:0,completionMargin:0,available:72.5,calls:1});
}));
test('absent day and inconsistent counter remain unknown',()=>fixture(async db=>{
 expect(await readGlobalQuotaLab(db,{day,cap:100}),'WAIT');assert.equal(await row(db),null);
 await reserve(db);await db.prepare('UPDATE mel_ai_neuron_budget SET neurons=10 WHERE day=?').bind(day).run();
 expect(await readGlobalQuotaLab(db,{day,cap:100}),'WAIT');
}));

const mission='d'.repeat(64),next='e'.repeat(64),third='f'.repeat(64);
const chainStart=async db=>{expect(await reserve(db,{missionId:mission}),'COMMITTED');expect(await move(db,'START'),'COMMITTED');expect(await move(db,'SETTLE',{actual:17,evidence:proof}),'COMMITTED');};
const successor=(db,patch={})=>reserve(db,{id:next,missionId:mission,predecessor:id,estimate:20,reserve:0,...patch});
test('settled chain retains its completion margin between ticks',()=>fixture(async db=>{
 await chainStart(db);assert.deepEqual(await readGlobalQuotaLab(db,{day,cap:100}),{kind:'OBSERVED',actualNeurons:17,heldNeurons:0,completionMargin:20,available:63,calls:1});
 expect(await reserve(db,{id:other,estimate:64,reserve:0}),'WAIT');expect(await reserve(db,{id:other,estimate:63,reserve:0}),'COMMITTED');
 expect(await successor(db),'COMMITTED');assert.equal((await row(db)).neurons,100);
 expect(await move(db,'START',{id:next}),'COMMITTED');expect(await move(db,'SETTLE',{id:next,actual:15,evidence:proof}),'COMMITTED');
 assert.deepEqual(await readGlobalQuotaLab(db,{day,cap:100}),{kind:'OBSERVED',actualNeurons:32,heldNeurons:63,completionMargin:0,available:5,calls:2});
}));
test('competing successor cannot take same predecessor margin twice',()=>fixture(async db=>{
 await chainStart(db);const rs=await Promise.all([successor(db),successor(db,{id:third})]);assert.equal(rs.filter(x=>x.kind==='COMMITTED').length,1);assert.equal((await row(db)).neurons,37);
}));
test('successor must match mission, day, cap and exact planned margin',()=>fixture(async db=>{
 await chainStart(db);
 for(const patch of [{missionId:other},{day:'2026-12-04'},{cap:101},{estimate:19},{estimate:21},{reserve:1},{predecessor:third}])expect(await successor(db,patch),'WAIT');
 assert.equal((await row(db)).neurons,17);assert.equal((await readGlobalQuotaLab(db,{day,cap:100})).completionMargin,20);
}));
test('unsettled predecessor cannot transfer margin',()=>fixture(async db=>{
 await reserve(db,{missionId:mission});expect(await successor(db),'WAIT');await move(db,'START');expect(await successor(db),'WAIT');
}));
test('same mission cannot create a second root',()=>fixture(async db=>{
 await chainStart(db);expect(await reserve(db,{id:next,missionId:mission}),'WAIT');assert.equal((await row(db)).neurons,17);
}));
test('chain cannot release margin implicitly or roll over',()=>fixture(async db=>{
 await reserve(db,{missionId:mission});expect(await move(db,'RELEASE'),'WAIT');assert.equal((await row(db)).neurons,40);
 expect(await move(db,'START',{currentDay:'2026-12-04'}),'WAIT');
 expect(await move(db,'START'),'COMMITTED');expect(await move(db,'SETTLE',{actual:17,evidence:proof,currentDay:'2026-12-04'}),'COMMITTED');
 expect(await successor(db,{day:'2026-12-04'}),'WAIT');
}));
test('multi-hop transfer preserves remaining margin until final settlement',()=>fixture(async db=>{
 expect(await reserve(db,{missionId:mission,estimate:20,reserve:40}),'COMMITTED');await move(db,'START');await move(db,'SETTLE',{actual:15,evidence:proof});
 expect(await successor(db,{estimate:25,reserve:15}),'COMMITTED');await move(db,'START',{id:next});await move(db,'SETTLE',{id:next,actual:20,evidence:proof});
 assert.equal((await readGlobalQuotaLab(db,{day,cap:100})).completionMargin,15);
 expect(await successor(db,{id:third,predecessor:next,estimate:15,reserve:0}),'COMMITTED');await move(db,'START',{id:third});await move(db,'SETTLE',{id:third,actual:10,evidence:proof});
 assert.deepEqual(await readGlobalQuotaLab(db,{day,cap:100}),{kind:'OBSERVED',actualNeurons:45,heldNeurons:0,completionMargin:0,available:55,calls:3});
}));

const cancel=(db,patch={})=>cancelGlobalQuotaChainLab(db,{missionId:mission,tailId:id,day,now,expectedStatus:'RESERVED',evidence:proof,...patch});
test('explicit cancellation of unstarted chain releases hold and margin atomically',()=>fixture(async db=>{
 await reserve(db,{missionId:mission});expect(await cancel(db),'COMMITTED','CANCELLED');
 assert.deepEqual(await readGlobalQuotaLab(db,{day,cap:100}),{kind:'OBSERVED',actualNeurons:0,heldNeurons:0,completionMargin:0,available:100,calls:0});
 expect(await move(db,'START'),'WAIT');expect(await reserve(db,{id:next,missionId:mission}),'WAIT');
}));
test('settled cancellation releases only future margin, never actual cost',()=>fixture(async db=>{
 await chainStart(db);expect(await cancel(db,{expectedStatus:'SETTLED'}),'COMMITTED','CANCELLED');
 assert.deepEqual(await readGlobalQuotaLab(db,{day,cap:100}),{kind:'OBSERVED',actualNeurons:17,heldNeurons:0,completionMargin:0,available:83,calls:1});
 expect(await successor(db),'WAIT');expect(await cancel(db,{expectedStatus:'SETTLED'}),'WAIT');
 assert.equal((await row(db)).neurons,17);
}));
test('started or ambiguous receipt cannot be cancelled',()=>fixture(async db=>{
 await reserve(db,{missionId:mission});await move(db,'START');expect(await cancel(db),'WAIT');
 expect(await cancel(db,{expectedStatus:'SETTLED'}),'WAIT');assert.equal((await row(db)).neurons,40);
 assert.equal((await readGlobalQuotaLab(db,{day,cap:100})).completionMargin,20);
}));
test('wrong tail, mission, day, status or missing evidence refused',()=>fixture(async db=>{
 await chainStart(db);
 for(const patch of [{},{tailId:next,expectedStatus:'SETTLED'},{missionId:other,expectedStatus:'SETTLED'},{day:'2026-12-04',expectedStatus:'SETTLED'},{evidence:null,expectedStatus:'SETTLED'}])expect(await cancel(db,patch),'WAIT');
 assert.equal((await readGlobalQuotaLab(db,{day,cap:100})).completionMargin,20);
}));
test('old tail cannot cancel a chain with a successor',()=>fixture(async db=>{
 await chainStart(db);await successor(db);expect(await cancel(db,{expectedStatus:'SETTLED'}),'WAIT');
 expect(await cancel(db,{tailId:next}),'COMMITTED');assert.equal((await row(db)).neurons,17);
}));
test('cancellation and start compete with one successful transition',()=>fixture(async db=>{
 await reserve(db,{missionId:mission});const rs=await Promise.all([cancel(db),move(db,'START')]);
 assert.equal(rs.filter(x=>x.kind==='COMMITTED').length,1);
}));
test('cancellation and successor compete with one successful transition',()=>fixture(async db=>{
 await chainStart(db);const rs=await Promise.all([cancel(db,{expectedStatus:'SETTLED'}),successor(db)]);
 assert.equal(rs.filter(x=>x.kind==='COMMITTED').length,1);
}));
test('cancellation record cannot be removed or rewritten',()=>fixture(async db=>{
 await reserve(db,{missionId:mission});await cancel(db);
 await assert.rejects(async()=>db.prepare('DELETE FROM max2_lab_chain_cancellations WHERE mission_id=?').bind(mission).run());
 await assert.rejects(async()=>db.prepare('UPDATE max2_lab_chain_cancellations SET evidence=? WHERE mission_id=?').bind(other,mission).run());
 expect(await reserve(db,{id:next,missionId:mission}),'WAIT');
}));

test('UTC day derives from synthetic clock, old or future reservations refused',()=>fixture(async db=>{
 for(const patch of [{now:tomorrow},{now:now-86400000},{now:NaN},{now:undefined}])expect(await reserve(db,patch),'WAIT');
 assert.equal(await row(db),null);
 expect(await reserve(db,{day:'2026-12-04',now:tomorrow}),'COMMITTED');
}));
test('unresolved previous-day started receipt blocks new-day reservations until settled',()=>fixture(async db=>{
 await start(db);const nextDay={id:other,day:'2026-12-04',now:tomorrow};
 expect(await reserve(db,nextDay),'WAIT');assert.equal((await row(db)).neurons,40);
 expect(await move(db,'SETTLE',{now:tomorrow,actual:17,evidence:proof}),'COMMITTED');
 expect(await reserve(db,nextDay),'COMMITTED');
 assert.equal((await row(db)).neurons,17);
 assert.equal((await readGlobalQuotaLab(db,{day:'2026-12-04',cap:100})).heldNeurons,40);
}));
test('previous-day unstarted hold never starts after midnight and can be released explicitly',()=>fixture(async db=>{
 await reserve(db);expect(await move(db,'START',{now:tomorrow}),'WAIT');
 expect(await reserve(db,{id:other,day:'2026-12-04',now:tomorrow}),'COMMITTED');
 expect(await move(db,'RELEASE',{now:tomorrow}),'COMMITTED');assert.equal((await row(db)).neurons,0);
}));
test('old chain cancelled after midnight retains historical consumption',()=>fixture(async db=>{
 await chainStart(db);expect(await cancel(db,{expectedStatus:'SETTLED',now:tomorrow}),'COMMITTED');
 expect(await reserve(db,{id:next,missionId:mission,predecessor:id,day:'2026-12-04',now:tomorrow,estimate:20,reserve:0}),'WAIT');
 assert.equal((await row(db)).neurons,17);
 assert.equal((await readGlobalQuotaLab(db,{day,cap:100})).completionMargin,0);
}));
test('same operation ID cannot be replayed against a new day',()=>fixture(async db=>{
 await start(db);await move(db,'SETTLE',{actual:17,evidence:proof,now:tomorrow});
 expect(await reserve(db,{day:'2026-12-04',now:tomorrow}),'WAIT');assert.equal((await row(db)).neurons,17);
}));
test('future-dated reconciliation and cancellation fail closed',()=>fixture(async db=>{
 await reserve(db,{missionId:mission});expect(await cancel(db,{now:now-86400000}),'WAIT');
 expect(await move(db,'START',{now:now-86400000}),'WAIT');expect(await move(db,'START'),'COMMITTED');
 expect(await move(db,'SETTLE',{now:now-86400000,actual:17,evidence:proof}),'WAIT');
 assert.equal((await row(db)).neurons,40);
}));
