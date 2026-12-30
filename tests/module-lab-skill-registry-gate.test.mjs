import test from 'node:test';
import assert from 'node:assert/strict';
import { CapabilityBus } from '../src/capabilities/capability-bus.js';
import { registerSkillRegistryCapabilities } from '../src/capabilities/skill-registry-capabilities.js';
import { restoreD1SkillRegistry } from '../src/evolution/d1-skill-registry-store.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';

const owner = { owner: 'fixture-owner', permissions: ['capabilities.manage'] };
const denial = 'MODULE_LAB_INDEPENDENT_PROOF_REQUIRED';

const requests = {
  'skill.module.candidate.register': {
    skill_id:'fixture', name:'Fixture', version:'candidate-1', capabilities:['fixture.run'],
    pipeline: {
      ok:true, status:'CANDIDATE', module_id:'fixture', candidate_ref:'candidate/fixture',
      activation_allowed:false, release_gate_required:true,
      stages:['AI_STATE_OF_PLAY','INSPECTION','PLAN_GATE','SPEC','GENERATE','VALIDATE','TEST','SANDBOX','SECURITY_REVIEW']
        .map(stage=>({stage,status:'PASS'})),
    },
  },
  'skill.module.release.verify': {
    skill_id:'fixture', candidate_version:'candidate-1', verified_version:'1',
    release_evidence: {
      approved:true, approval_id:'caller-supplied', tests_passed:true, sandbox_passed:true,
      security_passed:true, artifact_digest:'sha256:'+'a'.repeat(64), source_sha:'b'.repeat(40),
    },
  },
};

for (const [id,input] of Object.entries(requests)) {
  test(id+' refuses even complete caller reports before accessing storage', async () => {
    let calls=0;
    const bus=new CapabilityBus();
    registerSkillRegistryCapabilities(bus,{env:{DB:{prepare(){calls++; throw Error('unexpected DB access');}}}});
    assert.equal(bus.describe(id).health,'UNAVAILABLE');
    assert.equal(bus.describe(id).health_detail,denial);
    await assert.rejects(bus.execute(id,input,owner),error=>error.code==='CAPABILITY_UNAVAILABLE' && error.reason===denial);
    // Administrative enabling changes only availability metadata, not proof.
    bus.enable(id,owner);
    await assert.rejects(bus.execute(id,input,owner),error=>error.code==='CAPABILITY_UNAVAILABLE' && error.reason===denial);
    // The handler itself is also fail-closed if invoked outside dispatch.
    assert.throws(()=>bus.records.get(id).execute(input,owner),error=>error.code===denial);
    assert.equal(calls,0);
  });
}

test('historical Module Lab release is readable but cannot be reactivated by rollback', async () => {
  const db=sqliteD1();
  try {
    const registry=await restoreD1SkillRegistry(db);
    registry.register({skillId:'fixture',name:'Fixture',version:'legacy',capabilities:['fixture.run'],
      state:'verified',evidence:[{id:'release-gate:approval',status:'verified'}],metadata:{source:'module-release'}});
    registry.register({skillId:'fixture',name:'Fixture',version:'current',capabilities:['fixture.run'],
      state:'verified',evidence:[{id:'learning-engine:adapter-active',status:'verified'}],metadata:{source:'learning-engine'}});
    registry.activate('fixture','legacy');
    registry.activate('fixture','current');
    await registry.persist();
    const bus=new CapabilityBus();
    registerSkillRegistryCapabilities(bus,{env:{DB:db}});
    assert.equal((await bus.execute('skill.resolve',{skill_id:'fixture',version:'legacy'},owner)).version,'legacy');
    await assert.rejects(bus.execute('skill.rollback',{skill_id:'fixture',target_version:'legacy'},owner),
      error=>error.code===denial);
    assert.deepEqual((await restoreD1SkillRegistry(db)).exportSnapshot(),registry.exportSnapshot());
    assert.equal((await bus.execute('skill.rollback',{skill_id:'fixture',target_version:'current'},owner)).active,'current');
  } finally { db.close(); }
});
