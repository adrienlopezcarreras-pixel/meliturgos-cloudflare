import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from '../helpers/sqlite-d1.mjs';
import {installGlobalQuotaLab,reserveGlobalQuotaLab,transitionGlobalQuotaLab} from '../../src/evolution/max2-global-quota-lab.js';
import {deriveMax2SharedQuotaLabContext} from '../../src/evolution/max2-shared-quota-tick-lab.js';
import {max2MeasuredFixtureRequestDigest,reconcileMax2MeasuredFixtureLab} from '../../src/evolution/max2-measured-result-lab.js';
const now=Date.parse('2026-12-03T09:00:00Z'),day='2026-12-03',model='@cf/openai/gpt-oss-120b';
const s={now,runningSha:'a'.repeat(40),canonicalJob:{id:'job-1',updated_at:120}};
const messages=[{role:'user',content:'fixture plan'}];
const bound={schema:'mel.max2.synthetic-token-bound/v1',inputTokens:1000,outputTokens:1000};
async function setup(fn,{start=true}={}){
 const db=sqliteD1({maintenanceFence:true});
 try{
  await installGlobalQuotaLab(db);
  const cloudPlan=[{phase:'PLAN',model,bound},{phase:'IMPLEMENT',model,bound}];
  for(const p of cloudPlan)p.requestDigest=await max2MeasuredFixtureRequestDigest(p,messages);
  const ctx=await deriveMax2SharedQuotaLabContext(s,{plan:cloudPlan,configuredCap:400});
  assert.equal(ctx.kind,'SYNTHETIC_CONTEXT');
  const req=ctx.requests[0];assert.equal((await reserveGlobalQuotaLab(db,req)).status,'RESERVED');
  if(start)assert.equal((await transitionGlobalQuotaLab(db,{id:req.id,day,now,type:'START'})).status,'STARTED');
  const fixture={schema:'mel.max2.mock-workers-result/v1',model,requestDigest:cloudPlan[0].requestDigest,result:{response:'mock output',usage:{prompt_tokens:1000,completion_tokens:500,total_tokens:1500}}};
  const tick=(patch={})=>reconcileMax2MeasuredFixtureLab(db,s,{cloudPlan,configuredCap:400,stepIndex:0,messages,fixture,now,...patch});
  // node:sqlite returns null-prototype rows; normalize only the row container.
  const budget=async()=>{const row=await db.prepare('SELECT neurons,calls FROM mel_ai_neuron_budget WHERE day=?').bind(day).first();assert.ok(row,'budget row must exist');return {...row};};
  await fn({db,tick,fixture,budget,req});
 }finally{db.close();}
}
test('measured usage settles one existing reservation and replay never charges twice',()=>setup(async({tick,budget})=>{
 const r=await tick();assert.equal(r.kind,'MEASURED_FIXTURE_SETTLED');assert.equal(r.actualNeurons,66);assert.equal(r.usableOutput,true);
 assert.equal((await tick()).kind,'OBSERVED_SETTLED');assert.deepEqual(await budget(),{neurons:66,calls:1});
}));
test('missing or inconsistent usage retains unresolved reservation',()=>setup(async({tick,fixture,budget,req})=>{
 for(const usage of [undefined,{prompt_tokens:1000,completion_tokens:500,total_tokens:1},{prompt_tokens:'1000',completion_tokens:500}]){
  assert.equal((await tick({fixture:{...fixture,result:{...fixture.result,usage}}})).code,'LAB_MEASURED_USAGE_UNKNOWN');
 }assert.deepEqual(await budget(),{neurons:req.estimate,calls:0});
}));
test('zero completion is charged as zero output tokens',()=>setup(async({tick,fixture,budget})=>{
 const r=await tick({fixture:{...fixture,result:{response:'',usage:{prompt_tokens:1000,completion_tokens:0}}}});
 assert.equal(r.actualNeurons,32);assert.equal(r.usableOutput,false);assert.deepEqual(await budget(),{neurons:32,calls:1});
}));
test('bound overrun is accounted but cannot be usable output',()=>setup(async({tick,fixture,budget})=>{
 const r=await tick({fixture:{...fixture,result:{response:'overrun',usage:{prompt_tokens:1000,completion_tokens:2000}}}});
 assert.equal(r.kind,'MEASURED_FIXTURE_SETTLED');assert.equal(r.actualNeurons,169);assert.equal(r.withinBounds,false);assert.equal(r.usableOutput,false);assert.deepEqual(await budget(),{neurons:169,calls:1});
}));
test('wrong request messages or model cannot settle receipt',()=>setup(async({tick,fixture,budget,req})=>{
 assert.equal((await tick({messages:[{role:'user',content:'other'}]})).code,'LAB_MEASURED_REQUEST_MISMATCH');
 assert.equal((await tick({fixture:{...fixture,model:'other'}})).code,'LAB_MEASURED_REQUEST_MISMATCH');assert.deepEqual(await budget(),{neurons:req.estimate,calls:0});
}));
test('local fallback is not cloud usage',()=>setup(async({tick,fixture,budget,req})=>{
 assert.equal((await tick({fixture:{...fixture,result:{...fixture.result,local:true}}})).code,'LAB_MEASURED_PROVIDER_MISMATCH');assert.deepEqual(await budget(),{neurons:req.estimate,calls:0});
}));
test('not started cannot be settled',()=>setup(async({tick,budget,req})=>{
 assert.equal((await tick()).code,'LAB_MEASURED_NOT_STARTED');assert.deepEqual(await budget(),{neurons:req.estimate,calls:0});
},{start:false}));
test('conflicting result after settlement cannot overwrite evidence or charge',()=>setup(async({tick,fixture,budget})=>{
 assert.equal((await tick()).kind,'MEASURED_FIXTURE_SETTLED');
 assert.equal((await tick({fixture:{...fixture,result:{...fixture.result,response:'different'}}})).code,'LAB_MEASURED_RESULT_CONFLICT');assert.deepEqual(await budget(),{neurons:66,calls:1});
}));
test('passive reconciliation after UTC rollover settles original day',()=>setup(async({tick,budget})=>{
 assert.equal((await tick({now:now+86400000})).kind,'MEASURED_FIXTURE_SETTLED');assert.deepEqual(await budget(),{neurons:66,calls:1});
}));
