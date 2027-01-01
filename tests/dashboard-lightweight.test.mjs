import test from 'node:test';
import assert from 'node:assert/strict';
import router from '../src/router.js';
import { CapabilityBus } from '../src/capabilities/capability-bus.js';
import { roadmapSummary } from '../src/roadmap/master-roadmap.js';
import { SOFTWARE_CONTRACT_PROOFS } from '../src/roadmap/software-contract-proofs.js';

test('dashboard reads the declared registry without creating roadmap evidence', async t => {
  const env = { MELITURGOS_USER:'fixture', MELITURGOS_PASSWORD:crypto.randomUUID() };
  const authorization = 'Basic '+Buffer.from('fixture:'+env.MELITURGOS_PASSWORD).toString('base64');
  t.mock.method(globalThis,'fetch',async()=>{throw Error('offline')});
  const execution = t.mock.method(CapabilityBus.prototype,'execute');
  const ids = () => execution.mock.calls.map(call=>call.arguments[0]);
  const read = async path => {
    const response = await router.fetch(new Request('https://mel.test/api/gen2/'+path,{headers:{authorization}}),env,{});
    assert.equal(response.status,200);
    return response.json();
  };
  const {generated_at, ...expected} = roadmapSummary();
  for (const refresh of [0,1]) {
    const data = await read('dashboard-summary?refresh='+refresh);
    const {generated_at: timestamp, ...summary} = data.roadmap;
    assert.ok(Number.isFinite(Date.parse(timestamp)));
    assert.deepEqual(summary, expected);
    assert.equal(data.health_refreshed,Boolean(refresh));
    assert.ok(!ids().includes('roadmap.read'));
    for (const proof of SOFTWARE_CONTRACT_PROOFS) assert.ok(!ids().includes(proof.id));
  }
  const full = await read('roadmap');
  assert.equal(full.summary.total, expected.total);
  assert.ok(ids().includes('roadmap.read'));
  for (const proof of SOFTWARE_CONTRACT_PROOFS) assert.ok(ids().includes(proof.id));
});

test('health queue fills free slots, caps concurrency and keeps registration order', async () => {
  const bus = new CapabilityBus();
  const gate = Promise.withResolvers();
  let active=0, peak=0;
  const seen=[];
  const ids=Array.from({length:16},(_,i)=>'check.'+i);
  for(const id of ids) bus.records.set(id,{record:{id}});
  bus.refreshHealth=async id=>{
    peak=Math.max(peak,++active);
    seen.push(id);
    if(id===ids[0]) await gate.promise;
    else await Promise.resolve();
    active--;
  };
  const pending=bus.refreshHealthAll();
  await new Promise(resolve=>setImmediate(resolve));
  const beforeRelease=seen.length;
  gate.resolve();
  const rows=await pending;
  assert.equal(peak,6);
  assert.equal(beforeRelease,ids.length);
  assert.deepEqual(seen,ids);
  assert.deepEqual(rows.map(row=>row.id),ids);
});
