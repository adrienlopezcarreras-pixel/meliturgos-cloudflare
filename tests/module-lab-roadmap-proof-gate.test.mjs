import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyRoadmapItem } from '../src/roadmap/roadmap-truth.js';

test('historical candidate registration and delivery cannot certify currently blocked Module Lab',()=>{
  const past={ok:1,ko:0,last_ok:12345,last_ko:null,error:null};
  const evidence={
    capabilities:new Map([
      ['skill.module.candidate.register',past],
      ['skill.module.release.verify',past],
      ['skill.list',past],
      ['skill.snapshot.export',past],
    ]),
    delivered:new Map([['GEN2-16',{kind:'max-delivery',...past}]]),
    computer:new Map(),
  };
  assert.deepEqual(classifyRoadmapItem('GEN2-16',evidence),{
    truth:'UNPROVEN',reason:'MODULE_LAB_INDEPENDENT_PROOF_REQUIRED',last_proof_at:null,proofs:[],
  });
  assert.equal(evidence.capabilities.get('skill.module.candidate.register'),past);
  assert.equal(evidence.delivered.get('GEN2-16').ok,1);
  assert.equal(classifyRoadmapItem('MEL-EVOL-05',evidence).truth,'VERIFIED_LIVE','read-only Skill Registry evidence is separate');
});
