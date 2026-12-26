import test from 'node:test';
import assert from 'node:assert/strict';
import { max2Access } from '../src/evolution/max2-coordination.js';

const stale = {MEL_AUTONOMY_ENGINE:'MAX2_ONLY',MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_PUBLICATION_ENABLED:'true'};
const forbidden = new Proxy({}, {get(){throw new Error('retired projection read historical control');}});
function assertRetired(env){
  const access=max2Access(env,forbidden);
  assert.equal(access.scope,'OBSERVE');
  assert.equal(access.code,'MAX2_RETIRED');
  assert.match(access.message,/MAX2 est retiré/);
  assert.equal(Object.hasOwn(access,'expires'),false);
  assert.equal(Object.hasOwn(access,'delivery'),false);
}
test('retired MAX2 projection never reads a stale historical mandate',()=>assertRetired({...stale,MEL_MAX2_RETIRED:'true'}));
test('MAX3 selection never exposes a MAX2 mandate under any retirement flag',()=>{
  for(const flag of ['true','false',undefined])assertRetired({...stale,MEL_AUTONOMY_ENGINE:'MAX3_ONLY',MEL_MAX2_RETIRED:flag,MAX3_ASSIGNMENT_ENABLED:'true'});
});
test('unconfigured source fixture retains historical observation semantics',()=>{
  const access=max2Access({...stale,MEL_MAX2_RETIRED:'false'},{paused:true,max_autonomy:false});
  assert.equal(access.scope,'OBSERVE');
  assert.equal(Object.hasOwn(access,'code'),false);
});
