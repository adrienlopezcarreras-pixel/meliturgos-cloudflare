import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from '../helpers/sqlite-d1.mjs';
import {installGlobalQuotaLab,reserveGlobalQuotaLab,transitionGlobalQuotaLab,readGlobalQuotaLab} from '../../src/evolution/max2-global-quota-lab.js';
import {tickMax2SharedConsumerLab,settleMax2SharedConsumerLab} from '../../src/evolution/max2-shared-consumer-lab.js';
const now=Date.parse('2026-12-03T09:00:00Z'),day='2026-12-03',model='@cf/openai/gpt-oss-120b';
const dg=n=>n.toString(16).padStart(64,'0');
const operation={model,bound:{schema:'mel.max2.synthetic-token-bound/v1',inputTokens:1000,outputTokens:1000}};
const opts=(id,lane='owner',patch={})=>({requestId:dg(id),lane,configuredCap:400,operation,now,...patch});
const sample=o=>({schema:'mel.max2.mock-shared-consumer-result/v1',requestId:o.requestId,model,usage:{prompt_tokens:1000,completion_tokens:500}});
const maxReq={id:dg(900),missionId:dg(901),day,now,estimate:100,reserve:100,cap:240};
async function fixture(fn){const db=sqliteD1();try{await installGlobalQuotaLab(db);await fn(db);}finally{db.close();}}
const q=db=>readGlobalQuotaLab(db,{day,cap:400});
test('MAX completion margin is protected from bounded owner chat admission',()=>fixture(async db=>{
 assert.equal((await reserveGlobalQuotaLab(db,maxReq)).status,'RESERVED');
 assert.equal((await tickMax2SharedConsumerLab(db,opts(1))).status,'RESERVED');
 assert.equal((await tickMax2SharedConsumerLab(db,opts(2))).status,'RESERVED');
 assert.equal((await tickMax2SharedConsumerLab(db,opts(3))).kind,'WAIT');
 assert.equal((await q(db)).heldNeurons,300);assert.equal((await q(db)).completionMargin,100);
}));
test('background consumers compete atomically rather than oversubscribing same balance',()=>fixture(async db=>{
 const results=await Promise.all([1,2,3,4].map(i=>tickMax2SharedConsumerLab(db,opts(i,'background'))));
 assert.equal(results.filter(x=>x.status==='RESERVED').length,2);
 assert.equal((await q(db)).heldNeurons,200);
}));
test('owner consumer already reserved reduces admission capacity for MAX',()=>fixture(async db=>{
 assert.equal((await tickMax2SharedConsumerLab(db,opts(1))).status,'RESERVED');
 assert.equal((await reserveGlobalQuotaLab(db,maxReq)).kind,'WAIT');
 assert.equal((await q(db)).heldNeurons,100);
}));
test('one shared consumer START and settlement debit measured usage exactly once',()=>fixture(async db=>{
 const o=opts(1);assert.equal((await tickMax2SharedConsumerLab(db,o)).status,'RESERVED');
 const a=await Promise.all([tickMax2SharedConsumerLab(db,o),tickMax2SharedConsumerLab(db,o)]);
 assert.equal(a.filter(x=>x.status==='STARTED').length,1);
 assert.equal((await settleMax2SharedConsumerLab(db,o,sample(o),now)).actualNeurons,66);
 assert.equal((await settleMax2SharedConsumerLab(db,o,sample(o),now)).kind,'OBSERVED_SETTLED');
 assert.equal((await q(db)).actualNeurons,66);assert.equal((await q(db)).calls,1);
}));
test('unknown shared consumer result stays unresolved and blocks new UTC day',()=>fixture(async db=>{
 const o=opts(1);await tickMax2SharedConsumerLab(db,o);await tickMax2SharedConsumerLab(db,o);
 assert.equal((await settleMax2SharedConsumerLab(db,o,{...sample(o),usage:null},now)).code,'LAB_CONSUMER_USAGE_UNKNOWN');
 assert.equal((await tickMax2SharedConsumerLab(db,opts(2,'owner',{now:now+86400000}))).kind,'WAIT');
 assert.equal((await q(db)).heldNeurons,100);
 assert.equal((await settleMax2SharedConsumerLab(db,o,sample(o),now+86400000)).actualNeurons,66);
 assert.equal((await tickMax2SharedConsumerLab(db,opts(2,'owner',{now:now+86400000}))).status,'RESERVED');
}));
test('wrong request and conflicting usage cannot alter shared accounting',()=>fixture(async db=>{
 const o=opts(1);await tickMax2SharedConsumerLab(db,o);await tickMax2SharedConsumerLab(db,o);
 assert.equal((await settleMax2SharedConsumerLab(db,o,{...sample(o),requestId:dg(2)},now)).code,'LAB_CONSUMER_RESULT_MISMATCH');
 assert.equal((await settleMax2SharedConsumerLab(db,o,sample(o),now)).actualNeurons,66);
 assert.equal((await settleMax2SharedConsumerLab(db,o,{...sample(o),usage:{prompt_tokens:1000,completion_tokens:600}},now)).code,'LAB_CONSUMER_RESULT_CONFLICT');
 assert.equal((await q(db)).actualNeurons,66);assert.equal((await q(db)).calls,1);
}));

test('same consumer identity cannot reserve again after lane or cap changes',()=>fixture(async db=>{
 const o=opts(1);assert.equal((await tickMax2SharedConsumerLab(db,o)).status,'RESERVED');
 for(const changed of [{...o,lane:'background'},{...o,configuredCap:500},{...o,now:now+86400000}]){
  assert.equal((await tickMax2SharedConsumerLab(db,changed)).code,'LAB_CONSUMER_RECEIPT_MISMATCH');
 }
 assert.equal((await q(db)).heldNeurons,100);
}));
test('same estimated cost with different token bounds cannot start or settle',()=>fixture(async db=>{
 const o=opts(1);assert.equal((await tickMax2SharedConsumerLab(db,o)).status,'RESERVED');
 const changed={...o,operation:{...operation,bound:{...operation.bound,inputTokens:999}}};
 assert.equal((await tickMax2SharedConsumerLab(db,changed)).code,'LAB_CONSUMER_RECEIPT_MISMATCH');
 assert.equal((await tickMax2SharedConsumerLab(db,o)).status,'STARTED');
 assert.equal((await settleMax2SharedConsumerLab(db,changed,sample(o),now)).code,'LAB_CONSUMER_RECEIPT_MISMATCH');
 assert.equal((await settleMax2SharedConsumerLab(db,o,sample(o),now)).actualNeurons,66);
}));
test('concurrent conflicting identities cannot both reserve',()=>fixture(async db=>{
 const o=opts(1),changed={...o,configuredCap:500};
 const a=await Promise.all([tickMax2SharedConsumerLab(db,o),tickMax2SharedConsumerLab(db,changed)]);
 assert.equal(a.filter(x=>x.status==='RESERVED').length,1);assert.equal((await q(db)).heldNeurons,100);
}));
