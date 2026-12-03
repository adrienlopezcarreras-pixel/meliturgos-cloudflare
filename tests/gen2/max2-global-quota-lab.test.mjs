import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from '../helpers/sqlite-d1.mjs';
import {installGlobalQuotaLab,reserveGlobalQuotaLab,transitionGlobalQuotaLab,readGlobalQuotaLab} from '../../src/evolution/max2-global-quota-lab.js';
const day='2026-12-03',id='a'.repeat(64),other='b'.repeat(64),proof='c'.repeat(64);
const request={id,day,estimate:40,reserve:20,cap:100};
const fixture=async fn=>{const db=sqliteD1();try{await installGlobalQuotaLab(db);await fn(db);}finally{db.close();}};
const reserve=(db,patch={})=>reserveGlobalQuotaLab(db,{...request,...patch});
const move=(db,type,patch={})=>transitionGlobalQuotaLab(db,{id,day,currentDay:day,type,...patch});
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
