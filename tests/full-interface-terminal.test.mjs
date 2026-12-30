import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestGet } from '../src/pages/full-interface-v2.js';

test('full interface exposes the Waveshare terminal setup surface',async()=>{
  const r=await onRequestGet();
  const html=await r.text();
  assert.match(html,/data-view="terminal"/);
  assert.match(html,/data-panel="terminal"/);
  assert.match(html,/Créer un code d’appairage/);
  assert.match(html,/\/api\/device\/v1\/pair-code/);
  // The manual flashing script is superseded by the one-click Companion update.
  assert.match(html,/id="miniFlashCompanion"/);
  assert.doesNotMatch(html,/href="\/api\/device\/v1\/setup-script"/);
});

// MEL-FOUNDER-06: the bench proves the protocol, never the device. The MINI
// surface must not present a software run as a validated physical device.
test('the MINI surface never presents the software bench as a validated device', async () => {
  const { MINI_PHYSICAL_RECIPE, runMiniProtocolBench, createMiniProtocolDouble } = await import('../src/devices/mini-usb-provision.js');
  assert.equal(MINI_PHYSICAL_RECIPE.validated, false);
  assert.ok(MINI_PHYSICAL_RECIPE.steps.length >= 4, 'the physical recipe stays written down, separate from the bench');
  const bench = await runMiniProtocolBench(createMiniProtocolDouble());
  assert.equal(bench.hardware_validated, false);
  assert.equal(bench.proves, 'PROTOCOL_ONLY');
});

test('pair code UI clears stale, malformed and expired receipts and prevents duplicate submission', async()=>{
  const {runInNewContext}=await import('node:vm');
  const html=await (await onRequestGet()).text();
  const start=html.indexOf('let terminalPairExpiryTimer='),end=html.indexOf('async function flashMiniViaCompanion()',start);
  assert.ok(start>=0&&end>start);
  const elements=Object.fromEntries(['terminalPairCreate','terminalPairCode','terminalPairNote'].map(id=>['#'+id,{disabled:false,textContent:''}]));
  let response,calls=0,timer=null,now=1000000;
  class Clock extends Date{static now(){return now}}
  runInNewContext(html.slice(start,end),{qs:id=>elements[id],Date:Clock,jfetch:async()=>{calls++;return await response},
    setTimeout:(fn,delay)=>{timer={fn,delay};return 1},clearTimeout:()=>{timer=null}});
  const button=elements['#terminalPairCreate'],code=elements['#terminalPairCode'],note=elements['#terminalPairNote'];
  const valid={ok:true,code:'ABCD2345',expires_at:now+600000,ttl_seconds:600};
  response=Promise.resolve(valid);await button.onclick();
  assert.equal(code.textContent,'ABCD 2345');assert.equal(timer.delay,600000);
  const old=timer.fn;
  let resolve;response=new Promise(r=>{resolve=r});const pending=button.onclick();
  assert.equal(code.textContent,'—');assert.equal(timer,null);await button.onclick();assert.equal(calls,2);
  resolve(valid);await pending;old();assert.equal(code.textContent,'ABCD 2345');
  now+=600000;timer.fn();assert.equal(code.textContent,'—');assert.match(note.textContent,/expiré/);
  for(const invalid of [{...valid,expires_at:now+1,code:'ABCDI234'},{...valid,expires_at:now+1,ttl_seconds:999},valid,{...valid,expires_at:now+700000},{...valid,expires_at:now+1,ok:false}]){
    response=Promise.resolve(invalid);await button.onclick();assert.equal(code.textContent,'—');assert.match(note.textContent,/indisponible/);
  }
  response=Promise.resolve({...valid,expires_at:now+600000});await button.onclick();assert.equal(code.textContent,'ABCD 2345');
  response=Promise.reject(Error('unavailable'));await button.onclick();assert.equal(code.textContent,'—');assert.equal(button.disabled,false);assert.equal(timer,null);
});
