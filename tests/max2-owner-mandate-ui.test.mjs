import test from 'node:test';
import assert from 'node:assert/strict';
import {max2DraftIdentity,buildMax2LocalMandate,mountMax2Mandate,MAX2_MANDATE_SOURCE,MAX2_MANDATE_MARKUP} from '../src/pages/max2-owner-mandate-ui.js';
import {normalizeMax2CutoverRequest} from '../src/evolution/max2-owner-cutover.js';
const d=()=>({ok:true,code:'MAX2_INITIAL_CUTOVER_DRAFT',executionPolicy:'LOCAL_ONLY',activation_authorized:false,provider_invocation_attempted:false,
  device_id:'pc-local',profile:'light',owner_control_version:2,draft:{schema:'mel.max2.cutover-request/v1',confirm:false,
  jobId:'job-1',candidateSha:'a'.repeat(40),workerSha:'b'.repeat(40),teacherRequestId:'review-1',executionPolicy:'LOCAL_ONLY',localPublication:false}});
const e=()=>({confirmed:true,safetyReviewDigest:'c'.repeat(64),ttlMinutes:20,models:[1,2,3].map(n=>({model:'model:'+n,modelDigest:String(n).repeat(64),outputLimit:256}))});
test('explicit exact owner input satisfies canonical local cutover validator',()=>{
  const body=buildMax2LocalMandate(d(),e());
  assert.equal(body.enabled,true);
  assert.equal(body.max2_reviewed_owner_control_version,2);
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

function uiFixture({fresh=d(),confirm=true}={}){
  const nodes=new Map();
  const el=id=>{if(!nodes.has(id))nodes.set(id,{value:'',checked:false,disabled:false,hidden:false,textContent:'',open:false,
    events:{},addEventListener(k,v){this.events[k]=v;},focus(){},reset(){},showModal(){this.open=true;},close(){this.open=false;this.events.close?.();}});return nodes.get(id);};
  const calls=[];let gets=0;
  const jfetch=async(url,opts)=>{calls.push({url,opts});if(opts.method==='GET')return gets++===0?d():fresh;
    return {persisted:true,control:{max2_cutover:JSON.parse(opts.body).max2_cutover}};};
  mountMax2Mandate({getElementById:el},jfetch,async()=>{},()=>confirm);
  async function prepare(){
    el('melFullMax2Mandate').onclick();el('max2MandateJob').value='job-1';await el('max2MandateRead').onclick();
    const evidence=e();
    el('max2MandateSafety').value=evidence.safetyReviewDigest;el('max2MandateTtl').value='20';
    evidence.models.forEach((v,i)=>{const n=i+1;el('max2Model'+n).value=v.model;el('max2Digest'+n).value=v.modelDigest;el('max2Limit'+n).value=String(v.outputLimit);});
    el('max2MandateConfirm').checked=true;
  }
  return {el,calls,prepare};
}
test('real UI handler does not send before owner confirmation and posts exactly once after fresh exact read',async()=>{
  const f=uiFixture();await f.prepare();assert.equal(f.calls.length,1);
  await f.el('max2MandateSend').onclick();
  assert.deepEqual(f.calls.map(x=>x.opts.method),['GET','GET','POST']);
  assert.ok(normalizeMax2CutoverRequest(JSON.parse(f.calls[2].opts.body).max2_cutover));
  await f.el('max2MandateSend').onclick();assert.equal(f.calls.length,3);
  assert.match(f.el('max2MandateNote').textContent,/non encore démontrée/);
});
test('real UI handler refuses changed owner version before POST and clears reviewed evidence',async()=>{
  const f=uiFixture({fresh:{...d(),owner_control_version:3}});await f.prepare();
  await f.el('max2MandateSend').onclick();
  assert.deepEqual(f.calls.map(x=>x.opts.method),['GET','GET']);
  assert.equal(f.el('max2MandateSafety').value,'');
  assert.equal(f.el('max2MandateConfirm').checked,false);
});
test('real UI handler sends nothing when explicit confirmation is cancelled',async()=>{
  const f=uiFixture({confirm:false});await f.prepare();await f.el('max2MandateSend').onclick();
  assert.deepEqual(f.calls.map(x=>x.opts.method),['GET']);
});

test('canonical production audit inventories all five mandate buttons and blocks owner POST',async()=>{
  const {onRequestGet}=await import('../src/pages/full-interface-v2.js');
  const {inventoryControls,controlReceipt}=await import('../scripts/ui-production-audit.mjs');
  const html=await(await onRequestGet()).text();
  const receipt=controlReceipt(inventoryControls(html));
  const mandate=receipt.controls.find(c=>c.id==='max2MandateSend');
  assert.equal(mandate?.status,'BLOCKED');
  assert.ok(mandate.api.includes('/api/gen2/autonomy/max'));
  for(const id of ['melFullMax2Mandate','mobileMax2Mandate','max2MandateRead','max2MandateClose'])
    assert.equal(receipt.controls.find(c=>c.id===id)?.status,'PASS');
  assert.equal(receipt.mutations_performed,0);
});
