import test from 'node:test';
import assert from 'node:assert/strict';
import {validateMax2LocalOperation,evaluateMax2LocalAdmission,classifyMax2LocalReceipt,isMax2LocalOutputComplete} from '../../src/evolution/max2-local-only-contract.js';
const now=1800000000000;
const op={policy:'LOCAL_ONLY',jobId:'job-1',nodeId:'plan',candidateSha:'a'.repeat(40),ownerControlVersion:12,phase:'PLAN'};
const proof={ownerPaused:false,safetyStop:false,ownerControlVersion:12,jobId:op.jobId,candidateSha:op.candidateSha,canonicalHolder:true,leaseValid:true,maintenanceClear:true,localComputeEnabled:true,profile:'light',backend:'ollama-localhost',authenticated:true,activeJobs:0,cpuPercent:8,observedAt:now-100,gpuAuthorized:false};
const receipt={jobId:op.jobId,nodeId:op.nodeId,candidateSha:op.candidateSha,phase:op.phase,ownerControlVersion:12,backend:'ollama-localhost',operationId:'op-1',status:'COMPLETED',resultDigest:'b'.repeat(64),cloudCalls:0,cloudNeurons:0};
test('explicit local-only admission preserves 15 percent CPU target and GPU consent',()=>{
 const r=evaluateMax2LocalAdmission(op,proof,now);
 assert.equal(r.kind,'LOCAL_ADMISSION_VALIDATED');
 assert.equal(r.cpuTargetPercent,15);
 assert.equal(r.gpuAllowed,false);
 assert.equal(r.cloudFallbackAllowed,false);
 assert.equal(r.activationAuthorized,false);
});
for(const [field,value] of Object.entries({ownerPaused:true,safetyStop:true,ownerControlVersion:13,jobId:'other',candidateSha:'c'.repeat(40),canonicalHolder:false,leaseValid:false,maintenanceClear:false,localComputeEnabled:false,profile:'balanced',backend:'workers-ai',authenticated:false,activeJobs:1,cpuPercent:15,observedAt:now-10001,gpuAuthorized:null})){
 test('local admission fails closed: '+field,()=>{
  const r=evaluateMax2LocalAdmission(op,{...proof,[field]:value},now);
  assert.equal(r.kind,'WAIT');
  assert.equal(r.cloudFallbackAllowed,false);
  assert.equal(r.activationAuthorized,false);
 });
}
test('missing policy cannot select local-only execution',()=>{
 assert.equal(validateMax2LocalOperation({...op,policy:'AUTO'}).kind,'WAIT');
});
test('timeout preserves unresolved local receipt without replay or cloud fallback',()=>{
 const r=classifyMax2LocalReceipt(op,{...receipt,status:'STARTED'});
 assert.equal(r.code,'MAX2_LOCAL_OUTCOME_UNKNOWN');
 assert.equal(r.cloudFallbackAllowed,false);
});
test('local receipt rejects cloud usage, wrong SHA and missing proof',()=>{
 for(const bad of [{...receipt,cloudCalls:1},{...receipt,cloudNeurons:1},{...receipt,candidateSha:'c'.repeat(40)},{...receipt,resultDigest:null},null])
  assert.equal(classifyMax2LocalReceipt(op,bad).kind,'WAIT');
});
test('terminal receipt is shape evidence only, never activation',()=>{
 const r=classifyMax2LocalReceipt(op,receipt);
 assert.equal(r.kind,'LOCAL_RECEIPT_SHAPE_VALIDATED');
 assert.equal(r.activationAuthorized,false);
});

test('identity and receipt fields must be strings, never coerced arrays or numbers',()=>{
 for(const field of ['jobId','nodeId','candidateSha']){
  assert.equal(validateMax2LocalOperation({...op,[field]:[op[field]]}).kind,'WAIT');
 }
 assert.equal(classifyMax2LocalReceipt(op,{...receipt,operationId:['op-1']}).kind,'WAIT');
 assert.equal(classifyMax2LocalReceipt(op,{...receipt,resultDigest:[receipt.resultDigest]}).kind,'WAIT');
 assert.equal(evaluateMax2LocalAdmission(op,{...proof,observedAt:0},1).kind,'WAIT');
});

 test('v2 Companion global CPU guard permits 15-69 percent but keeps LIGHT target and refuses overload',()=>{
 for(const cpuPercent of [15,30,69.9]){
  const r=evaluateMax2LocalAdmission(op,{...proof,cpuPercent,observedCpuGuard:'v2'},now);
  assert.equal(r.kind,'LOCAL_ADMISSION_VALIDATED');assert.equal(r.cpuTargetPercent,15);
 }
 for(const [cpuPercent,observedCpuGuard] of [[15,'v1'],[15,undefined],[70,'v2'],[100,'v2']])
  assert.equal(evaluateMax2LocalAdmission(op,{...proof,cpuPercent,observedCpuGuard},now).kind,'WAIT');
});

test('completion metadata preserves older receipts and rejects contradictory local generation fields',()=>{
 const ok=fields=>isMax2LocalOutputComplete(fields,64);
 for(const fields of [{},{ok:true},{eval_count:63},{eval_count:63,done_reason:'stop'},
    {done:true,finish_reason:'STOP',truncated:false,success:true}])assert.equal(ok(fields),true);
 for(const key of ['ok','done','success','truncated','eval_count','done_reason','finish_reason','stop_reason']){
  for(const value of [null,[],{},'false',0,'',NaN])assert.equal(ok({[key]:value}),false,key);
 }
 for(const fields of [{done_reason:'length',finish_reason:'stop'},{success:false,ok:true},
    {done:true,eval_count:64},{eval_count:64,done_reason:'stop'},{truncated:true,done_reason:'stop'},{stop_reason:'error'},
    {eval_count:1.5},{eval_count:'63'},{eval_count:65,finish_reason:'stop'}])assert.equal(ok(fields),false);
});
