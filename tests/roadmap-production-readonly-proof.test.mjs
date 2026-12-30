import test from 'node:test';
import assert from 'node:assert/strict';
import {assessRoadmapResponse,measureRoadmapProduction} from '../scripts/prove-production-roadmap-176-readonly.mjs';
import {flattenRoadmap,getRoadmapPayload,ROADMAP_REGISTRY_REVISION} from '../src/roadmap/master-roadmap.js';
const sha='a'.repeat(40), canonicalIds=flattenRoadmap().map(row=>row.id), total=canonicalIds.length;
const other=canonicalIds.find(id=>id!=='MEL-CODE-01'), codeOnly='MEL-MANIFEST-01';
const response=()=>{
 const ids=['MEL-CODE-01',...canonicalIds.filter(id=>id!=='MEL-CODE-01')];
 const items=Object.fromEntries(ids.map((id,i)=>[id,{truth:i===0?'VERIFIED_LIVE':'UNPROVEN',...(i===0?{last_proof_at:new Date().toISOString(),proofs:[{kind:'capability',id:'code.read',ok:1}]}:{})}]));
 return {ok:true,source:{revision:ROADMAP_REGISTRY_REVISION},phases:[{items:ids.map(id=>({id}))}],truth:{available:true,total,items}};
};
test('the real roadmap payload producer supplies the source revision consumed by the live probe',()=>{
 const payload=getRoadmapPayload();
 assert.equal(payload.source.revision,ROADMAP_REGISTRY_REVISION);
 const result=assessRoadmapResponse({...payload,truth:response().truth},sha);
 assert.equal(result.ok,true);assert.equal(result.total,flattenRoadmap().length);
 const missing={...payload,truth:response().truth};delete missing.source;
 assert.doesNotThrow(()=>assessRoadmapResponse(missing,sha));
 assert.equal(assessRoadmapResponse(missing,sha).code,'ROADMAP_PRODUCTION_INVENTORY_MISMATCH');
});
test('returns only counts and IDs, not private proof payloads',()=>{
 const result=assessRoadmapResponse(response(),sha);
 assert.equal(result.ok,true);
 assert.equal(result.verified_live,1);
 assert.equal(result.remaining.length,total-1);
 assert.equal(result.coverage_percent,0.6);
 assert.equal(result.deployed_sha,sha);
 assert.ok(!JSON.stringify(result).includes('proofs'));
});
test('fails closed for missing D1, omitted item or inconsistent counts',()=>{
 let body=response();body.truth.available=false;
 assert.equal(assessRoadmapResponse(body,sha).ok,false);
 body=response();delete body.truth.items[other];
 assert.equal(assessRoadmapResponse(body,sha).ok,false);
 body=response();body.truth.total=total-1;
 assert.equal(assessRoadmapResponse(body,sha).ok,false);
});
test('current registry identities and revision cannot be replaced by a same-size historical checklist',()=>{
 let body=response();body.phases[0].items[1].id='OBSOLETE-POINT';
 assert.equal(assessRoadmapResponse(body,sha).code,'ROADMAP_PRODUCTION_INVENTORY_MISMATCH');
 body=response();body.source.revision='old-registry';
 assert.equal(assessRoadmapResponse(body,sha).code,'ROADMAP_PRODUCTION_INVENTORY_MISMATCH');
});
test('probe performs exactly three GET requests and checks SHA both ends',async()=>{
 const calls=[];
 const fetchImpl=async(url,opts)=>{calls.push({url,opts});return {status:200,json:async()=>url.endsWith('self-check')?{ok:true,exact_deployment_identity_known:true,deployed_sha:sha}:response()};};
 const result=await measureRoadmapProduction({token:'proof',expectedSha:sha,fetchImpl});
 assert.equal(result.ok,true);
 assert.equal(calls.length,3);
 assert.ok(calls.every(c=>c.opts.method==='GET'));
 assert.ok(calls[1].url.endsWith('/api/gen2/roadmap'));
});

test('rejects VERIFIED_LIVE without real successful dated receipts',()=>{
 let body=response();body.truth.items['MEL-CODE-01'].proofs=[];
 assert.equal(assessRoadmapResponse(body,sha).code,'ROADMAP_PRODUCTION_VERIFIED_WITHOUT_RECEIPT');
 body=response();body.truth.items['MEL-CODE-01'].proofs[0].ok=0;
 assert.equal(assessRoadmapResponse(body,sha).code,'ROADMAP_PRODUCTION_VERIFIED_WITHOUT_RECEIPT');
 body=response();body.truth.items['MEL-CODE-01'].last_proof_at=null;
 assert.equal(assessRoadmapResponse(body,sha).code,'ROADMAP_PRODUCTION_RECEIPT_DATE_MISSING');
});

test('rejects stale and future-dated success receipts',()=>{
 const now=Date.parse('2026-11-01T22:00:00Z');
 let body=response();
 body.truth.items['MEL-CODE-01'].last_proof_at=new Date(now-8*86400000).toISOString();
 assert.equal(assessRoadmapResponse(body,sha,{now}).code,'ROADMAP_PRODUCTION_RECEIPT_OUTSIDE_WINDOW');
 body=response();
 body.truth.items['MEL-CODE-01'].last_proof_at=new Date(now+600000).toISOString();
 assert.equal(assessRoadmapResponse(body,sha,{now}).code,'ROADMAP_PRODUCTION_RECEIPT_OUTSIDE_WINDOW');
});
test('rejects inconsistent precomputed truth counts',()=>{
 const body=response();
 body.truth.counts={VERIFIED_LIVE:total,PARTIAL_LIVE:0,BROKEN:0,UNPROVEN:0,DECLARED:0};
 assert.equal(assessRoadmapResponse(body,sha).code,'ROADMAP_PRODUCTION_COUNTS_MISMATCH');
});

test('rejects success attributed to an unrelated or missing capability',()=>{
 let body=response();
 body.truth.items['MEL-CODE-01'].proofs[0].id='unrelated.success';
 assert.equal(assessRoadmapResponse(body,sha).code,'ROADMAP_PRODUCTION_RECEIPT_SOURCE_MISMATCH');
 body=response();
 body.truth.items['MEL-CODE-01'].proofs.push({kind:'capability',id:'extra',ok:1});
 assert.equal(assessRoadmapResponse(body,sha).code,'ROADMAP_PRODUCTION_RECEIPT_SOURCE_MISMATCH');
});
test('unmapped objectives need an accepted exact SHA delivery receipt',()=>{
 let body=response();
 body.truth.items[codeOnly]={truth:'VERIFIED_LIVE',last_proof_at:new Date().toISOString(),proofs:[{kind:'capability',id:'echo',ok:1}]};
 assert.equal(assessRoadmapResponse(body,sha).code,'ROADMAP_PRODUCTION_RECEIPT_SOURCE_MISMATCH');
 body.truth.items[codeOnly].proofs=[{kind:'max-delivery',id:'full-candidate-ci#41059036430',job_id:'job-1',candidate_sha:sha,ok:1}];
 assert.equal(assessRoadmapResponse(body,sha).ok,true);
});

test('a code receipt does not prove a mapped objective; runtime evidence still has to match',()=>{
 const body=response();
 body.truth.items['MEL-CODE-01']={
   truth:'VERIFIED_LIVE',last_proof_at:new Date().toISOString(),
   proofs:[{kind:'max-delivery',id:'full-candidate-ci#41059036430',job_id:'job-01',candidate_sha:sha,ok:1}]
 };
 assert.equal(assessRoadmapResponse(body,sha).code,'ROADMAP_PRODUCTION_RECEIPT_SOURCE_MISMATCH');
});

test('GEN2-22 requires the voice diagnostic, transcription and synthesis together',()=>{
 const body=response();
 const proofs=['media.local-voice-roundtrip.verify','media.audio.transcribe','media.audio.synthesize']
   .map(id=>({kind:'capability',id,ok:1}));
 const voice={truth:'VERIFIED_LIVE',last_proof_at:new Date().toISOString(),proofs:[]};
 body.truth.items['GEN2-22']=voice;
 for(const partial of [[proofs[0]],proofs.slice(1),[proofs[0],proofs[2]],proofs.slice(0,2),
     [proofs[0],proofs[1],proofs[1]],[...proofs,{kind:'capability',id:'unrelated',ok:1}]]){
   voice.proofs=partial;
   assert.equal(assessRoadmapResponse(body,sha).code,'ROADMAP_PRODUCTION_RECEIPT_SOURCE_MISMATCH');
 }
 voice.proofs=[...proofs].reverse();
 assert.equal(assessRoadmapResponse(body,sha).ok,true);
 voice.proofs[0]={...voice.proofs[0],ok:0};
 assert.equal(assessRoadmapResponse(body,sha).code,'ROADMAP_PRODUCTION_VERIFIED_WITHOUT_RECEIPT');
});
