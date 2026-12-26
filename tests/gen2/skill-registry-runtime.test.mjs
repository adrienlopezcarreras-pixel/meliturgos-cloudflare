import test from 'node:test';
import assert from 'node:assert/strict';

import { createDefaultCapabilityBus } from '../../src/capabilities/default-bus.js';
import { sqliteD1 } from '../helpers/sqlite-d1.mjs';
import { restoreD1SkillRegistry } from '../../src/evolution/d1-skill-registry-store.js';

const context = { owner:'owner', permissions:[], requestId:'skill-runtime-test' };

function candidatePipeline() {
  return {
    ok:true,
    status:'CANDIDATE',
    module_id:'fixture.module',
    candidate_ref:'candidate/fixture-module',
    activation_allowed:false,
    release_gate_required:true,
    stages:[
      'AI_STATE_OF_PLAY','INSPECTION','PLAN_GATE','SPEC','GENERATE',
      'VALIDATE','TEST','SANDBOX','SECURITY_REVIEW',
    ].map(stage => ({ stage, status:'PASS' })),
  };
}

const releaseEvidence = {
  approved:true,
  approval_id:'release-proof',
  tests_passed:true,
  sandbox_passed:true,
  security_passed:true,
  artifact_digest:'sha256:'+'a'.repeat(64),
  source_sha:'b'.repeat(40),
};

test('MEL-EVOL-05 exposes truthful Skill Registry health and contracts', () => {
  const noDb=createDefaultCapabilityBus({ env:{} });
  for(const id of [
    'skill.list','skill.resolve','skill.history','skill.snapshot.export',
    'skill.module.candidate.register','skill.module.release.verify',
    'skill.learning.sync','skill.rollback',
  ]){
    assert.equal(noDb.contract(id).valid,true,id);
    assert.equal(noDb.describe(id).health,'UNAVAILABLE',id);
  }

  const db=sqliteD1();
  try{
    const bus=createDefaultCapabilityBus({ env:{ DB:db, MELITURGOS_USER:'owner' } });
    for(const id of ['skill.list','skill.resolve','skill.history','skill.snapshot.export','skill.learning.sync','skill.rollback']){
      assert.equal(bus.describe(id).health,'HEALTHY',id);
    }
    for(const id of ['skill.module.candidate.register','skill.module.release.verify']){
      assert.equal(bus.contract(id).valid,true,id);
      assert.equal(bus.describe(id).health,'UNAVAILABLE',id);
      assert.equal(bus.describe(id).health_detail,'MODULE_LAB_INDEPENDENT_PROOF_REQUIRED',id);
    }
  } finally {
    db.close();
  }
});

test('MEL-EVOL-05 restores historical candidate and verified version across CapabilityBus recreation without granting live authority', async () => {
  const db=sqliteD1();
  try{
    // Seed an existing historical snapshot via the low-level fixture only.
    // The old Module Lab bridge is closed even when invoked directly.
    const registry=await restoreD1SkillRegistry(db);
    const candidate=registry.register({
      skillId:'skill.fixture',name:'Fixture skill',version:'1.0.0-candidate.1',
      capabilities:['fixture.run'],state:'candidate',metadata:{source:'module-lab',owner:'test'},
      evidence:[{id:'module-lab:candidate',status:'pass'}],
    });
    await registry.persist();
    assert.equal(candidate.state,'candidate');

    const first=createDefaultCapabilityBus({ env:{ DB:db, MELITURGOS_USER:'owner' } });
    const before=await first.execute('skill.list',{ active_only:true },context);
    assert.deepEqual(before,[]);

    const verified=registry.register({skillId:'skill.fixture',name:'Fixture skill',version:'1.0.0',
      capabilities:['fixture.run'],state:'verified',metadata:{source:'module-release'},
      evidence:[{id:'release-gate:approval',status:'verified'}]});
    registry.activate('skill.fixture','1.0.0');
    await registry.persist();
    assert.equal(verified.state,'verified');

    const second=createDefaultCapabilityBus({ env:{ DB:db, MELITURGOS_USER:'owner' } });
    const resolved=await second.execute('skill.resolve',{ skill_id:'skill.fixture' },context);
    assert.equal(resolved.version,'1.0.0');
    assert.equal(resolved.state,'verified');

    const history=await second.execute('skill.history',{ skill_id:'skill.fixture' },context);
    assert.deepEqual(history.map(row=>row.version),['1.0.0-candidate.1','1.0.0']);

    const active=await second.execute('skill.list',{ active_only:true },context);
    assert.deepEqual(active.map(row=>row.version),['1.0.0']);

    const snapshot=await second.execute('skill.snapshot.export',{},context);
    assert.equal(snapshot.schema,'mel.skill-registry/v1');
    assert.equal(snapshot.entries.length,2);
    assert.equal(snapshot.active['skill.fixture'],'1.0.0');
  } finally {
    db.close();
  }
});

test('MEL-EVOL-05 rejects both complete and incomplete caller-supplied Module Lab reports without mutating D1', async () => {
  const db=sqliteD1();
  try{
    const bus=createDefaultCapabilityBus({ env:{ DB:db, MELITURGOS_USER:'owner' } });
    const before=await bus.execute('skill.snapshot.export',{},context);
    const refused=error=>error.code==='CAPABILITY_UNAVAILABLE'&&error.reason==='MODULE_LAB_INDEPENDENT_PROOF_REQUIRED';
    await assert.rejects(bus.execute('skill.module.candidate.register',{
      skill_id:'skill.fixture',
      name:'Fixture skill',
      version:'1.0.0-candidate.1',
      capabilities:['fixture.run'],
      pipeline:candidatePipeline(),
    },context),refused);
    // All historical fields being true is still not provenance or authority.
    for(const release_evidence of [releaseEvidence,{...releaseEvidence,security_passed:false}]){
      await assert.rejects(bus.execute('skill.module.release.verify',{
        skill_id:'skill.fixture',
        candidate_version:'1.0.0-candidate.1',
        verified_version:'1.0.0',
        release_evidence,
        activate:true,
      },context),refused);
    }
    assert.deepEqual(await bus.execute('skill.snapshot.export',{},context),before);
    assert.deepEqual(await bus.execute('skill.list',{active_only:true},context),[]);
  } finally {
    db.close();
  }
});

test('MEL-EVOL-05 Skill Registry reads fail closed when D1 is unavailable', async () => {
  const bus=createDefaultCapabilityBus({ env:{} });
  for(const id of ['skill.list','skill.snapshot.export']){
    await assert.rejects(() => bus.execute(id,{},context), { code:'CAPABILITY_UNAVAILABLE' });
  }
});
