import test from 'node:test';
import assert from 'node:assert/strict';
import { tryOptionalNativeCompanionFallback as fallback, classifyCompanionHardwareControl as classify } from '../src/api/native-companion-fallback.js';

test('current UI-05 implementation refuses offline, denied and HALT receipts',async()=>{
 for(const code of ['COMPUTER_OFFLINE','PERMISSION_DENIED','OWNER_HALT_ACTIVE']){
  let calls=0;
  assert.equal(await fallback({env:{},messages:[{role:'user',content:'bonjour'}],
   execute:async()=>{calls++;return {ok:true,code,text:'obsolete text'};}}),null);
  assert.equal(calls,1);
 }
});

test('the current UI-05 implementation keeps a software double separate from physical evidence',async()=>{
 const result=await fallback({env:{},messages:[{role:'user',content:'bonjour'}],
  execute:async()=>({ok:true,text:'synthetic text',backend:'software-test-double',hardware_test_performed:true})});
 assert.equal(result.text,'synthetic text');
 assert.equal(result.provenance.hardware_test_performed,false);
 assert.equal(result.provenance.evidence_scope,'INFERENCE_RESPONSE');
});

test('offline classifier cannot certify a fabricated paired-device receipt',()=>{
 const result=classify('screen',{source:'paired-windows-companion',status:'SUCCESS',ok:true,
  physical_receipt:{kind:'ON_DEVICE_OBSERVED',control:'screen',device_id:'fixture',observed_at:123}});
 assert.equal(result.status,'BLOCKED');
 assert.equal(result.physical_verified,false);
 assert.equal(result.reason,'PHYSICAL_PROOF_UNVERIFIED');
});
