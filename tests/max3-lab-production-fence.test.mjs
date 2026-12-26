import test from 'node:test';
import assert from 'node:assert/strict';
import { maybeHandleComputerApi } from '../src/devices/computer-companion-api.js';

test('ordinary Computer API refuses reserved laboratory identity before consuming pairing code or touching D1',async()=>{
  const env={DB:{prepare(){assert.fail('reserved identity reached production storage');}}};
  for(const computer_id of ['max3-lab-01',' MAX3-LAB-fixture ','max3-lab-']) {
    const response=await maybeHandleComputerApi(new Request('https://production.example/api/computer/v1/pair',{
      method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({computer_id,pair_code:'FIXTURE1'}),
    }),env);
    assert.equal(response.status,403);
    assert.equal((await response.json()).code,'MAX3_LAB_PAIRING_ROUTE_REQUIRED');
  }
});

test('ordinary device-authenticated routes refuse a laboratory namespace before reading token storage',async()=>{
  const env={DB:{prepare(){assert.fail('reserved device reached production storage');}}};
  for(const [suffix,method] of [['heartbeat','POST'],['commands','GET'],['control-state','GET'],['result','POST']]) {
    const response=await maybeHandleComputerApi(new Request('https://production.example/api/computer/v1/'+suffix,{
      method,headers:{'x-mel-computer-id':'max3-lab-fixture','authorization':'Bearer fixture'},
    }),env);
    assert.equal(response.status,403,suffix);
    assert.equal((await response.json()).code,'MAX3_LAB_DEVICE_ROUTE_REQUIRED',suffix);
  }
});
