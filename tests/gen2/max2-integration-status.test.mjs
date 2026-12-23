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

test('strict qualification requires independent verification of every candidate proof',async()=>{
 const {verifyMax2ProductionIntegration:verify}=await import('../../src/evolution/max2-integration-status.js');
 const candidateSha='a'.repeat(40);
 const input={candidateSha,contextBudget:{kind:'FITS'},decomposition:{kind:'PARTITIONED'},evidence:{completionAuthorized:false},recovery:{releaseAuthorized:false},github:{kind:'MATCHED'},consultation:{kind:'MAX2_EXTERNAL_CONSULTATION_AUTHORIZED'},windowsRuntime:true,windowsEvidence:{}};
 const fields=['contextBudget','decomposition','evidence','recovery','github','consultation','windowsEvidence'];
 for(const field of fields)input[field].candidateSha=candidateSha;
 assert.equal((await verify(input)).kind,'WAIT');
 const seen=[];
 const result=await verify(input,{verifyEvidence:async ({name})=>{seen.push(name);return true;}});
 assert.deepEqual(seen,fields);
 assert.equal(result.authenticatedEvidence,true);
 assert.equal(result.mergeAuthorized,false);
 for(const field of fields){
  assert.equal((await verify({...input,[field]:{...input[field],candidateSha:undefined}},{verifyEvidence:async()=>true})).kind,'WAIT');
  assert.equal((await verify(input,{verifyEvidence:async ({name})=>name!==field})).kind,'WAIT');
 }
 const controller=new AbortController();
 assert.equal((await verify(input,{signal:controller.signal,verifyEvidence:async()=>{controller.abort();return true;}})).kind,'WAIT');
});
