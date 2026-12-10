import test from 'node:test';
import assert from 'node:assert/strict';
import {max2DraftIdentity,buildMax2LocalMandate,MAX2_MANDATE_SOURCE,MAX2_MANDATE_MARKUP} from '../src/pages/max2-owner-mandate-ui.js';
import {normalizeMax2CutoverRequest} from '../src/evolution/max2-owner-cutover.js';
const d=()=>({ok:true,code:'MAX2_INITIAL_CUTOVER_DRAFT',executionPolicy:'LOCAL_ONLY',activation_authorized:false,provider_invocation_attempted:false,
  device_id:'pc-local',profile:'light',owner_control_version:2,draft:{schema:'mel.max2.cutover-request/v1',confirm:false,
  jobId:'job-1',candidateSha:'a'.repeat(40),workerSha:'b'.repeat(40),teacherRequestId:'review-1',executionPolicy:'LOCAL_ONLY',localPublication:false}});
const e=()=>({confirmed:true,safetyReviewDigest:'c'.repeat(64),ttlMinutes:20,models:[1,2,3].map(n=>({model:'model:'+n,modelDigest:String(n).repeat(64),outputLimit:256}))});
test('explicit exact owner input satisfies canonical local cutover validator',()=>{
  const body=buildMax2LocalMandate(d(),e());
  assert.equal(body.enabled,true);
  assert.ok(normalizeMax2CutoverRequest(body.max2_cutover));
  assert.equal(body.max2_cutover.localPublication,false);
  assert.equal(body.max2_cutover.modelSpecs[0].deviceId,'pc-local');
  assert.equal(Object.hasOwn(body.max2_cutover.modelSpecs[0],'reservedNeurons'),false);
});
test('missing confirmation or evidence cannot build a grant',()=>{
  for(const delta of [{confirmed:false},{safetyReviewDigest:''},{ttlMinutes:4},{ttlMinutes:121},{models:[]}])
    assert.equal(buildMax2LocalMandate(d(),{...e(),...delta}),null);
});
test('reject cloud, same planning model/digest and excess output',()=>{
  for(const mutate of [x=>x.models[0].model='cloud-model',x=>x.models[1].model=x.models[0].model,
    x=>x.models[1].modelDigest=x.models[0].modelDigest,x=>x.models[2].outputLimit=513,
    x=>x.models[2].modelDigest='fake']){const input=e();mutate(input);assert.equal(buildMax2LocalMandate(d(),input),null);}
});
test('reject stale or unsafe draft metadata and bind exact owner version',()=>{
  for(const delta of [{ok:false},{activation_authorized:true},{profile:'balanced'},{owner_control_version:0},{provider_invocation_attempted:true}])
    assert.equal(max2DraftIdentity({...d(),...delta}),null);
  const first=d(),second=d();second.owner_control_version++;
  assert.notDeepEqual(max2DraftIdentity(first),max2DraftIdentity(second));
  second.draft.localPublication=true;assert.equal(max2DraftIdentity(second),null);
});
test('browser source parses and confirmation is never preselected',()=>{
  assert.doesNotThrow(()=>new Function(MAX2_MANDATE_SOURCE));
  assert.match(MAX2_MANDATE_MARKUP,/id="max2MandateSend" type="button" disabled/);
  assert.match(MAX2_MANDATE_MARKUP,/id="max2MandateConfirm" type="checkbox"/);
  assert.doesNotMatch(MAX2_MANDATE_MARKUP,/type="checkbox" checked/);
});
