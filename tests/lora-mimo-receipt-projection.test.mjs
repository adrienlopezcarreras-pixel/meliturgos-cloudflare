import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readMimoCandidateReceipt} from '../src/learning/mimo-candidate-receipt.js';
import {loraProfileView,LORA_TRAINING_PROFILE_UI_SOURCE} from '../src/pages/lora-training-profile-ui.js';
import professor from '../src/professor-live-learning-entry.js';

const sha=s=>'sha256:'+createHash('sha256').update(s).digest('hex');
const gates=['activation_qualified','activated','benchmark_verified','gpu_qualified','independent_review_verified',
  'merged_runtime_benchmark_verified','ollama_compatibility_verified','physical_training_verified',
  'registry_admitted','reviewer_independence_attested','semantic_separation_verified'];
const fields=['expected_plan_sha256','snapshot_manifest_sha256','adapter_sha256','training_evidence_sha256',
  'trainer_sha256','benchmark_runner_sha256','benchmark_entry_sha256','dataset_sha256','eval_dataset_sha256',
  'merge_evidence_sha256','conversion_evidence_sha256','gguf_sha256','ollama_evidence_sha256','ollama_sha256',
  'manifest_sha256','holdout_sha256','paired_sha256','blind_sha256','scorecard_sha256','summary_sha256'];
function fixture() {
  return {schema:'mel.mimo-candidate-reconciliation/v1',status:'MIMO_CANDIDATE_CONSISTENT_UNATTESTED',
    source_revision:'1f09ddcc1a0ea45751ae0dfe2af20d533168c46f',
    bindings:{...Object.fromEntries(fields.map(k=>[k,sha(k)])),
      holdout_sha256:'sha256:3b0e49c08c7c6879abe09f25123662aba5da80d040c57783f2e51159d632e492'},
    nf4_review_counts:{cases:48,baseline_pass:15,baseline_fail:30,baseline_unscorable:3,
      candidate_pass:20,candidate_fail:25,candidate_unscorable:3,unscorable_pairs:3,ties:40,improvements:5,regressions:0},
    gguf_smoke_exact_ok:false,...Object.fromEntries(gates.map(k=>[k,false]))};
}
function ordered(value) {
  return value!==null&&typeof value==='object'
    ?Object.fromEntries(Object.keys(value).sort().map(k=>[k,ordered(value[k])])):value;
}
const encode=p=>JSON.stringify(ordered(p),null,2)+'\n';
function store(raw, pin=sha(raw)) {
  const calls=[];
  const data=new TextEncoder().encode(raw);
  return {calls,env:{MEL_MIMO_RECONCILIATION_SHA256:pin,MEDIA_BUCKET:{
    async get(key){calls.push(key);return {size:data.byteLength,arrayBuffer:async()=>data.buffer};},
    async put(){assert.fail('write forbidden');},async delete(){assert.fail('delete forbidden');},
    async list(){assert.fail('list forbidden');},
  }}};
}
function blocked(res,status) {
  assert.equal(res.status,status);
  for(const key of gates)assert.equal(res[key],false,key);
  assert.equal(Object.hasOwn(res,'receipt_sha256'),false);
  assert.equal(Object.hasOwn(res,'nf4_review_counts'),false);
}
test('exact canonical packet is projected read-only, with all qualification gates false',async()=>{
  const p=fixture(),raw=encode(p),{env,calls}=store(raw),r=await readMimoCandidateReceipt(env);
  assert.deepEqual(calls,['lora/mimo/reconciled/'+sha(raw).slice(7)+'.json']);
  assert.equal(r.status,'MIMO_RECEIPT_BYTES_MATCH_UNATTESTED');
  assert.equal(r.receipt_sha256,sha(raw));assert.deepEqual(r.nf4_review_counts,p.nf4_review_counts);
  assert.equal(r.gguf_smoke_exact_ok,false);
  for(const k of gates)assert.equal(r[k],false);
  for(const k of ['bindings','source_revision','schema'])assert.equal(Object.hasOwn(r,k),false);
});
test('absent/invalid independent pin, store, object and size fail closed before unnecessary I/O',async()=>{
  const {env,calls}=store(encode(fixture()));
  for(const pin of [undefined,null,''])blocked(await readMimoCandidateReceipt({...env,MEL_MIMO_RECONCILIATION_SHA256:pin}),'MIMO_RECEIPT_NOT_PINNED');
  for(const pin of ['../key',sha('test')+'\n','SHA256:'+sha('x').slice(7),42])
    blocked(await readMimoCandidateReceipt({...env,MEL_MIMO_RECONCILIATION_SHA256:pin}),'MIMO_RECEIPT_PIN_INVALID');
  assert.deepEqual(calls,[]);
  blocked(await readMimoCandidateReceipt({...env,MEDIA_BUCKET:undefined}),'MIMO_RECEIPT_STORE_UNAVAILABLE');
  blocked(await readMimoCandidateReceipt({...env,MEDIA_BUCKET:{get:async()=>null}}),'MIMO_RECEIPT_NOT_FOUND');
  for(const size of [0,16385,'64',NaN]) {
    blocked(await readMimoCandidateReceipt({...env,MEDIA_BUCKET:{get:async()=>({size,arrayBuffer(){assert.fail('read forbidden');}})}}),'MIMO_RECEIPT_INVALID');
  }
  blocked(await readMimoCandidateReceipt({...env,MEDIA_BUCKET:{get:async()=>{throw Error('private storage detail');}}}),'MIMO_RECEIPT_UNAVAILABLE');
});
test('wrong bytes, duplicate keys, alternate encoding and forged gates do not project even if re-pinned',async()=>{
  const raw=encode(fixture());
  blocked(await readMimoCandidateReceipt(store(raw+' ',sha(raw)).env),'MIMO_RECEIPT_DIGEST_MISMATCH');
  for(const bad of [JSON.stringify(fixture()),raw.replace('"activated": false,','"activated": true,\n  "activated": false,')])
    blocked(await readMimoCandidateReceipt(store(bad).env),'MIMO_RECEIPT_INVALID');
  for(const mutate of [
    p=>p.registry_admitted=true,p=>p.physical_training_verified=0,p=>delete p.independent_review_verified,
    p=>p.raw_answers=['private'],p=>p.bindings.extra=sha('x'),p=>p.bindings.adapter_sha256='bad',
    p=>p.bindings.holdout_sha256=sha('wrong'),p=>p.source_revision='bad',p=>p.nf4_review_counts.cases=47,
    p=>p.nf4_review_counts.regressions=48,p=>p.nf4_review_counts.unscorable_pairs=0,
    p=>p.nf4_review_counts.ties=40.5,p=>p.gguf_smoke_exact_ok='false',
    p=>{p.nf4_review_counts.improvements=4;p.nf4_review_counts.regressions=1;},
  ]) {
    const p=fixture();mutate(p);
    blocked(await readMimoCandidateReceipt(store(encode(p)).env),'MIMO_RECEIPT_INVALID');
  }
});
test('owner-authenticated free-status projects local receipt; unauthorized and unknown profile never read store',async()=>{
  const {env,calls}=store(encode(fixture()));
  const base={...env,MELITURGOS_USER:'fixture',MELITURGOS_PASSWORD:'fixture-only',MEL_LORA_TRAINING_PROFILE:'mimo',
    DB:{prepare(){assert.fail('database forbidden');}},AI:{run(){assert.fail('inference forbidden');}}};
  const url='https://fixture.invalid/api/learning/lora/free-status';
  const headers={authorization:'Basic '+btoa('fixture:fixture-only')};
  assert.equal((await professor.fetch(new Request(url),base,{})).status,401);
  assert.deepEqual(calls,[]);
  const unknown=await professor.fetch(new Request(url,{headers}),{...base,MEL_LORA_TRAINING_PROFILE:'wrong'},{});
  assert.equal(Object.hasOwn(await unknown.json(),'candidate_receipt'),false);assert.deepEqual(calls,[]);
  const response=await professor.fetch(new Request(url,{headers}),base,{});
  assert.equal(response.status,200);assert.match(response.headers.get('cache-control'),/no-store/);
  const data=await response.json();assert.equal(calls.length,1);
  assert.equal(data.training_profile.qualification_status,'UNPROVEN');
  assert.equal(data.candidate_receipt.status,'MIMO_RECEIPT_BYTES_MATCH_UNATTESTED');
  assert.equal(data.training_profile.legacy_actions_allowed,false);
  assert.equal(loraProfileView(data).legacy,false);
  assert.match(loraProfileView(data).message,/octets conformes.*non attesté et non admis/);
  const browser=new Function(LORA_TRAINING_PROFILE_UI_SOURCE+';return loraProfileView;')();
  assert.deepEqual(browser(data),loraProfileView(data));
  for(const k of gates) {
    const bad={...data,candidate_receipt:{...data.candidate_receipt,[k]:true}};
    assert.match(browser(bad).message,/non vérifié/);assert.equal(browser(bad).legacy,false);
  }
  for(const candidate_receipt of [null,{status:'MIMO_RECEIPT_NOT_PINNED'},{status:'MIMO_RECEIPT_NOT_FOUND'}]) {
    const v=browser({...data,candidate_receipt});assert.equal(v.legacy,false);assert.doesNotMatch(v.message,/octets conformes/);
  }
});

function fullFixture() {
  const p=fixture();
  p.schema='mel.mimo-candidate-reconciliation/v2';
  for(const k of ['baseline_evidence_sha256','baseline_gguf_sha256','gguf_paired_sha256',
    'gguf_blind_sha256','gguf_scorecard_sha256','gguf_summary_sha256','baseline_pair_manifest_sha256',
    'candidate_pair_manifest_sha256'])p.bindings[k]=sha(k);
  p.gguf_review_counts={cases:48,baseline_pass:10,baseline_fail:38,baseline_unscorable:0,
    candidate_pass:12,candidate_fail:36,candidate_unscorable:0,unscorable_pairs:0,ties:46,improvements:2,regressions:0};
  return p;
}
test('v2 projects distinct NF4 and GGUF counts through the authenticated route, never admission',async()=>{
  const p=fullFixture(),{env,calls}=store(encode(p));
  const service={...env,MELITURGOS_USER:'fixture',MELITURGOS_PASSWORD:'fixture-only',MEL_LORA_TRAINING_PROFILE:'mimo',
    DB:{prepare(){assert.fail('database forbidden');}},AI:{run(){assert.fail('inference forbidden');}}};
  const url='https://fixture.invalid/api/learning/lora/free-status';
  assert.equal((await professor.fetch(new Request(url),service,{})).status,401);
  assert.deepEqual(calls,[]);
  const res=await professor.fetch(new Request(url,{headers:{authorization:'Basic '+btoa('fixture:fixture-only')}}),service,{});
  assert.equal(res.status,200);
  const data=await res.json(),r=data.candidate_receipt;
  assert.equal(r.gguf_pair_reconciled,true);
  assert.deepEqual(r.gguf_review_counts,p.gguf_review_counts);
  assert.deepEqual(r.nf4_review_counts,p.nf4_review_counts);
  assert.equal(r.gguf_review_counts.improvements,2);
  assert.equal(r.nf4_review_counts.improvements,5);
  for(const k of gates)assert.equal(r[k],false);
  assert.equal(Object.hasOwn(r,'bindings'),false);
  assert.equal(data.training_profile.qualification_status,'UNPROVEN');
  assert.match(loraProfileView(data).message,/Deux séries de 48 paires NF4 et GGUF réconciliées, sans qualification indépendante/);
  const legacy=await readMimoCandidateReceipt(store(encode(fixture())).env);
  assert.equal(legacy.gguf_pair_reconciled,false);
  assert.equal(Object.hasOwn(legacy,'gguf_review_counts'),false);
  assert.match(loraProfileView({...data,candidate_receipt:legacy}).message,/Réconciliation GGUF comparative non confirmée/);
});
test('v2 rejects incomplete or inconsistent pair, false attestation and re-pinned invalid counts',async()=>{
  for(const mutate of [
    p=>delete p.gguf_review_counts,
    p=>p.schema='mel.mimo-candidate-reconciliation/v1',
    p=>delete p.bindings.gguf_summary_sha256,
    p=>p.bindings.baseline_gguf_sha256=p.bindings.gguf_sha256,
    p=>p.bindings.baseline_pair_manifest_sha256=p.bindings.candidate_pair_manifest_sha256,
    p=>p.bindings.gguf_paired_sha256=p.bindings.paired_sha256,
    p=>p.bindings.gguf_summary_sha256=p.bindings.summary_sha256,
    p=>p.gguf_review_counts.improvements=10,
    p=>p.gguf_review_counts.candidate_pass=11,
    p=>p.merged_runtime_benchmark_verified=true,
    p=>p.gguf_review_counts.raw_answers=['private'],
  ]) {
    const p=fullFixture();mutate(p);
    const r=await readMimoCandidateReceipt(store(encode(p)).env);
    blocked(r,'MIMO_RECEIPT_INVALID');assert.equal(Object.hasOwn(r,'gguf_review_counts'),false);
  }
});
