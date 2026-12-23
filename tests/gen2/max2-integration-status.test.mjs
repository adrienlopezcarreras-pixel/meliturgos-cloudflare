import test from 'node:test';
import assert from 'node:assert/strict';
import {composeMax2ProductionIntegrationStatus} from '../../src/evolution/max2-integration-status.js';

test('C45-C52 report integration blockers without authorizing merge or deployment',()=>{
  const sha='a'.repeat(40);
  assert.equal(composeMax2ProductionIntegrationStatus({candidateSha:sha}).code,'MAX2_PRODUCTION_INTEGRATION_INCOMPLETE');
  const ready=composeMax2ProductionIntegrationStatus({candidateSha:sha,
    contextBudget:{kind:'FITS'},decomposition:{kind:'PARTITIONED'},evidence:{completionAuthorized:false},
    recovery:{releaseAuthorized:false},github:{kind:'MATCHED'},consultation:{kind:'MAX2_EXTERNAL_CONSULTATION_AUTHORIZED'},
    windowsRuntime:true});
  assert.equal(ready.kind,'MAX2_PRODUCTION_INTEGRATION_READY');
  assert.equal(ready.mergeAuthorized,false);
  assert.equal(composeMax2ProductionIntegrationStatus({candidateSha:sha,ownerStopped:true}).code,'MAX2_OWNER_STOP');
});

test('missing individual integration evidence never reports ready',()=>{
 const complete={candidateSha:'a'.repeat(40),contextBudget:{kind:'FITS'},decomposition:{kind:'PARTITIONED'},evidence:{completionAuthorized:false},recovery:{releaseAuthorized:false},github:{kind:'MATCHED'},consultation:{kind:'MAX2_EXTERNAL_CONSULTATION_AUTHORIZED'},windowsRuntime:true};
 for(const field of ['contextBudget','decomposition','github','consultation']){
  for(const value of [undefined,{}, {kind:''},{kind:'WAIT'}]){
   const result=composeMax2ProductionIntegrationStatus({...complete,[field]:value});
   assert.equal(result.kind,'WAIT',field);
   assert.equal(result.mergeAuthorized,false);
   assert.ok(result.blockers.every(x=>typeof x==='string'&&x.length>0));
  }
 }
});

test('unknown and nonterminal statuses cannot report integration ready',()=>{
 const complete={candidateSha:'a'.repeat(40),contextBudget:{kind:'FITS'},decomposition:{kind:'PARTITIONED'},evidence:{completionAuthorized:false},recovery:{releaseAuthorized:false},github:{kind:'MATCHED'},consultation:{kind:'MAX2_EXTERNAL_CONSULTATION_AUTHORIZED'},windowsRuntime:true};
 for(const field of ['contextBudget','decomposition','github','consultation']){
  assert.equal(composeMax2ProductionIntegrationStatus({...complete,[field]:{kind:'UNKNOWN'}}).kind,'WAIT');
 }
 assert.equal(composeMax2ProductionIntegrationStatus({...complete,contextBudget:{kind:'DECOMPOSE'}}).kind,'WAIT');
 assert.equal(composeMax2ProductionIntegrationStatus({...complete,consultation:{kind:'MAX2_CONSULTATION_PENDING'}}).kind,'WAIT');
});

test('explicit failed evidence and mismatched candidate cannot report ready',()=>{
 const complete={candidateSha:'a'.repeat(40),contextBudget:{kind:'FITS'},decomposition:{kind:'PARTITIONED'},evidence:{completionAuthorized:false},recovery:{releaseAuthorized:false},github:{kind:'MATCHED'},consultation:{kind:'MAX2_EXTERNAL_CONSULTATION_AUTHORIZED'},windowsRuntime:true};
 for(const field of ['evidence','recovery']) assert.equal(composeMax2ProductionIntegrationStatus({...complete,[field]:{...complete[field],kind:'WAIT'}}).kind,'WAIT');
 for(const field of ['contextBudget','decomposition','evidence','recovery','github','consultation']) assert.equal(composeMax2ProductionIntegrationStatus({...complete,[field]:{...complete[field],candidateSha:'b'.repeat(40)}}).kind,'WAIT');
});
