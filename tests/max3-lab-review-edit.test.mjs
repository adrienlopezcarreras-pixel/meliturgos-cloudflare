import { preEditSource } from './helpers/max3-pre-edit.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {configuration,makeFixtureLaunchApproval} from './max3-command-fixture.mjs';
import {auditEditContract} from '../src/max3/audit-edit-contracts.js';
import {labLaunchApprovalTranscript} from '../scripts/max3-lab-owner-approval.mjs';
import {reviewLabEdit} from '../scripts/max3-lab-review-edit.mjs';

const hash=(v,a='sha256')=>createHash(a).update(v).digest('hex');
const binding={lab_id:'a1'.repeat(32),pairing_id:'b2'.repeat(16),device_id:'max3-lab-native-proof',
  source_sha:'c3'.repeat(20),key_id:'d4'.repeat(16)};
const ids=["MEL-AUDIT-03","MEL-AUDIT-05","MEL-AUDIT-07","MEL-AUDIT-04","MEL-AUDIT-02","MEL-AUDIT-06","MEL-LIFE-01","MEL-MANIFEST-04","MEL-MANIFEST-05","MEL-MANIFEST-01"];
function fixture(roadmapId=ids[0],change=()=>{}){
  const c=auditEditContract(roadmapId),now=Date.now(),id='lab-command-review',supervisorPin='f'.repeat(64);
  const model='mimo-v2.6:9b-q4_K_M',model_digest=configuration.MAX3_MIMO_MODEL_DIGEST;
  const sourceBytes=Buffer.from(preEditSource(c.path));
  const source={base_sha:'b'.repeat(40),path:c.path,sha256:hash(sourceBytes),
    blob_sha:hash(Buffer.concat([Buffer.from('blob '+sourceBytes.length+'\0'),sourceBytes]),'sha1')};
  const payload={local_only:true,model,model_digest,max3_roadmap_id:roadmapId,max3_base_sha:source.base_sha,
    max3_worker_sha:binding.source_sha,owner_inference_deadline_ms:now+60000};
  const action='sovereignty.ai.invoke';
  const plan={origin_engine:'MAX3',schema:'mel.sovereignty.local-command/v1',owner_authorized:true,
    internal_executor:true,steps:[{action,payload}]};
  const output={action,backend:'ollama-localhost',model,model_digest,text:c.expected,
    ollama_cloud_disabled:true,network_scope:'localhost-only'};
  change({plan,payload,output});
  const row={id,device_id:binding.device_id,status:'SUCCEEDED',error_code:null,claimed_at:now-5,
    finished_at:now,plan_json:JSON.stringify(plan),result_json:JSON.stringify({outputs:[output]})};
  const signed=makeFixtureLaunchApproval(binding,supervisorPin,id,row.plan_json,{issued_at:now-10,expires_at:now+60000});
  const authority={...signed,binding,configuration,supervisorPin,transportKeySha256:signed.approval.transport_key_sha256};
  const receipt={schema:'mel.max3.lab-worker-database-receipt.v1',command_id:id,status:'SUCCEEDED',
    source_sha:binding.source_sha,approval_sha256:hash(labLaunchApprovalTranscript(signed.approval)),
    plan_sha256:hash(row.plan_json),result_sha256:hash(row.result_json),finished_at:now};
  return {row,receipt,authority,roadmapId,source,sourceBytes};
}
for(const id of ids)test('review only, no Git grant: '+id,async()=>{
  const r=await reviewLabEdit(fixture(id));
  assert.equal(r.status,'REVIEW_ONLY');
  assert.equal(r.git_authorized,false);
  assert.equal(r.mission_completed,false);
  assert.equal(r.proposal.after,auditEditContract(id).expected);
});
test('refuse substituted evidence and signed plans outside scope',async()=>{
  for(const change of [
    x=>x.row.status='FAILED',x=>x.receipt.command_id='other',x=>x.row.result_json+=' ',
    x=>x.row.plan_json+=' ',x=>x.authority.approval.signature='0'.repeat(128),
    x=>x.row.device_id='other',x=>x.source.path='other',x=>x.source.blob_sha='0'.repeat(40),
    x=>x.sourceBytes=Buffer.alloc(10),x=>x.roadmapId=ids[1],x=>x.row.claimed_at=0,
    x=>x.receipt.finished_at++,x=>x.row.finished_at=x.receipt.finished_at=Date.now()+30000,
    x=>x.receipt.result_sha256='0'.repeat(64),x=>x.source.base_sha='f'.repeat(40),x=>x.receipt.approval_sha256='0'.repeat(64)
  ]){const x=fixture();change(x);await assert.rejects(reviewLabEdit(x),/MAX3_LAB_EDIT_REVIEW_REFUSED/);}
  for(const change of [
    x=>x.output.text+=' // extra',x=>x.output.text+=';throw 1',x=>x.output.model_digest='b'.repeat(64),
    x=>x.output.ollama_cloud_disabled=false,x=>x.payload.local_only=false,x=>x.plan.steps.push(x.plan.steps[0]),
    x=>x.plan.steps[0].action='sovereignty.source_control.max3_audit',x=>x.payload.max3_worker_sha='a'.repeat(40)
  ])await assert.rejects(reviewLabEdit(fixture(ids[0],change)),/MAX3_LAB_EDIT_REVIEW_REFUSED/);
});
